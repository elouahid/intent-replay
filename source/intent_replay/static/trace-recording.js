/* Local HAR extraction. Every request or response is an independent snapshot.
   Event numbers in the exported history count extracted tool events only.
   Tool arguments, outputs and call IDs can themselves contain private data. */
'use strict';
globalThis.TraceRecording = (() => {
  const parser = globalThis.TraceParser || require('./trace-parser.js');
  const MiB = 1024 * 1024;
  const encoder = new TextEncoder();
  const size = text => encoder.encode(text).length;
  const sides = ['request','response'];

  function bodyText(body) {
    const raw = body?.text;
    if (typeof raw !== 'string' || !raw.length) return;
    if (!body.encoding) return raw;
    if (body.encoding !== 'base64') return;
    const encoded = raw.replace(/[\t\n\r ]/g,'');
    if (encoded.length > 4 * Math.ceil(2 * MiB / 3)) return;
    const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  }

  // OpenCode Web returns a session as [{info, parts}, ...]. Accept only a
  // finished, sequential conversation. Never turn overlapping tools into an
  // apparent serial pass, or omit a failed/unknown part from a successful run.
  function openCode(rows, entry) {
    const session = rows[0].info.sessionID;
    const ids = new Set(), input = [];
    const record = value => value && typeof value === 'object' && !Array.isArray(value);
    function unique(id) {
      if (typeof id !== 'string' || !id.trim() || ids.has(id)) return false;
      ids.add(id);
      return true;
    }
    if (typeof session !== 'string' || !session.trim() || rows.length > 5000) return;
    let parent, finished = true, previousEnd = -1, previousMessage = -1;
    for (const row of rows) {
      if (!record(row) || Object.keys(row).some(k=>k!=='info' && k!=='parts')) return;
      const {info,parts} = row;
      if (!record(info) || info.sessionID !== session || !unique(info.id) || info.error ||
          !Array.isArray(parts) || !parts.length || !Number.isSafeInteger(info.time?.created) ||
          info.time.created < previousMessage) return;
      const user = info.role === 'user';
      if (user) {
        // A follow-up in the baseline chat would still use call #1 from the
        // old task. Require a new conversation for every independent test.
        if (parent) return;
        parent = info.id;
        previousMessage = info.time.created;
        finished = false;
      } else {
        if (finished || info.role !== 'assistant' || info.parentID !== parent ||
            !Number.isSafeInteger(info.time.completed) || info.time.completed < info.time.created ||
            !['stop','tool-calls'].includes(info.finish)) return;
        previousMessage = info.time.completed;
        finished = info.finish === 'stop';
      }
      const before = input.length;
      for (const part of parts) {
        if (!record(part) || !unique(part.id) || part.sessionID !== session || part.messageID !== info.id) return;
        if (part.type === 'text') continue;
        if (user) return;
        if (part.type === 'step-finish' && part.reason !== info.finish) return;
        if (['step-start','step-finish','reasoning'].includes(part.type)) continue;
        const state = part.state;
        if (part.type !== 'tool' || state?.status !== 'completed' || state.error != null ||
            !record(state.input) || typeof state.output !== 'string' || !state.output.trim() ||
            state.metadata?.truncated || state.attachments?.length || state.time?.compacted != null) return;
        const {start,end} = state.time || {};
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
            start < info.time.created || start <= previousEnd || end < start || end > info.time.completed) return;
        previousEnd = end;
        input.push({type:'function_call',call_id:part.callID,name:part.tool,arguments:JSON.stringify(state.input)},
          {type:'function_call_output',call_id:part.callID,output:state.output});
      }
      if (!user && (info.finish === 'tool-calls') !== (input.length > before)) return;
    }
    if (!finished || !input.length) return;
    const text = JSON.stringify({intent_replay_source:'opencode-session-v1',input});
    const {format,calls} = parser.parse(text);
    if (calls.some(c=>!c.complete)) return;
    return {entry,side:'response',format,calls:calls.length,missing:0,text};
  }

  // Validate the original body before projecting it. JSON reserialization first
  // could hide duplicate fields, unsafe numbers or conflicting calls. Preserve
  // output strings verbatim (including JSON-in-a-string) and parallel call groups.
  function snapshot(body, entry, side, diagnostic) {
    const raw = bodyText(body);
    if (!raw || raw.length > 2 * MiB || !/^\s*(?:\[|\{)/.test(raw)) return;
    if (side === 'response' && /^\s*\[/.test(raw) && raw.includes('"parts"')) {
      const rows = parser.json(raw);
      if (rows[0]?.info?.sessionID && Array.isArray(rows[0].parts)) {
        if (diagnostic) diagnostic.session = true;
        return openCode(rows,entry);
      }
    }
    const {format,calls} = parser.parse(raw);
    const data = JSON.parse(raw);
    const events = Array.isArray(data) ? data : data.messages ?? data.input;
    const tools = [];
    for (const event of events) {
      if (event.type === 'function_call') {
        const {type,call_id,name,arguments:args} = event;
        tools.push({type,call_id,name,arguments:args});
      } else if (event.type === 'function_call_output') {
        const {type,call_id,output} = event;
        tools.push({type,call_id,output});
      } else if (event.role === 'tool') {
        const {role,tool_call_id,content} = event;
        tools.push({role,tool_call_id,content});
      } else if (event.tool_calls?.length) {
        tools.push({role:'assistant',tool_calls:event.tool_calls.map(tool => ({
          id:tool.id,type:'function',
          function:{name:tool.function.name,arguments:tool.function.arguments}
        }))});
      }
    }
    const text = JSON.stringify(tools);
    if (size(text) > 2 * MiB) return;
    const missing = calls.filter(call => !call.complete).length;
    return {entry,side,format,calls:calls.length,missing,text};
  }

  function extract(text) {
    if (typeof text !== 'string' || text.length > 16 * MiB || size(text) > 16 * MiB) {
      throw new Error('Choose a UTF-8 HAR file up to 16 MiB.');
    }
    let entries;
    try { entries = JSON.parse(text.replace(/^\uFEFF/,'')).log.entries; }
    catch { /* Never echo JSON parse errors. They may include private data. */ }
    if (!Array.isArray(entries)) throw new Error('Choose a HAR recording containing log.entries.');
    if (entries.length > 2000) throw new Error('Use a shorter HAR with at most 2,000 entries.');
    const found = [];
    let total = 0;
    for (const [i,item] of entries.entries()) {
      for (const side of sides) {
        const body = side === 'request' ? item?.request?.postData : item?.response?.content;
        let result;
        try { result = snapshot(body,i+1,side); }
        catch { continue; } // Ignore unrelated, unsupported and ambiguous bodies in full.
        if (!result) continue;
        total += size(result.text);
        if (found.length >= 64 || total > 8 * MiB) {
          throw new Error('Record a shorter session with up to 64 histories and 8 MiB of tool data.');
        }
        found.push(result);
      }
    }
    return found;
  }

  // Browser recorder receives a single selected-origin JSON response.
  function response(text, entry, diagnostic) {
    try { return snapshot({text},entry,'response',diagnostic); }
    catch { return undefined; }
  }
  return Object.freeze({extract,response});
})();
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.TraceRecording;
