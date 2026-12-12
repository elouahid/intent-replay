/* Offline checks over imported messages only. Does not execute tools or issue requests. */
'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const {createHash} = require('node:crypto');
const {join} = require('node:path');
const {parse, json} = require('../intent_replay/static/trace-parser.js');
const {schema, plan, run, serialize, label, fields} = require('../intent_replay/static/trace-checks.js');

const sample = name => readFileSync(join(__dirname, '../intent_replay/static/trace-examples', name + '.json'), 'utf8');
const count = (tool, expected) => ({kind:'count', tool, expected});
const field = (tool, path, expected, occurrence=1, source='result') =>
  ({kind:'field', tool, occurrence, source, path, expected});
const fixed = (...checks) => plan({schema, checks});
const call = (call_id, name='lookup') => ({type:'function_call', call_id, name, arguments:'{}'});
const result = (call_id, output) => ({type:'function_call_output', call_id, output:JSON.stringify(output)});
const trace = (...items) => parse(JSON.stringify(items));

test('SDK ticket examples distinguish the close response from the subsequent read', () => {
  const checks = fixed(count('close_ticket',1), count('read_ticket',1),
    field('close_ticket',['ticket_id'],'T-381',1,'args'), field('close_ticket',['ok'],true),
    field('read_ticket',['ticket_id'],'T-381'), field('read_ticket',['status'],'closed'));
  const original = serialize(checks);
  for (const [name, digest, actual, status] of [
    ['before','658185d2c66025eecf889677abdad402504b749bcb59642f31cdecc96ae2b2e5','open','MISMATCH'],
    ['after','4f8e27e7d4e6b534da9189114dcb32c637cff702d0c0c468df3aecc2e31e961a','closed','MATCH']
  ]) {
    const text = sample('ticket-' + name);
    assert.equal(createHash('sha256').update(text).digest('hex'), digest);
    const report = run(parse(text), plan(json(original)));
    assert.equal(report.status,status);
    assert.ok(report.rows.slice(0,-1).every(r => r.status === 'MATCH'));
    assert.deepEqual(report.rows.at(-1), {index:4,resultIndex:5,actual,status});
    assert.deepEqual(Object.keys(report).sort(), ['rows','status']);
    assert.doesNotMatch(JSON.stringify(report), /Close ticket|call_|msg_|assistant|execution|approval/);
  }
  assert.equal(serialize(checks), original);
});

test('retained booking histories use the second read and the same expectations in each case', () => {
  const {cases} = require('../fixtures/agent-claim-repair.json');
  const checks = fixed(count('get_booking',2), field('get_booking',['action'],null),
    field('reschedule_booking',['action','status'],'suppressed'),
    field('get_booking',['booking','starts_at'],'2026-11-18T15:00:00+00:00',2));
  for (const [i, side] of ['before','after'].entries()) {
    const text = sample('booking-' + side);
    assert.deepEqual(json(text), cases[i].source_report.agent_execution.requests.at(-1).input);
    const {status, rows} = run(parse(text), checks);
    assert.equal(status, i ? 'MATCH' : 'MISMATCH');
    assert.deepEqual(rows.map(r=>r.status), ['MATCH','MATCH',status,status]);
    assert.deepEqual(rows.map(r=>[r.index,r.resultIndex]), [[null,null],[4,5],[7,8],[11,12]]);
    assert.equal(rows[2].actual, i ? 'suppressed' : 'committed');
    assert.equal(rows[3].actual, i ? '2026-11-18T15:00:00+00:00' : '2026-11-18T16:00:00+00:00');
  }
});

test('parallel Chat Completions results follow call IDs and occurrence follows call order', () => {
  const history = parse(JSON.stringify({messages:[
    {role:'assistant',tool_calls:['a','b'].map(id => ({type:'function',id,
      function:{name:'lookup',arguments:JSON.stringify({id})}}))},
    {role:'tool',tool_call_id:'b',content:'false'},
    {role:'tool',tool_call_id:'a',content:'true'}
  ]}));
  const checks = fixed(field('lookup',[],true), field('lookup',[],false,2), field('lookup',['id'],'b',2,'args'));
  const report = run(history,checks);
  assert.equal(report.status,'MATCH');
  assert.deepEqual(report.rows.map(r=>r.resultIndex), [3,2,2]);
});

test('serial checks distinguish call order from the arrival of the previous result', () => {
  const order = {kind:'sequence',expected:['write','lookup']};
  const checks = fixed(order);
  const [w,r] = [call('a','write'),call('b','lookup')];
  const [a,b] = [result('a',true),result('b',true)];
  assert.equal(run(trace(w,a,r,b),checks).status,'MATCH');
  for (const events of [[r,b,w,a],[w,r,a,b],[w,r,b,a],[w,a]]) {
    assert.equal(run(trace(...events),checks).status,'MISMATCH');
  }
  assert.equal(run(trace(w,r,b),checks).status,'INCOMPLETE');
  assert.throws(()=>fixed(order,order));
  assert.throws(()=>fixed(order,count('write',0)));
  assert.throws(()=>fixed(order,field('lookup',[],true,2)));
  assert.throws(()=>fixed({...order,expected:['']}));
});

