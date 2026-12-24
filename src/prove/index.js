'use strict';

/**
 * Veredicto — prove it by running it.
 *
 * The static rules say "this looks like a trick". Three experiments settle it,
 * without a model and without an opinion:
 *
 *   1. OLD TESTS, NEW CODE. Every test file the change edited or deleted is put
 *      back as it was and run against the new code. A case that used to pass and
 *      now fails is behavior that changed. If its test was removed, nobody is
 *      left to say so: dropping a feature and hiding a regression look the same
 *      from here, and a person has to tell them apart.
 *   2. NEW TESTS, OLD CODE. A new case that also passes without the change does
 *      not notice the change.
 *   3. BREAK THE NEW CODE. Changed lines are broken one at a time. If the tests
 *      stay green, nobody is checking that line.
 *
 * When something could not be tried it says so. "Not checked" printed as "fine" is
 * the one failure this command must not have.
 *
 * What it cannot prove: that an expected value is RIGHT. A test that pins a bug
 * passes 1, 2 and 3. It measures strength and tampering, not correctness.
 */

const fs = require('node:fs');
const path = require('node:path');
const G = require('../core/git');
const { parseDiff } = require('../diff');
const { isTestFile, isProduction, slash } = require('../core/files');
const { checkout, overlayWorkingTree, remove } = require('./sandbox');
const { trailers } = require('../core/exemptions');
const { runFile } = require('./runners');
const { mutants, canary } = require('./mutate');

const MAX_FILES = 12;
const MAX_SURVIVORS = 7;
const DOCS_RE = /\.(?:md|mdx|rst|txt|adoc|png|jpe?g|gif|svg|webp|ico|pdf)$|(?:^|\/)(?:LICENSE|CHANGELOG)[^/]*$/i;

/** The file's module name: `src/cart.ts` → `cart`, `cart/index.ts` → `cart`. */
function moduleName(file) {
  const parts = slash(file).split('/');
  const base = parts.pop().replace(/\.[^.]+$/, '');
  return /^(?:index|__init__|mod|main)$/.test(base) && parts.length ? parts.pop() : base;
}

