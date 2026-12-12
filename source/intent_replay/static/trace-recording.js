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

  // Validate the original body before projecting it. JSON reserialization first
  // could hide duplicate fields, unsafe numbers or conflicting calls. Preserve
  // output strings verbatim (including JSON-in-a-string) and parallel call groups.
  function snapshot(body, entry, side) {
    const raw = bodyText(body);
    if (!raw || raw.length > 2 * MiB || !/^\s*(?:\[|\{)/.test(raw)) return;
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
  function response(text, entry) {
    try { return snapshot({text},entry,'response'); }
    catch { return undefined; }
  }
  return Object.freeze({extract,response});
})();
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.TraceRecording;
