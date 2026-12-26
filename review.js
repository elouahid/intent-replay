// Used by the browser and the offline reader. Never infer a result from prose.
import {scenarioOf} from './scenarios.js';
function requireEvidence(condition) {
  if (!condition) throw Error('The report failed its integrity or observation checks.');
}
function sameFields(a, b) {
  return a && b && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && b[k] === a[k]);
}

export async function inspectReport({data, sha256}, visual, trace) {
  requireEvidence(await trace.digest(new TextEncoder().encode(JSON.stringify(data))) === sha256);
  requireEvidence(data.schema === 'intent-replay.agentic.v1' && data.synthetic === true && data.approval === null);
  const {plan, events, result} = data;
  if (plan) {
    const item = scenarioOf(plan);
    const target = await trace.digest(new TextEncoder().encode('checkout.html#'+item.selector));
    requireEvidence(plan.target === target && plan.mode === 'equals' && plan.kind === 'text' &&
      item.conditions.includes(data.fault));
  }
  if (!data.visual) {
    requireEvidence(result === null);
    return null;
  }
  const checked = await visual.unpack(data.visual);
  requireEvidence(checked.runs.length === 1 && sameFields(checked.plan, plan));
  const run = checked.runs[0];
  requireEvidence(Object.entries(run).every(([key, value]) => data[key] === value));
  const [status] = visual.verdict(plan, run);
  requireEvidence(sameFields(result, {status, expected:plan.expected, before:run.before,
    atReply:data.atReply, live:run.live, reopened:run.after}));

  // A request for a tool can be refused. Count completed operations only.
  function once(actor, action, value) {
    const rows = events.filter(e => e.actor === actor && e.action === action);
    requireEvidence(rows.length === 1 && (value === undefined || rows[0].value === value));
    return events.indexOf(rows[0]);
  }
  const original = once('browser', 'Original label', run.before);
  const edit = once('agent tool', 'website_apply_edit', plan.expected);
  const reply = once('browser', 'Label at draft reply', data.atReply);
  const save = once('visitor', 'Save clicked', run.live);
  const returned = once('browser', 'Save handler returned');
  const reader = events.findIndex((e,i) => i > returned && e.actor === 'runtime' &&
    e.action === 'Tool requested' && e.value === 'evidence_reader');
  const verify = once('agent tool', 'website_verify_saved');
  const reopened = once('browser', 'Reopened label', run.after);
  const resultRow = once('comparison', status, run.after);
  requireEvidence(original < edit && edit < reply && reply < save && save < returned && returned < reader && reader < verify &&
    verify < reopened && reopened < resultRow);
  return status;
}

// Format only the display copy. The original response remains in the download.
export function messageText(raw) {
  const text = raw.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1] : text;
  if (!candidate.startsWith('{') && !candidate.startsWith('[')) return text;
  try {
    const doc = JSON.parse(candidate);
    if (doc?.cruse === 1 && typeof doc.text === 'string' && doc.text.trim()) return doc.text.trim();
  } catch {
    if (!fenced && !candidate.startsWith('{"cruse"')) return text;
  }
  return 'Structured agent response retained in the evidence file.';
}
