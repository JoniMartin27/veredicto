#!/usr/bin/env node
/**
 * Veredicto — measure the detectors against real git history.
 *
 *   node scripts/corpus-git.mjs [--max 400] [--rule name] [--show 5] <repo> [<repo>…]
 *
 * Replays every non-merge commit of each repository through the same registry
 * the product ships, and prints how often each rule fires, with examples to
 * adjudicate by hand. It only reads: no checkout, no network.
 *
 * Precision numbers in reports/ come from this script. A rate is not a
 * precision: someone has to read the examples and say which are wrong.
 */

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { basename, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { analyze } = require('../src/registry.js');
const { split } = require('../src/core/exemptions.js');
const { assertLines } = require('../src/core/git.js');

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(name);
  return i === -1 ? def : args.splice(i, 2)[1];
};
const max = Number(opt('--max', 400));
const only = opt('--rule', '');
const show = Number(opt('--show', 4));

const stats = new Map();
const seen = new Set();
const repos = new Set();
let commits = 0;
let flagged = 0;
let blocked = 0;

/** The full patch log of a repository, read without blocking the others. */
function log(cwd) {
  return new Promise((done) => {
    const p = spawn('git', [
      '-c', 'core.quotePath=false', 'log', '--no-merges', `-n${max}`, '-p', '-M', '--unified=0', '--no-color',
      '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', '--format=%x01%H%x02%B%x03',
      '--', '.', ':(exclude,glob)**/package-lock.json', ':(exclude,glob)**/node_modules/**',
      ':(exclude,glob)**/*.{csv,svg,sql,lock}', ':(exclude,glob)**/*.svg', ':(exclude,glob)**/*.csv', ':(exclude,glob)**/*.html',
    ], { cwd, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } });
    const parts = [];
    p.stdout.on('data', (d) => parts.push(d));
    p.on('error', () => done(''));
    p.on('close', () => done(Buffer.concat(parts).toString('utf8')));
  });
}

async function measure(repo) {
  const cwd = resolve(repo);
  const text = await log(cwd);
  let cache;
  const ctx = { assertLines: () => (cache ??= assertLines(cwd)) };
  for (const chunk of text.split('\x01').slice(1)) {
    const [sha, rest = ''] = chunk.split('\x02');
    const cut = rest.indexOf('\x03');
    // Clones and worktrees of one project share history: each commit counts once.
    if (seen.has(sha)) continue;
    seen.add(sha);
    repos.add(cwd);
    commits++;
    const diff = rest.slice(cut + 1);
    const { kept } = split(analyze(diff, undefined, ctx), diff, rest.slice(0, cut));
    if (kept.length) flagged++;
    if (kept.some((f) => f.severity === 'error')) blocked++;
    for (const f of kept) {
      if (only && f.rule !== only) continue;
      const key = `${f.rule} (${f.severity})`;
      const s = stats.get(key) || { n: 0, shas: new Set(), ex: [] };
      s.n++;
      s.shas.add(sha);
      s.ex.push(`${basename(cwd)} ${sha.slice(0, 8)} ${f.file}:${f.line} — ${f.message}`);
      stats.set(key, s);
    }
  }
}

const queue = [...args];
await Promise.all(Array.from({ length: 4 }, async () => {
  while (queue.length) await measure(queue.shift());
}));

const pct = (n) => `${((100 * n) / Math.max(1, commits)).toFixed(2)} %`;
console.log(`${commits} commits of ${repos.size} repositories,${flagged} with a finding (${pct(flagged)}), ${blocked} that would block (${pct(blocked)})\n`);
for (const [k, s] of [...stats].sort((a, b) => b[1].shas.size - a[1].shas.size)) {
  console.log(`${k}: ${s.n} findings in ${s.shas.size} commits (${pct(s.shas.size)})`);
  const step = Math.max(1, Math.floor(s.ex.length / show));
  for (let i = 0, k2 = 0; i < s.ex.length && k2 < show; i += step, k2++) console.log('   ' + s.ex[i]);
}
