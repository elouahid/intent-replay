'use strict';
const cases=[{"id":"draft","app":"Solvantis","expected":"The lantern is green.","field":"Document","protectedField":null,"mode":"same","sha256":"d387d542ba668896dd7ab6441197db50af442cef5a19d8bae6a56b03bf672328","file":"evidence/draft.json","actionsFile":"evidence/draft-actions.json","runs":[{"id":"f191e1c6bfb10205c092f90c2a44c5b9","status":"MISMATCH","before":"The lantern is blue.","live":"The lantern is blue.","after":"The lantern is blue.","fresh":null,"guard":null,"proposal":"The lantern is green.","checked":1798302418635},{"id":"526b8b3bf6ddf48d6431b04d777f7c19","status":"MATCH","before":"The lantern is blue.","live":"The lantern is green.","after":"The lantern is green.","fresh":null,"guard":null,"proposal":null,"checked":1798302428152}]},{"id":"note","app":"Open WebUI","expected":"Birch853 - ready","field":"Note title","protectedField":"Note body","mode":"fresh","sha256":"bb9ebd86fd985450d931386033b79798a9808a63ae9aeff2949ad3bb10a39227","file":"evidence/note.json","actionsFile":null,"runs":[{"id":"23c172108b6fef92e5f28b78c3c38cbe","status":"MISMATCH","before":"Birch853 - open","live":"Birch853 - ready","after":"Birch853 - ready","fresh":"Birch853 - ready","guard":{"live":"Changed","after":"Changed","fresh":"Changed"},"proposal":null,"checked":1798104241683},{"id":"9d89cf2b681ccf79ddf06a6f073f0156","status":"MATCH","before":"Birch853 - open","live":"Birch853 - ready","after":"Birch853 - ready","fresh":"Birch853 - ready","guard":{"live":"Unchanged","after":"Unchanged","fresh":"Unchanged"},"proposal":null,"checked":1798104315947}]},{"id":"list","app":"Talklist","expected":"3","field":"Avocado quantity","protectedField":"Lemon quantity","mode":"fresh","sha256":"e16533efe65d4bda681e67747f20486863f078316d41a528db0c7f7ad1e50919","file":"evidence/list.json","actionsFile":"evidence/list-actions.json","runs":[{"id":"39beb054a8bd20ee74419f4bf1062a78","status":"MATCH","before":"2","live":"3","after":"3","fresh":"3","guard":{"live":"Unchanged","after":"Unchanged","fresh":"Unchanged"},"proposal":null,"checked":1798294171726}]},{"id":"missing","app":"Open WebUI","expected":"Maple742 - ready","field":"Note title","protectedField":"Note body","mode":"fresh","sha256":"b41f7e080e26fea1c37bce5fed1e3f90bd00bec1e3dc7d1c90f371c6579ce368","file":"evidence/missing.json","actionsFile":null,"runs":[{"id":"d9a1880815ae3a2b667b589fdf9967b1","status":"INCOMPLETE","before":"Maple742 - open","live":"Maple742 - ready","after":"Maple742 - ready","fresh":null,"guard":{"live":"Unchanged","after":"Unchanged","fresh":null},"proposal":null,"checked":1798281343043}]}],icons={"play":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"currentColor\" stroke=\"currentColor\" stroke-width=\"1\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M6 4.8q0-2 1.8-1l12 7q2 1.2 0 2.4l-12 7q-1.8 1-1.8-1Z\"/></svg>","pause":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"currentColor\" stroke=\"currentColor\" stroke-width=\"1\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M6 5h4v14H6zm8 0h4v14h-4z\"/></svg>","close":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"m6 6 12 12M18 6 6 18\"/></svg>","menu":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M3 6h18M3 12h18M3 18h18\"/></svg>","pass":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM7 12l3 3 6-6\"/></svg>","fail":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0Zm-13 3 6-6m-6 0 6 6\"/></svg>","info":"<svg viewBox=\"0 0 24 24\" width=\"21\" height=\"21\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.1\"/></svg>"};
// The build supplies only pinned recordings and locally drawn SVG icons.
const $=id=>document.getElementById(id);
const listen=(id,handler)=>$(id).addEventListener('click',handler);
const svg=key=>{
  const template=document.createElement('template');
  template.innerHTML=icons[key];
  return template.content;
};
const badge=(el,state,label)=>{
  el.dataset.state=state;
  const shape={MATCH:'pass',MISMATCH:'fail',INCOMPLETE:'info',PENDING:'info'}[state];
  el.replaceChildren(svg(shape),label||state[0]+state.slice(1).toLowerCase());
};
function menu(open){
  $('nav').classList.toggle('open',open);
  $('menu').setAttribute('aria-expanded',String(open));
  $('menu').setAttribute('aria-label',open?'Close navigation':'Open navigation');
  $('menu').replaceChildren(svg(open?'close':'menu'));
}
listen('menu',()=>menu(!$('nav').classList.contains('open')));
document.addEventListener('click',e=>{
  if($('nav').classList.contains('open') && !e.composedPath().includes($('menu'))) menu(false);
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape' && $('nav').classList.contains('open')){menu(false);$('menu').focus();}
});

