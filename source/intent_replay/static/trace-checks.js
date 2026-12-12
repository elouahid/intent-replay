/* Exact assertions on a supplied transcript only. No execution or agent assessment. */
'use strict';
globalThis.TraceChecks = (() => {
  const schema = 'intent-replay.trace-checks.v1';
  const validName = name => typeof name === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(name);
  const scalar = v => v === null || typeof v === 'boolean' ||
    (typeof v === 'string' && v.length <= 2048) ||
    (typeof v === 'number' && Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v)));
  const shape = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
  const validPart = k => typeof k === 'string' && k.length <= 256 && !/[\u0000-\u001f]/.test(k);
  function field(rule) {
    if (!shape(rule, ['kind','tool','occurrence','source','path','expected']) ||
        !Number.isInteger(rule.occurrence) || rule.occurrence < 1 || rule.occurrence > 500 ||
        !['args','result'].includes(rule.source) || !scalar(rule.expected) ||
        !Array.isArray(rule.path) || rule.path.length > 24 || !rule.path.every(validPart)) {
      throw new Error('Select one scalar field and enter a value of the expected type.');
    }
    return {kind:'field', tool:rule.tool, occurrence:rule.occurrence, source:rule.source,
      path:Object.freeze([...rule.path]), expected:rule.expected};
  }

  function plan(value) {
    if (!shape(value,['schema','checks']) || value.schema !== schema ||
        !Array.isArray(value.checks) || !value.checks.length || value.checks.length > 40) {
      throw new Error('Choose an Intent Replay checks file with 1–40 checks.');
    }
    const seen = new Set(), counts = new Map();
    let sequence;
    const checks = value.checks.map(rule => {
      if (rule?.kind === 'sequence') {
        if (sequence || !shape(rule,['kind','expected']) || !Array.isArray(rule.expected) ||
            !rule.expected.length || rule.expected.length>500 || !rule.expected.every(validName)) {
          throw new Error('Only one exact sequence of 1–500 tool names is allowed.');
        }
        sequence = Object.freeze([...rule.expected]);
        return Object.freeze({kind:'sequence',expected:sequence});
      }
      if (!validName(rule?.tool)) throw new Error('Invalid tool name in checks.');
      let row;
      if (rule.kind === 'count' && shape(rule,['kind','tool','expected']) &&
          Number.isInteger(rule.expected) && rule.expected >= 0 && rule.expected <= 500) {
        row = {kind:'count', tool:rule.tool, expected:rule.expected};
        counts.set(row.tool,row.expected);
      } else if (rule.kind === 'field') row = field(rule);
      else throw new Error('Choose a supported field check or a call count between 0 and 500.');
      const key = JSON.stringify([row.kind,row.tool,row.occurrence,row.source,row.path]);
      if (seen.has(key)) throw new Error('This check already exists. Edit the existing one instead.');
      seen.add(key);
      return Object.freeze(row);
    });
    for (const c of checks) {
      if (sequence && c.kind!=='sequence') {
        const occurrences=sequence.filter(tool=>tool===c.tool).length;
        if (c.kind==='count' ? c.expected!==occurrences : c.occurrence>occurrences) {
          throw new Error('This check conflicts with the exact sequence. Remove the sequence check to change expected calls.');
        }
      }
      if (c.kind === 'field' && c.occurrence > counts.get(c.tool)) {
        throw new Error('A field check needs a call beyond the expected count. Check its occurrence.');
      }
    }
    return Object.freeze({schema,checks:Object.freeze(checks)});
  }

  const serialize = p => JSON.stringify(p, null, 2) + '\n';
  function observe(trace, check) {
    const missing = {index:null, resultIndex:null, status:'INCOMPLETE'};
    if (check.kind==='sequence') {
      const actual=trace.calls.map(c=>c.name);
      if (trace.calls.some(c=>!c.complete)) return {...missing,actual,reason:'Incomplete tool sequence'};
      if (trace.calls.some((c,i)=>i>0 && trace.calls[i-1].resultIndex>=c.index)) {
        return {...missing,actual,status:'MISMATCH',reason:'Next call occurred before the previous output'};
      }
      const matches = actual.length===check.expected.length && actual.every((t,i)=>t===check.expected[i]);
      return {...missing, actual, status:matches?'MATCH':'MISMATCH'};
    }
    const calls = trace.calls.filter(c => c.name === check.tool);
    if (check.kind === 'count') return {...missing, actual:calls.length, status:
      calls.length === check.expected ? 'MATCH' : 'MISMATCH'};
    const call = calls[check.occurrence - 1];
    if (!call) return {...missing, reason:'Call missing'};
    const ref = {index:call.index,resultIndex:call.resultIndex};
    if (check.source === 'result' && !call.complete) return {...missing, ...ref, reason:'Result missing'};
    let actual = call[check.source];
    for (const key of check.path) {
      if (!actual || typeof actual !== 'object' || !Object.prototype.propertyIsEnumerable.call(actual,key)) {
        return {...missing,...ref,reason:'Field missing'};
      }
      actual = actual[key];
    }
    if (!scalar(actual)) return {...missing,...ref,reason:'No comparable scalar'};
    return {...ref, actual, status:check.expected === actual ? 'MATCH' : 'MISMATCH'};
  }

  function run(trace, fixed) {
    if (!trace.calls.length) throw new Error('No recorded tool calls.');
    const rows = fixed.checks.map(c => observe(trace,c));
    const incomplete = trace.calls.some(c => !c.complete) || rows.some(r => r.status === 'INCOMPLETE');
    return {status:incomplete ? 'INCOMPLETE' : rows.some(r => r.status === 'MISMATCH') ? 'MISMATCH' : 'MATCH', rows};
  }

  // An empty key, dots in keys and array indexes stay distinct in visible paths.
  function label(path) {
    return path.reduce((s,k) => s + (/^[a-zA-Z_][\w-]*$/.test(k) ? (s ? '.' : '')+k :
      '['+JSON.stringify(k)+']'), '') || 'Entire value';
  }
  function fields(value) {
    const list = [];
    let truncated = false;
    function walk(v,p) {
      if (list.length >= 300 || p.length > 24) { truncated = true; return; }
      if (scalar(v)) list.push({path:p, value:v});
      else if (typeof v === 'object') {
        for (const k of Object.keys(v)) {
          if (!validPart(k)) { truncated = true; continue; }
          if (list.length >= 300) { truncated = true; break; }
          walk(v[k], [...p,k]);
        }
      } else truncated = true;
    }
    walk(value,[]);
    return {list,truncated};
  }
  return {schema, plan, run, serialize, observe, label, fields, validName};
})();
if (typeof module !== 'undefined') module.exports = globalThis.TraceChecks;
