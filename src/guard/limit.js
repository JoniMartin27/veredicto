'use strict';

/**
 * Veredicto — work with a deadline.
 *
 * Git waits for its hooks for as long as they take. The analysis is synchronous,
 * so a timer next to it would never fire: it runs in a worker instead, and the
 * main thread is free to give up on it. Giving up lets the commit through and
 * says so; a guard that hangs a commit is worse than one that misses something.
 */

const { Worker, SHARE_ENV } = require('node:worker_threads');

/**
 * Run a worker script and wait for its one message.
 * @returns {Promise<any>} the message, or `{ error }` when it fails or is late
 */
function limited(file, workerData, ms) {
  return new Promise((resolve) => {
    const worker = new Worker(file, { workerData, env: SHARE_ENV });
    const timer = setTimeout(() => {
      worker.terminate();
      resolve({ error: `it took more than ${Math.round(ms / 1000)} s`, late: true });
    }, ms);
    const end = (r) => {
      clearTimeout(timer);
      resolve(r);
    };
    worker.on('message', end);
    worker.on('error', (e) => end({ error: e.message }));
    worker.on('exit', () => end({ error: 'it ended without an answer' }));
  });
}

module.exports = { limited };
