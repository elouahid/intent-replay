/* Inert transcript reader. A paired result is recorded output, never proof of execution or success. */
'use strict';
(function expose(root) {
  const MAX_BYTES = 2 * 1024 * 1024;
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const has = (item, key) => Object.prototype.hasOwnProperty.call(item, key);
  const namePattern = /^[A-Za-z0-9_.:-]{1,128}$/;
  const idPattern = /^[A-Za-z0-9_.:|/-]{1,256}$/;
  const fail = message => { throw new Error(message); };

  // JSON.parse alone would silently take the last duplicate and round large
  // identifiers. Check the original tokens before returning any observations.
  function decimal(token) {
    const [mantissa, exponent = '0'] = token.toLowerCase().split('e');
    const [whole, fraction = ''] = mantissa.replace('-', '').split('.');
    const digits = (whole + fraction).replace(/^0+/, '');
    if (!digits) return '0';
    const significant = digits.replace(/0+$/, '');
    return significant + 'e' + (Number(exponent) - fraction.length + digits.length - significant.length);
  }

  function json(text) {
    if (typeof text !== 'string' || !text.trim()) fail('Provide non-empty JSON text.');
    if (text.length > MAX_BYTES || new TextEncoder().encode(text).length > MAX_BYTES) {
      fail('The maximum input size is 2 MiB of UTF-8 JSON.');
    }
    let value;
    try { value = JSON.parse(text); }
    catch { fail('Invalid JSON. Check quotes, commas and the end of the export.'); }
    const stack = [];
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === '[' || char === '{') {
        stack.push(char === '{' ? new Set() : null);
        if (stack.length > 48) fail('The JSON exceeds 48 levels of nesting.');
      } else if (char === ']' || char === '}') {
        stack.pop();
      } else if (char === '"') {
        const start = i;
        while (text[++i] !== '"') if (text[i] === '\\') i++;
        const end = i + 1;
        while (/\s/.test(text[i + 1])) i++;
        if (text[i + 1] === ':') {
          const key = JSON.parse(text.slice(start, end));
          const keys = stack[stack.length - 1];
          if (keys.has(key)) fail('Duplicate JSON key. Provide a single value for each field.');
          keys.add(key);
        }
      } else if (char === '-' || (char >= '0' && char <= '9')) {
        const start = i;
        while (i + 1 < text.length && /[0-9eE+.-]/.test(text[i + 1])) i++;
        const raw = text.slice(start, i + 1), number = Number(raw);
        if (raw.length > 256 || !Number.isFinite(number) || (Number.isInteger(number) && !Number.isSafeInteger(number)) ||
            decimal(raw) !== decimal(String(number))) {
          fail('A JSON number cannot be preserved safely. Export high-precision values as strings.');
        }
      }
    }
    return value;
  }

  function parse(text) {
    const data = json(text);
    let events, format, index = 0;
    const calls = [], byId = new Map();
    const problem = message => fail((index ? 'Event ' + index + '. ' : '') + message);
    function choose(next) {
      if (format && format !== next) problem('Mixed formats. Use one Chat Completions or Responses history at a time.');
      format = next;
    }
    function status(item) {
      if (item.status != null && item.status !== 'completed') {
        problem('The export includes a failed or unfinished item. Use a completed transcript.');
      }
    }
    function checkId(id) {
      if (typeof id !== 'string' || !idPattern.test(id)) problem('A tool call ID is missing or invalid.');
    }
    function addCall(id, fn) {
      checkId(id);
      if (byId.has(id)) problem('Duplicate tool call ID. Use a single history without repeated requests.');
      if (calls.length >= 500) problem('Limit the transcript to 500 tool calls.');
      if (!record(fn) || typeof fn.name !== 'string' || !namePattern.test(fn.name)) {
        problem('A function name is missing or invalid.');
      }
      status(fn);
      let args;
      try { args = json(fn.arguments); }
      catch { problem('Arguments need a valid JSON object string with unique keys and safe numbers.'); }
      if (!record(args)) problem('Function arguments must encode a JSON object.');
      const call = {id, name:fn.name, index, args, resultIndex:null, result:null, complete:false};
      byId.set(id, call);
      calls.push(call);
    }

    function addResult(id, output, name) {
      checkId(id);
      const call = byId.get(id);
      if (!call) problem('An output has no earlier call with the same ID. Include the original function call.');
      if (call.resultIndex !== null) problem('More than one output refers to the same call.');
      if (name != null && name !== call.name) problem('The output names a different function from the original call.');
      let result = output;
      // Preserve plain text and structured arrays. Decode JSON text once only.
      // A broken JSON object or array cannot silently turn into a matching string.
      if (typeof output === 'string' && output.trim()) {
        try { result = json(output); }
        catch {
          if (/^[{["]/.test(output.trim()) || /^-?\d[\d.eE+-]*$/.test(output.trim())) {
            problem('The tool output looks like invalid or ambiguous JSON.');
          }
        }
      }
      call.result = result;
      call.resultIndex = index;
      call.complete = result !== null && !(typeof result === 'string' && !result.trim()) &&
        !(Array.isArray(result) && !result.length);
    }

    if (Array.isArray(data)) events = data;
    else if (record(data) && has(data, 'messages') !== has(data, 'input') &&
             !has(data, 'choices') && !has(data, 'output')) {
      status(data);
      choose(has(data, 'messages') ? 'Chat Completions' : 'Responses');
      events = has(data, 'messages') ? data.messages : data.input;
    }
    if (!Array.isArray(events) || !events.length) {
      problem('Use a non-empty history array, a messages array or a Responses input array.');
    }
    if (events.length > 5000) problem('Limit the transcript to 5,000 events.');
    for (const event of events) {
      index++;
      if (!record(event)) problem('Each event must be an object.');
      status(event);
      if (event.function_call != null) problem('Legacy function calls lack call IDs. Export function tools with IDs.');
      if (has(event, 'type')) {
        choose('Responses');
        if (has(event, 'tool_calls') || has(event, 'tool_call_id') ||
            (event.type !== 'message' && has(event, 'role'))) {
          problem('A Responses item mixes incompatible event fields.');
        }
        if (event.type === 'function_call') {
          if (has(event, 'output')) problem('A call and its output must be separate events.');
          addCall(event.call_id, event);
          continue;
        }
        if (event.type === 'function_call_output') {
          if (!has(event, 'output') || has(event, 'arguments')) problem('Missing or ambiguous function output.');
          addResult(event.call_id, event.output, event.name);
          continue;
        }
        if (event.type === 'reasoning' && !has(event, 'call_id') && !has(event, 'arguments') && !has(event, 'output')) continue;
        if (event.type !== 'message') problem('Unsupported Responses event. Only function tools are supported.');
      }
      if (has(event, 'call_id') || has(event, 'output') || has(event, 'arguments')) {
        problem('Missing or ambiguous function event type.');
      }
      if (event.role === 'tool') {
        choose('Chat Completions');
        if (!has(event, 'content') || has(event, 'tool_calls')) problem('Missing or ambiguous tool output.');
        addResult(event.tool_call_id, event.content, event.name);
        continue;
      }
      if (has(event, 'tool_call_id') || !['user', 'assistant', 'system', 'developer'].includes(event.role)) {
        problem('Unsupported role or misplaced tool output.');
      }
      // A mixed conversation must not silently hide calls inside other
      // providers' content blocks. Only known non-tool context is skipped.
      if (Array.isArray(event.content) && event.content.some(part => !record(part) ||
          !['text', 'input_text', 'output_text', 'refusal', 'image_url', 'input_image',
            'input_audio', 'file', 'input_file'].includes(part.type))) {
        problem('Unsupported message block. Use Chat Completions or Responses function tools.');
      }
      if (event.tool_calls != null) {
        choose('Chat Completions');
        if (event.role !== 'assistant' || !Array.isArray(event.tool_calls)) {
          problem('Only assistant messages may contain a tool_calls array.');
        }
        for (const tool of event.tool_calls) {
          if (!record(tool) || tool.type !== 'function' || has(tool, 'call_id')) {
            problem('Use Chat Completions function tools with individual IDs.');
          }
          status(tool);
          addCall(tool.id, tool.function);
        }
        if (event.tool_calls.length) continue;
      }
      if (typeof event.content !== 'string' && !Array.isArray(event.content)) {
        problem('A conversation message is missing its content.');
      }
    }
    if (!calls.length) fail('No function calls found. Include the assistant calls and their matching tool outputs.');
    // This marker describes a tool-only projection, not a verified origin.
    if (format === 'Responses' && data.intent_replay_source === 'opencode-session-v1') {
      format = 'OpenCode (extracted)';
    }
    return {format, calls, eventCount:events.length};
  }

  root.TraceParser = Object.freeze({parse, json});
  if (typeof module !== 'undefined' && module.exports) module.exports = root.TraceParser;
})(globalThis);
