/* Optional desktop recorder. Only the bundled reviewer can start a fresh test context.
   No shared browser profile, network proxy, HAR logging or page scripts in the test app. */
'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require('playwright');
const recording=require('../intent_replay/static/trace-recording.js');

const STATIC=path.resolve(__dirname,'../intent_replay/static');
// All review assets are served from files inside this private browser context.
// No socket is bound. No target page can access the reviewer binding.
const REVIEW='http://127.0.0.1:8079/static/traces.html';
const MAX=2*1024*1024;

function address(text) {
  if(typeof text!=='string'||text.length>2048) return;
  let url;
  try {url=new URL(text);} catch {return;}
  if(url.username||url.password) return;
  if(url.protocol==='https:' || (url.protocol==='http:' &&
     ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) return url;
}

async function openRecorder({headless=false}={}) {
  const browser=await chromium.launch({headless,chromiumSandbox:true,
    executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  const reviewer=await browser.newContext({serviceWorkers:'block',viewport:null});
  const page=await reviewer.newPage();
  // Playwright cleans its temporary downloads on exit. Persist only the
  // reviewer's explicit Save actions, never downloads from the test app.
  let exportsDir;
  page.on('download',async download=>{
    const name=download.suggestedFilename();
    if(!['baseline.json','retest.json','checks.json','intent-replay-trace.md'].includes(name)) return;
    let message;
    try {
      const root=path.resolve(__dirname,'../../.local/exports');
      fs.mkdirSync(root,{recursive:true});
      exportsDir ||= fs.mkdtempSync(path.join(root,'review-'));
      const temp=await download.path();
      for(let i=1; ;i++) {
        const file=i===1?name:name.replace('.', '-'+i+'.');
        try {
          fs.copyFileSync(temp,path.join(exportsDir,file),fs.constants.COPYFILE_EXCL);
          message='Saved in .local/exports/'+path.basename(exportsDir)+'/'+file;
          break;
        } catch(error) {if(error.code!=='EEXIST') throw error;}
      }
    } catch {message='Could not save the file. Check your local export folder.';}
    await page.evaluate(text=>window.onTraceSaved(text),message).catch(()=>{});
  });
  await reviewer.route('**/*',route=>{
    const request=route.request(), url=new URL(request.url());
    const asset=url.pathname.match(/^\/static\/((?:assets\/|trace-examples\/)?[\w.-]+\.(?:js|css|html|woff2|svg|json))$/);
    if(url.origin!==new URL(REVIEW).origin || request.method()!=='GET' || !asset) return route.abort();
    const file=path.join(STATIC,asset[1]);
    if(!fs.existsSync(file)) return route.abort();
    return route.fulfill({path:file,headers:{'Cache-Control':'no-store'}});
  });
  let active, challengedURL;
  // Only counters leave the test context for unsupported responses. Throttle
  // noisy applications and flush the final numbers before closing the tab.
  function progress(session) {
    return page.evaluate(counts=>window.onTraceProgress(counts),session.counts).catch(()=>{});
  }
  function changed(session) {
    if(active!==session || session.timer) return;
    session.timer=setTimeout(()=>{
      session.timer=null;
      if(active===session) void progress(session);
    },150);
  }
  async function stop(session,message,{loginOrigin,openFailed=false}={}) {
    if(!session || active!==session) return;
    active=undefined;
    clearTimeout(session.timer);
    session.target.off('response',session.receive);
    await progress(session);
    await session.context.close().catch(()=>{});
    if(message && !page.isClosed()) {
      await page.evaluate(args=>window.onTraceStop(...args),[message,loginOrigin,openFailed]).catch(()=>{});
      await page.bringToFront().catch(()=>{});
    }
  }
  async function collect(session,res,entry) {
    if(active!==session || res.status()!==200) return;
    const req=res.request();
    if(!['fetch','xhr','eventsource'].includes(req.resourceType()) || req.frame()!==session.target.mainFrame()
        || new URL(res.url()).origin!==session.origin
        || new URL(session.target.url()).origin!==session.origin) return;
    const type=await res.headerValue('content-type');
    const counts=session.counts;
    if(req.resourceType()==='eventsource' || /^text\/event-stream\b/i.test(type||'')) {
      counts.streams++;
      return changed(session);
    }
    if(!/^application\/(?:[\w.+-]+\+)?json(?:\s*;|$)/i.test(type||'')) return;
    let text;
    try {
      if(Number(await res.headerValue('content-length'))>MAX) throw new Error();
      const bytes=await res.body();
      if(active!==session) return;
      if(bytes.length>MAX) throw new Error();
      text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    } catch {
      counts.skipped++;
      return changed(session);
    }
    const diagnostic={};
    const item=recording.response(text,entry,diagnostic);
    counts.checked++;
    if(!item && diagnostic.session) counts.unsupported++;
    changed(session);
    if(!item) return;
    if(session.seen.has(item.text)) {
      counts.repeats++;
      return;
    }
    session.size+=Buffer.byteLength(item.text);
    if(++session.found>64 || session.size>8*1024*1024) {
      return stop(session,'Snapshot limit reached. Choose an existing response or record a shorter session.');
    }
    session.seen.add(item.text);
    await page.evaluate(data=>window.onTraceSnapshot(data),item);
  }
  async function start(url,httpCredentials) {
    const context=await browser.newContext({viewport:null,acceptDownloads:false,httpCredentials});
    const target=await context.newPage();
    const session={context,target,origin:url.origin,entry:0,size:0,found:0,seen:new Set(),
      counts:{checked:0,streams:0,skipped:0,repeats:0,unsupported:0}};
    active=session;
    session.receive=res=>{
      // Only an initial main-frame challenge from the chosen origin can
      // offer HTTP sign-in. Never display server-supplied realm text.
      if(res.status()===401 && res.request().isNavigationRequest() &&
          res.request().frame()===target.mainFrame() && new URL(res.url()).origin===session.origin &&
          /^Basic\b/i.test(res.headers()['www-authenticate']||'')) session.basic=true;
      const entry=++session.entry;
      if(entry>2000) {
        void stop(session,'Session limit reached. Record a shorter task.');
        return;
      }
      // Never log response contents, navigation URLs or provider errors.
      collect(session,res,entry).catch(()=>{});
    };
    target.on('response',session.receive);
    target.on('close',()=>void stop(session,'Test window closed. Review any captured responses below.'));
    target.on('framenavigated',frame=>{
      if(frame===target.mainFrame() && address(frame.url())?.origin!==session.origin) {
        void stop(session,'The app left the selected origin. Recording stopped.');
      }
    });
    function failedOpen(error) {
      if(active!==session) return;
      if(!session.basic) return stop(session,error?.name==='TimeoutError' ?
        'The test server took too long to open. Check access or try a saved conversation link.' :
        'The app could not be opened. Check the test address and server access.',{openFailed:true});
      challengedURL=url.href;
      return stop(session,httpCredentials ? 'The server did not accept that sign-in.' :
        'This test server requires HTTP Basic sign-in.',{loginOrigin:session.origin});
    }
    target.goto(url.href,{waitUntil:'commit',timeout:45000}).then(res=>{
      if(res?.status()===401) return failedOpen();
    },failedOpen);
    await target.bringToFront().catch(()=>{});
  }
  let starting=false;
  await page.exposeBinding('intentRecorder',async({frame},action,text,login)=>{
    if(frame!==page.mainFrame() || frame.url().split('#')[0]!==REVIEW) return {error:'Use the local reviewer.'};
    if(action==='stop') {
      await stop(active);
      return {ok:true};
    }
    if(action==='focus' && active) {
      await active.target.bringToFront().catch(()=>{});
      return {ok:true};
    }
    const url=address(text);
    if(action!=='start'||!url) return {error:'Enter an HTTPS or loopback HTTP address without credentials.'};
    if(starting || active) return {error:'Stop the current session first.'};
    if(login && (challengedURL!==url.href || login.origin!==url.origin ||
        typeof login.username!=='string' || !login.username || typeof login.password!=='string' || !login.password)) {
      return {error:'Start the test again and confirm the test server address.'};
    }
    challengedURL=undefined;
    starting=true;
    try {
      await start(url,login?{origin:url.origin,username:login.username,password:login.password}:undefined);
      return {ok:true};
    } catch {
      await stop(active);
      return {error:'Could not open the isolated test browser.'};
    } finally {starting=false;}
  });
  page.on('close',()=>void browser.close().catch(()=>{}));
  page.on('framenavigated',frame=>{
    if(frame===page.mainFrame() && active) void stop(active);
  });
  await page.goto(REVIEW);
  return {browser,page};
}

if(require.main===module) {
  openRecorder().catch(()=>{
    console.error('Could not start the recorder. Check the local Playwright and Chromium installation.');
    process.exit(1);
  });
}
module.exports={openRecorder,address};
