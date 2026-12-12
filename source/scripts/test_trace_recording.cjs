'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {extract} = require('../intent_replay/static/trace-recording.js');
const parser = require('../intent_replay/static/trace-parser.js');
const {run,plan} = require('../intent_replay/static/trace-checks.js');
const asset = name => fs.readFileSync(path.join(__dirname,'../intent_replay/static',name),'utf8');
const marker = 'private-placeholder';
const json = JSON.stringify;
const har = entries => json({log:{version:'1.2',entries}});
const request = text => ({request:{postData:{text}}});
const response = (text,encoding) => ({response:{content:{text,encoding}}});
const call = {type:'function_call',name:'read_ticket',call_id:'first',arguments:'{ "id" : 0 }'};
const output = {type:'function_call_output',call_id:'first',output:'{"open":true}'};
const history = [call,output];
const one = request(json(history));

test('request, response and repeated snapshots are independent and omit private context',()=>{
  const input = [{role:'user',content:marker},{type:'reasoning',encrypted_content:marker},
    {...call,id:marker},{...output,metadata:marker},{type:'message',role:'assistant',content:marker}];
  const recording = har([null,{request:{
    headers:[{name:'Authorization',value:marker}],cookies:[{name:'session',value:marker}],url:marker,
    postData:{text:json({model:marker,instructions:marker,input})}
  },response:{content:{text:json(history)},headers:[marker]}},one]);
  const snapshots = extract(recording);
  const common = {format:'Responses',calls:1,missing:0,text:history};
  assert.deepEqual(snapshots.map(item=>({...item,text:JSON.parse(item.text)})),[
    {...common,entry:2,side:'request'},{...common,entry:2,side:'response'},{...common,entry:3,side:'request'}
  ]);
  assert(!json(snapshots).includes(marker));
  const parsed = parser.parse(snapshots[0].text);
  assert.equal(parsed.calls[0].index,1);
  assert.equal(parsed.calls[0].resultIndex,2);
  assert.equal(parsed.calls[0].result.open,true);
});

test('preserves Chat parallel groups, IDs, raw arguments, string outputs and order',()=>{
  const messages = [
    {role:'system',content:marker},
    {role:'assistant',content:marker,reasoning_content:marker,tool_calls:['a','b'].map(id=>({
      type:'function',id,extra:marker,function:{name:'lookup',arguments:'{ "sku": 1 }',meta:marker}
    }))},
    {role:'tool',tool_call_id:'b',content:'"true"',meta:marker},
    {role:'tool',tool_call_id:'a',content:[{type:'text',text:'café ✓'}]}
  ];
  const base64=Buffer.from(json({messages})).toString('base64');
  const [item]=extract(har([response(base64,'base64')]));
  assert.deepEqual([item.side,item.format,item.calls,item.missing],['response','Chat Completions',2,0]);
  assert(!item.text.includes(marker));
  const [a,b]=parser.parse(item.text).calls;
  assert.deepEqual([a.id,a.index,a.resultIndex,a.result],['a',1,3,messages[3].content]);
  assert.deepEqual([b.id,b.index,b.resultIndex,b.result],['b',1,2,'true']);
  assert.equal(JSON.parse(item.text)[0].tool_calls[0].function.arguments,'{ "sku": 1 }');
});

test('never stitches incomplete histories or silently selects just the longest',()=>{
  const snapshots=extract(har([request(json([call])),response(json([output])),
    request(json([call,{...output,output:null}])),one]));
  assert.deepEqual(snapshots.map(x=>[x.entry,x.missing]),[[1,1],[3,1],[4,0]]);
  assert.equal(parser.parse(snapshots[0].text).calls[0].resultIndex,null);
});

test('skips invalid, ambiguous or unrelated bodies before projecting any part',()=>{
  const invalid = [
    json({input:history,messages:history}),json({input:history,status:'failed'}),
    json({output:history}),json([call,call,output]),json([call,output,output]),
    json([{...call,arguments:'{"id":0,"id":1}'},output]),
    json([call,{...output,output:'{"x":9007199254740993}'}]),
    json([call,{...output,output:1}]).replace('"output":1','"output":1.0000000000000001'),
    json([call,{...output,output:1}]).replace('"output":1','"output":1,"output":2'),
    json([{role:'user',content:marker}]),marker, 'data: '+json(history), '[1,2,3]',
    json({nested:{input:history}}), json([{...call,extra:'x'.repeat(2*1024*1024)}])
  ];
  const unrelated = [
    {request:{cookies:[{text:json(history)}],headers:[{value:json(history)}],url:json(history)},
      response:{text:json(history)}},response(json(history),'gzip'),response('+++','base64'),
    response(Buffer.from([255,255,255]).toString('base64'),'base64'),...invalid.map(request)];
  assert.deepEqual(extract(har(unrelated)),[]);
  assert.equal(extract(har([...unrelated,one]))[0].entry,unrelated.length+1);
});

test('browser global and Node extract identical tool histories from both ticket runs',()=>{
  const context={TextEncoder,TextDecoder,atob};
  for (const file of ['trace-parser.js','trace-recording.js']) vm.runInNewContext(asset(file),context);
  const checks=plan(JSON.parse(asset('trace-examples/ticket-checks.json')));
  for (const [phase,status] of [['before','MISMATCH'],['after','MATCH']]) {
    const raw=asset('trace-examples/ticket-'+phase+'.json');
    const recording=har([response(raw)]);
    assert.equal(json(context.TraceRecording.extract(recording)),json(extract(recording)));
    const [item]=extract(recording);
    const parsed=parser.parse(item.text);
    assert.equal(parsed.eventCount,4);
    assert.equal(run(parsed,checks).status,status);
    const shape=({id,name,args,result,complete})=>({id,name,args,result,complete});
    assert.deepEqual(parsed.calls.map(shape),parser.parse(raw).calls.map(shape));
  }
});

test('bounds recordings, entries and results without leaking input in errors',()=>{
  for (const text of [marker,'{"log":{"entries":["'+marker+'",]}',json({log:{entries:marker}})]){
    assert.throws(()=>extract(text),error=>/HAR/.test(error.message)&&!error.message.includes(marker));
  }
  assert.throws(()=>extract('界'.repeat(6*1024*1024)),/16 MiB/);
  assert.throws(()=>extract(har(Array(2001).fill(null))),/2,000/);
  assert.equal(extract(har(Array(64).fill(one))).length,64);
  assert.throws(()=>extract(har(Array(65).fill(one))),/64 histories/);
  const big=request(json([call,{...output,output:'x'.repeat(1024*1024)}]));
  assert.throws(()=>extract(har(Array(8).fill(big))),/8 MiB/);
});
