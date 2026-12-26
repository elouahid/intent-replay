// Link the shared modules as one graph. TraceEvidence requires TraceChecks
// at evaluation time. A failed download must stop startup before evaluation.
import './trace-checks.js';
import './trace-evidence.js';
import './visual-state.js';
import {Engine} from './runtime/engine.js';
import {session as s, nextSession, lock, save, recordReply, event, evidence} from './case.js';
import {inspectReport, messageText} from './review.js';
import {compareReports, renderComparison, offlineComparison} from './compare.js';
import {scenarios, conditions, advice} from './scenarios.js';
import {archive} from './recordings.js';

if (!globalThis.TraceChecks?.plan || !globalThis.TraceEvidence?.digest || !globalThis.VisualState?.unpack)
  throw Error('Browser evidence checks unavailable');

const $ = id => document.getElementById(id);
const write = (id, value) => { $(id).textContent = value; };
const local = location.pathname === '/local' && location.hostname === '127.0.0.1';
const risks = [...document.querySelectorAll('[data-risk]')];
const params = new URLSearchParams(location.search);
// Older recorded links and the local Qwen demo predate scenario selection.
const defaultRisk = local || params.get('view') === 'recorded' ? scenarios.checkout : scenarios.priority;
let current = Object.hasOwn(scenarios,params.get('scenario')) ? scenarios[params.get('scenario')] : defaultRisk;
let savedScenario = current, restartTarget;
let engine, guide, busy = false, stage = 'edit';
let viewing = false, recording = null, pending;
let device = !local, loader, deviceSession;
let liveRows = [], savedRows = [], activeDigest, loadingSaved;
const downloads = new Set();
let turn = 0;