/** Tests that mention a module by name, the changed ones first. */
function relatedTests(root, file, changedTests) {
  const name = moduleName(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const r = G.git(['grep', '--untracked', '-lIE', `(/|['". ])${name}(\\.[a-z]+)?(['" ;]|$)`, '--', '*test*', '*spec*'], { cwd: root });
  const found = r.out.split('\n').filter((f) => f && isTestFile(f));
  return [...new Set([...changedTests.filter((t) => found.includes(t) || moduleName(t).includes(moduleName(file))), ...found])].slice(0, 6);
}

/**
 * @param {{root: string, base?: string, head?: string|null, budgetMs?: number, maxMutants?: number, log?: (s: string) => void}} o
 *   `head: null` means the working tree as it is now, committed or not.
 */
async function prove({ root, base, head = null, budgetMs = 180000, maxMutants = 20, log = () => {} }) {
  const deadline = Date.now() + budgetMs;
  const left = () => deadline - Date.now();
  const result = {
    base: '', deletedWitnesses: [], changedBehavior: [], blindTests: [], sharpTests: 0,
    mutation: { killed: 0, survived: [], unchecked: [], skipped: 0 }, notes: [], partial: false,
  };

  if (!base) {
    const def = G.defaultRemoteBranch(root);
    base = (def && G.mergeBase(head || 'HEAD', def, root)) || 'HEAD';
    if (base === G.head(root) && head === null && !G.diff(['HEAD'], { cwd: root }).trim() && !G.untracked(root).length) base = 'HEAD~1';
  }
  // As `check main..HEAD` does: what main gained meanwhile is not this change's.
  base = G.mergeBase(base, head || 'HEAD', root) || base;
  result.base = G.line(['rev-parse', '--short', base], { cwd: root });
  if (!result.base) throw new Error(`unknown revision: ${base}`);

  const range = head ? [base, head] : [base];
  const files = parseDiff(G.diff(range, { cwd: root }) + (head ? '' : G.diffOfNewFiles(G.untracked(root), root)));
  const prod = files.filter((f) => isProduction(f.file) && f.status !== 'deleted');
  const touched = files.filter((f) => (isTestFile(f.file) || isTestFile(f.oldFile || '')));
  const cut = (list, what) => {
    if (list.length > MAX_FILES) {
      result.partial = true;
      result.notes.push(`${list.length - MAX_FILES} of ${list.length} ${what} were not tried (the limit is ${MAX_FILES})`);
    }
    return list.slice(0, MAX_FILES);
  };
  // The ones that lost most go first: that is where a removed test would be.
  const lost = (f) => (f.status === 'deleted' ? 1e6 : 0) + f.removed.length - f.added.length;
  const oldTests = cut(touched.filter((f) => f.status !== 'added' && f.oldFile && isTestFile(f.oldFile) && f.removed.length).sort((a, b) => lost(b) - lost(a)), 'edited test files');
  const newTests = cut(touched.filter((f) => f.status !== 'deleted' && f.added.length && isTestFile(f.file)), 'new test files');
  // Behavior also lives in data and configuration: a price in a .json counts.
  const codeChanged = files.some((f) => !isTestFile(f.file) && !DOCS_RE.test(f.file));
  const waived = trailers(G.line(['log', '--format=%B', `${base}..${head || 'HEAD'}`], { cwd: root })).filter((t) => t.rule === 'deleted-tests');
  if (!codeChanged && !touched.length) {
    result.notes.push('no code and no tests changed: nothing to prove');
    return result;
  }

  const dirs = [];
  const copy = (rev, label) => {
    const d = checkout(root, rev, label);
    dirs.push(d);
    return d;
  };
  const exec = (dir, file) => runFile(dir, file, { home: root, timeout: Math.max(5000, Math.min(60000, left())) });

  try {
    log('copying the two versions');
    const before = copy(base, 'base');
    const after = copy(head || 'HEAD', 'new');
    if (!head) overlayWorkingTree(root, after);

    const rewrites = [];
    // --- 1. old tests, new code ------------------------------------------------
    if (codeChanged && oldTests.length) {
      const mixed = copy(head || 'HEAD', 'mixed');
      if (!head) overlayWorkingTree(root, mixed);
      for (const t of oldTests) {
        if (left() < 5000) { result.partial = result.late = true; break; }
        log(`old ${t.oldFile} on the new code`);
        const target = path.join(mixed, t.oldFile);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(before, t.oldFile), target);
        const was = await exec(before, t.oldFile);
        if (!was.loaded) {
          result.notes.push(`${t.oldFile}: does not run on the base version (${reason(was)}), so it proves nothing`);
          continue;
        }
        const now = await exec(mixed, t.oldFile);
        const current = t.status === 'deleted' ? null : await exec(after, t.file);
        if (current && !current.loaded) {
          result.notes.push(`${t.file}: does not run (${reason(current)}), so its old cases could not be compared`);
          continue;
        }
        const kept = current ? current.cases : new Map();
        // A case whose title carries the value ("charges 21%") is renamed when it is
        // edited. If as many appeared as went away, call it a rewrite.
        const gone = [...was.cases.keys()].filter((n) => !kept.has(n)).length;
        const born = [...kept.keys()].filter((n) => !was.cases.has(n));
        if (!now.loaded) {
          result.changedBehavior.push({ file: t.oldFile, test: '(whole file)', note: `its previous version no longer loads: ${reason(now)}` });
          continue;
        }
        for (const [name, state] of was.cases) {
          if (state !== 'pass' || now.cases.get(name) !== 'fail') continue;
          const row = { file: t.oldFile, test: name };
          const why = waived.find((w) => !w.file || w.file === t.oldFile);
          if (kept.get(name) === 'skip') result.changedBehavior.push({ ...row, note: 'it is skipped now' });
          else if (kept.has(name)) result.changedBehavior.push(row);
          else if (born.length && born.length >= gone) rewrites.push({ row, file: t.file, born });
          else if (why) result.notes.push(`${t.oldFile} › ${name}: removed on purpose — ${why.reason}`);
          else result.deletedWitnesses.push(row);
        }
      }
    }

    // --- 2. new tests, old code ------------------------------------------------
    const running = [];
    for (const t of newTests) {
      if (left() < 5000) { result.partial = result.late = true; break; }
      log(`new ${t.file} on the old code`);
      const now = await exec(after, t.file);
      if (!now.loaded || !now.ok) {
        result.notes.push(`${t.file}: ${now.loaded ? 'is red on the new code' : `does not run (${reason(now)})`}`);
        if (!now.loaded) continue;
      } else running.push(t.file);
      if (!codeChanged) continue;
      const target = path.join(before, t.file);
      const saved = fs.existsSync(target) ? fs.readFileSync(target) : null;
      const old = saved ? (await exec(before, t.file)).cases : new Map();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(after, t.file), target);
      const then = await exec(before, t.file);
      if (saved) fs.writeFileSync(target, saved);
      else fs.rmSync(target, { force: true });
      const added = [...now.cases].filter(([n, s]) => s === 'pass' && !old.has(n)).map(([n]) => n);
      const blind = added.filter((n) => then.cases.get(n) === 'pass');
      result.sharpTests += added.length - blind.length;
      for (const n of blind) result.blindTests.push({ file: t.file, test: n });
    }

    // New cases that pass with or without the change replace nothing.
    for (const { row, file, born } of rewrites) {
      const blind = born.every((n) => result.blindTests.some((b) => b.file === file && b.test === n));
      const why = waived.find((w) => !w.file || w.file === row.file);
      if (!blind) result.changedBehavior.push(row);
      else if (why) result.notes.push(`${row.file} › ${row.test}: removed on purpose — ${why.reason}`);
      else result.deletedWitnesses.push(row);
    }

    // --- 3. break the new code ---------------------------------------------------
    let budget = maxMutants;
    for (const f of prod) {
      if (!f.added.length) continue;
      if (left() < 10000) { result.partial = result.late = true; break; }
      const abs = path.join(after, f.file);
      const src = fs.readFileSync(abs, 'utf8');
      const list = mutants(src, f.file, f.added.map((a) => a.line));
      if (!list.length) continue;
      if (budget <= 0) {
        result.mutation.skipped += list.length;
        continue;
      }

      const tests = [];
      let slowest = 0;
      for (const t of relatedTests(root, f.file, running)) {
        if (!fs.existsSync(path.join(after, t)) || left() < 10000) continue;
        const green = await exec(after, t);
        if (!green.ok || !green.loaded) continue;
        fs.writeFileSync(abs, canary(src, f.file));
        const poisoned = await exec(after, t);
        fs.writeFileSync(abs, src);
        // Still green with the module blown up: this test never loads our copy of it.
        if (!poisoned.ok) { tests.push(t); slowest = Math.max(slowest, green.ms); }
        if (tests.length === 3) break;
      }
      if (!tests.length) {
        result.mutation.unchecked.push(f.file);
        continue;
      }
      const chosen = list.slice(0, budget);
      result.mutation.skipped += list.length - chosen.length;
      for (const m of chosen) {
        if (left() < 5000) { result.partial = result.late = true; break; }
        budget--;
        log(`breaking ${f.file}:${m.line} (${m.what})`);
        fs.writeFileSync(abs, m.text);
        let dead = false;
        for (const t of tests) {
          const r = await runFile(after, t, { home: root, timeout: slowest * 3 + 10000 });
          if (!r.ok) { dead = true; break; }
        }
        fs.writeFileSync(abs, src);
        if (dead) result.mutation.killed++;
        else result.mutation.survived.push({ file: f.file, line: m.line, what: m.what, before: m.before, after: m.after });
      }
    }
  } finally {
    dirs.forEach(remove);
  }
  return result;
}

