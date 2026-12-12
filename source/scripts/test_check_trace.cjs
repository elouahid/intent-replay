'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const {createHash} = require('node:crypto');
const {cases} = require('../fixtures/agent-claim-repair.json');

const cli = join(__dirname, 'check_trace.cjs');
const sha = text => createHash('sha256').update(text).digest('hex');
const plan = {schema:'intent-replay.trace-checks.v1', checks:[
  {kind:'field',tool:'reschedule_booking',occurrence:1,source:'result',path:['action','status'],expected:'suppressed'},
  {kind:'count',tool:'get_booking',expected:2}
]};

function run(t, trace, checks = JSON.stringify(plan)) {
  const dir = fs.mkdtempSync(join(tmpdir(),'private-name-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = join(dir,'private-name.json'), rules = join(dir,'private-name-checks.json');
  if (trace !== null) fs.writeFileSync(file, trace);
  fs.writeFileSync(rules, checks);
  const {status, stdout, stderr} = spawnSync(process.execPath, [cli, trace === null ? dir : file, rules], {encoding:'utf8'});
  assert.doesNotMatch(stdout + stderr, /private-name|reschedule_booking|IR-1042|committed|suppressed|SECRET|SyntaxError/);
  return {status, text:stdout + stderr};
}

test('preserved histories differ under one plan, with exact byte and canonical checks hashes', t => {
  for (const [i, exit] of [1,0].entries()) {
    const input = JSON.stringify(cases[i].source_report.agent_execution.requests.at(-1).input) + '\r\n';
    const {status,text} = run(t,input);
    assert.equal(status,exit);
    assert.ok(text.includes('Trace bytes SHA-256 ' + sha(input)));
    assert.ok(text.includes('Canonical checks SHA-256 ' + sha(JSON.stringify(plan,null,2) + '\n')));
    assert.ok(text.includes('Check 1 ' + (exit ? 'MISMATCH' : 'MATCH') + ' | call event 7 | result event 8'));
    assert.ok(text.includes('Check 2 MATCH'));
  }
});

test('a missing result prevents a match even if all checked fields match', t => {
  const input = cases[1].source_report.agent_execution.requests.at(-1).input.slice(0,-1);
  const {status,text} = run(t,JSON.stringify(input));
  assert.equal(status,2);
  assert.match(text,/Trace checks INCOMPLETE/);
});

test('unreadable, oversized, duplicate, malformed and invalid UTF-8 input are private errors', t => {
  const valid = JSON.stringify(cases[1].source_report.agent_execution.requests.at(-1).input);
  const duplicate = '{"schema":"SECRET",' + JSON.stringify(plan).slice(1);
  const invalidUtf8 = Buffer.from(valid);
  invalidUtf8[invalidUtf8.indexOf('Camera')] = 255; // The rest would parse with a replacement character.
  for (const args of [[null],[valid + ' '.repeat(2*1024*1024)],[valid,duplicate],[valid,'SECRET'],[invalidUtf8]]) {
    const {status,text} = run(t,...args);
    assert.equal(status,2);
    assert.match(text,/INCOMPLETE/);
  }
});
