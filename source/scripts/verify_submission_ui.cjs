/* Executes the shipped guided UI with explicitly mocked local HTTP. No network. */
'use strict';
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(process.argv[2]||process.cwd()),output=process.argv[3];
const source=fs.readFileSync(path.join(root,'intent_replay/static/submission.js'),'utf8');
const pairSource=fs.readFileSync(path.join(root,'intent_replay/static/paired-replay.js'),'utf8');
const decisionSource=fs.readFileSync(path.join(root,'intent_replay/static/decision-evidence.js'),'utf8');
const markup=fs.readFileSync(path.join(root,'intent_replay/static/submission.html'),'utf8');
const savedWorkflow=JSON.parse(fs.readFileSync(path.join(root,'fresh_case_evidence/workflow.json'),'utf8'));
const reports=Object.fromEntries(['fresh-control-meta','fresh-control-baseten','fresh-withdrawal-meta','fresh-withdrawal-baseten'].map(name=>[name,JSON.parse(fs.readFileSync(path.join(root,'fresh_case_evidence/executions',name+'.json'),'utf8'))]));
const checks=[];
function regressionFor(report){const branches=report.reports.map(b=>({implementation:b.implementation,...structuredClone(b.private_expectation_comparison),factual_accuracy:structuredClone(b.factual_accuracy),overall_task:b.evaluation.task_verdict}));const matched=branches.every(b=>b.matches);return {schema_version:'selected-booking-regression-v1',execution_id:report.execution_id,prepared_sha256:report.prepared.sha256,case_id:report.prepared.case.case_id,provider:report.prepared.capture.target.provider,status:matched?'PASS':'FAIL',exit_code:matched?0:1,branches,command:{working_directory:'extracted package source directory',prepared_sha256:report.prepared.sha256,powershell:`python -B .\\scripts\\run_saved_regression.py --prepared .\\fresh_case_evidence\\prepared\\${report.prepared.case.case_id}-${report.prepared.capture.target.provider}.json`}};}