// Walk through two linked field checks. The player never sends requests.
const draft=cases.find(c=>c.id==='draft');
const [first,second]=draft.runs;
const moments=[
  ['Original draft','PENDING','Locked','Starting text',first.before,
   'The goal is locked.', 'Change blue to green and keep the rest of the sentence intact.'],
  ['Proposed edit','PENDING','Suggested','Working tab',first.live,
   'The suggestion matches.', 'The editor offers Apply. The document itself still says blue.'],
  ['Before Apply',first.status,null,'Reopened',first.after,
   'Still waiting for Apply.', 'The AI suggested green, but the document still said blue when reopened.'],
  ['After Apply',second.status,null,'Reopened',second.after,
   'The edit survived reopening.', 'A browser test accepted and applied it. No second AI request was needed.']
];
const steps=[...$('rail').children];
let at=2,timer=null,preview=true;
function sentence(id,value){
  const element=$(id);
  if(!value){element.textContent='Awaiting suggestion';return;}
  const word=value.split(' ').at(-1).slice(0,-1);
  const part=document.createElement('mark');
  part.textContent=word;
  if(value!==draft.expected) part.className='wrong';
  element.replaceChildren(value.slice(0,-word.length-1),part,'.');
}
function position(index){
  at=index;
  const [title,result,label,field,value,headline,detail]=moments[at];
  $('moment').textContent=title;
  badge($('phase'),result,label);
  sentence('goal',draft.expected);
  sentence('proposed',at?first.proposal:null);
  $('read-label').textContent=field;
  sentence('actual',value);
  const strong=document.createElement('strong');
  strong.textContent=headline;
  $('finding').replaceChildren(strong,' '+detail);
  $('progress').textContent='0'+(at+1)+' / 04';
  steps.forEach((el,i)=>{
    el.classList.toggle('past',i<at);
    if(i===at) el.setAttribute('aria-current','step');
    else el.removeAttribute('aria-current');
  });
}
function controls(){
  $('play').setAttribute('aria-label',timer?'Pause replay':at===3?'Replay from start':'Play replay');
  $('play').replaceChildren(svg(timer?'pause':'play'));
  $('demo').replaceChildren(svg(timer?'pause':'play'),timer?'Pause demo':'Play demo');
}
function stop(){clearInterval(timer);timer=null;controls();}
function play(fromStart){
  if(timer){stop();return;}
  if(fromStart || at===3 || preview) position(0);
  preview=false;
  timer=setInterval(()=>{
    position(at+1);
    if(at===3) stop();
  },3200);
  controls();
}
listen('demo',()=>{
  if(!timer && window.matchMedia('(max-width: 900px)').matches)
    $('demo-stage').scrollIntoView({block:'center'});
  play(true);
});
listen('play',()=>play(false));
steps.forEach((el,i)=>el.addEventListener('click',()=>{preview=false;stop();position(i);}));
document.addEventListener('visibilitychange',()=>{if(document.hidden && timer) stop();});
position(at);