test('an unfinished call prevents overall MATCH even when the requested fields match', () => {
  const incomplete = trace(call('first'),result('first',{ok:true}),call('second','write'));
  const checks = fixed(field('lookup',['ok'],true), count('unwanted',0));
  assert.equal(run(incomplete,checks).status,'INCOMPLETE');
  const report = run(incomplete,fixed(count('write',2),field('write',['ok'],true)));
  assert.equal(report.status,'INCOMPLETE');
  assert.deepEqual(report.rows.map(r=>r.status), ['MISMATCH','INCOMPLETE']);
  assert.deepEqual(report.rows[1], {index:3,resultIndex:null,status:'INCOMPLETE',reason:'Result missing'});
  assert.throws(()=>run({calls:[]},checks));
});

test('a zero count can match, while an absent call, missing field or object is incomplete', () => {
  const data = trace(call('one'),result('one',{nested:{id:1}, explicit:null}));
  assert.equal(run(data,fixed(count('other',0))).status,'MATCH');
  assert.equal(run(data,fixed(count('other',1))).status,'MISMATCH');
  const report = run(data,fixed(field('lookup',['explicit'],null),field('lookup',['missing'],null),
    field('lookup',['nested'],null),field('lookup',['explicit'],null,2)));
  assert.equal(report.status,'INCOMPLETE');
  assert.deepEqual(report.rows.map(r=>r.reason), [undefined,'Field missing','No comparable scalar','Call missing']);
  assert.equal(report.rows[0].status,'MATCH');
  assert.equal(report.rows[0].actual,null);
  for (const row of report.rows.slice(1)) assert.ok(!Object.hasOwn(row,'actual'));
});

test('nested array fields compare exact scalar values with no type or whitespace coercion', () => {
  const data = trace(call('one'),result('one',{items:[0,false,'0','true',' value ',null]}));
  const values = [false,0,0,true,'value','null'];
  const checks = fixed(...values.map((value,i)=>field('lookup',['items',String(i)],value)));
  assert.ok(run(data,checks).rows.every(r => r.status === 'MISMATCH'));
});

test('literal path segments preserve dots, empty keys and own JSON properties only', () => {
  const obj = json('{"a.b":1,"a":{"b":2},"":[{"x[y]":3}],"__proto__":{"id":4},"constructor":5}');
  const data = trace(call('one'),result('one',obj));
  const {list,truncated} = fields(obj);
  assert.equal(truncated,false);
  assert.equal(new Set(list.map(r=>label(r.path))).size,5);
  const checks = fixed(...list.map(({path,value})=>field('lookup',path,value)));
  assert.equal(run(data,checks).status,'MATCH');
  for (const path of [['toString'],['a','constructor'],['','length'],['__proto__','toString']]) {
    assert.equal(run(data,fixed(field('lookup',path,null))).status,'INCOMPLETE');
  }
  assert.equal(Object.prototype.id,undefined);
});

test('frozen checks are detached from edits and exported without any observed metadata', () => {
  const original = field('lookup',['status'],'open');
  const checks = fixed(original);
  const bytes = serialize(checks);
  original.expected = 'closed';
  original.path[0] = 'other';
  for (const part of [checks,checks.checks,checks.checks[0],checks.checks[0].path]) assert.ok(Object.isFrozen(part));
  assert.throws(()=>{checks.checks[0].expected='changed';},TypeError);
  assert.equal(serialize(plan(json(bytes))), bytes);
  assert.equal(serialize(checks),bytes);
  assert.doesNotMatch(bytes, /observed|resultIndex|call_id|actual|closed/);
});

test('unsupported plans, duplicate fields and contradictory counts are rejected', () => {
  const x = field('lookup',['id'],1);
  for (const invalid of [null,{},[],{schema:'other',checks:[x]},{schema,checks:[]},
    {schema,checks:[x],verified:true},{schema,checks:Array.from({length:41},(_,i)=>count('tool'+i,0))}]) {
    assert.throws(()=>plan(invalid));
  }
  for (const row of [null, {...x,kind:'script'}, {...x,source:'message'}, {...x,actual:1},
    {...x,tool:' '}, {...x,path:[1]}, {...x,path:['\n']}, {...x,path:Array(25).fill('key')},
    ...[0,1.5,501,'1'].map(occurrence=>({...x,occurrence})),
    ...[{},[],Infinity,Number.MAX_SAFE_INTEGER+1,'x'.repeat(2049)].map(expected=>({...x,expected})),
    ...[-1,501,'0',false,1.2].map(n=>count('lookup',n))]) {
    assert.throws(()=>fixed(row));
  }
  for (const rows of [[x,x],[x,{...x,expected:2}],[count('lookup',0),count('lookup',1)],
    [x,count('lookup',0)],[count('lookup',1),{...x,occurrence:2}]]) assert.throws(()=>fixed(...rows));
});

test('field discovery reports truncation rather than inventing additional values', () => {
  const values = fields(Array.from({length:301},(_,i)=>i));
  assert.equal(values.list.length,300);
  assert.equal(values.truncated,true);
  assert.deepEqual(fields({'a\nb':1,long:'x'.repeat(2049)}),{list:[],truncated:true});
});