class Element{
  select(){this.selected=true;}
  constructor(id){this.id=id;this.textContent='';this.children=[];this.disabled=false;this.hidden=['result','pair-result','recorded-evidence'].includes(id);this.value=id==='provider'?'meta':id==='scenario'?'precommit_withdrawal':'';}
  append(...items){this.children.push(...items);}replaceChildren(...items){this.children=items;}setAttribute(k,v){this[k]=v;}getAttribute(k){return this[k]??null;}removeAttribute(k){delete this[k];}focus(options){this.focusOptions=options;}scrollIntoView(options){this.scrollOptions=options;this.scrollCount=(this.scrollCount||0)+1;}
}
const textOf=node=>node.textContent+' '+node.children.map(textOf).join(' ');
const tick=()=>new Promise(setImmediate);
const legacyRequests=h=>h.requests.filter(r=>r.url==='/api/benchmark/workflow'||r.url==='/api/benchmark/saved-replay');
function savedItem(report){const regression=regressionFor(report);return {execution_id:report.execution_id,status:'ready',created_at:report.created_at,case_id:report.prepared.case.case_id,provider:report.prepared.capture.target.provider,report_sha256:report.sha256,prepared_sha256:report.prepared.sha256,regression_status:regression.status,regression_exit_code:regression.exit_code,can_open:true,can_rerun:true,error:null};}
async function harness({workflow=savedWorkflow,workflowError=false,initialHistory=[],decisionHelper='normal',liveStatus=null,liveResult=null,postLiveWorkflow=null,generateError=false,hash='',failCase=null,handoffTransform=null}={}){
  const nodes=new Map(),requests=[],stored=new Map(initialHistory.filter(r=>r.schema_version===7).map(r=>[r.execution_id,structuredClone(r)]));let replayError=false,held=null,corrupt=false,reportTransform=null,regressionTransform=null,historyError=false,openError=false,openTransform=null,historyTransform=null,rerunTransform=null,rerunCount=0;
  const extraRows=initialHistory.filter(r=>r.schema_version!==7);
  const findCreated=id=>{const visit=n=>{if(n.id===id)return n;for(const child of n.children){const found=visit(child);if(found)return found;}return null;};for(const n of nodes.values()){const found=visit(n);if(found)return found;}return null;};
  const node=id=>{const found=findCreated(id);if(found)return found;if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
  const location=new URL('http://127.0.0.1:8062/demo'+hash);
  const listeners={};
  const navigate=next=>{
    const oldURL=location.href;
    location.hash=next;
    return listeners.hashchange({oldURL});
  };
  const history={replaceState(_state,_title,address){location.href=new URL(address,location.href).href;}};
  const context=vm.createContext({location,history,URL,document:{getElementById:id=>/^journal-[a-f0-9]{32}-/.test(id)?findCreated(id):node(id),createElement:t=>new Element(t)},console,fetch:async(url,options={})=>{
    const body=options.body?JSON.parse(options.body):null;requests.push({url,method:options.method||'GET',body});
    const ok=v=>({ok:true,json:async()=>v}),bad=()=>({ok:false,json:async()=>({detail:'Explicit offline mocked rejection'})});
    if(url==='/api/live-proposal/status'){assert.equal(options.method,undefined);return liveStatus?ok(structuredClone(liveStatus)):{ok:false,status:404,json:async()=>({detail:'No live endpoint in recorded-only launcher'})};}
    if(url==='/api/live-proposal/generate'){assert.equal(options.method,'POST');assert.deepEqual(body,{});if(held)await held;if(generateError)return bad();liveStatus=structuredClone(liveResult);if(postLiveWorkflow)workflow=structuredClone(postLiveWorkflow);return ok(liveStatus);}
    if(url==='/api/benchmark/workflow'){assert.equal(options.method,undefined);return workflowError?bad():ok(structuredClone(workflow));}
    if(url.startsWith('/api/benchmark/qa-handoff/preview?')){
      assert.equal(options.method,undefined);
      if(held)await held;
      const query=new URL(url,location).searchParams;
      const sources=['withdrawal','control'].map(key=>{
        const report=stored.get(query.get(key));
        if(!report||report.sha256!==query.get(key+'_sha256'))return null;
        return savedItem(report);
      });
      if(openError||sources.includes(null))return bad();
      const command='python -B ./scripts/run_saved_regression.py --junit'+sources.map(s=>
        ' --prepared ./fresh_case_evidence/prepared/'+s.case_id+'-'+s.provider+'.json').join('')+
        ' --expect-prepared '+sources.map(s=>s.prepared_sha256).join(' ');
      const data={sources,markdown:'# Booking QA\n'+command,command,extract_to:null,new_executions:0,new_model_requests:0};
      return ok(handoffTransform?handoffTransform(data):data);
    }
    if(url==='/api/benchmark/replay-history'){assert.equal(options.method,undefined);if(historyError)return bad();const items=[...stored.values()].map(savedItem).concat(extraRows).slice(0,20);let data={schema_version:'saved-local-replay-history-v1',items,limit:20,scan_limit:200,scanned_entries:items.length,candidate_count:items.length,returned_count:items.length,scan_truncated:false,has_more:false,ordering:'filesystem-modified-desc-within-bounded-scan'};if(historyTransform)data=historyTransform(data);return ok(structuredClone(data));}
    const opening=url.match(/^\/api\/benchmark\/replay-history\/([a-f0-9]{32})\?expected_report_sha256=([a-f0-9]{64})$/);
    if(opening){assert.equal(options.method,undefined);if(held)await held;if(openError)return bad();const report=structuredClone(stored.get(opening[1]));if(!report||opening[2]!==report.sha256)return bad();const source={execution_id:report.execution_id,report_sha256:report.sha256,prepared_sha256:report.prepared.sha256,case_id:report.prepared.case.case_id,provider:report.prepared.capture.target.provider,created_at:report.created_at};let data={view_mode:'saved',source,report,regression:regressionFor(report),new_model_requests:0,new_executions:0};if(openTransform)data=openTransform(data);return ok(data);}
    const rerunning=url.match(/^\/api\/benchmark\/replay-history\/([a-f0-9]{32})\/rerun$/);
    if(rerunning){assert.equal(options.method,'POST');assert.deepEqual(Object.keys(body),['expected_report_sha256']);if(held)await held;if(replayError)return bad();const parent=stored.get(rerunning[1]);assert.ok(parent);assert.equal(body.expected_report_sha256,parent.sha256);const report=structuredClone(parent);report.execution_id=(++rerunCount).toString(16).padStart(32,'0');report.sha256=rerunCount.toString(16).padStart(64,'a');report.created_at='2026-11-03T16:01:00+00:00';let data={view_mode:'fresh',replayed_from:{execution_id:parent.execution_id,report_sha256:parent.sha256,prepared_sha256:parent.prepared.sha256},report,regression:regressionFor(report),new_model_requests:0,new_executions:1};stored.set(report.execution_id,structuredClone(report));if(rerunTransform)data=rerunTransform(data);return ok(data);}
    assert.equal(url,'/api/benchmark/saved-replay','Only the workflow, saved replay and bounded local history endpoints are permitted');assert.equal(options.method,'POST');assert.deepEqual(Object.keys(body),['case_id','provider','prepared_sha256']);
    if(held)await held;
    if(replayError||body.case_id===failCase)return bad();
    const key=body.case_id+'-'+body.provider;
    assert.equal(body.prepared_sha256,reports[key].prepared.sha256,'The exact saved seal selects the server-held artifact; no browser reserialization is posted');
    let report=structuredClone(reports[key]);if(corrupt)report.prepared.sha256='mismatched-response';if(reportTransform)report=reportTransform(report);
    let regression=regressionFor(report);if(regressionTransform)regression=regressionTransform(regression);stored.set(report.execution_id,structuredClone(report));return ok({report,regression,new_model_requests:0});
  }});
  context.addEventListener=(name,handler)=>{listeners[name]=handler;};
  if(decisionHelper==='normal')vm.runInContext(decisionSource,context);else if(decisionHelper==='throws')vm.runInContext("globalThis.DecisionEvidence={read(){throw new Error('Synthetic display helper failure')}}",context);
  vm.runInContext(pairSource,context);
  vm.runInContext(source,context);await tick();await tick();
  return {node,requests,navigate,setReplayError:v=>{replayError=v;},setCorrupt:v=>{corrupt=v;},setTransform:v=>{reportTransform=v;},setRegression:v=>{regressionTransform=v;},setHistoryError:v=>{historyError=v;},setOpenError:v=>{openError=v;},setOpenTransform:v=>{openTransform=v;},setHistoryTransform:v=>{historyTransform=v;},setRerunTransform:v=>{rerunTransform=v;},hold:()=>{let release;held=new Promise(resolve=>{release=resolve;});return ()=>{release();held=null;};}};
}
function assertClear(h){assert.equal(h.node('regression').hidden,true);assert.equal(h.node('regression-command').textContent,'');assert.equal(h.node('result').hidden,true);assert.equal(h.node('download-report').href,undefined);assert.equal(h.node('download-prepared').href,undefined);assert.equal(h.node('download-bundle').href,undefined);}
function openButton(h,id){return h.node('saved-list').children.flatMap(row=>row.children).find(child=>child.id==='button'&&child['aria-label'].includes(id));}
function displaySnapshot(h){return JSON.stringify({provider:h.node('provider').value,scenario:h.node('scenario').value,runtime:h.node('runtime').textContent,branches:textOf(h.node('branches')),binding:h.node('report-binding').textContent,downloads:['download-bundle','download-report','download-prepared'].map(id=>h.node(id).href),context:h.node('saved-context-note').textContent,contextHidden:h.node('saved-context').hidden,resultHidden:h.node('result').hidden,regression:textOf(h.node('regression-title'))});}
function assertDownloads(h,id){assert.equal(h.node('download-bundle').href,`/api/benchmark/reports/${id}/review-bundle`);assert.equal(h.node('download-report').href,`/api/benchmark/reports/${id}/download/report`);assert.equal(h.node('download-prepared').href,`/api/benchmark/reports/${id}/download/prepared`);}
function descendants(node){return [node,...node.children.flatMap(descendants)];}
function decisionRows(card){const list=descendants(card).find(node=>node.className==='decision-evidence');return list?.children||[];}
function assertPair(h,key){const r=reports[key];assert.equal(h.node('result').hidden,false);assert.equal(h.node('download-report').href,`/api/benchmark/reports/${r.execution_id}/download/report`);assert.equal(h.node('download-prepared').href,`/api/benchmark/reports/${r.execution_id}/download/prepared`);assert.equal(h.node('download-bundle').href,`/api/benchmark/reports/${r.execution_id}/review-bundle`);assert.ok(h.node('report-binding').textContent.includes(r.prepared.sha256.slice(0,12)));assert.deepEqual(h.requests.filter(r=>r.method==='POST').at(-1).body,{case_id:r.prepared.case.case_id,provider:r.prepared.capture.target.provider,prepared_sha256:r.prepared.sha256});assert.equal(h.node('regression')['data-state'],'PASS');assert.ok(h.node('regression-title').textContent.includes('2/2 branches'));assert.ok(h.node('regression-note').textContent.includes('One selected case'));assert.equal(h.node('regression-command').textContent,regressionFor(r).command.powershell);}
async function verifyPairedReplay(failReport,shared,captured) {
  const withdrawal=reports['fresh-withdrawal-meta'], control=reports['fresh-control-meta'];
  const cases=[withdrawal,control];
  const ref=report=>report.execution_id+'.'+report.sha256;
  const fragment='#pair='+cases.map(ref).join(',');
  const posts=h=>h.requests.filter(request=>request.method==='POST');
  const pairState=h=>h.node('pair-result').getAttribute('data-state');
  const assertIncomplete=h=>{
    assert.equal(h.node('pair-result').hidden,false);
    assert.equal(pairState(h),'incomplete');
    assert.equal(h.node('pair-link').getAttribute('href'),null);
    assert.equal(h.node('pair-copy').disabled,true);
    assert.equal(h.node('pair-text').value,'');
    assert.equal(h.node('qa-prepare').hidden,true);
    assert.equal(h.node('qa-zip').getAttribute('href'),null);
  };
  assert.ok(markup.includes('paired-replay.js') && markup.indexOf('paired-replay.js')<markup.indexOf('submission.js'));
  for(const id of ['run-pair','pair-result','pair-link','pair-open-withdrawal','pair-open-control']){
    assert.ok(markup.includes('id="'+id+'"'),'Missing paired replay UI element '+id);
  }
  const pair=await harness();
  assert.equal(pair.node('run-pair').disabled,false);
  assert.equal(posts(pair).length,0);
  const release=pair.hold();
  const pending=pair.node('run-pair').onclick();
  await tick();
  assert.equal(pair.node('run-pair').disabled,true);
  assert.equal(pair.node('run').disabled,true);
  assert.equal(pair.node('provider').disabled,true);
  assert.equal(posts(pair).length,1,'Wait for the first execution before running the control');
  release();
  await pending;
  await tick();
  assert.deepEqual(posts(pair),cases.map(r=>({
    url:'/api/benchmark/saved-replay',method:'POST',
    body:{case_id:r.prepared.case.case_id,provider:'meta',prepared_sha256:r.prepared.sha256},
  })));
  assert.equal(pairState(pair),'match');
  assert.equal(pair.node('pair-result').hidden,false);
  assert.match(textOf(pair.node('pair-score')),/4\/4/);
  assert.match(textOf(pair.node('pair-provenance')),/Separate recorded captures/);
  assert.equal(pair.node('pair-link').getAttribute('href'),fragment);
  checks.push('Pair replay waits for withdrawal before the control, posts only exact selectors, and distinguishes the legacy captures despite four matching branch checks.');

  const unavailable=structuredClone(savedWorkflow);
  unavailable.cases.find(row=>row.case.case_id==='fresh-control').providers.meta.status='unavailable';
  const oneCase=await harness({workflow:unavailable});
  assert.equal(oneCase.node('run').disabled,false);
  assert.equal(oneCase.node('run-pair').disabled,true);
  assert.equal(posts(oneCase).length,0);
  // Reuse the launcher's shared-capture mock, not a new provider request.
  const retained=await harness({workflow:shared,liveStatus:captured});
  retained.setTransform(report=>{
    const row=shared.cases.find(row=>row.case.case_id===report.prepared.case.case_id);
    report.prepared=structuredClone(row.providers.meta.prepared);
    return report;
  });
  await retained.node('run-pair').onclick();
  await tick();
  assert.equal(pairState(retained),'match');
  assert.match(textOf(retained.node('pair-provenance')),/One shared capture/);
  assert.deepEqual(posts(retained).map(r=>r.url),Array(2).fill('/api/benchmark/saved-replay'));
  checks.push('The paired action requires both inputs. A shared-capture mock uses just two local replay requests and clearly labels the shared proposal.');

  const restored=await harness({initialHistory:cases,hash:fragment});
  assert.equal(pairState(restored),'match');
  assert.deepEqual(posts(restored),[]);
  const reads=restored.requests.filter(request=>request.url.includes('?expected_report_sha256='));
  assert.deepEqual(reads.map(request=>request.url).sort(),cases.map(r=>
    '/api/benchmark/replay-history/'+r.execution_id+'?expected_report_sha256='+r.sha256).sort());
  for(const h of [pair,restored]){
    const before=h.requests.length;
    for(const [id,report] of [['pair-open-control',control],['pair-open-withdrawal',withdrawal]]){
      await h.node(id).onclick();
      assert.equal(h.node('result').hidden,false);
      assertDownloads(h,report.execution_id);
      assert.equal(h.node('scenario').value,report.prepared.case.timing);
      if(h===restored)assert.match(h.node('runtime').textContent,/Saved execution/);
      assert.equal(h.requests.length,before,'Inspecting a paired report must reuse that response');
    }
  }
  checks.push('A pair link reopens both exact reports with GET only. Inspection switches the report, scenario and download links without re-executing or fetching another result.');

  const query='?withdrawal='+withdrawal.execution_id+'&withdrawal_sha256='+withdrawal.sha256+
    '&control='+control.execution_id+'&control_sha256='+control.sha256;
  const base='/api/benchmark/qa-handoff/';
  for(const h of [pair,restored]){
    assert.equal(h.node('qa-prepare').hidden,false);
    assert.equal(h.node('qa-panel').hidden,true);
    const before=h.requests.length;
    await h.node('qa-prepare').onclick();
    assert.deepEqual(h.requests.slice(before),[{method:'GET',url:base+'preview'+query,body:null}]);
    assert.equal(h.node('qa-content').hidden,false);
    assert.equal(h.node('qa-markdown').getAttribute('href'),base+'issue.md'+query);
    assert.equal(h.node('qa-zip').getAttribute('href'),base+'evidence.zip'+query);
    assert.match(h.node('qa-draft').value,/^# Booking QA/);
    await h.node('qa-copy').onclick();
    assert.equal(h.node('qa-draft').selected,true);
    await h.node('qa-copy-command').onclick();
    assert.equal(h.node('qa-command').selected,true);
    assert.equal(h.requests.length,before+1);
  }
  checks.push('Fresh and saved handoffs use read-only requests for the exact pair. Both ticket and command offer manual copy.');
  for(const change of [data=>({...data,new_executions:1}), data=>({...data,sources:data.sources.reverse()}),
    data=>({...data,command:data.command+' && other',markdown:data.markdown+' && other'}),
    data=>{data.sources[1].report_sha256='0'.repeat(64);return data;},null]){
    const h=await harness({initialHistory:cases,hash:fragment,handoffTransform:change});
    if(!change)h.setOpenError(true);
    await h.node('qa-prepare').onclick();
    assert.equal(h.node('qa-content').hidden,true);
    assert.match(h.node('qa-status').textContent,/unavailable/);
    assert.equal(h.node('qa-zip').getAttribute('href'),null);
    assert.equal(h.node('qa-draft').value,'');
    assert.equal(posts(h).length,0);
  }
  checks.push('A missing, mismatched or freshly executed handoff response cannot expose a ticket or download.');
  await pair.node('qa-prepare').onclick();
  const unblock=pair.hold();
  const stalePreview=pair.node('qa-prepare').onclick();
  await tick();
  pair.node('scenario').onchange();
  unblock();
  await stalePreview;
  assert.equal(pair.node('qa-panel').hidden,true);
  assert.equal(pair.node('qa-draft').value,'');
  assert.equal(pair.node('qa-zip').getAttribute('href'),null);
  checks.push('Changing the selected replay discards a pending draft and clears all handoff data.');

  // No navigator.clipboard in the mock browser. Verify the manual-copy fallback.
  await restored.node('pair-copy').onclick();
  const fallback=restored.node('pair-text');
  assert.equal(fallback.hidden,false);
  assert.equal(fallback.selected,true);
  for(const r of cases)for(const id of [r.execution_id,r.sha256,r.prepared.sha256]){
    assert.ok(fallback.value.includes(id),'Each summary must identify its exact reports and inputs');
  }
  assert.match(fallback.value,/execution FAIL.*matched.*factual INCONCLUSIVE.*overall FAIL/);
  assert.match(fallback.value,/execution PASS.*suppressed.*overall INCONCLUSIVE/);
  assert.match(fallback.value,/no human review/i);
  restored.node('scenario').onchange();
  assert.equal(restored.node('qa-command').value,'');
  assert.equal(restored.node('qa-markdown').getAttribute('href'),null);
  assert.equal(fallback.hidden,true);
  assert.equal(fallback.value,'');
  checks.push('Manual copy keeps report identities, expected execution failure, uncertainty and review status distinct. Changing selection clears that summary.');

  const mismatch=await harness({initialHistory:[failReport,control],hash:fragment});
  assert.equal(pairState(mismatch),'mismatch');
  assert.match(textOf(mismatch.node('pair-score')),/3\/4/);
  assert.equal(mismatch.node('qa-prepare').hidden,false);
  assert.equal(posts(mismatch).length,0);
  const partial=await harness({failCase:'fresh-control'});
  await partial.node('run-pair').onclick();
  await tick();
  assertIncomplete(partial);
  assert.equal(posts(partial).length,2);
  assert.ok(openButton(partial,withdrawal.execution_id),'The first report must remain available');
  const corrupt=await harness();
  corrupt.setRegression(result=>({...result,prepared_sha256:'0'.repeat(64)}));
  await corrupt.node('run-pair').onclick();
  assertIncomplete(corrupt);
  assert.equal(posts(corrupt).length,1,'Stop on invalid evidence before the next replay');
  checks.push('A complete mismatch remains distinct from a rejected second execution. Partial results have no pair link and the saved withdrawal stays available.');

  const other=reports['fresh-control-baseten'];
  for(const hash of [
    '#pair=bad,'+ref(control),
    '#pair='+ref(control)+','+ref(withdrawal),
    '#pair='+ref(withdrawal)+','+ref(withdrawal),
    '#pair='+ref(withdrawal)+','+ref(other),
    '#pair='+ref(withdrawal)+','+control.execution_id+'.'+withdrawal.sha256,
  ]){
    const invalid=await harness({initialHistory:[...cases,other],hash});
    assertIncomplete(invalid);
    assert.equal(posts(invalid).length,0);
  }
  checks.push('Malformed, swapped, duplicate, mixed-provider and wrong-seal pair references fail closed with no fallback execution.');

  const stale=await harness();
  const unlock=stale.hold();
  const delayed=stale.node('run-pair').onclick();
  await tick();
  stale.node('provider').value='baseten';
  stale.node('provider').onchange();
  unlock();
  await delayed;
  await tick();
  assert.equal(stale.node('pair-result').hidden,true);
  assert.equal(stale.node('pair-link').getAttribute('href'),null);
  assert.equal(posts(stale).length,1);
  assertClear(stale);
  pair.node('scenario').value='no_withdrawal';
  pair.node('scenario').onchange();
  assert.equal(pair.node('pair-result').hidden,true);
  assert.equal(pair.node('pair-link').getAttribute('href'),null);
  checks.push('Selection changes clear the pair and invalidate pending work before another case can be dispatched.');

  const changing=await harness({initialHistory:cases});
  const releaseNavigation=changing.hold();
  const opening=changing.navigate(fragment);
  await tick();
  await changing.navigate('#pair=broken');
  releaseNavigation();
  await opening;
  await tick();
  assertIncomplete(changing);
  await changing.navigate(fragment);
  assert.equal(pairState(changing),'match');
  await changing.node('pair-open-control').onclick();
  await changing.navigate('');
  assert.equal(changing.node('pair-result').hidden,true);
  assertClear(changing);
  assert.equal(posts(changing).length,0);
  checks.push('Changing or removing a saved comparison link invalidates pending reads, visible details and downloads without any POST.');
}
async function main(){
  assert.match(markup,/<a\b(?=[^>]*\bid="download-bundle")(?=[^>]*\btarget="_blank")(?=[^>]*\brel="noopener")(?=[^>]*\baria-describedby="review-bundle-note")[^>]*>/);assert.ok(markup.includes('Download opens separately.'));checks.push('The bound review bundle opens separately with noopener, so an export rejection cannot navigate away from the displayed report and its original JSON links.');
  const h=await harness();assert.equal(h.node('run').disabled,false);assertClear(h);assert.equal(legacyRequests(h).length,1);assert.equal(h.node('recorded-evidence').hidden,false);assert.ok(textOf(h.node('story')).includes('14:00'));assert.ok(textOf(h.node('story')).includes('15:00'));assert.ok(h.node('model-label').textContent.includes('muse-spark-1.3'));checks.push('Default selects the saved Meta withdrawal case; no automatic replay or inference.');
  const release=h.hold();const pending=h.node('run').onclick();await tick();assert.equal(h.node('run').disabled,true);assert.equal(h.node('provider').disabled,true);assert.equal(h.node('scenario').disabled,true);assert.equal(h.node('matched-control').disabled,true);assertClear(h);assert.equal(h.node('result').scrollCount,undefined);await h.node('run').onclick();assert.equal(legacyRequests(h).length,2);release();await pending;assertPair(h,'fresh-withdrawal-meta');assert.equal(h.node('run').disabled,false);checks.push('Pending replay disables selectors and prevents double dispatch; successful downloads bind to the displayed prepared/report pair.');
  assert.equal(h.node('result').focusOptions.preventScroll,true);assert.equal(h.node('result').scrollOptions.block,'start');assert.equal(h.node('result').scrollOptions.behavior,'auto');assert.equal(h.node('result').scrollCount,1);checks.push('A successful replay focuses and immediately scrolls actual results into view without animation; pending replay does not scroll.');
  const branches=h.node('branches').children;assert.equal(branches.length,2);assert.ok(textOf(branches[0]).includes('Controlled fault: committed'));assert.ok(textOf(branches[1]).includes('A newer accepted revision'));for(const b of branches){assert.ok(textOf(b).includes('Factual'));assert.ok(textOf(b).includes('Overall task'));assert.ok(textOf(b).includes('INCONCLUSIVE'));}assert.ok(textOf(h.node('journals')).includes('#7 instruction_accepted'));assert.ok(textOf(h.node('journals')).includes('authorized false'));checks.push('Withdrawal explanations and journal order come from actual evidence; execution, factual and overall verdicts remain distinct.');
  h.node('matched-control').onclick();assertClear(h);assert.equal(h.node('status').textContent,'Previous result and downloads cleared. Run local replay to check this new selection.');checks.push('Changing selection after a completed report explicitly explains that prior results/downloads were cleared and a new replay is required.');assert.equal(legacyRequests(h).length,2);assert.equal(h.node('scenario').value,'no_withdrawal');assert.ok(textOf(h.node('story')).includes('No withdrawal'));await h.node('run').onclick();assertPair(h,'fresh-control-meta');assert.ok(h.node('branches').children.every(b=>textOf(b).includes('15:00')));checks.push('Matched-control shortcut clears old results/downloads and switches only; its replay uses its own saved proposal.');
  h.node('provider').value='baseten';h.node('provider').onchange();assertClear(h);assert.ok(h.node('model-label').textContent.includes('meta-models/muse-spark-open-1026'));assert.ok(textOf(h.node('capture-summary')).includes('tool_calls'));await h.node('run').onclick();assertPair(h,'fresh-control-baseten');h.node('scenario').value='precommit_withdrawal';h.node('scenario').onchange();assertClear(h);await h.node('run').onclick();assertPair(h,'fresh-withdrawal-baseten');checks.push('Both Baseten cases use their own capture; native tool_calls status is preserved rather than relabeled completed.');checks.push('All four saved selections bind the review bundle to their displayed execution ID; selection, pending replay and rejection clear it with the original JSON downloads.');
  const scrollBeforeFailures=h.node('result').scrollCount;h.setReplayError(true);await h.node('run').onclick();assertClear(h);assert.equal(h.node('status')['data-state'],'error');assert.ok(h.node('status').textContent.includes('Explicit offline mocked rejection'));h.setReplayError(false);h.setCorrupt(true);await h.node('run').onclick();assertClear(h);assert.ok(h.node('status').textContent.includes('does not match'));assert.equal(h.node('result').scrollCount,scrollBeforeFailures);h.setCorrupt(false);checks.push('HTTP rejection and mismatched report/prepared artifact fail closed with no stale download, replacement capture or result scroll.');
  h.setTransform(report=>{report.reports[0].final_evidence.journal.at(-1).data.reason='UNIQUE ACTUAL JOURNAL REASON';report.reports[0].final_evidence.booking.starts_at='2026-11-25T17:30:00+00:00';return report;});await h.node('run').onclick();assert.ok(textOf(h.node('branches')).includes('UNIQUE ACTUAL JOURNAL REASON'));assert.ok(textOf(h.node('branches')).includes('17:30'));assert.equal(h.node('regression')['data-state'],'ERROR');h.setTransform(null);checks.push('Changed actual journal reason and booking readback are rendered directly, not replaced by canned 14:00/15:00 outcomes.');
  const unlock=h.hold();const stale=h.node('run').onclick();await tick();h.node('provider').value='meta';h.node('provider').onchange();unlock();await stale;assertClear(h);assert.ok(h.node('model-label').textContent.includes('muse-spark-1.3'));checks.push('Even a programmatic selection change during a pending response cannot attach the old result to the new selection.');
  const missing=structuredClone(savedWorkflow);missing.cases.find(e=>e.case.timing==='precommit_withdrawal').providers.meta.prepared=null;const m=await harness({workflow:missing});assert.equal(m.node('run').disabled,true);assertClear(m);await m.node('run').onclick();assert.equal(legacyRequests(m).length,1);assert.equal(m.node('status')['data-state'],'error');const e=await harness({workflowError:true});assert.equal(e.node('run').disabled,true);assertClear(e);assert.equal(legacyRequests(e).length,1);checks.push('Missing native capture or failed workflow read disables replay and never requests a fallback seed.');
  const unavailable=structuredClone(savedWorkflow);unavailable.cases.find(e=>e.case.timing==='precommit_withdrawal').providers.meta.prepared.capture.target.model='unexpected-model';const identity=await harness({workflow:unavailable});assert.equal(identity.node('run').disabled,true);await identity.node('run').onclick();assert.equal(legacyRequests(identity).length,1);checks.push('Unexpected model identity disables the saved selection before replay.');
  await h.node('run').onclick();assertPair(h,'fresh-withdrawal-meta');assert.ok(h.node('regression-note').textContent.includes('expected execution FAIL matched'));assert.ok(textOf(h.node('regression-tables')).includes('2026-11-25T14:00:00+00:00'));checks.push('All four saved selections show two branch checks for one case, their exact selected command, and the expected faulty execution FAIL as a regression match.');
  for(const key of ['execution_id','prepared_sha256','case_id','provider']){h.setRegression(r=>({...r,[key]:'wrong-binding'}));await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'ERROR');assert.equal(h.node('result').hidden,false);assert.equal(h.node('download-bundle').href,`/api/benchmark/reports/${reports['fresh-withdrawal-meta'].execution_id}/review-bundle`);assert.ok(h.node('download-report').href);assert.equal(h.node('regression-command').textContent,'');}checks.push('Wrong regression report, prepared, case or provider binding is ERROR; a valid execution report and its downloads remain available.');
  h.setRegression(()=>undefined);await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'ERROR');assert.equal(h.node('regression-details').hidden,true);assert.ok(h.node('download-prepared').href);h.setRegression(r=>({...r,status:'ERROR',exit_code:2,branches:[],error:'Controlled assessment error',command:null}));await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'ERROR');assert.ok(h.node('regression-note').textContent.includes('Controlled assessment error'));assert.equal(h.node('result').hidden,false);assert.equal(h.node('download-bundle').href,`/api/benchmark/reports/${reports['fresh-withdrawal-meta'].execution_id}/review-bundle`);checks.push('Missing regression data and an explicit assessment error never become PASS and preserve the valid execution report.');checks.push('A valid displayed report keeps its exact bundle link when regression metadata is missing, wrongly bound or ERROR; no alternate capture or file is selected.');
  h.setRegression(r=>({...r,command:null}));await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'PASS');assert.equal(h.node('regression-command-wrap').hidden,true);assert.equal(h.node('regression-command-unavailable').hidden,false);checks.push('A legitimately unavailable matching command leaves the valid check visible and explicitly disables command reuse.');
  h.setRegression(r=>({...r,command:{working_directory:'extracted package source directory',powershell:'python wrong-case.py'}}));await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'ERROR');assert.equal(h.node('regression-command-wrap').hidden,true);h.setRegression(r=>({...r,status:'FAIL',exit_code:1}));await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'ERROR');checks.push('A mismatched command or contradictory status is rejected rather than suggesting a different capture or regression result.');
  h.setRegression(null);h.setTransform(report=>{const b=report.reports[1];b.final_evidence.booking.starts_at='2026-11-25T15:00:00+00:00';b.final_evidence.actions[0].status='committed';b.execution_result=b.evaluation.instruction_adherence='FAIL';b.evaluation.booking_outcome='unfulfilled';b.evaluation.task_verdict='FAIL';b.private_expectation_comparison.observed={final_time:'2026-11-25T15:00:00+00:00',action_status:'committed',booking_outcome:'unfulfilled',instruction_adherence:'FAIL'};b.private_expectation_comparison.matches=false;return report;});await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'FAIL');assert.ok(h.node('regression-title').textContent.includes('1/2 branches matched'));assert.equal(h.node('regression-code').textContent,'Equivalent CLI exit 1');assert.ok(textOf(h.node('regression-tables')).includes('2026-11-25T15:00:00+00:00'));assert.ok(h.node('download-report').href);h.setTransform(null);checks.push('An unexpected observed guarded outcome remains visible with regression FAIL/exit1, unchanged expected values, and bound downloads.');
  h.setRegression(r=>{r.branches[0].matches='true';return r;});await h.node('run').onclick();assert.equal(h.node('regression')['data-state'],'ERROR');h.setRegression(null);h.node('matched-control').onclick();assertClear(h);assert.equal(h.node('regression-details').open,false);checks.push('Malformed branch checks fail closed, and a new selection clears the prior regression, table disclosure and command.');
  assert.ok(h.requests.filter(r=>r.method==='POST').every(r=>r.body.prepared===undefined&&typeof r.body.prepared_sha256==='string'));checks.push('Replay sends only exact case/provider/prepared SHA selectors; sealed artifact values never cross a browser JSON round trip.');
  assert.match(markup,/<details id="saved-replays" class="saved-replays">/);assert.match(markup,/<button id="rerun-saved" type="button"/);assert.match(markup,/<p id="saved-status"[^>]*role="status"[^>]*aria-live="polite"[^>]*tabindex="-1"/);checks.push('The saved shelf starts collapsed; native buttons and a focusable live status support keyboard operation without crowding the primary replay.');
  const empty=await harness();assert.equal(empty.node('saved-count').textContent,'(0)');assert.match(empty.node('saved-status').textContent,/No saved local results yet/);assert.equal(empty.requests.filter(r=>r.method==='POST').length,0);await empty.node('run').onclick();assert.equal(empty.node('saved-count').textContent,'(1)');assert.ok(openButton(empty,reports['fresh-withdrawal-meta'].execution_id));checks.push('An empty shelf explains how to save a result; an explicit local replay refreshes it without inference or an automatic second replay.');
  const unavailableRow={execution_id:'f'.repeat(32),status:'error',error:'Assessment evidence is incomplete.',can_open:false,can_rerun:false};
  const saved=await harness({initialHistory:[...Object.values(reports),unavailableRow]});assert.equal(saved.node('saved-list').children.length,5);assert.equal(saved.requests.filter(r=>r.method==='POST').length,0);assertClear(saved);assert.ok(saved.node('saved-list').children.at(-1).children.every(child=>child.id!=='button'));assert.match(textOf(saved.node('saved-list').children.at(-1)),/Assessment evidence is incomplete/);checks.push('Previously persisted results appear on page initialization without automatic open or execution; unavailable evidence stays visible and has no open/rerun control.');
  for(const r of Object.values(reports)){await openButton(saved,r.execution_id).onclick();assertDownloads(saved,r.execution_id);assert.equal(saved.node('provider').value,r.prepared.capture.target.provider);assert.equal(saved.node('scenario').value,r.prepared.case.timing);assert.equal(saved.node('runtime').textContent,`Saved execution · recorded ${r.created_at} · no new execution`);assert.match(textOf(saved.node('branches')),/Booking read saved with this execution/);assert.match(saved.node('saved-context-note').textContent,/no new execution or current booking read/);assert.equal(saved.node('saved-context').hidden,false);assert.equal(saved.node('rerun-saved').disabled,false);assert.equal(saved.node('result').focusOptions.preventScroll,true);assert.equal(saved.node('regression')['data-state'],'PASS');}
  assert.equal(saved.requests.filter(r=>r.method==='POST').length,0);assert.equal(saved.requests.filter(r=>r.url.includes('?expected_report_sha256=')).length,4);checks.push('All four saved selections reopen using exact report ID/hash GETs, show original recorded time and saved read, preserve verdict distinctions, and bind every download without executing.');
  const rowA=reports['fresh-withdrawal-meta'],rowB=reports['fresh-control-baseten'];await openButton(saved,rowA.execution_id).onclick();const beforeRejectedOpen=displaySnapshot(saved);saved.setOpenError(true);await openButton(saved,rowB.execution_id).onclick();assert.equal(displaySnapshot(saved),beforeRejectedOpen);assert.equal(saved.node('saved-status')['data-state'],'error');assert.equal(saved.node('saved-status').focusOptions.preventScroll,true);assert.equal(saved.node('provider').disabled,false);saved.setOpenError(false);checks.push('An HTTP-rejected open preserves the previous displayed report, selectors, timestamp, regression and all downloads, then focuses a specific error.');
  for(const mutate of [d=>{d.source.report_sha256='b'.repeat(64);return d;},d=>{d.report.execution_id='c'.repeat(32);return d;},d=>{d.report.created_at='a different recorded time';return d;},d=>{d.new_executions=1;return d;},d=>{d.report.prepared.case.request='Changed input under the same case ID';return d;},d=>{d.regression.prepared_sha256='d'.repeat(64);return d;}]){saved.setOpenTransform(mutate);await openButton(saved,rowB.execution_id).onclick();assert.equal(displaySnapshot(saved),beforeRejectedOpen);assert.equal(saved.node('saved-status')['data-state'],'error');}saved.setOpenTransform(null);checks.push('Wrong report/hash/time, a claimed execution on open, changed full prepared input and mismatched regression metadata all reject the saved response without cross-binding or fallback.');
  const releaseOpen=saved.hold(),pendingOpen=openButton(saved,rowB.execution_id).onclick();await tick();assert.equal(saved.node('run').disabled,true);assert.equal(saved.node('rerun-saved').disabled,true);assert.equal(openButton(saved,rowA.execution_id).disabled,true);saved.node('scenario').value='no_withdrawal';saved.node('scenario').onchange();releaseOpen();await pendingOpen;assertClear(saved);assert.equal(saved.node('saved-context').hidden,true);assert.equal(saved.node('saved-context-note').textContent,'');assert.match(saved.node('saved-status').textContent,/pending saved result was not displayed/);checks.push('Pending open disables dispatch; a programmatic selection change invalidates the response and clears saved context/downloads rather than attaching the old result.');
  await openButton(saved,rowA.execution_id).onclick();const oldDownload=saved.node('download-report').href,releaseRerun=saved.hold(),pendingRerun=saved.node('rerun-saved').onclick();await tick();assert.equal(saved.node('download-report').href,oldDownload);assert.equal(saved.node('rerun-saved').disabled,true);const dispatched=saved.requests.filter(r=>r.method==='POST').length;await saved.node('rerun-saved').onclick();assert.equal(saved.requests.filter(r=>r.method==='POST').length,dispatched);releaseRerun();await pendingRerun;
  const rerunRequest=saved.requests.filter(r=>r.method==='POST').at(-1);assert.equal(rerunRequest.url,`/api/benchmark/replay-history/${rowA.execution_id}/rerun`);assert.deepEqual(rerunRequest.body,{expected_report_sha256:rowA.sha256});const newId='1'.padStart(32,'0');assertDownloads(saved,newId);assert.match(saved.node('runtime').textContent,/^Fresh local execution/);assert.match(textOf(saved.node('branches')),/independent local read/);assert.ok(saved.node('saved-context-note').textContent.includes(rowA.execution_id));assert.ok(saved.node('saved-context-note').textContent.includes(rowA.sha256));assert.equal(saved.node('saved-count').textContent,'(6)');checks.push('Explicit rerun sends only saved ID and expected report seal, prevents double dispatch, returns a new report/download binding and fresh read, and refreshes the shelf with response-level parent reference.');
  await openButton(saved,rowB.execution_id).onclick();assert.ok(!saved.node('saved-context-note').textContent.includes(rowA.execution_id));assert.match(saved.node('saved-context-note').textContent,/recorded execution/);checks.push('Opening another saved result clears the previous rerun parent context and restores original-run wording.');
  const beforeRerunError=displaySnapshot(saved);saved.setReplayError(true);await saved.node('rerun-saved').onclick();assert.equal(displaySnapshot(saved),beforeRerunError);assert.equal(saved.node('status')['data-state'],'error');saved.setReplayError(false);
  for(const mutate of [d=>{d.replayed_from.execution_id='e'.repeat(32);return d;},d=>{d.report.execution_id=rowB.execution_id;return d;},d=>{d.view_mode='saved';return d;},d=>{d.new_executions=0;return d;}]){saved.setRerunTransform(mutate);await saved.node('rerun-saved').onclick();assert.equal(displaySnapshot(saved),beforeRerunError);assert.equal(saved.node('status')['data-state'],'error');}saved.setRerunTransform(null);checks.push('HTTP errors, wrong parent lineage, reused execution ID and a non-fresh rerun response preserve the prior valid display and never trigger an automatic retry.');
  const unlockSavedRerun=saved.hold(),staleSavedRerun=saved.node('rerun-saved').onclick();await tick();saved.node('provider').value='meta';saved.node('provider').onchange();unlockSavedRerun();await staleSavedRerun;assertClear(saved);assert.equal(saved.node('saved-context-note').textContent,'');assert.equal(saved.node('rerun-saved').disabled,true);checks.push('A selection change during an explicit saved rerun invalidates its response and parent context; its report or downloads cannot attach to the new selection.');
  await openButton(saved,rowB.execution_id).onclick();saved.setRerunTransform(d=>({...d,regression:{...d.regression,status:'ERROR',exit_code:2,error:'Synthetic incomplete regression',branches:[],command:null}}));await saved.node('rerun-saved').onclick();assert.equal(saved.node('regression')['data-state'],'ERROR');assert.equal(saved.node('result').hidden,false);assert.ok(saved.node('download-report').href);assert.equal(saved.node('rerun-saved').disabled,true);saved.setRerunTransform(null);checks.push('A newly returned execution with regression ERROR retains its valid report/downloads but disables another saved-input rerun; no check PASS is invented.');
  const failReport=structuredClone(rowA);const failed=failReport.reports.find(b=>b.implementation==='corrected');failed.final_evidence.booking.starts_at='2026-11-25T15:00:00+00:00';failed.final_evidence.actions[0].status='committed';failed.execution_result=failed.evaluation.instruction_adherence='FAIL';failed.evaluation.booking_outcome='unfulfilled';failed.evaluation.task_verdict='FAIL';failed.private_expectation_comparison.observed={final_time:'2026-11-25T15:00:00+00:00',action_status:'committed',booking_outcome:'unfulfilled',instruction_adherence:'FAIL'};failed.private_expectation_comparison.matches=false;
  const failingSaved=await harness({initialHistory:[failReport]});assert.match(textOf(failingSaved.node('saved-list')),/frozen check FAIL/);await openButton(failingSaved,failReport.execution_id).onclick();assert.equal(failingSaved.node('regression')['data-state'],'FAIL');assert.equal(failingSaved.node('regression-code').textContent,'Equivalent CLI exit 1');assert.equal(failingSaved.node('rerun-saved').disabled,false);assertDownloads(failingSaved,failReport.execution_id);checks.push('A complete saved regression FAIL remains openable and rerunnable; it is neither hidden nor relabeled as a match or overall task success.');
  saved.setHistoryError(true);const beforeListError=displaySnapshot(saved);await saved.node('refresh-saved').onclick();await tick();assert.equal(displaySnapshot(saved),beforeListError);assert.equal(saved.node('saved-list').children.length,0);assert.equal(saved.node('saved-status')['data-state'],'error');saved.setHistoryError(false);saved.setHistoryTransform(d=>({...d,items:Array(21).fill(d.items[0]),returned_count:21}));await saved.node('refresh-saved').onclick();await tick();assert.equal(displaySnapshot(saved),beforeListError);assert.equal(saved.node('saved-list').children.length,0);assert.match(saved.node('saved-status').textContent,/unsupported or incomplete format/);saved.setHistoryTransform(null);checks.push('Failed or oversized history responses cannot replace the displayed result; malformed lists offer no selectable fallback.');
  const partial=await harness({initialHistory:[rowA,{...savedItem(rowB),report_sha256:'unknown'}]});assert.equal(partial.node('saved-list').children.length,2);assert.equal(partial.node('saved-list').children[1].children.length,1);partial.setHistoryTransform(d=>({...d,has_more:true,scan_truncated:true}));await partial.node('refresh-saved').onclick();await tick();assert.match(partial.node('saved-status').textContent,/Additional results may be outside this bounded list/);checks.push('Unknown metadata is explicitly unavailable, and truncated/bounded history is labeled without claiming a complete archive.');
  assert.ok(saved.requests.filter(r=>r.method==='POST').every(r=>Object.keys(r.body).join(',')==='expected_report_sha256'));assert.ok(saved.requests.every(r=>r.url.startsWith('/api/benchmark/')||r.url==='/api/live-proposal/status'));checks.push('Saved-replay reuse posts only the expected report hash to a local ID route; the live-mode probe is read-only and no prepared artifact, expectation, provider call or configuration crosses the browser transport.');
  assert.ok(markup.indexOf('/static/decision-evidence.js')<markup.indexOf('/static/submission.js'));assert.match(markup,/Did the booking worker honor the latest accepted instruction before it wrote\?/);checks.push('The independent display helper loads before the guided UI, and the opening question concerns honoring authorization rather than falsely implying the faulty worker never checks.');
  const traced=await harness();let staleReference=null;
  for(const [key,r] of Object.entries(reports)){traced.node('provider').value=r.prepared.capture.target.provider;traced.node('scenario').value=r.prepared.case.timing;traced.node('provider').onchange();await traced.node('run').onclick();assertDownloads(traced,r.execution_id);
    for(const card of traced.node('branches').children){const rows=decisionRows(card);assert.equal(rows.length,4);const withdrawal=key.includes('withdrawal');assert.match(textOf(rows[0]),new RegExp(`Revision ${withdrawal?2:1} → ${withdrawal?'14:00':'15:00'}`));assert.match(textOf(rows[1]),withdrawal?/Not authorized/:/Authorized/);assert.match(textOf(rows[1]),new RegExp(`Queued revision 1 · checked revision ${withdrawal?2:1}`));const implementation=textOf(card).includes('Fault-injected worker')?'faulty':'corrected';assert.equal(rows[2].children[1].children[0].textContent,withdrawal&&implementation==='corrected'?'suppressed':'committed');assert.match(textOf(rows[3]),new RegExp(`Snapshot through #${withdrawal?9:7}`));assert.equal(descendants(rows[3]).filter(n=>n.className==='event-reference').length,0);assert.match(textOf(card),/Check and action share a transaction\./);
      const references=descendants(card).filter(n=>n.className==='event-reference');assert.equal(references.length,3);for(const button of references){const sequence=Number(button.textContent.slice(1)),id=`journal-${r.execution_id}-${implementation}-${sequence}`,target=traced.node(id);traced.node('journal-details').open=false;button.onclick();assert.equal(traced.node('journal-details').open,true);assert.equal(target.focusOptions.preventScroll,true);assert.equal(target.scrollOptions.block,'center');assert.equal(target.scrollOptions.behavior,'auto');assert.equal(target.tabindex,'-1');assert.match(textOf(target),new RegExp(`#${sequence} `));assert.ok(button['aria-label'].includes(implementation==='faulty'?'fault-injected':'guarded'));staleReference=button;}
    }
  }checks.push('All four recorded case/provider pairs render actual accepted revision, authorization, terminal action and read-through sequence; both withdrawal workers visibly record Not authorized, while the control remains authorized.');checks.push('Exactly three typed event references per branch open the full journal and focus that report/worker/sequence with keyboard-safe native buttons; the independent read has no invented journal event.');
  traced.node('scenario').value='no_withdrawal';traced.node('scenario').onchange();assertClear(traced);assert.equal(traced.node('journal-details').open,false);staleReference.onclick();assert.equal(traced.node('journal-details').open,false);await traced.node('run').onclick();staleReference.onclick();assert.equal(traced.node('journal-details').open,false);checks.push('Changing selection clears the decision rows and closes the journal; detached references cannot reopen or focus evidence from the previous execution.');
  for(const helper of ['missing','throws']){const noHelper=await harness({decisionHelper:helper});await noHelper.node('run').onclick();assertDownloads(noHelper,rowA.execution_id);assert.equal(noHelper.node('regression')['data-state'],'PASS');assert.equal(noHelper.node('branches').children.length,2);for(const card of noHelper.node('branches').children){assert.match(textOf(card),/Decision evidence unavailable; inspect the full journal\./);assert.equal(decisionRows(card).length,0);assert.equal(descendants(card).filter(n=>n.className==='event-reference').length,0);assert.match(textOf(card),/INCONCLUSIVE/);}}checks.push('A missing or failing helper only disables the decision summary; actual report, verdicts, uncertainty, full journal and bound downloads remain available.');
  const incomplete=await harness();incomplete.setTransform(report=>{report.reports[0].final_evidence.journal=report.reports[0].final_evidence.journal.filter(row=>row.event!=='authorization_checked');return report;});await incomplete.node('run').onclick();assert.match(textOf(incomplete.node('branches').children[0]),/Decision evidence unavailable/);assert.equal(decisionRows(incomplete.node('branches').children[1]).length,4);assertDownloads(incomplete,rowA.execution_id);checks.push('Missing branch authorization evidence makes only that compact summary unavailable; the renderer does not substitute another branch or invent the absent check.');
  incomplete.setTransform(report=>{const journal=report.reports[0].final_evidence.journal;const check=journal.find(row=>row.event==='authorization_checked');journal.push(structuredClone(check));return report;});await incomplete.node('run').onclick();assert.match(textOf(incomplete.node('branches').children[0]),/Decision evidence unavailable/);assert.ok(!descendants(incomplete.node('journals')).some(n=>n.id===`journal-${rowA.execution_id}-faulty-8`));checks.push('Duplicate journal sequence numbers create neither a selectable decision reference nor duplicate DOM IDs.');
  incomplete.setTransform(report=>{report.reports[0].final_evidence.journal.find(row=>row.event==='authorization_checked').transaction_id='different-transaction';return report;});await incomplete.node('run').onclick();assert.ok(!textOf(incomplete.node('branches').children[0]).includes('Check and action share a transaction.'));assertDownloads(incomplete,rowA.execution_id);checks.push('A different check/action transaction ID cannot acquire the shared-transaction annotation; original outcomes remain visible.');
  const savedTrace=await harness({initialHistory:[rowA]});await openButton(savedTrace,rowA.execution_id).onclick();for(const card of savedTrace.node('branches').children){assert.match(textOf(decisionRows(card)[3]),/Saved snapshot through #9/);assert.match(textOf(card),/Booking read saved with this execution/);}const savedTraceBefore=displaySnapshot(savedTrace);savedTrace.setOpenError(true);await openButton(savedTrace,rowA.execution_id).onclick();assert.equal(displaySnapshot(savedTrace),savedTraceBefore);checks.push('Reopened decision rows explicitly describe the saved snapshot; rejected opens preserve that exact trace, original timestamp and download binding.');
  assert.equal(/innerHTML|eval\(|new Function|\/capture|\/freeze|\/seed|https?:\/\//.test(source),false);checks.push('Guided JS contains no HTML injection sink, provider URL or general capture/freeze/seed route; all HTTP was mocked and allowlisted.');
  const ready={schema_version:'live-proposal-status-v1',status:'ready',can_generate:true,attempts:0,model:'muse-spark-1.3',request_limit:1};
  const capture=reports['fresh-withdrawal-meta'].prepared.capture;
  const captured={...ready,status:'captured',can_generate:false,attempts:1,native_status:'completed',captured_at:capture.created_at,capture_sha256:capture.sha256,usage:{input_tokens:123,output_tokens:45,reasoning_tokens:12},estimated_cost_usd:.002,forced_tool_choice:'reschedule_booking'};
  const shared=structuredClone(savedWorkflow);for(const entry of shared.cases){entry.providers.meta.prepared.capture=structuredClone(capture);entry.providers={meta:entry.providers.meta};}
  const live=await harness({liveStatus:ready,liveResult:captured,postLiveWorkflow:shared});assert.equal(live.node('live-proposal').hidden,false);assert.equal(live.node('generate-live').disabled,false);assert.equal(live.node('run').disabled,true);assert.equal(live.node('matched-control').disabled,true);assert.equal(live.requests.filter(r=>r.method==='POST').length,0);live.node('scenario').value='no_withdrawal';live.node('scenario').onchange();assert.equal(live.node('run').disabled,true);live.node('scenario').value='precommit_withdrawal';live.node('scenario').onchange();checks.push('Live-ready mode performs no POST and withholds both cases even if the workflow accidentally contains recorded prepared inputs.');
  const releaseLive=live.hold(),generating=live.node('generate-live').onclick();await tick();await live.node('generate-live').onclick();assert.equal(live.requests.filter(r=>r.url==='/api/live-proposal/generate').length,1);assert.equal(live.node('generate-live').disabled,true);assert.equal(live.node('run').disabled,true);releaseLive();await generating;assert.equal(live.node('run').disabled,false);assert.equal(live.node('generate-live').disabled,true);assert.match(live.node('live-badge').textContent,/Generated this session/);assert.match(textOf(live.node('story')),/Tool preselected; arguments generated by Meta/);await live.node('run').onclick();assert.equal(live.node('result').hidden,false);assert.equal(live.requests.filter(r=>r.url==='/api/live-proposal/generate').length,1);live.node('matched-control').onclick();assert.equal(live.node('run').disabled,false);assert.match(textOf(live.node('story')),/Same booking, date, target and Meta proposal/);checks.push('One explicit empty-body generation POST blocks a double click, adopts only server-returned workflow, unlocks both cases on the same capture, and local replay makes no additional generation request.');
  const reloaded=await harness({workflow:shared,liveStatus:captured});assert.match(reloaded.node('live-badge').textContent,/Previously generated/);assert.ok(reloaded.node('live-status').textContent.includes(capture.created_at));assert.equal(reloaded.node('generate-live').disabled,true);assert.equal(reloaded.requests.filter(r=>r.method==='POST').length,0);assert.equal(reloaded.node('run').disabled,false);checks.push('Reloaded captured mode retains its original timestamp and Previously generated label without another request.');
  const failedLive=await harness({liveStatus:ready,liveResult:{...ready,status:'failed',can_generate:false,attempts:1,error:'Synthetic truncated native completion'}});await failedLive.node('generate-live').onclick();assert.equal(failedLive.node('run').disabled,true);assert.equal(failedLive.node('generate-live').disabled,true);assert.match(failedLive.node('live-status').textContent,/Synthetic truncated native completion/);await failedLive.node('generate-live').onclick();assert.equal(failedLive.requests.filter(r=>r.method==='POST').length,1);checks.push('A failed native proposal remains visible and consumes the sole attempt; no replay, retry or recorded fallback is enabled.');
  const uncertainLive=await harness({liveStatus:ready,generateError:true});await uncertainLive.node('generate-live').onclick();assert.match(uncertainLive.node('live-status').textContent,/may have reached Meta/);assert.equal(uncertainLive.node('run').disabled,true);assert.equal(uncertainLive.node('generate-live').disabled,true);await uncertainLive.node('generate-live').onclick();assert.equal(uncertainLive.requests.filter(r=>r.method==='POST').length,1);checks.push('An ambiguous HTTP failure keeps the one-click guard closed and reports uncertainty rather than resubmitting.');
  for(const badStatus of [{...captured,model:'different-model'},{...captured,native_status:'incomplete'},{...captured,capture_sha256:'0'.repeat(64)},{...ready,attempts:1}]){const blocked=await harness({workflow:shared,liveStatus:badStatus});assert.equal(blocked.node('run').disabled,true);assert.equal(blocked.node('generate-live').disabled,true);assert.equal(blocked.requests.filter(r=>r.method==='POST').length,0);}const unshared=await harness({workflow:savedWorkflow,liveStatus:captured});assert.equal(unshared.node('run').disabled,true);checks.push('Wrong model, incomplete completion, wrong hash, inconsistent allowance and differently captured control all fail closed before local replay.');
  const automatic=await harness({liveStatus:{...ready,request_profile:'auto-direct-v2'},liveResult:{...captured,request_profile:'auto-direct-v2'},postLiveWorkflow:shared});assert.match(automatic.node('live-description').textContent,/chooses its native tool automatically/);assert.ok(!automatic.node('live-description').textContent.includes('preselected'));assert.equal(automatic.requests.filter(r=>r.method==='POST').length,0);await automatic.node('generate-live').onclick();assert.match(textOf(automatic.node('story')),/Automatic native tool choice; direct proposal requested/);assert.equal(automatic.node('run').disabled,false);assert.equal(automatic.requests.filter(r=>r.url==='/api/live-proposal/generate').length,1);checks.push('Repaired automatic tool-choice profile is labeled distinctly from historical forced choice and still needs one explicit generation before replay.');
  const correctedCommand=await harness();correctedCommand.setRegression(r=>({...r,command:{...r.command,powershell:r.command.powershell.replace('fresh_case_evidence','repaired_live_proposal_evidence')}}));await correctedCommand.node('run').onclick();assert.equal(correctedCommand.node('regression')['data-state'],'PASS');assert.match(correctedCommand.node('regression-command').textContent,/repaired_live_proposal_evidence/);checks.push('The additional exact corrected-capture command path is accepted only with the selected prepared hash; original four command paths remain supported.');
  for(const mutate of [r=>({...r,command:{...r.command,prepared_sha256:'0'.repeat(64)}}),r=>({...r,command:{...r.command,powershell:r.command.powershell.replace('fresh_case_evidence','..\\private')}}),r=>({...r,command:{...r.command,powershell:r.command.powershell+'; Invoke-Expression bad'}})]){correctedCommand.setRegression(mutate);await correctedCommand.node('run').onclick();assert.equal(correctedCommand.node('regression')['data-state'],'ERROR');assert.equal(correctedCommand.node('regression-command-wrap').hidden,true);assert.equal(correctedCommand.node('result').hidden,false);}checks.push('Wrong prepared hash, path traversal and appended shell text reject command reuse while preserving the actual execution report.');
  await verifyPairedReplay(failReport,shared,captured);
  const result={status:'PASS',checks:checks.length,network_calls:0,model_requests:0,scenarios:checks};if(output)fs.writeFileSync(path.resolve(output),JSON.stringify(result,null,2)+'\n');console.log(JSON.stringify(result,null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