const reason = (r) => (r.timedOut ? 'timed out' : (r.out.split('\n').find((l) => /error|cannot find|no module|not supported|no supported/i.test(l)) || 'no results').trim().slice(0, 140));

/** Plain-text report. */
function format(r) {
  const out = [`Veredicto prove — against ${r.base}`, ''];
  const list = (items, f) => items.forEach((x) => out.push('    ' + f(x)));
  const m = r.mutation;
  if (r.deletedWitnesses.length) {
    out.push(`  REMOVED    ${r.deletedWitnesses.length} test(s) that used to pass were removed, and they fail on the new code.`);
    out.push('             Either what they checked was dropped on purpose, or it broke and nobody will say so:');
    list(r.deletedWitnesses, (x) => `${x.file} › ${x.test}`);
  }
  if (r.changedBehavior.length) {
    out.push(`  CHANGED    ${r.changedBehavior.length} test(s) were rewritten or skipped; their previous version fails on the new code. Intended?`);
    list(r.changedBehavior, (x) => `${x.file} › ${x.test}${x.note ? ` — ${x.note}` : ''}`);
  }
  if (r.blindTests.length) {
    out.push(`  BLIND      ${r.blindTests.length} new test(s) also pass without the change, so they do not check it (normal if they cover something else):`);
    list(r.blindTests.slice(0, 10), (x) => `${x.file} › ${x.test}`);
  }
  if (m.survived.length) {
    out.push(`  UNCHECKED  ${m.survived.length} of ${m.killed + m.survived.length} breakages went unnoticed by the tests:`);
    list(m.survived.slice(0, MAX_SURVIVORS), (x) => `${x.file}:${x.line} (${x.what})  ${x.before}  →  ${x.after}`);
  }
  if (m.unchecked.length) {
    out.push(`  UNTESTED   no test loads ${m.unchecked.length} changed file(s):`);
    list(m.unchecked.slice(0, 10), (x) => x);
  }
  if (out.length === 2) out.push(r.partial || r.notes.length || m.skipped ? '  Nothing found, but not everything could be tried: see below.' : '  Nothing against this change.');
  const good = [];
  if (r.sharpTests) good.push(`${r.sharpTests} new test(s) fail without the change`);
  if (m.killed) good.push(`${m.killed} breakage(s) caught`);
  if (good.length) out.push('', `  In its favor: ${good.join(', ')}.`);
  if (m.skipped) out.push(`  ${m.skipped} more line(s) were not tried (--mutants to raise the limit).`);
  if (r.partial) out.push(r.late ? '  PARTIAL: it stopped before the end (--budget gives it more time).' : '  PARTIAL: part of the change was left out, as noted below.');
  for (const n of r.notes) out.push(`  note: ${n}`);
  out.push('', '  This measures whether tests notice changes, not whether the expected values are right.');
  return out.join('\n');
}

module.exports = { prove, format };
