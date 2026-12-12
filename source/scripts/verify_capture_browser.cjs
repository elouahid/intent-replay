/* Inspect a saved live ticket pair. No POST requests or model calls, even on a live server. */
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {chromium}=require('playwright');
const origin='http://127.0.0.1:'+Number(process.argv[2]||8063);
const wanted=process.argv[3];
assert(/^[a-f0-9]{32}\.[a-f0-9]{64}$/.test(wanted),'Supply port and saved retest ID.fingerprint');
const root=path.resolve(__dirname,'../../.local');
fs.mkdirSync(root,{recursive:true});
const dir=fs.mkdtempSync(path.join(root,'capture-review-'));
const file=name=>path.join(dir,name);
const hash=name=>createHash('sha256').update(fs.readFileSync(file(name))).digest('hex');
const errors=[];

async function main() {
  console.log(path.basename(dir));
  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    const ctx=await browser.newContext({viewport:{width:1320,height:920},serviceWorkers:'block',
      recordHar:{path:file('histories.har'),urlFilter:'**/history.json',content:'embed'}});
    await ctx.route('**/*',route=>{
      const req=route.request();
      if (req.method()!=='GET' || new URL(req.url()).origin!==origin) {
        errors.push('Unexpected request blocked');
        return route.abort();
      }
      return route.continue();
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror',e=>errors.push(e.message));
    const id=name=>page.locator('#'+name);
    const download=async(locator,name)=>{
      const waiting=page.waitForEvent('download');
      await locator.click();
      await (await waiting).saveAs(file(name));
    };
    const shot=async name=>{
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.screenshot({path:file(name+'.png'),fullPage:true});
    };
    await page.goto(origin+'/');
    const saved=page.locator('a[href$="'+wanted+'"]');
    await saved.waitFor();
    await page.evaluate(()=>document.fonts.ready);
    await shot('capture-desk');
    await saved.click();
    await id('facts').getByText(/Retest · Independent/).waitFor();
    assert(!await id('start-live').isVisible());
    assert(!await id('edit').isVisible() && !await id('compare').isVisible());
    const statuses=await id('scores').locator('.tag').allTextContents();
    assert.equal(statuses.length,2);
    await page.evaluate(()=>document.fonts.ready);
    await shot('comparison');
    for (const width of [390,320]){
      await page.setViewportSize({width,height:840});
      await shot('comparison-'+width);
    }
    await page.setViewportSize({width:1320,height:920});
    for (const [text,name] of [['Download review ZIP','review.zip'],['Download receipt','receipt.json'],
                              ['Baseline JSON','baseline.json'],['Retest JSON','retest.json']]) {
      await download(page.getByRole('link',{name:text,exact:true}),name);
    }
    await download(id('save'),'checks.json');
    await id('report').click();
    await download(id('download'),'redacted.md');
    assert.doesNotMatch(fs.readFileSync(file('redacted.md'),'utf8'),/T-381|read_ticket|close_ticket|call_/);
    await id('include').check();
    await download(id('download'),'review.md');
    const {runs}=JSON.parse(fs.readFileSync(file('receipt.json'),'utf8'));
    assert.equal(runs.length,2);
    assert.equal(runs[1].baseline,runs[0].id);
    assert.equal(runs[1].baseline_seal,runs[0].seal);
    for (const [i,run] of runs.entries()) {
      const trace=run.phase+'.json';
      assert.equal(run.history_sha256,hash(trace));
      assert.equal(run.checks_sha256,hash('checks.json'));
      const cli=spawnSync(process.execPath,[path.join(__dirname,'check_trace.cjs'),file(trace),file('checks.json')],{encoding:'utf8'});
      assert.equal(cli.status,['MATCH','MISMATCH','INCOMPLETE'].indexOf(statuses[i]));
      for(const digest of [hash(trace),hash('checks.json')]) {
        assert(cli.stdout.includes(digest) && fs.readFileSync(file('review.md'),'utf8').includes(digest));
      }
      console.log(run.phase,statuses[i],cli.status,run.persisted);
    }
    await page.reload();
    await id('facts').getByText(/Retest · Independent/).waitFor();
    assert.deepEqual(await id('scores').locator('.tag').allTextContents(),statuses);
    await page.goto(origin+'/static/traces.html');
    await id('trace-file').setInputFiles(['retest.json','baseline.json','checks.json'].map(file));
    await id('switch').waitFor();
    assert.deepEqual(await id('scores').locator('.tag').allTextContents(),statuses);
    await ctx.close();
    assert.deepEqual(errors,[]);
    console.log('Saved comparison, CLI, downloads, source hashes and offline reimport agree.');
  } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