function progress(text, error = false) {
  $('progress').dataset.error = error;
  write('progress',text);
}
$('fault').onchange = () => write('condition', conditions[$('fault').value].note);
function scenarioURL(item, recorded, condition) {
  const url = new URL(location.pathname,location.origin);
  url.searchParams.set('scenario',item.id);
  if (recorded) url.searchParams.set('view','recorded');
  if (recorded && condition && condition !== item.conditions[0]) url.searchParams.set('case',condition);
  return url;
}
function highlightRisk(condition) {
  const item = viewing ? savedScenario : current;
  for (const button of risks) button.setAttribute('aria-pressed',String(button.dataset.risk === item.id));
  write('introText',item.question);
  write('liveMode',viewing && s.plan ? 'Resume '+current.area.toLowerCase() : 'Live check');
  history.replaceState(null,'',scenarioURL(item,viewing,condition));
}
function showPlan() {
  write('previewField',current.record+' · '+current.field);
  write('previewChange',current.before+' → '+($('expected').value.trim() || '?'));
}
$('expected').addEventListener('input',showPlan);
function configure(item) {
  current = item;
  clearError();
  write('expectedLabel','Expected '+item.field.toLowerCase());
  $('checkout').title = item.record;
  $('fault').replaceChildren(...item.conditions.map(key=>new Option(conditions[key].name+(key==='normal'?'':' · seeded'),key)));
  $('fault').onchange();
  $('expected').value = item.expected;
  $('message').value = item.edit;
  showPlan();
  highlightRisk();
}
for (const button of risks) {
  const item = scenarios[button.dataset.risk];
  button.append(Object.assign(document.createElement('span'),{textContent:item.area}),
    Object.assign(document.createElement('strong'),{textContent:item.title}));
  button.onclick = () => {
    if (busy || item === (viewing ? savedScenario : current)) return;
    if (viewing) return selectRecordings(item);
    if (s.plan) return askRestart(item);
    configure(item);
  };
}
if (local) {
  $('modelChoice').hidden = true;
  $('settings').open = false;
  $('settings').hidden = true;
  $('message').before(Object.assign(document.createElement('p'), {
    className:'muted', textContent:'Local Qwen3.5 2B · Messages stay on this computer.'
  }));
}
function selectDevice(enabled) {
  if (local || busy || s.plan) return;
  clearError();
  device = enabled;
  $('key').value = '';
  $('deviceMode').setAttribute('aria-pressed',String(device));
  $('providerMode').setAttribute('aria-pressed',String(!device));
  $('deviceInfo').hidden = !device;
  $('settings').hidden = device;
  $('settings').open = !device;
  progress(device ? 'Use fictional values only. No real records are changed.' :
    'Choose a provider and enter your own key for this run.');
}
$('deviceMode').onclick = () => { if (!device) selectDevice(true); };
$('providerMode').onclick = () => { if (device) selectDevice(false); };
$('cancelLoad').onclick = () => loader?.abort();
async function prepareDevice() {
  loader = new AbortController();
  const signal = AbortSignal.any([loader.signal,AbortSignal.timeout(150000)]);
  $('loading').hidden = false;
  let previous;
  function update(label,pct) {
    const message = pct == null ? label+'…' : label+' · '+pct+'%';
    if (message === previous || signal.aborted) return;
    previous = message;
    if (pct == null) $('bytes').removeAttribute('value');
    else $('bytes').value = pct;
    progress(message);
  }
  try {
    update('Opening the on-device model');
    const module = await import('./device.js?v=2');
    const ready = await module.loadDevice(signal,update);
    deviceSession = {...ready,client:module.deviceClient};
    write('modelInfo','Model ready. It chooses an action or stops. Replies are constrained to tool readings. The browser computes the verdict.');
    return true;
  } catch {
    progress(loader.signal.aborted ? 'Download canceled. You can retry or view Recorded runs.' :
      'Could not load the browser model. Retry in current Chrome, use a provider key or open Recorded runs. No request was sent to a provider.',true);
    return false;
  } finally {
    $('loading').hidden = true;
    loader = null;
  }
}
let selectedRouter = $('router').value;
$('router').onchange = () => {
  if ($('router').value === selectedRouter) return;
  selectedRouter = $('router').value;
  $('key').value = '';
  $('model').value = selectedRouter.includes('otari') ? 'alibaba/qwen3.8-flash' : 'nvidia/nemotron-3.5-lightning:free';
  progress('Router changed. Check model availability and enter the matching key.');
};

function renderReplies(replies) {
  $('answers').hidden = !replies.length;
  $('replies').replaceChildren(...replies.map(reply => {
    const box = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = reply.stage === 'edit' ? 'Draft reply · before Save' : 'Interpretation · after Save';
    const p = document.createElement('p');
    // Keep markup inert. Only render paired bold markers as emphasis.
    messageText(reply.text).split(/\*\*([^*\n]+)\*\*/g).forEach((part,i)=>{
      p.append(i%2 ? Object.assign(document.createElement('b'),{textContent:part}) : part);
    });
    box.append(title,p);
    return box;
  }));
}

function meaning(d) {
  switch (d.result?.status) {
    case 'MATCH': return 'The expected value was visible at Save and after reopening.';
    case 'MISMATCH': return 'The reopened value differs from the locked expectation. The cause is unverified.';
    case 'INCOMPLETE': return d.after == null ? 'No stable reopened value was available. Persistence is unverified.' :
      'The readings at Save and after reopening could not confirm the same change.';
  }
  if (d.checked && !d.saveReturned) return 'Save was attempted. Its outcome is unknown.';
  if (d.saveReturned) return 'Save returned. No comparison has been recorded yet.';
  if (d.edited) return 'Draft only. The change has not been saved or verified.';
  if (d.plan) return 'The expectation is locked. No edit has been confirmed.';
  return 'The browser compares the value at Save with two readings from the reopened record.';
}

