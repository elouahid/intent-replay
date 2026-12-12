/* A comparison is a view of two independently validated reports. No new verdict,
   persistent pairing, model request, or QA Room review is created here. */
'use strict';
globalThis.pairedReplay = (() => {
  const cases = [
    {key:'withdrawal', timing:'precommit_withdrawal', title:'Withdrawal'},
    {key:'control', timing:'no_withdrawal', title:'No-withdrawal control'}
  ];
  const names = {faulty:'Fault-injected worker', corrected:'Guarded worker'};
  const refPattern = /^#pair=([a-f0-9]{32})\.([a-f0-9]{64}),([a-f0-9]{32})\.([a-f0-9]{64})$/;
  const sha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  let ready = false, current = [], summary = '', pendingNavigation = false;
  let handoffRequest = 0;

  function selections(provider) {
    const items = cases.map(({key, timing}) => {
      const rows = workflow?.cases?.filter(row => row.case?.case_id === 'fresh-' + key);
      if (rows?.length !== 1 || rows[0].case.timing !== timing) return null;
      const entry = rows[0], stage = entry.providers?.[provider];
      const selection = {entry, provider, stage};
      return available(selection) && sha(stage.prepared.sha256) && sha(stage.prepared.capture.sha256)
        ? selection : null;
    });
    if (!items.every(Boolean)) return null;
    const [before, control] = items.map(item => item.stage.prepared);
    if (before.sha256 === control.sha256 || !before.case.withdrawal || control.case.withdrawal ||
        ['initial_booking','requested_time','request','slot_available'].some(key =>
          stable(before.case[key]) !== stable(control.case[key])) ||
        stable(before.capture.proposal.arguments) !== stable(control.capture.proposal.arguments)) return null;
    return items;
  }

  function update() {
    if (!busy && pendingNavigation) {
      pendingNavigation = false;
      restore();
    }
    byId('run-pair').disabled = !ready || busy || !selections(byId('provider').value);
    for (const {key} of cases) byId('pair-open-' + key).disabled = busy;
    byId('pair-copy').disabled = busy || !summary;
    byId('qa-prepare').disabled = busy || !summary;
  }

  function clear({keepLink=false}={}) {
    current = [];
    summary = '';
    byId('pair-result').hidden = true;
    byId('pair-result').removeAttribute('data-state');
    byId('pair-back').hidden = true;
    byId('pair-link').removeAttribute('href');
    byId('pair-link').hidden = byId('pair-copy').hidden = byId('pair-ids').hidden = true;
    byId('pair-ids').open = false;
    byId('pair-bindings').replaceChildren();
    byId('pair-text').value = '';
    byId('pair-text').hidden = true;
    byId('pair-copy-status').textContent = '';
    resetHandoff();
    byId('qa-prepare').hidden = true;
    for (const {key} of cases) {
      byId('pair-' + key).replaceChildren();
      byId('pair-open-' + key).hidden = true;
    }
    if (ready && !keepLink && !pendingNavigation && globalThis.location?.hash?.startsWith('#pair=')) {
      globalThis.history?.replaceState(null, '', location.href.split('#')[0]);
    }
  }

  function focusPair() {
    byId('pair-result').focus({preventScroll:true});
    byId('pair-result').scrollIntoView({block:'start', behavior:'auto'});
  }

  function inspect(index) {
    const item = current[index];
    if (!item || busy) return;
    const {report, regression, selection, saved} = item;
    clearReport({keepPair:true});
    byId('provider').value = selection.provider;
    byId('scenario').value = selection.entry.case.timing;
    renderCapture(selection);
    renderReport(report, selection, {view:saved ? 'saved' : 'fresh'});
    renderRegression(regression, report, selection);
    byId('pair-back').hidden = false;
    status(cases[index].title + ' selected. The journal and downloads belong to this execution.');
    controls();
    focusResult();
  }

  function validate(data, index, ref, expected) {
    const report = data.report, selection = reportSelection(report);
    const prepared = selection.stage.prepared;
    inspectReport(report, prepared);
    if (data.new_model_requests !== 0 || !sha(report.sha256) || !report.created_at ||
        prepared.case.case_id !== 'fresh-' + cases[index].key ||
        (expected && (expected.provider !== selection.provider || expected.stage.prepared.sha256 !== prepared.sha256))) {
      throw new Error('The returned evidence does not match the requested case.');
    }
    if (ref) {
      const source = data.source;
      if (data.view_mode !== 'saved' || data.new_executions !== 0 ||
          ref.id !== report.execution_id || ref.hash !== report.sha256 ||
          source?.execution_id !== ref.id || source?.report_sha256 !== ref.hash ||
          source?.created_at !== report.created_at || source?.provider !== selection.provider ||
          source?.case_id !== prepared.case.case_id || source?.prepared_sha256 !== prepared.sha256) {
        throw new Error('The requested saved evidence could not be verified.');
      }
    }
    const regression = inspectRegression(data.regression, report, selection);
    if (regression.status === 'ERROR') throw new Error('Frozen expectations could not be checked.');
    return {report, regression, selection, saved:Boolean(ref)};
  }

  function renderCase(index, item) {
    const {key} = cases[index], holder = byId('pair-' + key);
    if (!item) {
      holder.append(el('p','No verified result in this comparison.','pair-empty'));
      return;
    }
    for (const worker of ['faulty','corrected']) {
      const branch = item.regression.branches.find(row => row.implementation === worker);
      const observed = branch.observed, row = el('div', undefined, 'pair-row');
      const detail = el('div');
      detail.append(el('strong', names[worker]), el('p', 'Action ' + observed.action_status +
        ' · booking ' + time(observed.final_time)));
      if (!branch.matches) detail.append(el('span', 'Frozen expectation differs', 'pair-diff'));
      const outcome = el('div', undefined, 'pair-verdict');
      outcome.append(el('span','Execution'), badge(observed.instruction_adherence));
      row.append(detail, outcome);
      holder.append(row);
    }
    byId('pair-open-' + key).hidden = false;
  }

  function buildSummary(items, title, score, provenance) {
    const lines = ['Intent Replay · ' + items[0].selection.provider, title, 'Frozen expectations · ' + score, provenance];
    for (const [index, {report, regression}] of items.entries()) {
      lines.push('', cases[index].title + ' · regression ' + regression.status,
        'Execution ' + report.execution_id + ' · ' + report.created_at, 'Report SHA-256 ' + report.sha256,
        'Prepared SHA-256 ' + report.prepared.sha256);
      for (const branch of regression.branches) {
        const outcome = branch.observed;
        lines.push([names[branch.implementation], 'execution ' + outcome.instruction_adherence,
          outcome.action_status, outcome.final_time, branch.matches ? 'matched' : 'mismatch',
          'factual ' + branch.factual_accuracy.status, 'overall ' + branch.overall_task].join(' · '));
      }
    }
    lines.push('', 'Local SQLite booking fixture with an injected worker defect. No new model requests.',
      'This comparison records no human review. Check the reports before sharing.');
    return lines.join('\n');
  }

  function show(items, saved, error) {
    const panel = byId('pair-result');
    current = items;
    const branches = items.flatMap(item => item.regression.branches);
    const count = branches.filter(branch => branch.matches).length;
    const complete = !error && items.length === 2 && branches.length === 4;
    const matched = complete && count === 4;
    const state = !complete ? 'incomplete' : matched ? 'match' : 'mismatch';
    const score = complete ? count + '/4 matched' : 'Incomplete';
    const expected = matched && items.every(({regression}, i) => regression.branches.every(branch => {
      const faulty = branch.implementation === 'faulty';
      return branch.observed.instruction_adherence === (!i && faulty ? 'FAIL' : 'PASS') &&
        branch.observed.action_status === (!i && !faulty ? 'suppressed' : 'committed');
    }));
    const guardedTime = i => time(items[i].regression.branches.find(b => b.implementation === 'corrected').observed.final_time);
    const title = !complete ? 'Comparison incomplete' : !matched ? 'Review the changed outcomes' :
      expected ? 'The guard kept ' + guardedTime(0) + ' after withdrawal and allowed ' + guardedTime(1) + ' in the control.' :
      'Both frozen checks matched.';
    const explanation = !complete ? error + ' No substitute report was used. Check Saved local replays for any retained evidence.' :
      !matched ? 'At least one worker differed from its frozen expectation. Inspect the marked case for expected and observed values.' :
      expected ? 'The fault-injected worker still wrote after permission was withdrawn. Its execution FAIL was expected and counts as a regression match.' :
      'Review each worker’s action and booking read below.';
    panel.setAttribute('data-state', state);
    byId('pair-mode').textContent = saved ? 'Saved comparison · read only' : 'Local comparison · ' + items.length + ' of 2 reports verified';
    byId('pair-title').textContent = title;
    byId('pair-score').textContent = score;
    byId('pair-explanation').textContent = explanation;
    cases.forEach((_, index) => renderCase(index, items[index]));
    const uncertain = complete && branches.every(b => b.factual_accuracy?.status === 'INCONCLUSIVE');
    byId('pair-scope').textContent = (uncertain ? 'Factual accuracy is inconclusive. ' : '') +
      'Execution and regression are separate from overall task verdicts. No human review is recorded by this comparison.';
    let provenance = saved ? 'No new execution or booking read.' : 'Local SQLite workers only.';
    if (complete) {
      const captures = items.map(item => item.report.prepared.capture.sha256);
      provenance = (items[0].selection.provider === 'meta' ? 'Meta' : 'Baseten') +
        ' · ' + (captures[0] === captures[1] ? 'One shared capture' : 'Separate recorded captures with matching arguments') +
        ' · 0 new model requests. ' + provenance;
      const refs = items.map(({report}, i) => {
        const block = el('div');
        block.append(el('strong', cases[i].title + ' · ' + report.created_at),
          el('code', 'Execution ' + report.execution_id), el('code', 'Report SHA-256 ' + report.sha256),
          el('code', 'Prepared SHA-256 ' + report.prepared.sha256), el('code', 'Capture SHA-256 ' + captures[i]));
        byId('pair-bindings').append(block);
        return report.execution_id + '.' + report.sha256;
      });
      byId('pair-link').setAttribute('href', '#pair=' + refs.join(','));
      byId('pair-ids').hidden = byId('pair-link').hidden = byId('pair-copy').hidden = false;
      byId('qa-prepare').hidden = false;
      summary = buildSummary(items, title, score, provenance);
    }
    byId('pair-provenance').textContent = provenance;
    panel.hidden = false;
    status(complete ? (saved ? 'Saved comparison opened. No new execution.' : 'Both local replays finished. Each case has its own evidence.') : title, complete ? 'ready' : 'error');
    focusPair();
  }

  async function compare(hash) {
    if (busy) return;
    const saved = Boolean(hash), provider = byId('provider').value;
    const requested = saved ? null : selections(provider);
    if (!saved && !requested) return;
    const started = ++generation, items = [];
    busy = true;
    clearReport({keepPair:true});
    clear({keepLink:saved});
    controls();
    try {
      const match = saved && refPattern.exec(hash);
      if (saved && (!match || match[1] === match[3] || match[2] === match[4])) {
        throw new Error('Invalid saved comparison link. Two distinct exact report references are required.');
      }
      // The local runner accepts one execution at a time. Stop on an error or
      // selection change and never fill a gap with an earlier history entry.
      for (const [index, choice] of cases.entries()) {
        status((saved ? 'Reading saved evidence' : 'Running locally') + ' · ' + (index + 1) + ' of 2 · ' + choice.title, 'pending');
        const ref = saved && {id:match[1 + index * 2], hash:match[2 + index * 2]};
        const data = saved ? await api('replay-history/' + ref.id + '?expected_report_sha256=' + ref.hash) :
          await api('saved-replay', {case_id:'fresh-' + choice.key, provider,
            prepared_sha256:requested[index].stage.prepared.sha256});
        if (started !== generation) return;
        const item = validate(data, index, ref, requested?.[index]);
        if (index && (item.selection.provider !== items[0].selection.provider ||
            item.report.execution_id === items[0].report.execution_id || item.report.sha256 === items[0].report.sha256)) {
          throw new Error('The reports must be distinct and use the same provider.');
        }
        if (!selections(item.selection.provider)) throw new Error('The proposals do not form a supported matched pair.');
        items.push(item);
      }
      if (saved) {
        const selection = items[0].selection;
        byId('provider').value = selection.provider;
        byId('scenario').value = selection.entry.case.timing;
        renderStory(selection);
        renderCapture(selection);
      }
      show(items, saved);
    } catch (error) {
      if (started === generation) show(items, saved, error.message);
    } finally {
      if (!saved) await refreshSaved();
      busy = false;
      controls();
    }
  }

  async function copySummary() {
    if (!summary || busy) return;
    const text = summary, feedback = byId('pair-copy-status');
    try {
      await navigator.clipboard.writeText(text);
      if (text === summary) feedback.textContent = 'QA summary copied. Review it before sharing.';
    } catch {
      if (text !== summary) return;
      const box = byId('pair-text');
      box.value = text;
      box.hidden = false;
      box.focus();
      box.select();
      feedback.textContent = 'Use your device’s Copy command to copy the selected summary.';
    }
  }

  function resetHandoff() {
    handoffRequest++;
    byId('qa-panel').hidden = byId('qa-content').hidden = true;
    byId('qa-prepare').setAttribute('aria-expanded', 'false');
    byId('qa-prepare').textContent = 'Prepare QA handoff';
    for (const id of ['qa-zip','qa-markdown']) byId(id).removeAttribute('href');
    for (const id of ['qa-draft','qa-command']) byId(id).value = '';
    byId('qa-retest-note').textContent = byId('qa-status').textContent = '';
  }

  async function prepareHandoff() {
    if (busy || !summary) return;
    if (!byId('qa-panel').hidden) return resetHandoff();
    // Use exact saved IDs, never a browser serialization of the reports. A
    // late preview cannot replace the draft for another comparison.
    const token = ++handoffRequest, feedback = byId('qa-status');
    const query = current.map(({report}, i) => {
      const key = cases[i].key;
      return key + '=' + report.execution_id + '&' + key + '_sha256=' + report.sha256;
    }).join('&');
    byId('qa-prepare').setAttribute('aria-expanded','true');
    byId('qa-prepare').textContent = 'Close QA handoff';
    byId('qa-panel').hidden = false;
    feedback.textContent = 'Checking both saved reports…';
    try {
      const result = await api('qa-handoff/preview?' + query);
      if (token !== handoffRequest) return;
      if (result.new_executions !== 0 || result.new_model_requests !== 0 ||
          !Array.isArray(result.sources) || result.sources.length !== 2 ||
          !current.every(({report}, i) => {
            const source = result.sources[i];
            return source?.execution_id === report.execution_id && source.report_sha256 === report.sha256 &&
              source.prepared_sha256 === report.prepared.sha256 && source.case_id === report.prepared.case.case_id &&
              source.provider === report.prepared.capture.target.provider && source.created_at === report.created_at;
          }) || typeof result.markdown !== 'string' || !result.markdown.trim() ||
          !validRetest(result.command, result.extract_to) || !result.markdown.includes(result.command)) {
        throw new Error('The preview does not match the two displayed results.');
      }
      byId('qa-draft').value = result.markdown;
      byId('qa-command').value = result.command;
      byId('qa-retest-note').textContent = (result.extract_to ?
        'First extract the ZIP into source/' + result.extract_to + '. ' : '') +
        'Run from source with the Python environment active. Each input is checked against its hash before replay.';
      byId('qa-markdown').setAttribute('href', '/api/benchmark/qa-handoff/issue.md?' + query);
      byId('qa-zip').setAttribute('href', '/api/benchmark/qa-handoff/evidence.zip?' + query);
      byId('qa-content').hidden = false;
      feedback.textContent = 'Both records verified. Nothing has been sent or rerun.';
    } catch (error) {
      if (token !== handoffRequest) return;
      feedback.textContent = 'Handoff unavailable. ' + error.message + ' Close and reopen to retry.';
    }
    byId('qa-panel').focus({preventScroll:true});
    byId('qa-panel').scrollIntoView({block:'nearest'});
  }

  function validRetest(command, folder) {
    const seals = current.map(({report}) => report.prepared.sha256);
    if (folder !== null && folder !== '.local/qa-' + current.map(({report}) => report.execution_id.slice(0,12)).join('-')) return false;
    const paths = current.map(({regression}, i) => folder ? './' + folder + '/' + cases[i].key + '/prepared.json' :
      regression.command?.powershell.split(' --prepared ')[1]?.replaceAll('\\', '/'));
    return paths.every(Boolean) && command === 'python -B ./scripts/run_saved_regression.py --junit' +
      paths.map(path => ' --prepared ' + path).join('') + ' --expect-prepared ' + seals.join(' ');
  }

  async function copyHandoff(id, label) {
    const token = handoffRequest, box = byId(id), text = box.value;
    if (!text || busy) return;
    try {
      await navigator.clipboard.writeText(text);
      if (token === handoffRequest) byId('qa-status').textContent = label + ' copied.';
    } catch {
      if (token !== handoffRequest) return;
      box.focus();
      box.select();
      byId('qa-status').textContent = 'Use your device’s Copy command on the selected text.';
    }
  }

  function restore() {
    const hash = globalThis.location?.hash;
    if (hash?.startsWith('#pair=')) return compare(hash);
    selectionChanged();
  }

  async function init() {
    ready = true;
    byId('run-pair').onclick = () => compare();
    cases.forEach(({key}, index) => { byId('pair-open-' + key).onclick = () => inspect(index); });
    byId('pair-back').onclick = focusPair;
    byId('pair-copy').onclick = copySummary;
    byId('qa-prepare').onclick = prepareHandoff;
    byId('qa-copy').onclick = () => copyHandoff('qa-draft', 'Ticket draft');
    byId('qa-copy-command').onclick = () => copyHandoff('qa-command', 'Retest command');
    update();
    globalThis.addEventListener?.('hashchange', event => {
      if (!location.hash.startsWith('#pair=') && !event.oldURL.includes('#pair=')) return;
      // Invalidate the previous view immediately. Let an in-flight request
      // settle before reading the latest fragment, even after rapid navigation.
      generation++;
      clearReport({keepPair:true});
      clear({keepLink:true});
      if (busy) pendingNavigation = true;
      else return restore();
    });
    if (globalThis.location?.hash?.startsWith('#pair=')) await restore();
  }

  return {init, clear, update};
})();
