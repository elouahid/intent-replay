/* Browser observations stand alone. They contain no inferred tool calls or approval. */
'use strict';
globalThis.VisualState=(()=>{
  const schema='intent-replay.visual.v1';
  const isolated='intent-replay.visual.v2';
  const signed='intent-replay.visual.v3';
  const watched='intent-replay.visual.v4';
  const automatic='intent-replay.visual.v5';
  const multilingual='intent-replay.visual.v6';
  const semantic='intent-replay.visual.v7';
  const guided='semantic-example-v7';
  const examples=['semantic-example-v1','semantic-example-v2','semantic-example-v3','semantic-example-v4','semantic-example-v5','semantic-example-v6',guided];
  const isExample=mode=>examples.includes(mode);
  const followUpModes=['semantic-v3','semantic-v4','semantic-v5','semantic-v6','semantic-v7','semantic-v8','semantic-v9','semantic-v10','semantic-v11','semantic-v12',...examples];
  const isSemantic=mode=>mode==='semantic-v1'||mode==='semantic-v2'||followUpModes.includes(mode);
  const supports=s=>[schema,isolated,signed,watched,automatic,multilingual,semantic].includes(s);
  const hash=value=>(globalThis.TraceEvidence || require('./trace-evidence.js'))
    .digest(new TextEncoder().encode(JSON.stringify(value)));
  const keys=(o,names)=>o && typeof o==='object' && !Array.isArray(o) &&
    Object.keys(o).length===names.length && names.every(k=>Object.hasOwn(o,k));
  const hex=(s,n=64)=>typeof s==='string' && s.length===n && /^[a-f0-9]+$/.test(s);
  const short=(s,n)=>typeof s==='string' && s.length<=n && s.trim()===s && !/[\x00-\x1f]/.test(s);
  const time=t=>Number.isSafeInteger(t) && t>0 && t<8640000000000000;
  const types={text:'Visible text',field:'Field value',checked:'Checkbox',list:'Visible checkboxes in list',page:'Visible checkboxes on page'};
  const modes={equals:'Changes to',contains:'Comes to include',minimum:'Reaches at least',same:'Stays unchanged'};
  const count=k=>k==='list'||k==='page';
  const valid=(k,v)=>count(k)?Number.isSafeInteger(v) && v>=0 && v<=10000:
    k==='checked'?typeof v==='boolean':short(v,500);
  function assert(ok) {
    if(!ok) throw new Error('Invalid visual evidence. Reopen the original package.');
  }
  function rule(p) {
    assert(keys(p,['name','kind','anchor','target','mode','expected']) && short(p.name,100) && p.name &&
      typeof p.kind==='string' && typeof p.mode==='string' &&
      Object.hasOwn(types,p.kind) && Object.hasOwn(modes,p.mode) && hex(p.target));
    assert(count(p.kind)?short(p.anchor,160) && p.anchor:p.anchor===null);
    if(p.mode==='same') return assert(p.expected===null);
    assert(valid(p.kind,p.expected) && p.expected!=='');
    assert(p.mode==='equals'||(p.mode==='minimum' && count(p.kind) && p.expected>0)||
      (p.mode==='contains' && ['text','field'].includes(p.kind)));
  }
  const meets=(p,r,v)=>p.mode==='same'?v===r.before:p.mode==='minimum'?v>=p.expected:
    p.mode==='contains'?v.includes(p.expected):v===p.expected;
  const validSignal=s=>short(s,120) && s.length>=4 && !/\s{2}/.test(s);
  function screenVerdict(p,r) {
    const s=r.screen;
    if(!s || s.issue) return ['INCOMPLETE',({
      missing:'No new supported completion message was observed.',
      fleeting:'The message was too brief to confirm on a second sample.',
      ambiguous:'More than one matching message appeared. The source was ambiguous.',
      interrupted:'The page changed or monitoring stopped before the controlled refresh.'
    })[s?.issue] || 'No completion observation available.'];
    if([s.value,s.pre,r.live].includes(null))
      return ['INCOMPLETE','A reading at the message, before refresh or after refresh was unavailable.'];
    if(p.mode==='same'||meets(p,r,r.before)) return ['INCOMPLETE','No new change could be checked.'];
    if(meets(p,r,s.value)) return meets(p,r,s.pre) && meets(p,r,r.live)
      ? ['VISIBLE','The expected value was visible when the message was detected.']
      : ['CHANGED AGAIN','The value met the expectation at the message, then missed it on a later read.'];
    if(meets(p,r,s.pre)) return ['DELAYED','The screen caught up before refresh.'];
    if(!meets(p,r,r.live)) return ['UNMET','The screen missed the expectation at the message and after refresh.'];
    if(s.value===r.before && s.pre===r.before && s.steady)
      return ['STALE AT REFRESH','The original value was sampled at the message and up to refresh. The expected value appeared after reload.'];
    return ['INCONCLUSIVE','The expected value appeared after refresh, but earlier samples varied or were missing.'];
  }
  function verdict(p,r) {
    if(r.after===null) return ['INCOMPLETE','Could not confirm one stable value in a fresh tab.'];
    if(r.live===null) return ['INCOMPLETE','The working tab could not confirm the selected value.'];
    if(!meets(p,r,r.after)) return ['MISMATCH',meets(p,r,r.live)?
      'The working tab met the check. The reopened page did not.':
      r.before===r.after?'The reopened value stayed the same.':'The reopened value missed the expectation.'];
    if(p.mode!=='same' && meets(p,r,r.before)) return ['INCOMPLETE','Already true at the start. No new change verified.'];
    if(r.live!==r.after) return ['INCOMPLETE','The working and reopened tabs did not confirm the same result.'];
    return ['MATCH',p.mode==='same'?'The value stayed the same after reopening.':'The expected change was visible after reopening.'];
  }
  function cleanVerdict(p,r) {
    const local=verdict(p,r);
    if(!r.reader || r.reader.before.value!==r.before || r.reader.after.value===null)
      return ['INCOMPLETE','The new browser could not confirm the same record and a stable value.'];
    if(r.reader.before.gate==='unconfirmed' || r.reader.after.gate==='unconfirmed')
      return ['INCOMPLETE','The value was read, but a sign-in barrier could not be confirmed in both new browsers.'];
    if(local[0]!=='MATCH') return local;
    if(r.reader.after.value!==r.after)
      return ['MISMATCH','The new browser showed a different value after the original session closed.'];
    return ['MATCH',p.mode==='same'?'The original value remained visible in a new browser.':
      'The exact updated value was visible after the original session closed.'];
  }
  function validate(data,clean,login,watch,auto,multi,meaning) {
    const names=clean?['plan','runs','isolation']:['plan','runs'];
    if(watch) names.push('signal');
    assert(keys(data,names) &&
      Array.isArray(data.runs) && data.runs.length>=1 && data.runs.length<=2);
    rule(data.plan);
    if(watch) assert((auto?keys(data.signal,['mode']) && (meaning?isSemantic(data.signal.mode):
      data.signal.mode===(multi?'local-nli-v1':'auto-en-v1')):
      validSignal(data.signal)) && data.plan.mode!=='same');
    if(clean) {
      const s=data.isolation;
      assert(keys(s,['mode','marker','location']) && s.mode===(login?'sign-in':'new-chromium') &&
        short(s.marker,160) && s.marker.length>=4 &&
        (count(data.plan.kind)?s.location==='anchor' && s.marker===data.plan.anchor:
          s.location==='label' || (s.location==='value' && ['text','field'].includes(data.plan.kind))));
    }
    const ids=new Set();
    let last=0;
    for(const r of data.runs) {
      const fields=['id','started','checked','finished','before','live','after'];
      if(clean) fields.push('reader');
      if(watch) fields.push('screen');
      assert(keys(r,fields) && hex(r.id,32) && !ids.has(r.id) &&
        [r.started,r.checked,r.finished].every(time) && last<=r.started && r.started<=r.checked && r.checked<=r.finished &&
        r.before===data.runs[0].before && valid(data.plan.kind,r.before) &&
        [r.live,r.after].every(v=>v===null||valid(data.plan.kind,v)));
      ids.add(r.id);
      if(watch) {
        const s=r.screen;
        const names=['at','value','pre','steady','issue'];
        if(auto) names.push('claim');
        assert(keys(s,names) &&
          [null,'missing','ambiguous','interrupted','fleeting'].includes(s.issue) && typeof s.steady==='boolean' &&
          [s.value,s.pre].every(v=>v===null || (valid(data.plan.kind,v) &&
            (data.isolation?.location!=='value' || v.includes(data.isolation.marker)))));
        if(s.at===null) assert(s.issue!==null && s.issue!=='fleeting' && s.value===null);
        else assert(time(s.at) && r.started<=s.at && s.at<=r.checked &&
          s.issue!=='missing' && (s.issue!==null || r.checked-s.at>=(auto?600:200)));
        if(auto) {
          const c=s.claim;
          const checklist=meaning && data.signal.mode===guided && c?.basis==='checklist';
          const fields=multi?['source','kind','digest','basis']:['source','kind','digest'];
          if(checklist) fields.push('items');
          assert(s.at===null?c===null:keys(c,fields) &&
            (!checklist || (Number.isInteger(c.items) && c.items>=1 && c.items<=8)) &&
            (!multi || (c.kind==='completion' && (meaning?(checklist || c.basis==='semantic' || (followUpModes.includes(data.signal.mode) && c.basis==='follow-up')) && c.source!=='status':
              ['inference','wording'].includes(c.basis)))) &&
            (!isExample(data.signal.mode)||c.source==='chat') &&
            ['assistant','chat','status'].includes(c.source) &&
            ['edit','addition','removal','completion'].includes(c.kind) && hex(c.digest));
        }
        if(s.steady) assert(s.issue===null && s.value===r.before && s.pre===r.before);
      }
      if(clean) {
        assert(keys(r.reader,['before','closed','after']));
        const {before,closed,after}=r.reader;
        for(const read of [before,after]) {
          if(login) assert(['form','redirect','unconfirmed'].includes(read?.gate));
          assert(keys(read,login?['id','at','value','gate']:['id','at','value']) && time(read.at) && hex(read.id,32) && !ids.has(read.id) &&
            (read.value===null || valid(data.plan.kind,read.value)));
          ids.add(read.id);
        }
        assert(before.value===r.before && last<=before.at && before.at<=r.started && time(closed) &&
          r.checked<=closed && closed<=after.at && after.at<=r.finished);
        if(data.isolation.location==='value')
          assert([r.before,r.live,r.after,after.value].every(v=>v===null || v.includes(data.isolation.marker)));
      }
      last=r.finished;
    }
  }
  async function pack(data) {
    const clean=Object.hasOwn(data,'isolation');
    const login=data.isolation?.mode==='sign-in';
    const watch=Object.hasOwn(data,'signal');
    const meaning=isSemantic(data.signal?.mode);
    const multi=meaning||data.signal?.mode==='local-nli-v1',auto=multi||data.signal?.mode==='auto-en-v1';
    validate(data,clean,login,watch,auto,multi,meaning);
    return {schema:meaning?semantic:multi?multilingual:auto?automatic:watch?watched:login?signed:clean?isolated:schema,data,sha256:await hash(data)};
  }
  async function unpack(o) {
    assert(keys(o,['schema','data','sha256']) && supports(o.schema) && hex(o.sha256));
    const meaning=o.schema===semantic,multi=meaning||o.schema===multilingual,auto=multi||o.schema===automatic,watch=o.schema===watched||auto;
    validate(o.data,watch?Object.hasOwn(o.data||{},'isolation'):o.schema!==schema,
      watch?o.data?.isolation?.mode==='sign-in':o.schema===signed,watch,auto,multi,meaning);
    assert(await hash(o.data)===o.sha256);
    return o.data;
  }
  return Object.freeze({schema,isolated,signed,watched,automatic,multilingual,semantic,guided,isSemantic,isExample,supports,types,modes,count,valid,validSignal,rule,verdict,cleanVerdict,screenVerdict,pack,unpack});
})();
if(typeof module!=='undefined') module.exports=globalThis.VisualState;