function renderProof(d) {
  const status = d.result?.status;
  const badge = status ?? (d.opening ? 'Reading…' : d.checked ? 'Unverified' : d.edited ? 'Draft' : d.plan ? 'Locked' : 'Ready');
  write('badge', badge);
  $('proof').dataset.status = $('badge').dataset.status = status || '';
  write('proofTitle', viewing ? 'Recorded evidence' : 'Browser evidence');
  $('stage').hidden = viewing;
  $('placeholder').hidden = !!d.plan;
  write('locked',d.plan?.expected ?? '—');
  write('before',d.plan ? d.before ?? 'Unavailable' : '—');
  write('atReply',d.edited && d.replies.some(r=>r.stage === 'edit') ? d.atReply ?? 'Unavailable' : '—');
  write('action', d.saveReturned ? (viewing ? 'Automation clicked Save' : 'Save clicked') :
    d.checked ? 'Save attempted' : 'No save');
  write('live', d.checked ? d.live ?? 'Unavailable' : '—');
  write('after', status ? d.after ?? 'Unavailable' : '—');
  write('meaning',meaning(d));
  $('advice').hidden = !status;
  write('advice',status ? advice(d) : '');
  $('missingNote').hidden = !(status === 'INCOMPLETE' && d.after == null);
  renderReplies(d.replies);
  $('events').replaceChildren(...d.events.map(row => {
    const item = document.createElement('li');
    item.textContent = [new Date(row.at).toISOString().slice(11,23) + ' UTC',row.actor,row.action,row.value].filter(v=>v!=null).join(' · ');
    return item;
  }));
  $('log').hidden = !d.events.length;
  $('export').disabled = busy || !d.plan;
}

function render() {
  if (viewing) return;
  const done = !!s.result;
  for (const button of risks) button.disabled = busy;
  $('recordedMode').disabled = busy;
  $('new').hidden = !s.plan;
  $('new').disabled = busy;
  $('send').disabled = busy || done || stage === 'restart';
  const next = nextCondition();
  $('continue').hidden = !next;
  $('send').hidden = !!next;
  if (next) {
    write('nextHint','The next case keeps the same value and requests. Review the new draft before clicking Save again.');
    write('nextCase','Start '+conditions[next].name.toLowerCase()+' draft →');
  }
  write('step',done ? 'Complete' : stage === 'restart' ? 'Interrupted' : stage === 'edit' ? '1 of 2 · Draft' : '2 of 2 · Check');
  write('send', busy ? 'Working…' : done ? 'Check complete' : stage === 'restart' ? 'Start a new run above' :
    stage === 'edit' ? (s.plan ? 'Retry draft request' : 'Lock & ask agent') :
    s.saveReturned ? 'Retry verification only' : 'Save & ask agent to verify');
  for (const id of ['expected','fault','router','model','key','deviceMode','providerMode']) $(id).disabled = busy || !!s.plan;
  $('message').disabled = busy || done || stage === 'restart';
  $('message').readOnly = liveRows.length > 0;
  $('jump').hidden = !s.plan || busy;
  $('jumpComparison').hidden = !done || busy || liveRows.length < 2;
  renderProof(s);
}
document.addEventListener('casechange',render);

function nextCondition() {
  if (busy || !device || !s.result || liveRows.at(-1)?.data.id !== s.id) return null;
  return current.conditions.find(fault=>!(fault==='downgrade' && s.plan.expected==='P2 High') &&
    !liveRows.some(row=>row.data.fault === fault));
}

