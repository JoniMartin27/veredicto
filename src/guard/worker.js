'use strict';

/** Veredicto — the slow half of a hook, run by limit.js. */

const { parentPort, workerData } = require('node:worker_threads');

const { kind, arg, input, cwd } = workerData;

function run() {
  if (kind === 'commit-msg') return require('./git-hooks').commitMsg(arg, cwd);
  if (kind === 'pre-push') return require('./git-hooks').prePush(arg, input, cwd);
  return { out: require('./agent').handle(input) };
}

let answer;
try {
  answer = run();
} catch (e) {
  answer = { error: (e && e.message) || String(e) };
}
parentPort.postMessage(answer);
