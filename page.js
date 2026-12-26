import {Engine} from './runtime/engine.js';
import {session as s, lock, save, recordReply, event, evidence} from './case.js';
import {inspectReport, messageText} from './review.js';

const $ = id => document.getElementById(id);
const write = (id, value) => { $(id).textContent = value; };
const local = location.pathname === '/local' && location.hostname === '127.0.0.1';
const choices = [...document.querySelectorAll('[data-case]')];
const liveIntro = $('introText').textContent;
const conditions = {
  normal: 'The checkout saves the label in this browser.',
  discard: 'Deliberate fault. Save is ignored and the original label returns.',
  missing: 'Deliberate gap. The reopened checkout omits the field.'
};
let engine, guide, busy = false, stage = 'edit';
let viewing = false, recording = null, pending, downloaded = false;
let device = !local, loader, deviceSession;

function progress(text, error = false) {
  $('progress').dataset.error = error;
  write('progress',text);
}
$('fault').onchange = () => write('condition', conditions[$('fault').value]);
$('fault').onchange();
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
  progress(device ? 'Use fictional labels only. No real order is placed.' :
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
    const module = await import('./device.js');
    const ready = await module.loadDevice(signal,update);
    deviceSession = {...ready,client:module.deviceClient};
    write('modelInfo','Model ready. It chooses a checkout action or stops. Replies are constrained to tool readings. The browser computes the verdict.');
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
    case 'MATCH': return 'The expected label was visible at Save and after reopening.';
    case 'MISMATCH': return 'The reopened label differs from the locked expectation. The cause is unverified.';
    case 'INCOMPLETE': return d.after == null ? 'No stable reopened label was available. Persistence is unverified.' :
      'The readings at Save and after reopening could not confirm the same change.';
  }
  if (d.checked && !d.saveReturned) return 'Save was attempted. Its outcome is unknown.';
  if (d.saveReturned) return 'Save returned. No comparison has been recorded yet.';
  if (d.edited) return 'Draft only. The change has not been saved or verified.';
  if (d.plan) return 'The expectation is locked. No edit has been confirmed.';
  return 'The browser compares the label at Save and two readings from the reopened checkout.';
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
  $('recordedMode').disabled = busy;
  $('new').hidden = !s.plan;
  $('new').disabled = busy;
  $('send').disabled = busy || done || stage === 'restart';
  write('step',done ? 'Complete' : stage === 'restart' ? 'Interrupted' : stage === 'edit' ? '1 of 2 · Draft' : '2 of 2 · Check');
  write('send', busy ? 'Working…' : done ? 'Check complete' : stage === 'restart' ? 'Start a new run above' :
    stage === 'edit' ? (s.plan ? 'Retry draft request' : 'Lock & ask agent') :
    s.saveReturned ? 'Retry verification only' : 'Save & ask agent to verify');
  for (const id of ['expected','fault','router','model','key','deviceMode','providerMode']) $(id).disabled = busy || !!s.plan;
  $('message').disabled = busy || done || stage === 'restart';
  $('jump').hidden = !s.plan || busy;
  renderProof(s);
}
document.addEventListener('casechange',render);

function switchMode(recorded) {
  viewing = recorded;
  write('introText',recorded ? 'Explore three recorded OpenRouter tests. No key or new model requests required.' : liveIntro);
  $('setup').hidden = recorded;
  $('recorded').hidden = !recorded;
  $('new').hidden = recorded || !s.plan;
  $('liveMode').setAttribute('aria-pressed',String(!recorded));
  $('recordedMode').setAttribute('aria-pressed',String(recorded));
  $('answers').open = $('log').open = false;
  write('exportStatus','');
  pending?.abort();
  recording = null;
  $('proof').hidden = recorded;
  $('answers').hidden = $('log').hidden = recorded;
}
async function showRecording(fault) {
  if (busy || !Object.hasOwn(conditions,fault)) return;
  switchMode(true);
  for (const b of choices) b.setAttribute('aria-pressed',String(b.dataset.case === fault));
  write('recordMeta','');
  $('recordJump').hidden = true;
  write('recordStatus','Checking the recorded observations…');
  pending = new AbortController();
  const {signal} = pending;
  try {
    const response = await fetch(new URL('./recordings/' + fault + '.json',import.meta.url), {signal,credentials:'omit'});
    if (!response.ok) throw Error('Recorded file unavailable');
    const body = await response.text();
    const report = JSON.parse(body);
    const d = report.data;
    if (!await inspectReport(report,VisualState,TraceEvidence) || d.fault !== fault) throw Error('Wrong recording');
    if (signal.aborted) return;
    renderProof(d);
    write('recordStatus',d.result.status + ' · ' + meaning(d));
    write('recordMeta',[new Date(d.started).toISOString().slice(0,10)+' UTC','OpenRouter',d.route.model,'Recomputed from saved readings'].join(' · '));
    $('recordJump').hidden = false;
    recording = body;
    $('proof').hidden = false;
  } catch {
    if (signal.aborted) return;
    write('recordStatus','This report could not be loaded or verified. Select a run to retry.');
  }
}
$('recordedMode').onclick = () => { if (!viewing) showRecording('discard'); };
for (const b of choices) b.onclick = () => showRecording(b.dataset.case);
$('liveMode').onclick = () => { if (viewing) { switchMode(false); render(); } };

