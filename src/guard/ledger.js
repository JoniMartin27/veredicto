'use strict';

/**
 * Veredicto — the session ledger.
 *
 * What actually happened in an agent session, written down by the hooks as it
 * happens: which repositories were touched and what they looked like before,
 * which files were changed, which commits were made, which test runs finished
 * and how. The agent does not write here, so "all tests pass" can be compared
 * against something the agent did not say itself.
 *
 * One append-only JSONL file per session, on this machine only. Hooks run in
 * parallel, and appending a line is the one write that does not need a lock. It
 * holds paths and test command names; no code, no output, no prompts.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const KEEP_MS = 14 * 24 * 3600 * 1000;

const home = () => process.env.VEREDICTO_HOME || path.join(os.homedir(), '.veredicto');
const dir = () => path.join(home(), 'sessions');
const fileOf = (session) => path.join(dir(), String(session || 'unknown').replace(/[^\w-]/g, '_').slice(0, 80) + '.jsonl');

function append(session, entry) {
  fs.mkdirSync(dir(), { recursive: true });
  fs.appendFileSync(fileOf(session), JSON.stringify({ t: Date.now(), ...entry }) + '\n');
}

function readFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const l of text.split('\n')) {
    if (!l) continue;
    try {
      out.push(JSON.parse(l));
    } catch {
      /* a half-written line from a killed process */
    }
  }
  return out;
}

const read = (session) => readFile(fileOf(session));

/**
 * What OTHER sessions changed in the last hours, by hand or from the shell.
 * @returns {(file: string) => 0|1|2} 2 for that very file, 1 for a folder it is in
 */
function changedElsewhere(session, withinMs = 12 * 3600 * 1000) {
  const mine = fileOf(session);
  const out = new Set();
  let names = [];
  try {
    names = fs.readdirSync(dir());
  } catch {
    return () => 0;
  }
  for (const n of names) {
    const f = path.join(dir(), n);
    if (f === mine) continue;
    try {
      if (Date.now() - fs.statSync(f).mtimeMs > withinMs) continue;
    } catch {
      continue;
    }
    for (const e of readFile(f)) {
      if (e.k === 'edit') out.add(e.file);
      if (e.k === 'shell') for (const p of e.files) out.add(p);
    }
  }
  return (file) => {
    if (out.has(file)) return 2;
    for (let p = file; p.includes('/'); p = p.slice(0, p.lastIndexOf('/'))) if (out.has(p)) return 1;
    return 0;
  };
}

/** Forget sessions nobody will come back to. */
function prune() {
  try {
    for (const n of fs.readdirSync(dir())) {
      const f = path.join(dir(), n);
      if (Date.now() - fs.statSync(f).mtimeMs > KEEP_MS) fs.rmSync(f, { force: true });
    }
  } catch {
    /* nothing to prune */
  }
}

module.exports = { home, append, read, changedElsewhere, prune };
