// Test driver. No localStorage access, model inference or parsing of assistant prose.
import {scenarios, scenarioOf} from './scenarios.js';
const frame = () => document.querySelector('#checkout');
const now = () => Date.now();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = text => TraceEvidence.digest(new TextEncoder().encode(text));
const changed = () => document.dispatchEvent(new Event('casechange'));

const freshSession = () => ({
  id: crypto.randomUUID().replaceAll('-', ''), started: now(), events: [], calls: [],
  plan: null, before: null, atReply: null, live: null, after: null, result: null,
  edited: false, saveReturned: false, opening: false, replies: []
});
export let session = freshSession();

// Start an independent record. Do not carry any tool, reply or browser evidence
// forward. The page retains the completed export separately.
export function nextSession() {
  if (!session.result || session.opening) throw Error('The current check is unfinished');
  session = freshSession();
  const previous = frame();
  const blank = previous.cloneNode(false);
  blank.removeAttribute('src');
  previous.replaceWith(blank);
}

export function event(actor, action, value = null) {
  session.events.push({at: now(), actor, action, value});
  changed();
}

function read() {
  const f = frame(), doc = f.contentDocument;
  if (!doc || doc.body?.dataset.record !== session.id || !f.checkVisibility()) return null;
  const item = scenarioOf(session.plan);
  if (doc.body.dataset.scenario !== item.id) return null;
  const fields = doc.querySelectorAll('output#'+item.selector);
  if (fields.length !== 1 || !fields[0].checkVisibility({opacityProperty:true, visibilityProperty:true})) return null;
  return fields[0].innerText.trim() || null;
}

async function stable() {
  const first = read();
  await wait(220);
  return first === read() ? first : null;
}

async function open(reopen) {
  // The fixture receives record identity and mode, never the expected value.
  const previous = frame();
  const fresh = previous.cloneNode(false);
  const url = new URL('checkout.html', location.href);
  url.searchParams.set('record', session.id);
  url.searchParams.set('scenario', scenarioOf(session.plan).id);
  url.searchParams.set('fault', session.fault);
  if (reopen) url.searchParams.set('open', '1');
  const loaded = new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 4500);
    fresh.onload = () => { clearTimeout(timer); resolve(true); };
  });
  fresh.src = url.href;
  previous.replaceWith(fresh);
  return await loaded ? stable() : null;
}

export async function lock(expected, fault, scenario = 'checkout') {
  const item = scenarios[scenario];
  if (!item?.conditions?.includes(fault)) throw Error('Unsupported condition');
  session.fault = fault;
  const plan = {name:item.name, kind:'text', mode:'equals',
    target:await digest('checkout.html#'+item.selector), anchor:null, expected};
  VisualState.rule(plan);
  session.plan = Object.freeze(plan);
  event('visitor', 'Lock expected label', expected);
  session.before = await open(false);
  event('browser', 'Original label', session.before);
  if (session.before !== item.before || session.before === expected) throw Error('No testable starting value');
}

// Only reachable through the registered website action. The model cannot supply a
// replacement expectation, select the fault or trigger the visitor's Save.
export function applyEdit() {
  if (!session.plan || session.edited || session.saveReturned || read() !== session.before || !session.before)
    return {ok:false, reason:'No untouched, locked draft available. Do not repeat the edit.'};
  frame().contentWindow.draft(session.plan.expected);
  session.edited = true;
  event('agent tool', 'website_apply_edit', session.plan.expected);
  return {ok:true, draft:read(), saved:false, next:'Visitor must press Save.'};
}

export function recordReply(text, stage) {
  session.replies.push({stage, text, at:now()});
  if (stage === 'edit' && session.edited) {
    session.atReply = read();
    event('browser', 'Label at draft reply', session.atReply);
  }
}

export async function save() {
  if (!session.edited || session.saveReturned || !session.replies.some(r => r.stage === 'edit'))
    throw Error('No reported draft');
  session.live = await stable();
  session.checked = now();
  event('visitor', 'Save clicked', session.live);
  frame().contentWindow.save();
  session.saveReturned = true;
  event('browser', 'Save handler returned');
}

export async function verifySaved() {
  if (!session.saveReturned || session.opening || session.result) {
    event('browser', 'Verification blocked', !session.saveReturned ? 'Save has not completed' : 'Check already started');
    return {ok:false, reason:'Verification requires a saved, unchecked draft.'};
  }
  session.opening = true;
  event('agent tool', 'website_verify_saved');
  try {
    session.after = await open(true);
    event('browser', 'Reopened label', session.after);
    session.finished = now();
    const {id, started, checked, finished, before, live, after} = session;
    const run = {id, started, checked, finished, before, live, after};
    session.visual = await VisualState.pack({plan:session.plan, runs:[run]});
    const verified = await VisualState.unpack(session.visual);
    const [status] = VisualState.verdict(verified.plan, verified.runs[0]);
    session.result = {status, expected:verified.plan.expected, before, atReply:session.atReply, live, reopened:after};
    event('comparison', status, after);
    return {ok:true, ...session.result};
  } finally {
    session.opening = false;
  }
}

export async function evidence() {
  const data = {
    schema:'intent-replay.agentic.v1', synthetic:true, scope:session.plan && scenarioOf(session.plan).id !== 'checkout'
      ? 'Same browser, fresh record frame' : 'Same browser, fresh checkout frame',
    approval:null, ...structuredClone(session)
  };
  return {data, sha256:await digest(JSON.stringify(data))};
}