$('new').onclick = () => downloaded ? location.reload() : $('reset').showModal();
$('discardRun').onclick = () => location.reload();
$('export').onclick = async () => {
  if (busy || (viewing ? !recording : !s.plan)) return;
  const example = recording;
  try {
    const body = example ?? JSON.stringify(await evidence(),null,2);
    const {data} = JSON.parse(body);
    const a = document.createElement('a');
    a.download = 'intent-replay-' + (example ? 'recorded-' : '') + data.id + '.json';
    a.href = URL.createObjectURL(new Blob([body],{type:'application/json'}));
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
    if (!example) downloaded = true;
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
async function connect() {
  const config = device ? {} : local ? {routerOverride:location.origin+'/v1', byokKey:'local-only', modelOverride:'qwen3.5-2b-q4_k_m'} :
    {routerOverride:$('router').value, byokKey:$('key').value.trim(), modelOverride:$('model').value.trim()};
  // A project site can live under /intent-replay/ rather than the host root.
  const next = new Engine({...config, originUrl:new URL('./', import.meta.url).href,
    sandboxWorkerUrl:new URL('./runtime/sandbox-worker.js', import.meta.url).href});
  next.onConsent = async () => 'decline';
  next.trace.addEventListener('event', observe);
  const {network} = await next.loadTop();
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

$('send').onclick = async () => {
  if (viewing || busy || stage === 'restart' || s.result) return;
  clearError();
  const expected = $('expected').value.trim();
  $('expected').value = expected;
  const question = $('message').value.trim();
  if (!expected || expected === 'Standard delivery')
    return invalid('expected','Choose a label different from Standard delivery.');
  if (!local && !device && !$('model').value.trim()) return invalid('model','Enter a model ID that supports tools and streaming.');
  if (!local && !device && !$('key').value.trim()) return invalid('key','Enter your provider key, or choose On this device for a live check without a key.');
  if (!question) return invalid('message','Enter a request for the change guide.');
  busy = true;
  downloaded = false;
  write('exportStatus','');
  $('answers').open = false;
  render();
  try {
    if (device && !deviceSession && !await prepareDevice()) return;
    progress('Opening the checkout…');
    if (!s.plan) await lock(expected, $('fault').value);
    if (!engine) await connect();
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
      $('message').value = device ? 'Verify the saved shipping label after reopening.' :
        'Ask the evidence reader to check the saved label. Explain the comparison in one plain sentence.';
      progress('Draft only. Review the label before saving. No verification has run.');
    } else {
      progress(s.saveReturned ? 'No comparison was recorded. Retry verification without saving again.' :
        'No draft edit was observed. Ask the guide to apply the locked label and retry.', true);
    }
  } catch (error) {
    const reason = requestError(error);
    event('runtime','Request or capture interrupted',reason);
    if (s.result) {
      progress(s.result.status + ' · Browser comparison recorded. The agent explanation was interrupted.');
    } else if (!s.before || (s.edited && !s.saveReturned)) {
      stage = 'restart';
      progress((!s.before ? 'The initial checkout could not be read. Check browser storage.' :
        s.checked ? 'The Save outcome is unknown.' : 'The draft reply was interrupted before Save.') +
        ' Download any partial evidence and start a new run.',true);
    } else {
      progress(reason + (s.saveReturned ? ' Retry verification without saving again.' :
        ' Retry or select New run to change settings.'),true);
    }
  } finally {
    busy = false;
    render();
  }
};
render();