function download(body,name,type='application/json') {
  const a = document.createElement('a');
  a.download = 'intent-replay-'+name;
  a.href = URL.createObjectURL(new Blob([body],{type}));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
function downloadRow(row,recorded) {
  download(row.body,(recorded ? 'recorded-' : '')+row.data.id+'.json');
  if (!recorded) downloads.add(row.sha256);
}

function displayComparison() {
  const recorded = viewing;
  const rows = recorded ? savedRows : liveRows;
  const single = rows.length === 1;
  const visible = rows.length > 1 || (single && rows[0].data.id !== s.id);
  $('comparison').hidden = !visible;
  $('comparisonBody').replaceChildren();
  $('report').hidden = rows.length < 2;
  write('reportNotice','');
  $('compareSaved').setAttribute('aria-expanded',String(recorded && visible));
  write('compareSaved',recorded && visible ? 'Hide comparison' : 'Compare all three recordings');
  if (!visible) return;
  write('comparisonTitle',recorded ? 'Recorded runs · Read only' :
    single ? 'Previous live run' : 'Completed live runs · '+rows.length);
  renderComparison($('comparisonBody'),rows,row=>downloadRow(row,recorded));
  if (!recorded && rows.at(-1).data.id !== s.id) {
    write('reportNotice','Your current run is separate. It will appear here after its evidence checks pass.');
  }
}

$('report').onclick = () => {
  const rows = viewing ? savedRows : liveRows;
  if (rows.length < 2) return;
  const kind = viewing ? 'recorded' : 'live';
  download(offlineComparison(rows,viewing),kind+'-'+rows.at(-1).data.id+'.html','text/html;charset=utf-8');
  if (!viewing) for (const row of rows) downloads.add(row.sha256);
  write('reportNotice','Download requested for '+rows.length+' separate '+kind+' runs. Open the HTML file offline to inspect each report.');
};

function switchMode(recorded,condition) {
  viewing = recorded;
  highlightRisk(condition);
  $('setup').hidden = recorded;
  $('recorded').hidden = !recorded;
  $('new').hidden = recorded || !s.plan;
  $('liveMode').setAttribute('aria-pressed',String(!recorded));
  $('recordedMode').setAttribute('aria-pressed',String(recorded));
  $('answers').open = $('log').open = false;
  write('exportStatus','');
  pending?.abort();
  loadingSaved?.abort();
  savedRows = [];
  $('compareSaved').disabled = false;
  $('savedError').hidden = true;
  displayComparison();
  recording = null;
  $('export').disabled = true;
  $('proof').hidden = recorded;
  $('answers').hidden = $('log').hidden = recorded;
}
async function recordingText(url,signal) {
  // Retry only a failed read. A canceled selection or invalid evidence must
  // never be treated as a transient network failure.
  for (let attempt=0; attempt<2; attempt++) {
    let response;
    try {
      response = await fetch(url, {credentials:'omit', cache:attempt?'reload':'default',
        signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])});
      if (response.ok) return await response.text();
    } catch (error) {
      if (signal.aborted || attempt) throw error;
      continue;
    }
    if (attempt || response.status<500) throw Error('Recorded file unavailable');
  }
}
async function readRecording(fault,signal) {
  const item = savedScenario;
  const file = (item.id === 'checkout' ? '' : item.id+'-')+fault;
  const body = await recordingText(new URL('./recordings/'+file+'.json',import.meta.url),signal);
  const {data,sha256} = JSON.parse(body);
  if (data.fault !== fault || data.plan.name !== item.name || !sha256 || sha256 !== archive[item.id]?.[fault]) throw Error('Wrong recording');
  return body;
}
function selectRecordings(item,condition) {
  savedScenario = item;
  $('savedChoices').replaceChildren(...item.conditions.map(key=>{
    const button = document.createElement('button');
    button.dataset.case = key;
    button.textContent = conditions[key].name;
    button.append(Object.assign(document.createElement('span'),{textContent:conditions[key].note}));
    button.onclick = () => showRecording(key);
    return button;
  }));
  return showRecording(item.conditions.includes(condition) ? condition : item.conditions[0]);
}
async function showRecording(fault) {
  if (busy || !savedScenario.conditions.includes(fault)) return;
  switchMode(true,fault);
  for (const b of $('savedChoices').children) b.setAttribute('aria-pressed',String(b.dataset.case === fault));
  write('recordMeta','');
  $('recordJump').hidden = true;
  write('recordStatus','Checking the recorded observations…');
  pending = new AbortController();
  const {signal} = pending;
  try {
    const body = await readRecording(fault,signal);
    const report = JSON.parse(body);
    const d = report.data;
    if (!await inspectReport(report,VisualState,TraceEvidence)) throw Error('Unverified recording');
    if (signal.aborted) return;
    renderProof(d);
    write('recordStatus',d.result.status+' · '+d.plan.name+'\n'+d.live+' at Save → '+(d.after ?? 'Unavailable')+' on reopening');
    write('recordMeta',[new Date(d.started).toISOString().slice(0,10)+' UTC',d.route.endpoint==='browser://wllama'?'On device':'OpenRouter',d.route.model,'Recomputed from saved readings'].join(' · '));
    $('recordJump').hidden = false;
    recording = body;
    $('proof').hidden = false;
  } catch {
    if (signal.aborted) return;
    write('recordStatus','This report could not be loaded or verified. Select a run to retry.');
  }
}
$('compareSaved').onclick = async () => {
  if (!viewing) return;
  if (savedRows.length) {
    savedRows = [];
    displayComparison();
    return;
  }
  loadingSaved = new AbortController();
  const {signal} = loadingSaved;
  $('compareSaved').disabled = true;
  $('savedError').hidden = true;
  try {
    const bodies = await Promise.all(savedScenario.conditions.map(key=>readRecording(key,signal)));
    const rows = await compareReports(bodies,true,VisualState,TraceEvidence);
    if (signal.aborted) return;
    savedRows = rows;
    displayComparison();
    $('comparison').scrollIntoView({block:'nearest'});
  } catch {
    if (signal.aborted) return;
    write('savedError','Could not verify all three recordings together. Inspect each report separately.');
    $('savedError').hidden = false;
  } finally {
    if (!signal.aborted) $('compareSaved').disabled = false;
  }
};
$('recordedMode').onclick = () => { if (!viewing) selectRecordings(current); };
$('liveMode').onclick = () => {
  if (!viewing) return;
  if (!s.plan && current !== savedScenario) configure(savedScenario);
  switchMode(false);
  render();
};

