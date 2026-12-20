import {Engine} from './runtime/engine.js';
import {session as s, lock, save, recordReply, event, evidence} from './case.js';

const $ = id => document.getElementById(id);
const local = location.pathname === '/local' && location.hostname === '127.0.0.1';
let engine, busy = false, stage = 'edit';
const show = v => v ?? 'Unavailable';
const write = (id, value) => { $(id).textContent = value; };
const conditions = {
  normal: 'The checkout saves in this browser. Use a made-up label.',
  discard: 'Deliberate fault. The checkout ignores Save and reopens with the original label.',
  missing: 'Deliberate gap. The reopened checkout omits the delivery field.'
};
function describe() {
  write('condition', conditions[$('fault').value]);
}
describe();
$('fault').onchange = describe;
if (local) {
  $('settings').open = false;
  $('settings').hidden = true;
  $('message').before(Object.assign(document.createElement('p'), {
    className:'muted', textContent:'Local Qwen3.5 2B · Messages stay on this computer.'
  }));
}
let selectedRouter = $('router').value;
$('router').onchange = () => {
  if ($('router').value === selectedRouter) return;
  selectedRouter = $('router').value;
  $('key').value = '';
  $('model').value = $('router').value.includes('otari') ? 'alibaba/qwen3.8-flash' : '';
};
function render() {
  const status = s.result?.status;
  const badge = status ?? (s.opening ? 'Reading…' : s.saveReturned ? 'Unverified' : s.edited ? 'Draft' : s.plan ? 'Locked' : 'Ready');
  write('badge', badge);
  $('badge').dataset.status = status || '';
  $('placeholder').hidden = !!s.plan;
  write('locked', s.plan?.expected ?? '—');
  if (s.plan) write('before', show(s.before));
  if (s.replies.some(r => r.stage === 'edit')) write('atReply', show(s.atReply));
  if (s.checked) {
    write('action', s.saveReturned ? 'Save clicked' : 'Save attempted');
    write('live', show(s.live));
  }
  if (s.saveReturned && !status) write('meaning','No verified result yet. An agent reply alone cannot confirm what survived reopening.');
  if (status) {
    write('after', show(s.after));
    write('meaning', {
      MATCH:'The label at Save and the reopened label both match the expectation.',
      MISMATCH:'The reopened label differs from the expectation. This check cannot establish the cause.',
      INCOMPLETE:'A stable comparison is unavailable. Missing or conflicting evidence cannot confirm the change.'
    }[status]);
  }
  $('replies').replaceChildren(...s.replies.map(reply => {
    const box = document.createElement('div');
    const label = document.createElement('strong');
    label.textContent = reply.stage === 'edit' ? 'Agent · draft reply' : 'Agent · interpretation';
    const p = document.createElement('p');
    p.textContent = reply.text;
    box.append(label,p);
    return box;
  }));
  $('events').replaceChildren(...s.events.map(row => {
    const item = document.createElement('li');
    item.textContent = [new Date(row.at).toISOString().slice(11,23) + ' UTC',row.actor,row.action,row.value].filter(v=>v!=null).join(' · ');
    return item;
  }));
  $('new').disabled = busy || !s.plan;
  $('export').disabled = busy || !s.plan;
  $('send').disabled = busy || !!status || stage === 'restart';
  write('send', busy ? 'Working…' : status ? 'Check complete' : stage === 'restart' ? 'Start a new run above' :
    stage === 'edit' ? (s.plan ? 'Retry draft request' : 'Lock & ask agent') :
    s.saveReturned ? 'Retry verification only' : 'Save & ask agent to verify');
  for (const id of ['expected','fault','router','model','key']) $(id).disabled = busy || !!s.plan;
  $('message').disabled = busy || !!status || stage === 'restart';
}
document.addEventListener('casechange',render);
$('new').onclick = () => location.reload();
$('export').onclick = async () => {
  const a = document.createElement('a');
  a.download = 'intent-replay-' + s.id + '.json';
  a.href = URL.createObjectURL(new Blob([JSON.stringify(await evidence(),null,2)],{type:'application/json'}));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};

function observe({detail:d}) {
  if (d.phase === 'start' && d.kind === 'tool') event('runtime', 'Tool requested', d.tool);
  if (d.phase === 'end' && d.kind === 'model_call') {
    s.calls.push({at:Date.now(), model:d.respModel ?? null, mock:d.mock ?? null,
      tools:d.toolCalls ?? [], prompt:d.usage?.prompt_tokens ?? null, generated:d.usage?.completion_tokens ?? null});
    event('runtime', d.finishReason || 'Request ended', d.respModel ?? null);
  }
}
async function connect() {
  const config = local ? {routerOverride:location.origin+'/v1', byokKey:'local-only', modelOverride:'qwen3.5-2b-q4_k_m'} :
    {routerOverride:$('router').value, byokKey:$('key').value.trim(), modelOverride:$('model').value.trim()};
  // A project site can live under /intent-replay/ rather than the host root.
  const next = new Engine({...config, originUrl:new URL('./', import.meta.url).href,
    sandboxWorkerUrl:new URL('./runtime/sandbox-worker.js', import.meta.url).href});
  next.onConsent = async () => 'decline';
  next.trace.addEventListener('event', observe);
  await next.loadTop();
  s.route = {endpoint:config.routerOverride, model:config.modelOverride};
  engine = next;
  event('runtime', 'Network loaded', config.modelOverride);
}
$('send').onclick = async () => {
  if (busy || stage === 'restart' || s.result) return;
  const expected = $('expected').value.trim();
  $('expected').value = expected;
  const question = $('message').value.trim();
  if (!question || !expected || expected === 'Standard delivery')
    return write('progress','Enter a new label and an agent request.');
  if (!local && (!$('key').value.trim() || !$('model').value.trim()))
    return write('progress','Choose your model and enter its provider key before sending.');
  busy = true;
  render();
  try {
    if (!s.plan) await lock(expected, $('fault').value);
    if (!engine) await connect();
    if (stage === 'verify' && !s.saveReturned) await save();
    // No draft assertion in the verifier's context. Each request starts from the case.
    engine.resetHistory();
    write('progress',stage === 'edit' ? 'Waiting for the draft reply…' : 'Waiting for the evidence reader…');
    event('visitor', 'Sent to change guide', question);
    const reply = (await engine.run(question)).trim();
    if (!reply) throw Error('Missing agent reply');
    recordReply(reply, stage);
    if (s.result) {
      write('progress','Read the browser evidence alongside the reply. Export before starting over.');
    } else if (stage === 'edit' && s.edited) {
      stage = 'verify';
      $('message').value = 'Call evidence_reader now to verify the saved label. Report only the returned result.';
      write('progress','Check the draft. Save it below to request an independent comparison.');
    } else {
      write('progress','No check completed. Ask the agent to ' + (s.saveReturned ? 'verify the saved label.' : 'apply the locked edit.'));
    }
  } catch {
    event('runtime','Request or capture interrupted');
    if ((!s.before || s.edited && !s.saveReturned) && !s.result) stage = 'restart';
    write('progress',s.result ? 'Comparison recorded. The agent explanation was interrupted.' :
      stage === 'restart' ? 'Interrupted. Outcome unknown. Export the partial record and start a new run. No edit will repeat automatically.' :
      s.saveReturned ? 'The request failed. Retry verification without saving again.' :
      'Request failed. Retry or start a new run to check your model settings.');
  } finally {
    busy = false;
    render();
  }
};
render();
