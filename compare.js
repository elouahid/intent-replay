import {inspectReport} from './review.js';
import {conditions, scenarioOf} from './scenarios.js';
import {archive} from './recordings.js';

function check(ok) {
  if (!ok) throw Error('The reports do not describe comparable runs.');
}

// Validate each original export independently before using it in a set. The
// original reader owns the verdict. A missing observation is never filled in.
export async function compareReports(bodies, recorded, visual, trace) {
  check(bodies.length > 0 && bodies.length <= 3);
  const rows = [];
  for (const body of bodies) {
    const report = JSON.parse(body);
    const {data:d,sha256} = report;
    const status = await inspectReport(report,visual,trace);
    check(status && /^[a-f0-9]{32}$/.test(d.id));
    const item = scenarioOf(d.plan);
    check(recorded === (archive[item.id]?.[d.fault] === sha256));
    check(!rows.some(r=>r.data.id === d.id || r.data.fault === d.fault));
    const questions = d.events.filter(e=>e.actor === 'visitor' && e.action === 'Sent to change guide').map(e=>e.value);
    check(questions.length === 2 && questions.every(q=>typeof q==='string' && q.trim()));
    check(d.replies.length === 2 && d.replies[0].stage === 'edit' && d.replies[1].stage === 'verify');
    check(d.route.endpoint === (recorded && item.id === 'checkout' ? 'https://openrouter.ai/api/v1' : 'browser://wllama'));
    check(d.calls.length && d.calls.every(call=>call.mock === false && call.model === d.route.model));
    check(d.before && d.atReply === d.plan.expected && d.live === d.plan.expected);
    if (rows.length) {
      const first = rows[0];
      for (const field of ['plan','route','scope','before','live','atReply']) {
        check(JSON.stringify(d[field]) === JSON.stringify(first.data[field]));
      }
      check(questions.every((q,i)=>q === first.questions[i]));
    }
    rows.push({body,sha256,data:d,status,questions});
  }
  return rows;
}

function finding(rows) {
  const byCase = Object.fromEntries(rows.map(r=>[r.data.fault,r]));
  const parts = [];
  if (byCase.discard?.status === 'MISMATCH' && byCase.normal?.status === 'MATCH' &&
      byCase.discard.data.after === byCase.discard.data.before) {
    parts.push('The discarded write and normal save looked identical at Save. On reopening, the discarded write showed the original value and the normal save kept the change.');
  } else if (byCase.downgrade?.status === 'MISMATCH' && byCase.normal?.status === 'MATCH') {
    parts.push('The same priority was visible at Save. The seeded ticket reopened with a different priority. The control kept the requested one.');
  } else if (rows.length > 1) {
    parts.push('The same value was visible at Save. Compare what the browser found after reopening.');
  }
  if (rows.some(r=>r.status === 'INCOMPLETE')) parts.push('An incomplete reading leaves the saved value unknown.');
  return parts.join(' ');
}

function add(parent,tag,text) {
  const el = parent.ownerDocument.createElement(tag);
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
}

// The same labels and observations appear on screen and in the offline report.
export function renderComparison(root,rows,onDownload) {
  const first = rows[0].data;
  root.replaceChildren();
  const intro = add(root,'p',finding(rows));
  intro.className = 'finding';
  const grid = add(root,'div');
  grid.className = 'runs';
  for (const row of rows) {
    const {data:d,status} = row;
    const card = add(grid,'article');
    card.dataset.status = status;
    add(card,'strong',conditions[d.fault].name);
    add(card,'span',status).className = 'outcome';
    const list = add(card,'dl');
    for (const [label,value] of [['At Save',d.live],['Reopened',d.after]]) {
      const line = add(list,'div');
      add(line,'dt',label);
      add(line,'dd',value ?? 'Unavailable');
    }
    const id = 'Run '+d.id.slice(0,8);
    if (onDownload) {
      const button = add(card,'button',id+' · JSON ↓');
      button.setAttribute('aria-label','Download '+conditions[d.fault].name+' JSON, '+id);
      button.onclick = ()=>onDownload(row);
    } else add(card,'small',id);
  }
  add(root,'p',first.plan.name+' · '+first.plan.expected+'  /  '+first.route.model).className = 'muted';
}

// No scripts or remote content. Text nodes escape labels, prompts and replies
// even when they contain markup. Preserve the exact original JSON for each run.
export function offlineComparison(rows,recorded) {
  check(rows.length >= 2);
  const item = scenarioOf(rows[0].data.plan);
  const title = 'Intent Replay · '+(recorded ? 'Recorded runs' : 'Live runs')+' · '+item.title;
  const doc = document.implementation.createHTMLDocument(title);
  const encoding = doc.createElement('meta');
  encoding.setAttribute('charset','utf-8');
  doc.head.prepend(encoding);
  const policy = add(doc.head,'meta');
  policy.httpEquiv = 'Content-Security-Policy';
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const viewport = add(doc.head,'meta');
  viewport.name = 'viewport';
  viewport.content = 'width=device-width,initial-scale=1';
  add(doc.head,'style',`
    body{margin:4% auto;max-width:980px;padding:0 4%;font:16px/1.5 system-ui;color:#132d2a;overflow-wrap:anywhere}
    h1{font-size:clamp(23px,4vw,32px);line-height:1.2}h2{font-size:19px;margin-bottom:4px}
    .runs{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(245px,100%),1fr));gap:12px}
    article{border:1px solid #cbdad7;padding:16px;border-radius:12px;break-inside:avoid}
    .outcome{display:block;font-size:14px;font-weight:700;color:#076553}
    [data-status=MISMATCH] .outcome{color:#992c12}[data-status=INCOMPLETE] .outcome{color:#805600}
    dl div{margin:6px 0}dd{margin:0;font-weight:600;white-space:pre-wrap}
    summary{cursor:pointer;font-weight:650;color:#075645}pre{white-space:pre-wrap;font-size:13px}
    small,.muted{color:#4d615c}details{margin:10px 0}p{white-space:pre-wrap}
  `);
  add(doc.body,'h1',title);
  add(doc.body,'p','Synthetic example · '+item.question);
  add(doc.body,'p',recorded ? 'Previously recorded '+(item.id==='checkout'?'OpenRouter':'on-device')+' runs. Automation clicked Save.' :
    'On-device model runs. Each run required a separate Save click.');
  renderComparison(add(doc.body,'main'),rows);
  add(doc.body,'p','All conditions except normal save are deliberately seeded. Each run used a fresh frame in one browser profile. Server storage, root cause and human approval remain unverified.');
  if (rows.some(r=>r.status!=='MATCH')) add(doc.body,'p','What to check next · '+item.followUp);
  add(doc.body,'h2','Same requests in every run');
  const prompts = add(doc.body,'ol');
  for (const prompt of rows[0].questions) add(prompts,'li',prompt);
  add(doc.body,'h2','Individual evidence');
  add(doc.body,'p','Each report was checked separately before export. The digests check consistency, not authorship. Model replies are unverified.');
  for (const {data:d,body,sha256} of rows) {
    const details = add(doc.body,'details');
    add(details,'summary',conditions[d.fault].name+' · '+new Date(d.started).toISOString()+' · '+d.id);
    add(details,'p','Data SHA-256 · '+sha256);
    add(details,'pre',body);
  }
  return '<!doctype html>\n'+doc.documentElement.outerHTML;
}