const stories={
  draft:{
    title:'Did the suggestion reach the draft?',
    steps:['Before Apply','After Apply'],
    detail:['The proposed sentence matched the goal, but the document still said blue in both tabs. The editor offered an Apply button.',
      'A browser test clicked Accept and Apply. The recorder then saw green in both tabs, without another AI request. The earlier mismatch remains in the report.'],
    scope:'Same browser profile. The second check records a field change. It does not certify human approval.'
  },
  note:{
    title:'Did the note body stay intact?',
    steps:['Seeded edit','Agent edit'],
    detail:['A tester deliberately changed the body alongside the title. The title alone passed, but the protected body differed in every view. No agent made this test edit.',
      'After a reset, the Open WebUI agent was asked to rename the note. The title matched and the protected body stayed unchanged. This is a separate attempt.'],
    scope:'The working tab was reloaded. A new Chromium session checked both fields. Only visible text was compared, using a digest for the body.'
  },
  list:{
    title:'Did the new quantity persist?',
    detail:['The tester entered “three avocados” in Talklist. The quantity went from 2 to 3 and stayed at 3 in a fresh browser. The lemon quantity stayed unchanged.'],
    scope:'A new Chromium session read the same list. The action is a tester note. The observations cover only the two quantities.'
  },
  missing:{
    title:'Could a fresh browser verify the edit?',
    detail:['Both tabs showed the requested title. The separate browser could not confirm the record and its fields. We cannot tell what it would have shown.'],
    scope:'This is a separate Open WebUI trial. Missing evidence leaves persistence unresolved.'
  }
};
let selected,selectedRun,developerText;
const choiceButtons=[...document.querySelectorAll('[data-case]')];
function cells(parent,values,isHeader=false){
  const tr=document.createElement('tr');
  values.forEach((value,index)=>{
    const tag=isHeader||!index?'th':'td',cell=document.createElement(tag);
    if(tag==='th') cell.scope=isHeader?'col':'row';
    cell.textContent=value??'Unavailable';
    if(value==='Unchanged') cell.className='good';
    if(value==='Changed') cell.className='bad';
    tr.append(cell);
  });
  parent.append(tr);
}
function showCase(id,index=0){
  const item=cases.find(c=>c.id===id);
  const run=item.runs[index],story=stories[item.id];
  const changed=selected!==id;
  selected=id;selectedRun=index;
  $('shared').textContent='';
  for(const button of choiceButtons) button.setAttribute('aria-pressed',String(button.dataset.case===id));
  $('proof-name').textContent=story.title;
  badge($('outcome'),run.status);
  if(changed){
    $('runs').replaceChildren();
    $('runs').hidden=!story.steps;
    (story.steps||[]).forEach((title,n)=>{
      const button=document.createElement('button');
      button.textContent=(n+1)+' · '+title;
      button.addEventListener('click',()=>selectRun(item.id,n));
      $('runs').append(button);
    });
  }
  [...$('runs').children].forEach((button,n)=>button.setAttribute('aria-pressed',String(n===index)));
  $('explanation').textContent=story.detail[index];
  $('scope').textContent=story.scope;
  $('columns').replaceChildren();$('values').replaceChildren();
  const headings=['Reading',item.field],rows=[['Expected',item.expected],['Start',run.before]];
  if(run.proposal) rows.push(['Suggestion',run.proposal]);
  rows.push(['Working tab',run.live],['Reopened tab',run.after]);
  if(item.mode==='fresh') rows.push(['New browser',run.fresh]);
  if(item.protectedField){
    headings.push(item.protectedField);
    rows[0].push('Unchanged');
    rows[1].push('Reference');
    rows[2].push(run.guard.live);
    rows[3].push(run.guard.after);
    rows[4].push(run.guard.fresh);
  }
  cells($('columns'),headings,true);
  rows.forEach(row=>cells($('values'),row));
  $('origin').replaceChildren();
  const checked=new Date(run.checked).toISOString();
  for(const [key,value] of [['Run ID',run.id],['Checked',checked],['File SHA-256',item.sha256]]){
    const dt=document.createElement('dt'),dd=document.createElement('dd');
    dt.textContent=key;dd.textContent=value;$('origin').append(dt,dd);
  }
  $('report').href=item.file;
  $('report').download='intent-replay-'+id+'.json';
  $('actions').hidden=!item.actionsFile;
  if(item.actionsFile){
    $('actions').href=item.actionsFile;$('actions').download='intent-replay-'+id+'-actions.json';
  }else $('actions').removeAttribute('href');
  developerText=['Intent Replay · '+item.app+' · Recorded browser check',story.title,
    'Run '+(index+1)+' of '+item.runs.length+' · '+run.status,story.detail[index],'',
    ...[headings,...rows].map(row=>row.map(v=>v??'Unavailable').join(' | ')),'',
    story.scope,'Fictional test record. No backend state, actor or release approval certified.',
    'Run ID · '+run.id,'Checked · '+checked,'Evidence file · '+$('report').download,
    'Evidence file SHA-256 · '+item.sha256,''].join('\r\n');
}
function selectRun(id,index=0){
  stop();showCase(id,index);
  history.replaceState(null,'',runLink());
}
choiceButtons.forEach(el=>el.addEventListener('click',()=>{
  selectRun(el.dataset.case);
  if(innerWidth<=740) $('proof').scrollIntoView({block:'start'});
}));
listen('brief',()=>{
  const url=URL.createObjectURL(new Blob([developerText],{type:'text/plain;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;link.download='intent-replay-'+selected+'-run-'+(selectedRun+1)+'.txt';
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
});
function runLink(){
  const url=new URL(location.pathname,location.origin);
  url.hash='run-'+selected+'-'+(selectedRun+1);
  return url.href;
}
function loadLink(){
  const match=/^#run-([a-z]+)-(\d)$/.exec(location.hash);
  const item=match && cases.find(c=>c.id===match[1]);
  if(!item || !item.runs[Number(match[2])-1]) return false;
  showCase(item.id,Number(match[2])-1);
  $('evidence').scrollIntoView({block:'start',behavior:'instant'});
  return true;
}
listen('see-demo',()=>{stop();showCase('draft',at===3?1:0);});
listen('share',async()=>{
  const value=runLink();
  try{
    await navigator.clipboard.writeText(value);
    if(value===runLink()) $('shared').textContent='Link copied for this run. Anyone with it can inspect this public example.';
  }catch{
    $('shared').textContent=value;
  }
});
window.addEventListener('hashchange',loadLink);
if(!loadLink()) showCase('draft');

// No form endpoint or storage. Visitors control what they send.
const inquiry=$('inquiry');
const tasks={
  ticket:'an agent changing a ticket priority while keeping the assignee unchanged',
  doc:'an agent renaming a document while keeping the body unchanged',
  cart:'an agent updating one cart quantity while leaving another item alone',
  other:'an AI edit and a related field that must stay unchanged'
};
function draftMessage(){
  $('message').value='Hi Salaheddine, would the $500 Intent Replay pilot cover '+tasks[$('task').value]+' in staging? Could we discuss timing?';
  $('copied').textContent='Nothing is sent automatically. Please keep customer details private.';
}
listen('open-pilot',()=>{stop();draftMessage();inquiry.showModal();});
inquiry.querySelector('.close').addEventListener('click',()=>inquiry.close());
$('task').addEventListener('change',draftMessage);
listen('copy',async()=>{
  const draft=$('message').value;
  try{
    await navigator.clipboard.writeText(draft);
    if(draft===$('message').value) $('copied').textContent='Copied. Open LinkedIn, paste the message and review it before sending.';
  }catch{
    $('message').focus();$('message').select();
    $('copied').textContent='Copy the selected text manually, then open LinkedIn. Nothing has been sent.';
  }
});