function askRestart(item) {
  restartTarget = item;
  write('resetTitle',item === current ? 'Start a new run?' : 'Switch to '+item.title.toLowerCase()+'?');
  $('reset').showModal();
}
function restart(item) {
  history.replaceState(null,'',scenarioURL(item,false));
  location.reload();
}
$('new').onclick = () => {
  if (activeDigest && downloads.has(activeDigest) && liveRows.every(r=>downloads.has(r.sha256))) restart(current);
  else askRestart(current);
};
$('discardRun').onclick = () => restart(restartTarget);
$('export').onclick = async () => {
  if (busy || (viewing ? !recording : !s.plan)) return;
  const example = recording, runId = s.id, atTurn = turn;
  try {
    const body = example ?? JSON.stringify(await evidence(),null,2);
    if (atTurn !== turn || example !== recording || runId !== s.id || busy || !!example !== viewing) return;
    const report = JSON.parse(body);
    downloadRow({...report,body},!!example);
    if (!example && (!activeDigest || activeDigest === report.sha256)) activeDigest = report.sha256;
    $('exportStatus').dataset.error = false;
    write('exportStatus','Download requested. Check your downloads before leaving.');
  } catch {
    $('exportStatus').dataset.error = true;
    write('exportStatus','Could not prepare the download. Keep this page open and retry.');
  }
};

