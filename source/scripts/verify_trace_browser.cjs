/* Optional integration test. Run against the local guided demo with Playwright. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {chromium} = require('playwright');
const port = Number(process.argv[2] || 8052);
const origin = 'http://127.0.0.1:' + port;
const outputRoot = path.resolve(__dirname,'../../.local');
fs.mkdirSync(outputRoot,{recursive:true});
const dir = fs.mkdtempSync(path.join(outputRoot,'trace-browser-'));
const example = side => path.resolve(__dirname,'../intent_replay/static/trace-examples/ticket-'+side+'.json');
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function verify() {
  const browser = await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    const ctx = await browser.newContext({serviceWorkers:'block',viewport:{width:1280,height:850}});
    const errors=[], requests=[];
    await ctx.route('**/*',route=>{
      const req = route.request(), url = new URL(req.url());
      if(req.method()!=='GET'||url.origin!==origin||url.search||
         (!url.pathname.startsWith('/static/') && !['/demo','/api/live-proposal/status','/api/benchmark/workflow','/api/benchmark/replay-history'].includes(url.pathname))){
        errors.push('Unexpected outbound request');return route.abort();
      }
      // Full Chromium can request the static favicon after reload has resolved.
      // Continue counting all app requests, including fetch/XHR to an icon URL.
      if (url.pathname!=='/static/assets/replay.svg' || !['image','other'].includes(req.resourceType())) {
        requests.push(url.pathname);
      }
      return route.continue();
    });
    const p=await ctx.newPage();
    p.setDefaultTimeout(6000);
    p.on('pageerror', e=>{console.error(e.message);errors.push(e.message);});
    p.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text());});
    const id = name => p.locator('#'+name);
    const click = name => id(name).click();
    const button = name => p.getByRole('button',{name,exact:true});
    const shot = async name => {
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth), 'Page overflow at '+name);
      await p.screenshot({path:path.join(dir,name+'.png'),fullPage:true});
    };
    const upload = async (name,file)=>{
      const chosen=p.waitForEvent('filechooser');
      await click(name);
      await (await chosen).setFiles(file);
    };
    const download = async (name,filename)=>{
      const waiting=p.waitForEvent('download');
      await (typeof name==='string' ? id(name) : name).click();
      const file=path.join(dir,filename);
      await (await waiting).saveAs(file);
      return file;
    };
    const paste = async text=>{
      await click('paste');
      await id('pasted').fill(text);
      await click('import');
    };
    const statuses=async ()=>{
      await p.locator('#results:visible, #notice.error:visible').first().waitFor();
      if (!await id('results').isVisible()) throw new Error(await id('notice').innerText());
      return id('scores').locator('.tag').allTextContents();
    };
    const expectValue = async (label,value)=>{
      await button('Check '+label).click();
      await id('expected').fill(value);
      await click('apply');
    };
    await p.goto(origin+'/demo');
    await p.getByRole('link',{name:'Review a trace'}).click();
    await id('choose').waitFor();
    await p.evaluate(()=>document.fonts.ready);
    await shot('start');
    await p.locator('#help summary').click();
    const snippet=await id('capture-code').innerText();
    assert(snippet.includes('result.to_input_list()') && snippet.includes('!= "reasoning"'));
    assert(fs.readFileSync(path.resolve(__dirname,'../../docs/TRACE_REVIEW.md'),'utf8').replace(/\r\n/g,'\n').includes(snippet));
    await p.setViewportSize({width:320,height:840});
    await shot('capture-mobile');
    await p.setViewportSize({width:1280,height:850});
    const networkStart=requests.length;
    await upload('choose',example('before'));
    await id('run').waitFor();
    assert(await id('run').isDisabled());
    await expectValue('status','closed');
    await id('calls').getByRole('button',{name:/read_ticket/}).click();
    await expectValue('status','closed');
    await click('add-count');
    await id('expected').fill('1');
    await click('apply');
    await click('order');
    await shot('checks');
    await click('run');
    assert.deepEqual(await statuses(),['MISMATCH']);
    const plan = await download('save','checks.json');
    await click('compare');
    await upload('choose',example('before'));
    await p.getByText(/This is the baseline file/).waitFor();
    assert.deepEqual(await statuses(),['MISMATCH']);
    await paste(JSON.stringify({input:JSON.parse(fs.readFileSync(example('before'),'utf8'))}));
    await p.getByText(/equivalent call history/).waitFor();
    await upload('choose',example('after'));
    await id('switch').waitFor();
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    assert.match(await id('outcomes').innerText(),/open/);
    assert.equal(await id('edit').isVisible(),true);
    assert.equal(await id('open-plan').isVisible(),false);
    assert.match(await id('finding').innerText(),/previous mismatch now matches/);
    await click('narrow');
    assert.equal(await p.locator('.outcome:visible').count(),1);
    await click('narrow');
    assert.equal(await p.locator('.outcome:visible').count(),4);
    await shot('comparison');
    await click('report');
    const note=await download('download','review.md');
    const report=fs.readFileSync(note,'utf8');
    assert.doesNotMatch(report,/read_ticket|close_ticket|T-381|closed|call_|msg_/);
    // Neither a rejected replacement nor cancel should discard a valid review.
    await click('compare');
    await upload('choose',example('before'));
    await p.getByText(/This is the baseline file/).waitFor();
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    assert.equal(await id('markdown').inputValue(),report);
    await click('cancel-import');
    assert(!await id('intake').isVisible());
    assert(!await id('notice').isVisible());
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    assert(await id('summary').isVisible());
    assert.equal(await id('markdown').inputValue(),report);
    for (const [side,expected] of [['before',1],['after',0]]) {
      const cli=spawnSync(process.execPath,[path.join(__dirname,'check_trace.cjs'),example(side),plan],{encoding:'utf8'});
      assert.equal(cli.status,expected);
      for(const file of [example(side),plan]){
        assert(report.includes(digest(file)));
        assert(cli.stdout.includes(digest(file)));
      }
    }
    await id('include').check();
    assert.match(await id('markdown').inputValue(),/read_ticket/);
    assert.doesNotMatch(await id('markdown').inputValue(),/T-381/);
    for(const width of [1024,768,390,320]){
      await p.setViewportSize({width,height:840}); await shot('comparison-'+width);
    }
    await p.setViewportSize({width:1280,height:850});
    p.once('dialog', d=>d.accept());
    await click('edit');
    assert(!await id('results').isVisible());
    assert.equal(await id('markdown').inputValue(),'');
    assert.equal(await id('total').innerText(),'4');
    assert.deepEqual(requests.slice(networkStart),[]);
    // Reopen the same comparison using saved roles, independent of selection order.
    await p.reload();
    const traceFile=(name,source)=>({name,mimeType:'application/json',buffer:fs.readFileSync(source)});
    const before=traceFile('baseline.json',example('before'));
    const after=traceFile('retest.json',example('after'));
    const savedPlan=traceFile('checks.json',plan);
    const pairStart=requests.length;
    await upload('choose',[before,after]);
    await p.getByText(/select baseline.json, checks.json and retest.json/).waitFor();
    await upload('choose',[after,before,traceFile('checks.json',example('after'))]);
    await p.getByText(/checks.json — Choose an Intent Replay checks file/).waitFor();
    assert(!await id('workspace').isVisible());
    await upload('choose',[before,savedPlan,traceFile('retest.json',plan)]);
    await p.getByText(/^retest.json — /).waitFor();
    assert(!await id('workspace').isVisible());
    await upload('choose',[before,savedPlan,traceFile('retest.json',example('before'))]);
    await p.getByText(/This is the baseline file/).waitFor();
    assert(!await id('workspace').isVisible());
    await upload('choose',[after,savedPlan,before]);
    await id('switch').waitFor();
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    assert.match(await id('tool').innerText(),/read_ticket/);
    assert(!await id('open-plan').isVisible());
    await click('report');
    assert.equal(await id('markdown').inputValue(),report);
    assert.deepEqual(requests.slice(pairStart),[]);
    await p.reload();
    const triple=await p.evaluateHandle(files=>{
      const dt=new DataTransfer();
      for(const [name,text] of files) dt.items.add(new File([text],name,{type:'application/json'}));
      return dt;
    },[savedPlan,after,before].map(f=>[f.name,f.buffer.toString('utf8')]));
    await id('drop').dispatchEvent('drop',{dataTransfer:triple});
    await id('switch').waitFor();
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    await click('compare');
    await id('drop').dispatchEvent('drop',{dataTransfer:triple});
    await p.getByText(/Choose one retest file/).waitFor();
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    await p.reload();
    await upload('choose',example('after'));
    await upload('open-plan',plan);
    await click('run');
    assert.deepEqual(await statuses(),['MATCH']);
    // A recording may expose only chat text or multiple overlapping histories.
    // Inspect one chosen snapshot without sending even the selected events.
    await p.reload();
    const harStart=requests.length;
    const har=entries=>({name:'session.har',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({log:{version:'1.2',entries}}))});
    const harInput=input=>({request:{url:'https://private.invalid/',headers:[{name:'cookie',value:'HAR_PRIVATE'}],
      postData:{text:JSON.stringify({input})}}});
    const baselineEvents=JSON.parse(before.buffer.toString('utf8'));
    const retestEvents=JSON.parse(after.buffer.toString('utf8'));
    const partial=harInput(baselineEvents.slice(0,2));
    const full=harInput([{type:'reasoning',encrypted_content:'HAR_PRIVATE'},...baselineEvents]);
    const retestEntry={response:{content:{text:JSON.stringify(retestEvents)}}};
    const snapshot=name=>id('snapshots').getByRole('button',{name});
    await click('recording');
    await upload('read-har',har([harInput([{role:'user',content:'HAR_PRIVATE'}])]));
    await id('har-status').filter({hasText:/No supported tool history/}).waitFor();
    assert.equal(await id('snapshots').locator('button').count(),0);
    await upload('read-har',har([partial,full,retestEntry]));
    await snapshot(/Entry 3 .* response/).waitFor();
    assert.equal(await id('snapshots').locator('button').count(),3);
    assert(!await id('workspace').isVisible());
    assert.doesNotMatch(await id('recording-box').innerText(),/HAR_PRIVATE|private\.invalid|T-381|read_ticket/);
    await snapshot(/Entry 2 .* request/).click();
    await id('run').waitFor();
    assert.match(await id('sources').innerText(),/2 calls .* 4 events/);
    const projected=await download(button('HAR entry 2 · request · Save baseline JSON'),'har-baseline.json');
    const projectedText=fs.readFileSync(projected,'utf8');
    assert.doesNotMatch(projectedText,/HAR_PRIVATE|private\.invalid|cookie|Close ticket|reasoning|assistant|readback/);
    const events=JSON.parse(projectedText);
    assert.deepEqual(events.map(e=>e.call_id),baselineEvents.slice(1,5).map(e=>e.call_id));
    assert.equal(events[3].output,baselineEvents[4].output);
    await upload('open-plan',plan);
    await click('run');
    assert.deepEqual(await statuses(),['MISMATCH']);
    // Removing context in a tool-only recording cannot make a full history fresh.
    await click('compare');
    await upload('choose',example('before'));
    await p.getByText(/equivalent call history/).waitFor();
    assert.deepEqual(await statuses(),['MISMATCH']);
    await click('cancel-import');
    await click('compare');await click('recording');
    await upload('read-har',har([retestEntry]));
    await snapshot(/Entry 1 .* response/).click();
    await id('switch').waitFor();
    assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
    await click('report');
    const harReport=await id('markdown').inputValue();
    assert(harReport.includes(digest(plan)) && harReport.includes(digest(projected)));
    assert.match(harReport,/Baseline uses HAR entry 2 \(request\)/);
    assert.match(harReport,/Retest uses HAR entry 1 \(response\)/);
    await click('compare');await click('recording');
    await upload('read-har',har([partial]));
    await snapshot(/1 missing/).waitFor();
    await id('recording-box').getByRole('button',{name:'Cancel'}).click();
    await id('snapshots').locator('button').waitFor({state:'detached'});
    assert.equal(await id('markdown').inputValue(),harReport);
    await click('recording');
    await upload('read-har',har([partial]));
    await snapshot(/1 missing/).click();
    await id('intake').waitFor({state:'hidden'});
    assert.deepEqual(await statuses(),['MISMATCH','INCOMPLETE']);
    assert.deepEqual(requests.slice(harStart),[]);
    await p.reload();
    await paste('{"input":[{"type":"function_call","name":"foo","call_id":"x","arguments":"{}"}]}');
    await click('add-count');await id('expected').fill('1');await click('apply');await click('run');
    assert.deepEqual(await statuses(),['INCOMPLETE']);
    await p.reload();
    const history = {messages:[
      {role:'user',content:'PROMPT_PRIVATE'},
      {role:'assistant',tool_calls:[{id:'ab',type:'function',function:{name:'lookup',arguments:'{"limit":1}'}}]},
      {role:'tool',tool_call_id:'ab',content:JSON.stringify({ok:true,remark:'<img src=x onerror=alert(1)>'})}
    ]};
    await paste(JSON.stringify(history));
    assert.equal(await p.locator('img').count(),0);
    assert(!((await p.locator('body').innerText()).includes('PROMPT_PRIVATE')));
    await button('Check ok').click();await click('apply');
    await click('args');await expectValue('limit','1');
    await click('run');
    assert.deepEqual(await statuses(),['MATCH']);
    // A simultaneous group, separate messages, or reordered results remain distinct.
    await p.reload();
    const [context,assistant,output]=history.messages;
    const first=assistant.tool_calls[0], second={...first,id:'cd'};
    const group={role:'assistant',tool_calls:[first,second]};
    const other={...output,tool_call_id:second.id};
    await paste(JSON.stringify([context,group,output,other]));
    await click('order');await click('run');
    assert.deepEqual(await statuses(),['MISMATCH']);
    await click('compare');
    await paste(JSON.stringify([group,output,other]));
    await p.getByText(/equivalent call history/).waitFor();
    for (const [events,expected] of [
      [[group,other,output],'MISMATCH'],
      [[assistant,{role:'assistant',tool_calls:[second]},output,other],'MISMATCH'],
      [[assistant,output,{role:'assistant',tool_calls:[second]},other],'MATCH']
    ]) {
      if (!await id('intake').isVisible()) await click('compare');
      await paste(JSON.stringify(events));
      await id('intake').waitFor({state:'hidden'});
      assert.deepEqual(await statuses(),['MISMATCH',expected]);
    }
    await p.reload();
    const data = fs.readFileSync(example('before'),'utf8');
    const drop = await p.evaluateHandle(text=>{
      const dt = new DataTransfer();
      dt.items.add(new File([text],'history.json',{type:'application/json'}));
      return dt;
    },data);
    await id('drop').dispatchEvent('drop',{dataTransfer:drop});
    await button('Check status').click();
    await click('observed');await click('apply');
    await click('count');await id('name').fill('delete_ticket');
    await id('expected').fill('0');await click('apply');await click('run');
    assert.deepEqual(await statuses(),['MATCH']);
    assert.equal(await p.locator('#scores p').innerText(),'2/2 matched');
    await p.reload();
    await paste('{"secret":"SENSITIVE", "secret":false}');
    assert.match(await id('notice').innerText(),/Duplicate/);
    assert(!((await p.locator('body').innerText()).includes('SENSITIVE')));
    assert(!await id('workspace').isVisible());
    for (const key of ['ticket','booking']) {
      await p.reload();
      await click(key);await click('run');
      assert.deepEqual(await statuses(),['MISMATCH']);
      await click('sample-next');await id('switch').waitFor();
      assert.deepEqual(await statuses(),['MISMATCH','MATCH']);
      if(key==='booking')assert.match(await id('outcomes').innerText(),/get_booking #2/);
      await shot(key+'-example');
      if(key==='ticket') {
        assert.equal(await p.locator('#scores p').first().innerText(),'5/6 matched');
        assert.equal(await p.locator('#scores p').last().innerText(),'6/6 matched');
        const saved=await download('save','ticket-checks.json');
        await click('report');
        await id('include').check();
        const ticket=await download('download','ticket-report.md');
        for(const [side,expected] of [['before',1],['after',0]]){
          const cli=spawnSync(process.execPath,[path.join(__dirname,'check_trace.cjs'),example(side),saved],{encoding:'utf8'});
          assert.equal(cli.status,expected);
          assert(cli.stdout.includes(digest(saved))&&fs.readFileSync(ticket,'utf8').includes(digest(saved)));
        }
        const trace=JSON.parse(fs.readFileSync(example('after'),'utf8'));
        const wrong=structuredClone(trace);
        wrong[3].arguments=JSON.stringify({ticket_id:'T-000'});
        for(const modified of [wrong,[trace[0],trace[3],trace[4],trace[1],trace[2],trace[5]]]){
          await click('compare');
          await paste(JSON.stringify(modified));
          await id('intake').waitFor({state:'hidden'});
          assert.deepEqual(await statuses(),['MISMATCH','MISMATCH']);
        }
      }
    }
    assert.deepEqual(errors,[]);
    console.log('Verified imports, field selection, count, lock, two-file comparison, reusing checks, CLI parity, summary privacy, both examples, invalid and incomplete traces at 320–1280 px.');
    console.log('Local review files in '+path.basename(dir));
  } finally {await browser.close();}
}
verify().catch(err=>{console.error(err); process.exitCode=1;});
