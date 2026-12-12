/* Local transcript checks. Do not log paths, tool data or parser exceptions. */
'use strict';
const fs = require('node:fs');
const {resolve} = require('node:path');
const {createHash} = require('node:crypto');
const parser = require('../intent_replay/static/trace-parser.js');
const checks = require('../intent_replay/static/trace-checks.js');

const usage = 'node source/scripts/check_trace.cjs <trace.json> <checks.json>';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const limit = 2 * 1024 * 1024;

function read(file) {
  if (/^[\\/]{2}/.test(resolve(file))) throw new Error();
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.size > limit) throw new Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.size !== before.size) throw new Error();
    const bytes = Buffer.alloc(opened.size);
    for (let offset = 0; offset < bytes.length;) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset);
      if (!n) throw new Error();
      offset += n;
    }
    const after = fs.fstatSync(fd);
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) throw new Error();
    return {bytes, text:new TextDecoder('utf-8', {fatal:true}).decode(bytes)};
  } finally {
    fs.closeSync(fd);
  }
}

function main(args) {
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage + '\nUse local regular UTF-8 JSON files up to 2 MiB each. Supply a Chat Completions or Responses history and 1–40 saved checks.\nOnly recorded fields are checked. No tool execution, network access or proof of backend state.\nExit 0 MATCH, 1 MISMATCH, 2 INCOMPLETE or invalid input.');
    return 0;
  }
  if (args.length !== 2) {
    console.error(usage);
    return 2;
  }
  let stage = 'Unreadable or unsupported trace';
  try {
    const input = read(args[0]);
    const trace = parser.parse(input.text);
    stage = 'Unreadable or unsupported checks';
    const plan = checks.plan(parser.json(read(args[1]).text));
    stage = 'Could not evaluate the supplied history';
    const {status, rows} = checks.run(trace, plan);
    console.log('Trace checks ' + status);
    console.log('Trace bytes SHA-256 ' + sha(input.bytes));
    console.log('Canonical checks SHA-256 ' + sha(checks.serialize(plan)));
    rows.forEach(({status, index, resultIndex}, i) => {
      console.log('Check ' + (i+1) + ' ' + status +
        (index ? ' | call event ' + index : '') + (resultIndex ? ' | result event ' + resultIndex : ''));
    });
    return status === 'MATCH' ? 0 : status === 'MISMATCH' ? 1 : 2;
  } catch {
    console.error('Trace checks INCOMPLETE. ' + stage + '. See --help for limits.');
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