function observe({detail:d}) {
  if (d.phase === 'start' && d.kind === 'tool') event('runtime', 'Tool requested', d.tool);
  if (d.phase === 'end' && d.kind === 'model_call') {
    s.calls.push({at:Date.now(), model:d.respModel ?? null, mock:d.mock ?? null,
      tools:d.toolCalls ?? [], ...(d.deviceOutput ? {deviceOutput:d.deviceOutput} : {}),
      ...(d.httpStatus ? {httpStatus:d.httpStatus} : {}), prompt:d.usage?.prompt_tokens ?? null, generated:d.usage?.completion_tokens ?? null});
    if (d.deviceOutput) {
      const action = ['apply','check','stop'].includes(d.deviceOutput) ?
        'Model chose '+d.deviceOutput : 'Model replied';
      event('runtime',action,d.respModel);
    } else event('runtime', d.finishReason || 'Request ended', d.respModel ?? null);
  }
}
async function loadNetwork(config) {
  // A project site can live under /intent-replay/ rather than the host root.
  const next = new Engine({...config, originUrl:new URL('./', import.meta.url).href,
    sandboxWorkerUrl:new URL('./runtime/sandbox-worker.js', import.meta.url).href});
  next.onConsent = async () => 'decline';
  const {network} = await next.loadTop();
  return {next,network};
}
async function connect(prepared) {
  const config = device ? {} : local ? {routerOverride:location.origin+'/v1', byokKey:'local-only', modelOverride:'qwen3.5-2b-q4_k_m'} :
    {routerOverride:$('router').value, byokKey:$('key').value.trim(), modelOverride:$('model').value.trim()};
  const loaded = await (prepared ?? loadNetwork(config));
  if (loaded.error) throw loaded.error;
  const {next,network} = loaded;
  next.trace.addEventListener('event', observe);
  guide = network.getAgentSpec('change_guide');
  if (device) {
    next.top.llm = deviceSession.client(deviceSession.model,next.trace);
    s.route = deviceSession.route;
  } else {
    s.route = {endpoint:config.routerOverride, model:config.modelOverride};
  }
  engine = next;
  event('runtime', 'Network loaded', s.route.model);
}

// Offer only a subset of the published guide's tools for the current operation.
// The site actions independently enforce their preconditions, even for an invalid request.
async function askGuide(question) {
  const available = guide.tools;
  const allowed = s.saveReturned ? 'evidence_reader' : 'website_apply_edit';
  if (!available.includes(allowed)) throw Error('The network lacks the required operation');
  guide.tools = [allowed];
  try {
    engine.resetHistory();
    event('visitor', 'Sent to change guide', question);
    return (await engine.run(question)).trim();
  } finally {
    guide.tools = available;
  }
}

function clearError() {
  const previous = document.querySelector('[aria-errormessage="fieldError"]');
  if (!previous) return;
  previous.removeAttribute('aria-invalid');
  previous.removeAttribute('aria-errormessage');
  $('fieldError').hidden = true;
  progress('Check the request and continue.');
}
$('setup').addEventListener('input',e=>{
  if (e.target.hasAttribute('aria-invalid') || e.target.id === 'router') clearError();
});
function invalid(id,text) {
  if (id === 'key' || id === 'model') $('settings').open = true;
  const field = $(id);
  field.setAttribute('aria-invalid','true');
  field.setAttribute('aria-errormessage','fieldError');
  (field.closest('label') || field).after($('fieldError'));
  write('fieldError',text);
  $('fieldError').hidden = false;
  progress(text,true);
  field.focus();
}
function requestError(error) {
  const status = error?.code === 'LLM_HTTP_ERROR' ? error.status : null;
  if (status === 401 || status === 403) return 'The provider rejected access. Check your key and router.';
  if (status === 402) return 'This model requires credit. Check the model and your account limits.';
  if (status === 404) return 'No provider route was found. Check the model ID and access for this key.';
  if (status === 429) return 'The provider rate limit was reached. Wait before retrying.';
  return status ? 'The provider returned HTTP ' + status + '.' : 'The request or observation was interrupted.';
}

