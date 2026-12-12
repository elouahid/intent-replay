/* Exercise the recorder with saved tool histories, without executing an agent. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {randomUUID}=require('node:crypto');
const {openRecorder,address}=require('./record_agent_session.cjs');
const assets=path.resolve(__dirname,'../intent_replay/static/trace-examples');
const root=path.resolve(__dirname,'../../.local');
fs.mkdirSync(root,{recursive:true});
const dir=fs.mkdtempSync(path.join(root,'recording-'));
const file=name=>path.join(dir,name);
const source=process.argv[2] && path.resolve(process.argv[2]);
const fixture=(name,sample)=>fs.readFileSync(source?path.join(source,name+'.json'):path.join(assets,'ticket-'+sample+'.json'));
const before=fixture('baseline','before'), after=fixture('retest','after'), checks=fixture('checks','checks');
const expected=JSON.parse(before).filter(item=>item.type==='function_call').map(c=>c.call_id);
const {extract}=require('../intent_replay/static/trace-recording.js');

const password=randomUUID();
function server() {
  const app=http.createServer((req,res)=>{
    const target=req.url;
    if(target==='/private' || target==='/other') {
      if(target==='/other') {
        app.otherRequests++;
        if(req.headers.authorization) app.forwarded=true;
      }
      if(target==='/other' || req.headers.authorization!=='Basic '+Buffer.from('tester:'+password).toString('base64')) {
        res.writeHead(401,{'WWW-Authenticate':'Basic realm="private-realm"'});
        return res.end();
      }
    }
    if(target==='/' || target==='/private') {
      res.setHeader('Content-Type','text/html');
      res.end('<button onclick="fetch(\'/history\')">View ticket</button>');
    } else if(target==='/stream') {
      res.setHeader('Content-Type','text/event-stream');
      res.end('data: '+app.history+'\n\n');
    } else if(target==='/large') {
      res.setHeader('Content-Type','application/json');
      res.end(' '.repeat(2*1024*1024+1));
    } else {
      res.setHeader('Content-Type','application/json');
      res.end(target==='/history'?app.history:'{}');
    }
  });
  app.otherRequests=0;
  return new Promise(resolve=>app.listen(0,'127.0.0.1',()=>resolve(app)));
}

async function main() {
  assert(!address('javascript:void(0)') && !address('file:///a') && !address('http://example.test'));
  assert(!address('https://name:pwd@example.test') && address('https://example.test'));
  if(source) {
    const histories=extract(fs.readFileSync(path.join(source,'histories.har'),'utf8'));
    assert(histories.length>=2);
    assert.deepEqual(JSON.parse(histories[0].text).filter(e=>e.type==='function_call').map(c=>c.call_id),expected);
    console.log('Extracted',histories.length,'separate HTTP snapshots from the browser archive.');
  }
  console.log(path.basename(dir));
  const app=await server(), appURL='http://127.0.0.1:'+app.address().port+'/';
  const other=await server(), otherURL='http://127.0.0.1:'+other.address().port+'/other';
  const {browser,page}=await openRecorder({headless:process.env.SHOW_RECORDER!=='1'});
  try {
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const id=n=>page.locator('#'+n);
    const click=n=>id(n).click();
    const choices=id('watch-snapshots').locator('button');
    const shot=async name=>page.screenshot({path:file(name+'.png'),fullPage:true});
    await id('watch-url').waitFor();
    await shot('start');
    await id('watch-url').fill('file:///private');
    await click('watch-start');
    await id('watch-error').waitFor();
    async function open(data) {
      app.history=data;
      await id('watch-url').fill(appURL);
      await click('watch-start');
      await id('watch-state').filter({hasText:'Recording test session'}).waitFor();
      const target=browser.contexts().find(c=>c!==page.context()).pages()[0];
      await target.getByRole('button',{name:'View ticket'}).waitFor();
      assert.equal(await target.evaluate(()=>typeof window.intentRecorder),'undefined');
      return target;
    }
    async function challenge() {
      await id('watch-url').fill(appURL+'private');
      await click('watch-start');
      await id('watch-login').waitFor();
      assert.equal(await id('watch-origin').innerText(),new URL(appURL).origin);
      assert.doesNotMatch(await id('watch-box').innerText(),/private-realm/);
      await id('watch-user').fill('tester');
      await id('watch-password').fill(password);
    }
    await challenge();
    await click('watch-cancel');
    assert.equal(await id('watch-password').inputValue(),'');
    await challenge();
    await click('watch-signin');
    await id('watch-state').filter({hasText:'Recording test session'}).waitFor();
    assert.equal(await id('watch-password').inputValue(),'');
    const protectedTab=browser.contexts().find(c=>c!==page.context()).pages()[0];
    await protectedTab.getByRole('button',{name:'View ticket'}).waitFor();
    await protectedTab.evaluate(url=>fetch(url,{mode:'no-cors',credentials:'include',signal:AbortSignal.timeout(3000)}).catch(()=>{}),otherURL);
    assert(other.otherRequests>0 && !other.forwarded);
    await click('watch-cancel');
    console.log('HTTP test sign-in, field clearing, cancel and separate-origin challenge passed.');
    const empty=await open(before);
    await empty.evaluate(()=>Promise.all(['/stream','/large'].map(path=>fetch(path).then(r=>r.text()))));
    await id('watch-counts').filter({hasText:'1 oversized or unreadable'}).waitFor();
    assert.match(await id('watch-counts').innerText(),/1 event stream skipped/);
    assert.match(await id('watch-status').innerText(),/reopen the conversation/);
    assert.equal(await choices.count(),0);
    await click('watch-focus');
    await empty.close();
    await id('watch-status').filter({hasText:'No supported tool history'}).waitFor();
    await click('watch-cancel');
    const first=await open(before);
    assert.doesNotMatch(await id('watch-counts').innerText(),/stream|oversized/);
    await first.getByRole('button',{name:'View ticket'}).click();
    await choices.first().waitFor();
    await first.evaluate(()=>Promise.all(Array.from({length:65},()=>fetch('/history').then(r=>r.json()))));
    await id('watch-counts').filter({hasText:'65 repeats hidden'}).waitFor();
    assert.equal(await choices.count(),1);
    assert.match(await choices.first().innerText(),/All results paired/);
    await page.bringToFront();
    await shot('captured');
    await click('watch-stop');
    await id('watch-state').filter({hasText:'Recording stopped'}).waitFor();
    assert(first.isClosed());
    assert.equal(await choices.count(),1);
    await choices.first().click();
    await id('run').waitFor();
    assert.match(await id('sources').innerText(),/Browser response/);
    const saving=page.waitForEvent('download');
    await id('sources').getByRole('button').click();
    await (await saving).saveAs(file('baseline.json'));
    const saved=await id('notice').filter({hasText:'Saved in .local/exports/'}).innerText();
    const durable=path.resolve(__dirname,'../..',saved.slice('Saved in '.length));
    const events=JSON.parse(fs.readFileSync(file('baseline.json'),'utf8'));
    assert.deepEqual(events.filter(c=>c.type==='function_call').map(c=>c.call_id),expected);
    assert(events.every(e=>['function_call','function_call_output'].includes(e.type)));
    await id('plan-file').setInputFiles({name:'checks.json',mimeType:'application/json',buffer:checks});
    await id('total').filter({hasText:'6'}).waitFor();
    await click('run');
    await id('results').waitFor();
    await click('compare');
    const second=await open(after);
    app.history=before;
    await second.getByRole('button',{name:'View ticket'}).click();
    await choices.first().waitFor();
    assert(await choices.first().isDisabled());
    app.history=after;
    await second.getByRole('button',{name:'View ticket'}).click();
    await choices.nth(1).waitFor();
    assert(await choices.first().isEnabled());
    await shot('fresh-first');
    await choices.first().click();
    await id('switch').waitFor();
    assert(second.isClosed());
    assert.deepEqual(await id('scores').locator('p').allTextContents(),['5/6 matched','6/6 matched']);
    await click('report');
    const report=await id('markdown').inputValue();
    assert.match(report,/Browser response/i);
    assert.doesNotMatch(report,/HAR entry/);
    await shot('comparison');
    await click('compare');
    const unwanted=await open(before);
    await unwanted.getByRole('button',{name:'View ticket'}).click();
    await choices.first().waitFor();
    app.history=after;
    await unwanted.getByRole('button',{name:'View ticket'}).click();
    await choices.nth(1).waitFor();
    app.history=JSON.stringify([{type:'function_call',call_id:'partial',name:'read',arguments:'{}'}]);
    await unwanted.getByRole('button',{name:'View ticket'}).click();
    await choices.nth(2).waitFor();
    assert.match(await choices.nth(0).innerText(),/All results paired/);
    assert.match(await choices.nth(1).innerText(),/1 missing result/);
    assert(await choices.nth(2).isDisabled());
    await click('watch-cancel');
    await id('watch-box').waitFor({state:'hidden'});
    assert(unwanted.isClosed() && await id('markdown').inputValue()===report);
    assert.deepEqual(errors,[]);
    await page.context().close();
    assert.deepEqual(fs.readFileSync(durable),fs.readFileSync(file('baseline.json')));
    console.log('Isolated sessions, empty capture, stop, call IDs, locked retest, privacy and cancel passed.');
  } finally {
    await browser.close();
    app.close();
    other.close();
  }
}
main().catch(error=>{console.error(error);process.exit(1);});
