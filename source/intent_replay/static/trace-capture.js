/* Live dispatch is confined to an explicit button on the opt-in loopback server. */
'use strict';
globalThis.TraceCapture = (()=>{
  const $ = id=>document.getElementById(id);
  const api = '/api/captures';
  function el(kind,text,cls) {
    const node=document.createElement(kind);
    node.textContent=text;
    if(cls) node.className=cls;
    return node;
  }
  function link(url,text) {
    const a=el('a',text);
    a.href=url;
    return a;
  }
  function url(run) {
    return 'traces.html?capture='+run.id+'.'+run.seal;
  }
  const time=stamp=>new Date(stamp).toLocaleString();
  const phase=run=>run.phase==='baseline'?'Baseline':'Retest';
  const offline='Start the local capture server to open this page. No request was sent to Meta.';
  async function request(path='',options={}) {
    const response=await fetch(api+path,{cache:'no-store',credentials:'omit',redirect:'error',...options});
    const data=await response.json();
    if(!response.ok) throw new Error(response.status===404?offline:
      typeof data.detail==='string'?data.detail:'Could not verify this capture. Check saved captures.');
    return data;
  }
  function progress(text,failed=false) {
    $('progress').hidden=false;
    $('progress').className=failed?'error':'';
    $('progress').textContent=text;
  }
  function arm(info,baseline) {
    const button=$('start-live');
    $('budget').textContent=info.remaining+' live run'+(info.remaining===1?'':'s')+' left this session';
    $('usage').textContent='Uses Meta credits · Up to '+info.max_requests+' requests per run, '+info.max_output_tokens+' output tokens each. No automatic retries.';
    button.disabled=true;
    if(!info.ready) return progress('Read-only. Start the capture server with a private Meta key to enable live runs.');
    if(!info.remaining) return progress('Live session limit reached. You can still review and download saved evidence.');
    if(info.busy) return progress('Capture in progress. Refresh saved captures when it finishes.');
    button.disabled=false;
    button.onclick=async ()=>{
      if(button.disabled) return;
      button.disabled=true;
      button.setAttribute('aria-busy','true');
      if($('refresh')) $('refresh').disabled=true;
      const label=button.textContent;
      button.textContent='Capturing…';
      progress('Waiting for Meta and the local tools. The result will open automatically.');
      try {
        const body=baseline?{baseline:baseline.id,seal:baseline.seal}:{};
        const saved=await request('',{method:'POST',headers:{'Content-Type':'application/json','X-Capture-Nonce':info.nonce},body:JSON.stringify(body)});
        location.assign(url(saved));
      } catch(error) {
        button.removeAttribute('aria-busy');
        button.textContent=label;
        if($('refresh')) $('refresh').disabled=false;
        progress(error instanceof TypeError?'Connection lost. Check saved captures before starting another run.':error.message,true);
      }
    };
  }
  function shelf(info) {
    $('provider').textContent=info.model;
    $('prompt').textContent=info.prompt;
    $('recent').replaceChildren();
    if(!info.records.length) $('recent').append(el('p','Your first capture will appear here. You can return to it without running the agent again.'));
    for(const item of info.records) {
      const row=el('div','','saved-row');
      if(item.state==='unavailable') {
        row.append(el('p',item.id.slice(0,10)+' · In progress or evidence unavailable. Refresh to check again.'));
      } else {
        const meta=el('div','');
        meta.append(el('strong',phase(item)+' · '+time(item.started)),
          el('p',item.id.slice(0,10)+(item.baseline?' · compared with '+item.baseline.slice(0,10):''),'note'));
        row.append(meta,el('span',item.state==='finished'?'Captured':'Incomplete','pill'),
          link(url(item),item.state==='incomplete'?'View receipt →':item.baseline?'Review comparison →':'Review baseline →'));
      }
      $('recent').append(row);
    }
  }
  async function home() {
    $('start-live').disabled=true;
    $('progress').hidden=true;
    try {
      const info=await request();
      shelf(info);
      arm(info);
    } catch {
      $('recent').textContent='Local capture service unavailable.';
      $('provider').textContent='Offline';
      progress(offline,true);
    }
  }
  function facts(run) {
    const node=el('div','');
    const total=run.requests.length && run.requests.every(r=>Number.isInteger(r.input_tokens)&&Number.isInteger(r.output_tokens))
      ?run.requests.reduce((n,r)=>n+r.input_tokens+r.output_tokens,0).toLocaleString()+' tokens':'Usage unavailable';
    node.append(el('strong',phase(run)+' · Independent SQLite read: '+(run.persisted||'unavailable')),
      el('p',run.final?'Agent: “'+run.final+'”':'No final agent statement.'),
      el('p',run.id.slice(0,10)+' · '+(run.requests.length?run.requests.length+' request'+(run.requests.length===1?'':'s')+' · ':'')+total,'note'));
    if(run.state!=='finished') node.append(el('strong','Incomplete · '+run.error));
    return node;
  }
  async function review(identity,open) {
    if(!/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(identity)) throw new Error('Invalid capture link.');
    const path='/'+identity.replace('.','/');
    const pair=await request(path+'?metadata=true');
    const last=pair.runs.at(-1);
    const finished=last.state==='finished';
    const complete=pair.runs.length===2;
    if(finished) {
      for (const run of pair.runs) {
        if (!/^[a-f0-9]{32}$/.test(run.id) || !/^[a-f0-9]{64}$/.test(run.seal)) throw new Error('Invalid reference.');
        const response=await fetch(api+'/'+run.id+'/'+run.seal+'/history.json',
          {cache:'no-store',credentials:'omit',redirect:'error'});
        if(!response.ok) throw new Error('Could not verify the saved history.');
        run.history=await response.text();
      }
      await open(pair);
    }
    $('title').textContent=!finished?'Incomplete capture':complete?'Compare recorded results':'Baseline results';
    $('phase').textContent='Saved Meta capture · '+time(last.started);
    $('recorded').hidden=false;
    $('origin-model').textContent=last.model+' · Ticket T-381';
    $('facts').replaceChildren(...pair.runs.map(facts));
    const receipt=link(URL.createObjectURL(new Blob([JSON.stringify(pair,null,2)],{type:'application/json'})),'Download receipt');
    receipt.download='capture-'+last.id.slice(0,10)+'.json';
    $('capture-actions').append(receipt);
    if(finished) {
      $('capture-actions').append(link(api+path+'/files','Download review ZIP'));
      for(const run of pair.runs) $('capture-actions').append(link(api+'/'+run.id+'/'+run.seal+'/history.json',phase(run)+' JSON'));
    }
    if(complete) $('capture-actions').append(link(url(pair.runs[0]),'Original baseline'));
    if(finished&&!complete) {
      const info=await request();
      const prior=info.records.find(item=>item.baseline===last.id && item.state==='finished');
      if(prior) $('capture-actions').prepend(link(url(prior),'Open saved comparison →'));
      else {
        $('retest-action').hidden=false;
        arm(info,last);
      }
    }
  }
  if($('desk')) {
    $('refresh').onclick=home;
    home();
  }
  // A history navigation must not restore a previously spent dispatch token.
  addEventListener('pageshow',event=>{
    if(event.persisted && ($('desk') || location.search.includes('capture='))) location.reload();
  });
  return {review};
})();
