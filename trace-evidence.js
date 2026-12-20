/* A portable comparison contains inputs and source notes, never trusted verdicts.
   Preserve exact history bytes, including BOMs and line endings. */
'use strict';
globalThis.TraceEvidence = (() => {
  const checks=globalThis.TraceChecks || require('./trace-checks.js');
  const schema='intent-replay.evidence.v1';
  const max=9*1024*1024, one=2*1024*1024;
  const encode=s=>new TextEncoder().encode(s);
  const hex=(v,n=64)=>typeof v==='string' && v.length===n && /^[a-f0-9]+$/.test(v);
  const exact=(v,keys)=>v && typeof v==='object' && !Array.isArray(v) &&
    Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
  function assert(ok,why='Invalid evidence package. Choose the original file.') {
    if (!ok) throw new Error(why);
  }
  async function digest(bytes) {
    const hash=await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
  }
  function base64(bytes) {
    const b=new Uint8Array(bytes);
    assert(b.length && b.length<=one);
    let data='';
    for(let i=0;i<b.length;i+=16384) data+=String.fromCharCode(...b.subarray(i,i+16384));
    return btoa(data);
  }
  function binary(text) {
    assert(typeof text==='string' && text.length<=4*Math.ceil(one/3));
    let data;
    try { data=atob(text); } catch { throw new Error('Unreadable history in evidence package.'); }
    assert(data.length>0 && data.length<=one && btoa(data)===text);
    return Uint8Array.from(data,c=>c.charCodeAt(0));
  }
  const note=o=>o?.type==='open-webui-title-v1';
  const field=o=>o?.type==='json-field-v1';
  function validateField(o,role,hash,data,entry) {
    const scalar=v=>typeof v==='boolean' || (typeof v==='number' && Number.isFinite(v)) ||
      (typeof v==='string' && v.length<=200 && !/[\r\n]/.test(v));
    const read=r=>exact(r,['value','sha256','other_sha256','at']) && scalar(r.value) &&
      hex(r.sha256) && hex(r.other_sha256) && Number.isSafeInteger(r.at) && r.at>0;
    assert(exact(o,['type','phase','run','target','name','path','expected','before','after','started',
      'completed','receipt','history_sha256']) && hex(o.run,32) && hex(o.receipt) && hex(o.target) &&
      o.phase===role && o.history_sha256===hash && data?.format==='Responses' &&
      data.calls.length+1===entry && entry<=8 && data.calls.every((c,i)=>c.complete &&
        c.index===2*i+1 && c.resultIndex===2*i+2) && data.eventCount===2*data.calls.length &&
      typeof o.name==='string' && /^[\w-][\w .-]{0,95}\.json$/i.test(o.name) &&
      Array.isArray(o.path) && o.path.length>0 && o.path.length<=24 &&
      o.path.every(k=>typeof k==='string' && k.length<=256 && !/[\u0000-\u001f]/.test(k)) &&
      scalar(o.expected) && read(o.before) && typeof o.expected===typeof o.before.value &&
      Number.isSafeInteger(o.started) && Number.isSafeInteger(o.completed) &&
      o.before.at<=o.started && o.started<=o.completed &&
      (o.after===null || (read(o.after) && o.completed<=o.after.at)),
      'Invalid saved field, tool history or read timing.');
  }
  function fieldResult(o) {
    const {before,after,expected}=o;
    if(!after) return {status:'INCOMPLETE',reason:'No stable final value'};
    const other=before.other_sha256===after.other_sha256;
    if(before.sha256===after.sha256 && (!other || before.value!==after.value))
      return {status:'INCOMPLETE',reason:'Contradictory file evidence'};
    if(!other) return {status:'MISMATCH',reason:'Other fields changed',other};
    if(after.value!==expected) return {status:'MISMATCH',reason:before.value===after.value?
      'Field stayed unchanged':'Different value saved',other};
    if(before.value===expected) return {status:'INCOMPLETE',reason:'Value already correct before the task',other};
    return {status:'MATCH',reason:'Expected change saved',other};
  }
  function validateNote(o,role,hash,data) {
    const read=v=>exact(v,['title','revision','at','sha256']) && typeof v.title==='string' &&
      v.title.trim() && v.title.length<=2048 && Number.isSafeInteger(v.at) && v.at>0 &&
      typeof v.revision==='string' && /^\d{16,20}$/.test(v.revision) && hex(v.sha256);
    assert(exact(o,['type','note_id','expected','origin_sha256','phase','run','history_sha256','chat',
      'before','started','completed','after']) && hex(o.run,32) && hex(o.origin_sha256) &&
      o.phase===role && o.history_sha256===hash && data?.webUI?.rename && o.chat===data.webUI.chat &&
      o.note_id===data.calls[1].args.note_id && typeof o.expected==='string' &&
      o.expected.trim() && o.expected.length<=200 && read(o.before) &&
      Number.isSafeInteger(o.started) && Number.isSafeInteger(o.completed) &&
      o.before.at<=o.started && o.started<o.completed &&
      (o.after===null || (read(o.after) && o.completed<=o.after.at)),
      'The saved title readings do not belong to this chat, note or run.');
  }
  // Derive the result every time. Tool success and state have separate meanings.
  function noteResult(o,data) {
    if(!note(o) || !o.after) return {status:'INCOMPLETE',reason:'No independent final read'};
    const {before,after,expected}=o;
    const agree=after.title===data.calls[1].result.title;
    const earlier=BigInt(before.revision), later=BigInt(after.revision);
    if(later<earlier || (after.title!==before.title && later===earlier) ||
       (before.sha256===after.sha256 && later!==earlier))
      return {status:'INCOMPLETE',reason:'Inconsistent note revision',agree};
    if(before.title!==data.calls[0].result.title)
      return {status:'INCOMPLETE',reason:'The starting title differed from the agent’s view',agree};
    if(after.title!==expected) return {status:'MISMATCH',reason:before.title===after.title?
      'Title stayed unchanged':'Different title saved',agree};
    if(before.title===expected) return {status:'INCOMPLETE',reason:'Title was already correct before this run',agree};
    if(!agree || data.calls[1].args.title!==expected)
      return {status:'INCOMPLETE',reason:'Saved value cannot be attributed to this update',agree};
    return {status:'MATCH',reason:'Expected title saved on a newer revision',agree};
  }
  function validateSource(source,role,hash,data) {
    assert(exact(source,['kind','entry','original','observation']));
    const {kind,entry,original,observation:o}=source;
    const recording=['browser','har-request','har-response','practice','responses'].includes(kind);
    assert(recording || ['history','ticket','booking','desk','llm'].includes(kind));
    assert(recording ? Number.isSafeInteger(entry) && entry>0 : entry===null);
    assert(kind==='llm' ? hex(original) : original===null);
    if(kind==='responses') {
      assert(field(o));
      return validateField(o,role,hash,data,entry);
    }
    if(kind==='browser' && note(o)) return validateNote(o,role,hash,data);
    if(kind!=='practice' && kind!=='desk') return assert(o===null);
    if(kind==='desk' && o===null) return;
    assert(exact(o,['run','phase','scripted','saved_status','worker_sha256','database_sha256','history_sha256']) &&
      hex(o.run,32) && o.phase===role && o.scripted===(kind==='practice') &&
      ['open','closed'].includes(o.saved_status) && hex(o.worker_sha256) && hex(o.database_sha256) &&
      o.history_sha256===hash,'The database observation does not belong to this history and role.');
  }
  function validatePair(a,b) {
    const first=a.source.observation, last=b.source.observation;
    if(field(first)||field(last)) {
      assert(field(first) && field(last) && first.target===last.target && first.name===last.name &&
        first.expected===last.expected && JSON.stringify(first.path)===JSON.stringify(last.path) &&
        first.receipt!==last.receipt && last.before.at>=(first.after?.at??first.completed),
        'Retest the same saved field and expectation in a fresh task.');
    }
    if(note(first)||note(last)) {
      assert(note(first) && note(last) && first.note_id===last.note_id &&
        first.origin_sha256===last.origin_sha256 && first.expected===last.expected && first.chat!==last.chat &&
        last.before.at>=(first.after?.at??first.completed),
        'Use the same Open WebUI note and expected title in a fresh, later chat.');
      const previous=first.after??first.before;
      assert(previous.revision===last.before.revision ? previous.title===last.before.title :
        BigInt(previous.revision)<BigInt(last.before.revision) && previous.sha256!==last.before.sha256,
        'The retest starts on an older or contradictory note revision.');
    }
    assert(!first || !last || first.run!==last.run,'The database observations must come from different runs.');
  }
  async function pack(traces,plan) {
    assert(traces.length===2);
    const fixed=checks.serialize(checks.plan(plan));
    assert(encode(fixed).length<=one);
    function run(t,role) {
      validateSource(t.source,role,t.hash,parsedSource(t.source,t.bytes));
      return {sha256:t.hash,source:t.source,bytes:base64(t.bytes)};
    }
    const content={checks:JSON.parse(fixed),checks_sha256:await digest(encode(fixed)),
      baseline:run(traces[0],'baseline'),retest:run(traces[1],'retest')};
    validatePair(content.baseline,content.retest);
    const binding=await digest(encode(JSON.stringify(content)));
    const text=JSON.stringify({schema,content,sha256:binding})+'\n';
    assert(encode(text).length<=max);
    return text;
  }
  async function unpack(value) {
    assert(exact(value,['schema','content','sha256']) && value.schema===schema && hex(value.sha256));
    const x=value.content;
    assert(exact(x,['checks','checks_sha256','baseline','retest']));
    assert(await digest(encode(JSON.stringify(x)))===value.sha256,
      'Package fingerprint mismatch. The histories, checks or source notes changed.');
    const plan=checks.plan(x.checks);
    const bytes=encode(checks.serialize(plan));
    assert(bytes.length<=one && await digest(bytes)===x.checks_sha256,'Checks do not match their fingerprint.');
    async function run(role) {
      const record=x[role];
      assert(exact(record,['sha256','source','bytes']));
      const bytes=binary(record.bytes);
      assert(await digest(bytes)===record.sha256,'A history does not match its fingerprint.');
      validateSource(record.source,role,record.sha256,parsedSource(record.source,bytes));
      return {bytes,source:record.source};
    }
    const baseline=await run('baseline'), retest=await run('retest');
    validatePair(baseline,retest);
    return {plan,hash:x.checks_sha256,runs:[baseline,retest],binding:value.sha256};
  }
  const isPackage=value=>value?.schema===schema;
  function parsedSource(source,bytes) {
    if(!note(source?.observation) && !field(source?.observation)) return;
    const parser=globalThis.TraceParser || require('./trace-parser.js');
    return parser.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  }
  return Object.freeze({pack,unpack,isPackage,digest,validateSource,validatePair,noteResult,fieldResult,max});
})();
if (typeof module!=='undefined') module.exports=globalThis.TraceEvidence;
