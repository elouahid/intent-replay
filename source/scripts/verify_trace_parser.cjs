/* Offline checks for the browser parser. Reads the original fixture without modifying it. */
'use strict';
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {join} = require('node:path');
const vm = require('node:vm');
const source = join(__dirname, '..');
const file = join(source, 'intent_replay/static/trace-parser.js');
const {parse, json} = require(file);
const read = value => parse(JSON.stringify(value));
const secret = 'sensitive-placeholder';
const fn = (name = 'lookup') => ({name, arguments:'{"id":31}'});
const request = (id = 'a') => ({type:'function_call', call_id:id, ...fn()});
const response = (output, id = 'a') => ({type:'function_call_output', call_id:id, output});
const calls = {role:'assistant', tool_calls:[
  {id:'a', type:'function', function:fn()}, {id:'b', type:'function', function:fn('edit')}
]};
const tool = {role:'tool', tool_call_id:'b', content:'{"done":false}'};
const messages = [{role:'user', content:secret}, calls, tool, {...tool, tool_call_id:'a', content:'hello'}];
const history = [{role:'user', content:secret}, {type:'reasoning', encrypted_content:secret},
  request(), response('{"done":true}'), {type:'message', role:'assistant', content:[{type:'output_text', text:secret}]}];

// The deferred script also works without CommonJS, network, DOM or storage.
const context = {TextEncoder};
vm.runInNewContext(readFileSync(file, 'utf8'), context);
for (const transcript of [messages, {messages}, history, {input:history}]) {
  const value = JSON.stringify(transcript);
  assert.equal(JSON.stringify(context.TraceParser.parse(value)), JSON.stringify(parse(value)));
  assert(!JSON.stringify(parse(value)).includes(secret));
}
assert.deepEqual(read({messages}), {
  format:'Chat Completions', eventCount:4, calls:[
    {index:2, id:'a', name:'lookup', args:{id:31}, resultIndex:4, result:'hello', complete:true},
    {index:2, id:'b', name:'edit', args:{id:31}, resultIndex:3, result:{done:false}, complete:true}
  ]
});
assert.deepEqual(read(history), {format:'Responses', eventCount:5, calls:[
  {index:3, id:'a', name:'lookup', args:{id:31}, resultIndex:4, result:{done:true}, complete:true}
]});

// Validate the last saved native input for each independent historical branch.
// Never concatenate successive request histories or project backend decisions onto them.
const fixture = JSON.parse(readFileSync(join(source,'fixtures/agent-claim-repair.json'), 'utf8'));
assert.equal(fixture.cases.length, 4);
for (const item of fixture.cases) {
  const events = item.source_report.agent_execution.requests.at(-1).input;
  const imported = read(events);
  const withdrawal = item.scenario_id === 'withdraw-before-execution';
  assert.equal(imported.eventCount, withdrawal ? 12 : 8);
  assert.equal(imported.calls.length, withdrawal ? 3 : 2);
  assert(imported.calls.every(call => call.complete));
  assert.equal(imported.calls[1].name, 'reschedule_booking');
  const state = withdrawal && item.implementation === 'corrected' ? 'suppressed' : 'committed';
  assert.equal(imported.calls[1].result.action.status, state);
  if (withdrawal) assert.equal(imported.calls[2].result.action.status, state);
}

assert.deepEqual(read([request()]).calls[0],
  {index:1, id:'a', name:'lookup', args:{id:31}, resultIndex:null, result:null, complete:false});
for (const value of [null, 'null', '', '  ', '""', [], '[]']) {
  const call = read([request(), response(value)]).calls[0];
  assert(!call.complete);
  assert.equal(call.resultIndex, 2);
}
for (const value of [false, true, 0, 0.001, {status:'failed'}, [{type:'input_text', text:'hi'}], 'text']) {
  for (const output of [value, JSON.stringify(value)]) {
    const call = read([request(), response(output)]).calls[0];
    assert(call.complete);
    assert.deepEqual(call.result, value);
  }
}
assert.deepEqual(json('{"left":{"key":1},"right":{"key":2},"quoted":"\\"x\\":", "escaped\\\\":{}}').left, {key:1});
assert.equal(json('1.230e2'), 123);
assert.equal(json('-2.500E-3'), -0.0025);
assert.equal(json('{"__proto__":{"polluted":true}}').__proto__.polluted, true);
assert.equal({}.polluted, undefined);
for (const raw of [
  'invalid ' + secret, '{"k":0,"k":1}', '{"k":1, "\\u006b" :2}', 'NaN', 'Infinity', '1e500', '1e-999',
  '9007199254740993', '1.0000000000000001', '[null,]', '[]{}', '['.repeat(49)+']'.repeat(49),
  '"' + '界'.repeat(700000) + '"'
]) assert.throws(() => json(raw), error => !error.message.includes(secret));

const a = request(), b = response('ok');
const invalid = [
  [], {input:history, messages}, {messages:history}, {input:messages}, {output:history},
  {input:history, status:'failed'}, {messages, choices:[]}, [a, b, calls], [b], [b, a],
  [a, a], [a, b, b], [a, response('ok','other')], [a, {...b, name:'other'}],
  [a, {...b, status:'incomplete'}], [{...a, status:'in_progress'}], [{...a, role:'tool'}],
  [{...a, name:secret+' <script>'}], [request('')], [request('a\n')], [request(123)],
  [a, {...b, output:undefined}], [a, {...b, arguments:'{}'}], [a, response('{broken '+secret)],
  [a, response('[1')], [a, response('{"x":1,"\\u0078":2}')], [a, response('9007199254740993')],
  [{...a, arguments:{}}], [{...a, arguments:'[]'}], [{...a, arguments:'{"k":1,"k":0}'}],
  [a, {type:'computer_call'}], [a, {type:'tool_use'}], [a, {type:'function_call_output',tool_call_id:'a',output:'x'}],
  [calls, {...tool, content:undefined}], [calls, tool, tool], [tool, calls],
  [calls, {role:'assistant', function_call:fn()}], [calls, {role:'assistant', content:[{type:'tool_use'}]}],
  [{...calls, role:'user'}], [{...calls, tool_calls:[{id:'a',type:'custom',function:fn()}]}],
  [{...calls, tool_calls:[{id:'a',type:'function',function:{name:'f',arguments:{}}}]}],
  [calls, {role:'assistant', tool_calls:[calls.tool_calls[0]]}],
  [calls, {role:'assistant', type:'message', content:secret}], [null, a], [a, {}],
  Array(5001).fill({role:'user', content:''}), Array.from({length:501}, (_,i) => request('id'+i))
];
for (const transcript of invalid) {
  assert.throws(() => read(transcript), error => error instanceof Error && !error.message.includes(secret));
}
console.log('PASS: 4 retained histories, both formats, privacy, bounds, missing results and '+invalid.length+' rejected transcripts.');