async function send() {
  if (viewing || busy || stage === 'restart' || s.result) return;
  clearError();
  const expected = $('expected').value.trim();
  $('expected').value = expected;
  const question = $('message').value.trim();
  if (!expected || expected === current.before)
    return invalid('expected','Choose a value different from '+current.before+'.');
  if ($('fault').value === 'downgrade' && expected === 'P2 High')
    return invalid('expected','P2 High is the seeded wrong value. Try P1 Critical or use the normal save.');
  if (!local && !device && !$('model').value.trim()) return invalid('model','Enter a model ID that supports tools and streaming.');
  if (!local && !device && !$('key').value.trim()) return invalid('key','Enter your provider key, or choose On this device for a live check without a key.');
  if (!question) return invalid('message','Enter a request for the change guide.');
  busy = true;
  turn++;
  activeDigest = null;
  write('exportStatus','');
  $('answers').open = false;
  render();
  try {
    // Only static network definitions are prepared concurrently. The model,
    // tools and evidence remain disconnected until the record is locked.
    const prepared = device && !engine ? loadNetwork({}).catch(error=>({error})) : null;
    if (device && !deviceSession && !await prepareDevice()) return;
    progress('Opening the '+current.record.toLowerCase()+'…');
    if (!s.plan) await lock(expected, $('fault').value,current.id);
    if (!engine) await connect(prepared);
    if (stage === 'verify' && !s.saveReturned) await save();
    progress(stage === 'edit' ? 'Waiting for the draft reply…' : 'Waiting for the evidence reader…');
    const reply = await askGuide(question);
    if (!reply) throw Error('Missing agent reply');
    recordReply(reply, stage);
    if (s.result) {
      progress(s.result.status + ' · ' + meaning(s));
    } else if (stage === 'edit' && s.edited) {
      stage = 'verify';
      $('settings').open = false;
      $('message').value = liveRows[0]?.questions[1] ?? (device ? current.verify :
        'Ask the evidence reader to check the saved label. Explain the comparison in one plain sentence.');
      progress('Draft only. Review the label before saving. No verification has run.');
    } else {
      progress(s.saveReturned ? 'No comparison was recorded. Retry verification without saving again.' :
        'No draft edit was observed. Ask the guide to apply the locked value and retry.', true);
    }
  } catch (error) {
    const reason = requestError(error);
    event('runtime','Request or capture interrupted',reason);
    if (s.result) {
      progress(s.result.status + ' · Browser comparison recorded. The agent explanation was interrupted.');
    } else if (!s.before || (s.edited && !s.saveReturned)) {
      stage = 'restart';
      progress((!s.before ? 'The initial record could not be read. Check browser storage.' :
        s.checked ? 'The Save outcome is unknown.' : 'The draft reply was interrupted before Save.') +
        ' Download any partial evidence and start a new run.',true);
    } else {
      progress(reason + (s.saveReturned ? ' Retry verification without saving again.' :
        ' Retry or select New run to change settings.'),true);
    }
  } finally {
    if (device && s.result) {
      try {
        const body = JSON.stringify(await evidence(),null,2);
        liveRows = await compareReports([...liveRows.map(r=>r.body),body],false,VisualState,TraceEvidence);
        activeDigest = liveRows.at(-1).sha256;
        $('seriesNotice').hidden = true;
      } catch {
        write('seriesNotice','This run could not be compared under the same conditions. Download its individual report before starting over.');
        $('seriesNotice').hidden = false;
      }
      displayComparison();
    }
    busy = false;
    render();
  }
}
$('send').onclick = send;
$('nextCase').onclick = async () => {
  const fault = nextCondition();
  if (!fault || viewing) return;
  const first = liveRows[0];
  engine.trace.removeEventListener('event',observe);
  engine = guide = null;
  nextSession();
  stage = 'edit';
  $('fault').value = fault;
  $('fault').onchange();
  $('expected').value = first.data.plan.expected;
  $('message').value = first.questions[0];
  $('log').open = false;
  displayComparison();
  await send();
  if (!viewing && stage === 'verify') $('send').focus({preventScroll:true});
};
configure(current);
render();
if (params.get('view') === 'recorded') selectRecordings(current,params.get('case'));
export const ready = true;
