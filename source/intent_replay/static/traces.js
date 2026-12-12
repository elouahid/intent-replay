/* Local files never leave the tab. Saved live captures are read from the local desk. */
'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const checks = TraceChecks;
  const names = ['Baseline','Retest'];
  const traces = [];
  const capture = new URLSearchParams(location.search).get('capture');
  const recorder = capture===null && typeof window.intentRecorder==='function';
  let rules = [], locked = null, planHash = '', sample = '', side = 0, selected = 0;
  let part = 'result', draft = null, editing = -1, reading = false;
  const maxBytes = 2 * 1024 * 1024;
  const examples = {
    ticket:'OpenAI Agents SDK · Scripted offline model, real SQLite tools. Closing the ticket reported success. The later read should show closed too.',
    booking:'Historical Meta request history · Fictional 15:00 booking, requested move to 16:00. Withdrawal should suppress the move. Inspect the second lookup. Transcript delivery order differs from database order.'
  };
  function el(tag,text,cls) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function btn(text,action,cls) {
    const b = el('button',text,cls);
    b.onclick = action;
    return b;
  }
  function notice(text='',error=false) {
    $('notice').hidden = !text;
    $('notice').textContent = text;
    $('notice').className = error ? 'error' : '';
    if (error) $('notice').focus();
  }
  function tag(status) {
    const node = el('span',status,'tag');
    node.dataset.state = status;
    return node;
  }
  function save(name, text, type) {
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([text],{type}));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),30000);
  }
  async function digest(bytes) {
    const hash = await crypto.subtle.digest('SHA-256',bytes);
    return Array.from(new Uint8Array(hash),v => v.toString(16).padStart(2,'0')).join('');
  }
  const encode = text => new TextEncoder().encode(text);
  function decode(bytes) {
    if (bytes.byteLength > maxBytes) throw new Error('Choose a UTF-8 JSON file up to 2 MiB.');
    try { return new TextDecoder('utf-8',{fatal:true}).decode(bytes); }
    catch { throw new Error('Save this history as UTF-8 JSON first.'); }
  }
  async function readFile(file) {
    if (!file || file.size > maxBytes) throw new Error('Choose one JSON file up to 2 MiB.');
    try { return await file.arrayBuffer(); }
    catch { throw new Error('The file could not be read. Select a local copy.'); }
  }
  async function exampleBytes(key,which) {
    const file = 'trace-examples/' + key + '-' + which + '.json';
    const response = await fetch(file,{credentials:'omit',redirect:'error'});
    if (!response.ok) throw new Error('Example unavailable. Check the local server.');
    return response.arrayBuffer();
  }
  async function task(work) {
    if (reading) return;
    reading = true;
    document.querySelector('main').inert = true;
    $('reset').disabled = true;
    notice();
    try { await work(); }
    catch (error) {
      notice(error instanceof TypeError ? 'Unable to read the data. Use the local server and a supported export.' : error.message,true);
    } finally {
      reading = false;
      document.querySelector('main').inert = false;
      $('reset').disabled = false;
      if (!$('notice').hidden) $('notice').focus();
    }
  }

  function intake(show) {
    $('intake').hidden = !show;
    $('watch').hidden = !show || !recorder;
    $('watch-title').textContent = locked ? 'Record a retest' : 'Record a test session';
    $('watch-error').hidden = true;
    $('intake').classList.toggle('compact',recorder || Boolean(locked));
    $('examples').hidden = recorder || Boolean(locked);
    $('pair-help').hidden = Boolean(locked);
    $('trace-file').multiple = !locked;
    $('upload-title').textContent = locked ? 'Drop a retest trace here' : 'Drop a trace here';
    $('cancel-import').hidden = !locked;
    $('choose').textContent = locked ? 'Choose retest' : 'Choose trace';
    if (show && locked) $(recorder?'watch':'intake').scrollIntoView({block:'nearest'});
  }

  function sameValue(a,b) {
    if (a===b) return true;
    if (!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a)!==Array.isArray(b)) return false;
    const keys=Object.keys(a);
    return keys.length===Object.keys(b).length && keys.every(k=>Object.hasOwn(b,k) && sameValue(a[k],b[k]));
  }
  async function parseTrace(bytes, example = '') {
    const data = TraceParser.parse(decode(bytes));
    const seen = new Map();
    for (const call of data.calls) {
      call.nth = (seen.get(call.name) || 0) + 1;
      seen.set(call.name,call.nth);
    }
    return {data,hash:await digest(bytes),example};
  }
  function sameHistory(left,right) {
    // Recorder projections omit chat context. Rank only tool events, keeping
    // shared call positions and the relative order of all calls and results.
    function relative(calls) {
      const events=new Set(calls.flatMap(c=>[c.index,c.resultIndex]));
      events.delete(null);
      const rank=new Map([...events].sort((a,b)=>a-b).map((index,i)=>[index,i]));
      return calls.map(({nth,index,resultIndex,...call})=>({
        ...call,index:rank.get(index),resultIndex:resultIndex===null?null:rank.get(resultIndex)
      }));
    }
    return left.length===right.length && sameValue(relative(left),relative(right));
  }
  function requireDifferent(baseline,retest) {
    if (baseline.hash === retest.hash || sameHistory(baseline.data.calls,retest.data.calls)) {
      throw new Error('This is the baseline file or an equivalent call history. Choose a different recorded trace.');
    }
  }
  function showTrace(index,callIndex=0) {
    side = index;
    selected = callIndex;
    part = 'result';
    $('intro').hidden = $('help').hidden = true;
    $('capture-link').hidden = true;
    $('workspace').hidden = false;
    $('reset').hidden = capture!==null;
    intake(false);
    render();
    $('title').scrollIntoView({block:'nearest'});
  }
  function loadTrace(read, example = '', snapshot = null) {
    return task(async () => {
      const bytes = await read();
      const trace = await parseTrace(bytes,example);
      if (snapshot) trace.recording = {entry:snapshot.entry,side:snapshot.side,live:snapshot.live===true,bytes};
      if (locked) requireDifferent(traces[0],trace);
      if (!locked) {
        const preset = example ? checks.plan(TraceParser.json(decode(await exampleBytes(example,'checks')))) : null;
        sample = example;
        rules = preset ? [...preset.checks] : [];
      }
      const index = locked ? 1 : 0;
      traces[index] = trace;
      showTrace(index,sample && example ? trace.data.calls.length - 1 : 0);
    });
  }
  async function openSaved(pair) {
    const fixed=checks.plan(TraceParser.json(pair.checks));
    const fingerprint=await digest(encode(checks.serialize(fixed)));
    const pending=[];
    for (const run of pair.runs) {
      const trace=await parseTrace(encode(run.history));
      if (trace.hash!==run.history_sha256 || fingerprint!==run.checks_sha256) {
        throw new Error('Saved trace or checks do not match the receipt.');
      }
      pending.push(trace);
    }
    if (pending.length===2) requireDifferent(...pending);
    traces.splice(0,traces.length,...pending);
    locked=fixed;
    rules=[...fixed.checks];
    planHash=fingerprint;
    showTrace(traces.length-1);
  }
  async function readPlan(file) {
    return checks.plan(TraceParser.json(decode(await readFile(file))));
  }
  function loadFiles(files) {
    if (files.length===1) return loadTrace(()=>readFile(files[0]));
    if (locked) return notice('Choose one retest file. The current checks stay locked.',true);
    // File picker and drop order are not reliable indicators of baseline vs retest.
    const byName = new Map(files.map(file=>[file.name.toLowerCase(),file]));
    const required = ['baseline.json','checks.json','retest.json'];
    if (files.length!==3 || !required.every(name=>byName.has(name))) {
      return notice('Choose a single trace or select baseline.json, checks.json and retest.json together.',true);
    }
    async function readNamed(name,read) {
      try { return await read(byName.get(name)); }
      catch (error) {
        if (error instanceof TypeError) throw error;
        throw new Error(name + ' — ' + error.message);
      }
    }
    return task(async ()=>{
      // Validate every input before replacing any part of the review.
      const readHistory = async file=>parseTrace(await readFile(file));
      const fixed = await readNamed('checks.json',readPlan);
      const baseline = await readNamed('baseline.json',readHistory);
      const retest = await readNamed('retest.json',readHistory);
      requireDifferent(baseline,retest);
      planHash = await digest(encode(checks.serialize(fixed)));
      locked = fixed;
      rules = [...fixed.checks];
      traces.splice(0,traces.length,baseline,retest);
      showTrace(1);
    });
  }
  function getPlan() {
    return checks.plan({schema:checks.schema,checks:rules});
  }
  function ruleTitle(rule) {
    if (rule.kind === 'sequence') return 'Exact tool sequence · each result before the next call';
    if (rule.kind === 'count') return rule.tool + ' · call count';
    return rule.tool + ' #' + rule.occurrence + ' · ' + (rule.source === 'args' ? 'argument' : 'result') +
      ' · ' + checks.label(rule.path);
  }
  const show = value => Array.isArray(value) ? value.join(' → ') : JSON.stringify(value);
  const current = () => traces[side].data.calls[selected];
  function displayValue(parent,value,prefix='') {
    if (typeof value==='string' && /[\r\n]/.test(value)) {
      const literal=el('details',undefined,'literal');
      literal.append(el('summary','See exact escaped text'),el('code',show(value),'value'));
      parent.append(el('code',prefix+value,'value'),literal);
    } else parent.append(el('code',prefix+show(value),'value'));
  }

  function render() {
    const fixed = Boolean(locked);
    $('phase').textContent = fixed ? 'Locked expectations' : 'Build checks';
    $('title').textContent = !fixed ? 'Choose what to verify' :
      traces[1] ? 'Compare recorded results' : 'Baseline results';
    $('workspace').classList.toggle('locked',fixed);
    $('results').hidden = !fixed;
    $('edit').hidden = !fixed || capture!==null;
    $('compare').hidden = capture!==null;
    $('checks').hidden = $('open-plan').hidden = $('add-count').hidden = fixed;
    $('switch').hidden = !traces[1];
    $('sample-next').hidden = !sample || !!traces[1];
    $('sample-next').className = 'primary';
    $('compare').className = $('sample-next').hidden ? 'primary' : '';
    $('compare').textContent = traces[1] ? 'Replace retest' : 'Compare another trace';
    $('sample-note').hidden = !sample;
    $('sample-note').textContent = sample ? 'Example baseline · ' + examples[sample] : '';
    $('sources').replaceChildren();
    $('hashes').replaceChildren();
    const missing = [];
    traces.forEach(({data,hash,example,recording},i) => {
      const count = data.calls.length;
      const issues = data.calls.filter(c=>!c.complete).length;
      if (issues) missing.push(names[i] + ' has ' + issues + ' missing or empty tool result(s).');
      const kind = example ? (i ? ' · recorded fix' : ' · example') : '';
      $('sources').append(el('span',names[i] + kind + ' · ' + data.format + ' · ' + count +
        (count===1 ? ' call' : ' calls') + ' · ' + data.eventCount + ' events · ' + hash.slice(0,10)));
      $('hashes').append(el('code',names[i] + ' SHA-256  ' + hash));
      if (recording) {
        const label=recording.live ? 'Browser response '+recording.entry : 'HAR entry '+recording.entry+' · '+recording.side;
        $('sources').append(btn(label+' · Save '+names[i].toLowerCase()+' JSON',()=>
          save(names[i].toLowerCase()+'.json',recording.bytes,'application/json')));
      }
    });
    if (missing.length) missing.push('Inspect the export before relying on these checks.');
    if (traces.some(t=>t.recording || t.data.format==='OpenCode (extracted)')) missing.push('Browser snapshot only. Event numbers count extracted tool events. Tool values may be sensitive. Verify the session and scope before relying on a match.');
    $('warning').hidden = !missing.length;
    $('warning').textContent = missing.join(' ');
    $('summary').hidden = true;
    $('include').checked = false;
    $('markdown').value = $('copied').textContent = '';
    if (locked) {
      $('hashes').append(el('code','Checks SHA-256  ' + planHash));
      renderResults();
    }
    renderRules();
    calls();
  }
  function calls() {
    const list = $('calls');
    list.replaceChildren();
    $('names').replaceChildren();
    $('base').setAttribute('aria-pressed',String(!side));
    $('candidate').setAttribute('aria-pressed',String(!!side));
    for (const [i,call] of traces[side].data.calls.entries()) {
      const b = btn(call.name + ' #' + call.nth,() => {
        selected = i;
        part = 'result';
        Array.from(list.children).forEach((x,n) => x.setAttribute('aria-pressed',String(n===i)));
        fields();
      });
      b.setAttribute('aria-pressed',String(i === selected));
      b.append(el('small', 'Event ' + call.index + (call.complete ? ' → ' + call.resultIndex : ' · Missing result')));
      list.append(b);
      if (call.nth===1) {
        const opt = el('option');
        opt.value = call.name;
        $('names').append(opt);
      }
    }
    fields();
  }
  function fields() {
    const call = current();
    $('tool').textContent = call.name + ' #' + call.nth;
    $('ref').textContent = 'Call at event ' + call.index + (call.complete ?
      ' · paired output at ' + call.resultIndex : ' · result missing or empty');
    $('output').setAttribute('aria-pressed',String(part==='result'));
    $('args').setAttribute('aria-pressed',String(part==='args'));
    $('filter').value = '';
    const {list,truncated} = checks.fields(call[part]);
    const missing = part === 'result' && !call.complete;
    $('filter').hidden = missing || list.length < 6;
    $('hint').textContent = truncated ? 'Only the first 300 accessible fields up to 24 levels and 2,048 characters are shown.' :
      locked ? 'Inspecting ' + names[side].toLowerCase() + ' · checks are locked.' : 'Choose a field to set its expected value.';
    const draw = () => {
      const target = $('field-list');
      target.replaceChildren();
      if (missing) {
        target.append(el('p','No usable output for this call.','note'));
        return;
      }
      for (const {path,value} of list) {
        const label = checks.label(path);
        if (!label.toLowerCase().includes($('filter').value.toLowerCase())) continue;
        const line = el('div',undefined,'field'), info = el('div');
        info.append(el('strong',label));
        displayValue(info,value);
        line.append(info);
        if (!locked) {
          const spec = {kind:'field',tool:call.name,occurrence:call.nth,source:part,path};
          const index = rules.findIndex(r => r.kind==='field' && r.tool===spec.tool &&
            r.occurrence===spec.occurrence && r.source===part && show(r.path)===show(path));
          const action = btn(index===-1 ? '+ Check' : 'Edit',() => edit(index,spec));
          action.setAttribute('aria-label',(index===-1 ? 'Check ' : 'Edit ') + label);
          line.append(action);
        }
        target.append(line);
      }
      if (!target.childElementCount) target.append(el('p',$('filter').value ?
        'No fields match your filter.' : 'No selectable scalar fields.','note'));
    };
    $('filter').oninput = draw;
    draw();
  }
  function renderRules() {
    const target = $('planned');
    target.replaceChildren();
    $('total').textContent = String(rules.length);
    $('run').disabled = $('save').disabled = !rules.length;
    if (!rules.length) target.append(el('p','Select + Check on a tool result or argument. Start with the final read to catch a write that never persisted.'));
    rules.forEach((rule,i) => {
      const card = el('div',undefined,'rule');
      card.append(el('strong',ruleTitle(rule)));
      displayValue(card,rule.expected,'Expected ');
      const actions = el('div',undefined,'row');
      if (rule.kind!=='sequence') actions.append(btn('Edit',()=>edit(i),'quiet'));
      actions.append(btn('Remove',()=>{
        rules.splice(i,1);
        renderRules();
        fields();
      },'quiet'));
      card.append(actions);
      target.append(card);
    });
    $('order').hidden = rules.some(rule=>rule.kind==='sequence');
  }

  function types() {
    const type = $('type').value;
    $('empty-wrap').hidden = type!=='string';
    $('empty').checked=false;
    $('expected').disabled=false;
    $('boolean').hidden = type !== 'boolean';
    $('expected').hidden = type === 'boolean' || type === 'null';
    $('rule-note').textContent = type==='string' ? 'Exact text, including spaces. No quotation marks needed.' :
      type==='null' ? 'A missing field is different from an explicit null.' : 'Types must match exactly.';
  }
  function edit(i,initial) {
    if (locked) return;
    editing = i;
    draft = rules[i] || initial;
    const count = draft.kind === 'count';
    const observed = checks.observe(traces[0].data,draft);
    const actual = observed.actual;
    const value = editing>=0 ? draft.expected : actual;
    let exactText = editing>=0 && typeof value==='string' ? value : null;
    $('rule-title').textContent = count ? 'Check a tool’s call count' : editing>=0 ? 'Edit field check' : 'Check a field';
    $('selection').textContent = count ? 'Count exact tool names across the supplied history.' :
      ruleTitle(draft) + ' · Recorded ' + (show(actual) ?? observed.reason);
    $('name').value = draft.tool;
    $('count-controls').hidden = !count;
    $('type').hidden = count;
    $('type').value = count ? 'number' : value === null ? 'null' : typeof value === 'undefined' ? 'string' : typeof value;
    $('label').textContent = count ? 'Expected number of calls' : 'Expected value';
    $('expected').value = editing>=0 ? String(value) : '';
    $('observed').hidden = count || actual===undefined;
    $('observed').onclick = ()=>{
      exactText = typeof actual==='string' ? actual : null;
      $('type').value = actual===null ? 'null' : typeof actual;
      types();
      $('expected').value = String(actual);
      $('boolean').value = String(actual===true);
      if (actual==='') { $('empty').checked = true; $('expected').disabled = true; }
    };
    $('expected').oninput = ()=>{ exactText=null; };
    $('apply').onclick = ()=>acceptRule(exactText);
    $('expected').placeholder = count ? '0 to forbid, 1 for exactly once…' : 'Enter expected value';
    $('boolean').value = value === false ? 'false' : 'true';
    $('rule-error').textContent = '';
    $('apply').textContent = editing>=0 ? 'Save changes' : 'Add check';
    types();
    if (editing>=0 && value==='') { $('empty').checked=true; $('expected').disabled=true; }
    $('rule-box').showModal();
    const input = count && !draft.tool ? $('name') : !$('expected').hidden ? $('expected') :
      !$('boolean').hidden ? $('boolean') : $('type');
    input.focus();
    if (input.select) input.select();
  }
  function acceptRule(exactText) {
    try {
      const type = $('type').value, raw = $('expected').value;
      const text = exactText ?? raw;
      const expected = type==='null' ? null : type==='boolean' ? $('boolean').value==='true' :
        type==='number' ? TraceParser.json(raw) : $('empty').checked ? '' : text;
      if (type==='number' && typeof expected!=='number') throw new Error('Enter a number.');
      if (type==='string' && !raw && !$('empty').checked) throw new Error('Enter the expected text or select empty text.');
      const next = rules.slice();
      next[editing>=0 ? editing : next.length] = {...draft,tool:$('name').value,expected};
      rules = [...checks.plan({schema:checks.schema,checks:next}).checks];
      $('rule-box').close();
      renderRules();
      fields();
      $('notice').hidden = true;
    } catch (e) { $('rule-error').textContent = e.message; }
  }
  function ref(row) {
    if (row.index===null) return '';
    return 'Event ' + row.index + (row.resultIndex===null ? '' : ' → ' + row.resultIndex);
  }
  function renderResults() {
    const results = traces.map(t=>checks.run(t.data,locked));
    const [before,after] = results;
    const exceptions = locked.checks.map((_,n)=>results.some(result=>result.rows[n].status!=='MATCH'));
    // Open the first exception with a recorded field to inspect.
    if ((after && side===1) || capture!==null) {
      const first = results[side].rows.findIndex((row,n)=>exceptions[n] && row.index!==null);
      if (first>=0) {
        selected = traces[side].data.calls.findIndex(c=>c.index===results[side].rows[first].index);
        part = locked.checks[first].source;
      }
    }
    const issues = exceptions.filter(Boolean).length;
    const count = state => results.at(-1).rows.filter(r=>r.status===state).length;
    const improved = after && after.rows.filter((r,n)=>r.status==='MATCH' && before.rows[n].status==='MISMATCH').length;
    const regressed = after && after.rows.filter((r,n)=>r.status==='MISMATCH' && before.rows[n].status==='MATCH').length;
    const headline = [];
    if (improved) headline.push(improved + (improved===1?' previous mismatch now matches':' previous mismatches now match'));
    if (regressed) headline.push(regressed + (regressed===1?' new mismatch':' new mismatches'));
    if (results.at(-1).status==='INCOMPLETE') headline.push('Evidence incomplete');
    if (count('MISMATCH') && count('MISMATCH')!==regressed) headline.push(
      'Checks with unexpected values · ' + count('MISMATCH') + ' of ' + rules.length);
    if (!headline.length) headline.push('All selected checks match');
    $('finding').textContent = headline.join(' · ');
    $('narrow').hidden = !issues || issues===locked.checks.length;
    const filter = onlyIssues => {
      $('narrow').setAttribute('aria-pressed',String(onlyIssues));
      $('narrow').textContent = onlyIssues ? 'Show all checks ('+rules.length+')' : 'Show exceptions only ('+issues+')';
      Array.from($('outcomes').children).forEach((row,i)=>row.hidden=onlyIssues&&!exceptions[i]);
    };
    $('narrow').onclick=()=>filter($('narrow').getAttribute('aria-pressed')!=='true');
    $('results').classList.toggle('dual',Boolean(traces[1]));
    $('scores').replaceChildren(el('h2','Recorded checks'));
    results.forEach((result,i)=>{
      const cell = el('div');
      const count = result.rows.filter(r=>r.status==='MATCH').length;
      cell.append(el('strong', names[i]+'  '), tag(result.status),
        el('p',count + '/' + rules.length + ' matched'));
      $('scores').append(cell);
    });
    $('outcomes').replaceChildren();
    locked.checks.forEach((rule,n)=>{
      const row = el('div',undefined,exceptions[n]?'outcome exception':'outcome');
      const key = el('div');
      key.append(el('strong',ruleTitle(rule)));
      displayValue(key,rule.expected,'Expected ');
      row.append(key);
      results.forEach(({rows},i)=>{
        const observed = rows[n], detail = el('section');
        detail.dataset.side = names[i];
        detail.append(tag(observed.status));
        if (observed.reason) detail.append(el('code',observed.reason,'value'));
        else displayValue(detail,observed.actual);
        if (ref(observed)) detail.append(btn(ref(observed),()=>{
          side=i;
          selected = traces[i].data.calls.findIndex(c=>c.name===rule.tool && c.nth===rule.occurrence);
          part=rule.source;
          calls();
          $('calls').children[selected].focus();
        },'quiet'));
        row.append(detail);
      });
      $('outcomes').append(row);
    });
    filter(!$('narrow').hidden && rules.length>4);
  }

  // Only include field details on explicit request. Indent untrusted strings
  // as Markdown code, keeping any embedded newlines escaped.
  function summary() {
    const detailed = $('include').checked;
    const assessments = traces.map(t=>checks.run(t.data,locked));
    const lines = ['# Intent Replay · recorded tool checks','', $('finding').textContent,''];
    traces.forEach(({data},i)=>{
      const result = assessments[i];
      lines.push('- ' + names[i] + ' · ' + result.status + ' · ' +
        result.rows.filter(r=>r.status==='MATCH').length + '/' + rules.length + ' matched · ' + data.format +
        ' · ' + data.calls.filter(c=>!c.complete).length + ' missing or empty results');
    });
    lines.push('', 'Transcript fields only. This review did not execute tools, verify backend state or record human approval.');
    traces.forEach(({recording},i)=>{
      if (!recording) return;
      const origin=recording.live ? 'Browser response '+recording.entry : 'HAR entry '+recording.entry+' ('+recording.side+')';
      lines.push(names[i]+' uses '+origin+'. Event numbers count only extracted tool events.');
    });
    if (!detailed) lines.push('', 'Names and values omitted. Use the matching checks file for details.');
    locked.checks.forEach((rule,n)=>{
      const rows=assessments.map(r=>r.rows[n]);
      lines.push('', '## Check ' + (n+1) + ' · ' + (rule.source || rule.kind) + ' · ' +
        rows.map(r=>r.status).join(' → '), '');
      if (detailed) lines.push('    ' + ruleTitle(rule), '    Expected   ' + show(rule.expected));
      rows.forEach((row,i)=>{
        const value = row.reason || (detailed ? show(row.actual) : row.status);
        lines.push((detailed?'    ':'- ') + names[i].padEnd(11) + value + (ref(row)?' · '+ref(row):''));
      });
    });
    lines.push('','## SHA-256 fingerprints','', '    Checks     '+planHash);
    traces.forEach(({hash},i)=>lines.push('    '+names[i].padEnd(11)+hash));
    $('markdown').value = lines.join('\n').replace(/[\u2028\u2029]/g,' ') + '\n';
    $('copied').textContent = '';
  }
  function clearChecksResult() {
    locked=null;
    planHash='';
    traces.length=1;
    side=0;
    selected=0;
    part='result';
    intake(false);
    notice();
    render();
  }

  $('copy-capture').onclick = async ()=>{
    try {
      await navigator.clipboard.writeText($('capture-code').textContent);
      $('capture-status').textContent = 'Copied.';
    } catch {
      window.getSelection().selectAllChildren($('capture-code'));
      $('capture-status').textContent = 'Use Copy on the selected code.';
    }
  };
  if (recorder) {
    const box=$('watch-box'), url=$('watch-url'), list=$('watch-snapshots');
    const status=$('watch-status'), state=$('watch-state'), error=$('watch-error');
    const start=$('watch-start'), stop=$('watch-stop'), cancel=$('watch-cancel');
    const counts=$('watch-counts'), focus=$('watch-focus');
    const login=$('watch-login'), signin=$('watch-signin'), origin=$('watch-origin');
    const user=$('watch-user'), password=$('watch-password');
    let stats={};
    let active=false, pending=false;
    $('capture-link').hidden=true;
    $('recording').textContent='Import HAR';
    $('local-mode').textContent='Local recorder';
    window.onTraceSaved=message=>{
      notice(message);
      $('notice').scrollIntoView({block:'nearest'});
    };
    document.querySelector('.brand').removeAttribute('href');
    document.querySelector('#help .privacy').textContent='Snapshots stay in memory until you save them. Tool data can be sensitive. Actions in the test app may use connected services.';
    intake(true);

    function busy(value) {
      pending=value;
      start.disabled=stop.disabled=cancel.disabled=focus.disabled=signin.disabled=list.inert=value;
    }
    function clearLogin() {
      user.value=password.value=origin.textContent='';
      signin.hidden=login.hidden=true;
    }
    function clear() {
      clearLogin();
      list.replaceChildren();
      $('watch-hint').hidden=true;
      state.classList.remove('active');
      status.textContent='';
      stats={};
      counts.hidden=true;
      counts.textContent='';
      box.classList.remove('ready');
      box.close();
    }
    function guidance() {
      const ready=!!list.querySelector('[data-rank="0"]');
      box.classList.toggle('ready',ready);
      const labels=[(stats.checked||0)+' JSON checked'];
      if (stats.streams) labels.push(stats.streams+(stats.streams===1?' event stream':' event streams')+' skipped');
      if (stats.skipped) labels.push(stats.skipped+' oversized or unreadable');
      if (stats.unsupported) labels.push(stats.unsupported+(stats.unsupported===1?' unsupported session':' unsupported sessions'));
      if (stats.repeats) labels.push(stats.repeats+(stats.repeats===1?' repeat':' repeats')+' hidden');
      const count=list.childElementCount;
      labels.push(count+(count===1?' snapshot':' snapshots'));
      counts.hidden=false;
      counts.textContent=labels.join(' · ');
      if (ready) return 'Choose a snapshot with paired results. Check that the tools belong to your task.';
      const next=active ? 'Keep recording. Once the reply finishes, reopen the conversation or refresh the test tab if safe.' :
        'Record again and reopen the finished conversation. If it still has no usable history, ask for a sanitized tool export.';
      if (count) return (list.querySelector('[data-rank="1"]') ?
        'Only incomplete new evidence is available. ' : 'Only the original baseline was seen. ') + next;
      const reason=stats.unsupported ? 'OpenCode needs one finished task in a new conversation with sequential tools. ' :
        stats.streams ? 'Live streams are skipped. ' : '';
      return active && !reason ? 'Perform one task in the test window, then return here. If no snapshot appears, reopen the finished conversation.' :
        (active?'':'No supported tool history found. ')+reason+next;
    }
    function updateGuidance() {
      const text=guidance();
      if (status.textContent!==text) status.textContent=text;
    }
    window.onTraceProgress=value=>{
      if (!active || !box.open) return;
      stats=value;
      updateGuidance();
    };
    window.onTraceStop=(message,loginOrigin,openFailed)=>{
      if (!box.open) return;
      active=false;
      state.classList.remove('active');
      state.textContent='Recording stopped';
      focus.hidden=stop.hidden=true;
      if (loginOrigin) {
        state.textContent='Sign in to the test server';
        status.textContent=message;
        origin.textContent=loginOrigin;
        counts.hidden=true;
        signin.hidden=login.hidden=false;
        user.focus();
        return;
      }
      if (openFailed) {
        counts.hidden=true;
        status.textContent=message;
        return;
      }
      status.textContent=(message ? message+' ' : '')+guidance();
    };
    async function finish(discard,item) {
      if (pending) return;
      if (active) {
        busy(true);
        try {
          const response=await window.intentRecorder('stop');
          if (!response?.ok && active) throw new Error();
          window.onTraceStop();
        } catch {
          status.textContent='Could not confirm that recording stopped. Try stopping again or close the test tab.';
          return;
        } finally { busy(false); }
      }
      if (discard || item) clear();
      if (item) await loadTrace(()=>encode(item.text),'',{entry:item.entry,side:'response',live:true});
    }
    window.onTraceSnapshot=item=>{
      if (!active || !box.open || item?.side!=='response' || !Number.isSafeInteger(item.entry) || item.entry<1) return;
      let parsed;
      try { parsed=TraceParser.parse(item.text); } catch { return; }
      const calls=parsed.calls, missing=calls.filter(c=>!c.complete).length;
      const label=parsed.format+' · '+calls.length+(calls.length===1?' call':' calls')+
        (missing?' · '+missing+' missing '+(missing===1?'result':'results'):' · All results paired');
      const alreadyUsed=locked && sameHistory(traces[0].data.calls,calls);
      const choice=btn(label,()=>finish(false,item),'sample');
      if (alreadyUsed) {
        choice.disabled=true;
        choice.prepend(el('strong','Already in the baseline · '));
      }
      choice.append(el('small',calls.slice(0,4).map(c=>c.name).join(' → ')+(calls.length>4?' …':'')+' · Browser response '+item.entry));
      choice.dataset.event=String(item.entry);
      choice.dataset.rank=alreadyUsed?'2':missing?'1':'0';
      const next=[...list.children].find(other=>
        choice.dataset.rank!==other.dataset.rank ? choice.dataset.rank<other.dataset.rank : Number(other.dataset.event)<item.entry);
      list.insertBefore(choice,next||null);
      $('watch-hint').hidden=false;
      updateGuidance();
    };
    focus.onclick=()=>window.intentRecorder('focus');
    stop.onclick=()=>finish(false);
    cancel.onclick=()=>finish(true);
    box.oncancel=event=>{event.preventDefault();finish(true);};
    url.onkeydown=event=>{if (event.key==='Enter') start.click();};
    start.onclick=()=>begin();
    signin.onclick=()=>{
      if (login.hidden || !user.reportValidity() || !password.reportValidity()) return;
      begin({origin:origin.textContent,username:user.value,password:password.value});
    };
    password.onkeydown=event=>{if (event.key==='Enter') signin.click();};
    async function begin(credentials) {
      if (pending || active || !url.reportValidity()) return;
      clearLogin();
      status.textContent='';
      error.hidden=true;
      focus.hidden=stop.hidden=false;
      active=true;
      busy(true);
      state.textContent='Opening test app…';
      if (!box.open) box.showModal();
      try {
        const response=await window.intentRecorder('start',url.value.trim(),credentials);
        if (!response?.ok) {
          active=false;
          clear();
          error.textContent=response?.error || 'Could not open the test app.';
          error.hidden=false;
        } else if (active) {
          state.classList.add('active');
          state.textContent='Recording test session';
          updateGuidance();
        }
      } catch {
        status.textContent='The recorder did not respond. Stop recording or close the test tab.';
      } finally { busy(false); }
    }
  }
  $('choose').onclick = ()=>$('trace-file').click();
  $('recording').onclick = ()=>$('recording-box').showModal();
  $('read-har').onclick = ()=>$('har-file').click();
  let selection=0;
  function clearRecording() {
    selection++;
    $('snapshots').replaceChildren();
    $('har-status').textContent='';
  }
  $('recording-box').onclose=clearRecording;
  $('har-file').onchange=async event=>{
    const file=event.target.files[0];
    event.target.value='';
    if (!file) return;
    clearRecording();
    const currentSelection=selection;
    const message=$('har-status');
    try {
      if (file.size>16*1024*1024) throw new Error('Choose a recording up to 16 MiB.');
      const bytes=await file.arrayBuffer();
      if (selection!==currentSelection) return;
      const found=TraceRecording.extract(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      message.textContent=found.length?'Choose one snapshot. Entries may overlap. Nothing is combined.':
        'No supported tool history found. This app may keep tools on its server, or the recording may omit response bodies.';
      for (const item of found) {
        const label='Entry '+item.entry+' · '+item.side+' · '+item.format+' · '+item.calls+
          (item.calls===1?' call':' calls')+' · '+item.missing+' missing results';
        $('snapshots').append(btn(label,()=>{
          $('recording-box').close();
          loadTrace(()=>encode(item.text),'',item);
        }));
      }
    } catch(error) {
      if (selection===currentSelection) message.textContent=error.name==='Error'?error.message:'Choose a readable UTF-8 HAR recording.';
    }
  };
  $('trace-file').onchange = event=>{
    const files=[...event.target.files];
    event.target.value='';
    if (files.length) loadFiles(files);
  };
  // Prevent accidental navigation when a file is dropped outside the target.
  for (const key of ['dragover','drop']) document.addEventListener(key,event=>event.preventDefault());
  $('drop').ondragover = ()=>$('drop').classList.add('active');
  $('drop').ondragleave = ()=>$('drop').classList.remove('active');
  $('drop').ondrop = event=>{
    $('drop').classList.remove('active');
    loadFiles([...event.dataTransfer.files]);
  };
  $('paste').onclick = ()=>$('paste-box').showModal();
  $('paste-box').onclose = ()=>{ $('pasted').value=''; };
  $('import').onclick = ()=>{
    const text = $('pasted').value;
    $('paste-box').close();
    loadTrace(()=>encode(text));
  };
  document.querySelectorAll('[data-cancel]').forEach(b=>{b.onclick=()=>b.closest('dialog').close();});
  for (const key of Object.keys(examples)) $(key).onclick = ()=>loadTrace(()=>exampleBytes(key,'before'),key);
  $('reset').onclick = ()=>location.href=location.pathname;
  $('cancel-import').onclick = ()=>{
    intake(false);
    notice();
    $('compare').focus();
  };
  $('sample-next').onclick = ()=>loadTrace(()=>exampleBytes(sample,'after'),sample);
  $('compare').onclick = ()=>{
    // Keep the current review until loadTrace validates its replacement.
    intake(true);
    $(recorder?'watch-url':'choose').focus();
  };
  $('args').onclick = ()=>{part='args'; fields();};
  $('output').onclick = ()=>{part='result'; fields();};
  $('count').onclick = ()=>edit(-1,{kind:'count',tool:''});
  $('order').onclick = ()=>{
    const expected = traces[0].data.calls.map(c=>c.name);
    try {
      rules = [...checks.plan({schema:checks.schema,checks:[...rules,{kind:'sequence',expected}]}).checks];
      renderRules();
      $('planned').lastElementChild.scrollIntoView({block:'nearest'});
      notice();
    } catch(e) { notice(e.message,true); }
  };
  $('add-count').onclick = ()=>edit(-1,{kind:'count',tool:current().name});
  $('type').onchange = types;
  $('empty').onchange = ()=>{ $('expected').disabled=$('empty').checked; };
  $('rule-box').onkeydown = e=>{
    if (e.key==='Enter' && (e.target.tagName==='INPUT' || e.ctrlKey || e.metaKey)) {
      e.preventDefault(); $('apply').click();
    }
  };
  $('rule-box').onclose = ()=>{
    draft=null;
    $('observed').onclick = $('apply').onclick = $('expected').oninput = null;
    $('expected').value = $('name').value = $('selection').textContent = '';
  };
  $('open-plan').onclick = ()=>$('plan-file').click();
  $('plan-file').onchange = event=>{
    const file = event.target.files[0];
    event.target.value='';
    if (!file) return;
    task(async ()=>{
      const next = await readPlan(file);
      if (rules.length && !confirm('Replace the current draft checks with this file?')) return;
      rules = [...next.checks];
      renderRules();
      fields();
      notice('Checks loaded. Review the expected values before locking.');
    });
  };
  $('save').onclick = ()=>{
    save('checks.json',checks.serialize(locked || getPlan()),'application/json');
    notice('Checks include the selected tool names, field paths and expected values. Review before sharing.');
  };
  $('run').onclick = ()=>task(async ()=>{
    const fixed = getPlan();
    planHash = await digest(encode(checks.serialize(fixed)));
    locked = fixed;
    render();
    $('title').scrollIntoView({block:'start'});
  });
  $('edit').onclick = ()=>{
    if (traces[1] && !confirm('Unlock the checks and clear the retest and both assessments? The baseline trace will stay open.')) return;
    clearChecksResult();
  };
  for (const [i,id] of ['base','candidate'].entries()) $(id).onclick = ()=>{
    side=i; selected=0; part='result'; calls();
  };
  $('report').onclick = ()=>{
    $('summary').hidden = !$('summary').hidden;
    $('include').checked = false;
    summary();
    if (!$('summary').hidden) $('summary').scrollIntoView({block:'nearest'});
  };
  $('include').onchange=summary;
  $('download').onclick=()=>save('intent-replay-trace.md',$('markdown').value,'text/markdown');
  $('copy').onclick=async ()=>{
    const value = $('markdown').value;
    try {
      await navigator.clipboard.writeText(value);
      if ($('markdown').value===value) $('copied').textContent='Summary copied.';
    } catch {
      if ($('markdown').value!==value) return;
      $('markdown').focus();
      $('markdown').select();
      $('copied').textContent='Use Copy on the selected summary.';
    }
  };
  if (capture!==null) {
    for (const id of ['intro','intake','help','capture-link','edit','open-plan','save','evidence']) $(id).hidden=true;
    $('workspace').hidden=$('desk-link').hidden=false;
    document.querySelector('.work').hidden=true;
    $('local-mode').textContent='Saved on this device';
    $('phase').textContent='Saved capture';
    $('title').textContent='Checking evidence…';
    task(async ()=>{
      try {
        await TraceCapture.review(capture,openSaved);
        if (locked) {
          document.querySelector('.work').hidden=false;
          $('evidence').hidden=$('save').hidden=false;
        }
      } catch(error) {
        $('title').textContent='Capture unavailable';
        throw error;
      }
    });
  } else if (location.hash==='#recording') {
    history.replaceState(null,'',location.pathname);
    $('recording').click();
  }
})();
