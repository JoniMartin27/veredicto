'use strict';

/**
 * Veredicto — run one test file with the runner its project already uses, and
 * get back the result of each case by name.
 *
 * Supported: node:test, Vitest, Jest, pytest. A runner that is not recognised is
 * reported as such; guessing would turn "could not check" into "checked, fine".
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isPython, slash } = require('../core/files');
const { which } = require('../core/which');

let seq = 0;

/** Run to completion or kill the whole process tree. */
function run(cmd, args, { cwd, timeout }) {
  return new Promise((done) => {
    const bin = path.isAbsolute(cmd) ? cmd : which(cmd);
    if (!bin) return done({ status: -1, out: `${cmd} was not found in PATH`, timedOut: false, missing: true });
    const env = { ...process.env, CI: '1', FORCE_COLOR: '0', PYTHONDONTWRITEBYTECODE: '1' };
    // Inherited from a parent `node --test` or from a git hook, these would make
    // the child report to the wrong place or write to the wrong repository.
    for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE', 'GIT_PREFIX']) delete env[k];
    const p = spawn(bin, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    let out = '';
    let timedOut = false;
    const add = (d) => { if (out.length < 4e6) out += d; };
    p.stdout.on('data', add);
    p.stderr.on('data', add);
    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32') spawn(which('taskkill') || 'taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => p.kill());
      else try { process.kill(-p.pid, 'SIGKILL'); } catch { p.kill('SIGKILL'); }
    }, timeout);
    p.on('error', (e) => { clearTimeout(timer); done({ status: -1, out: e.message, timedOut, missing: true }); });
    p.on('close', (status) => { clearTimeout(timer); done({ status, out, timedOut }); });
  });
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** Nearest directory at or above `file` (inside `root`) holding a package.json. */
function packageDir(root, file) {
  let d = path.dirname(path.join(root, file));
  while (d.length >= root.length) {
    if (fs.existsSync(path.join(d, 'package.json'))) return d;
    d = path.dirname(d);
  }
  return root;
}

/** A dependency's own entry point, looked up the way Node would. */
function findBin(from, root, rel) {
  for (let d = from; d.length >= root.length; d = path.dirname(d)) {
    const p = path.join(d, 'node_modules', rel);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

/** `--import tsx`, `--experimental-…`: flags of the project's own test script. */
function nodeFlags(script) {
  const words = (/(?:^|\s)node\s+(.*?)(?:&&|\|\||;|$)/.exec(script || '')?.[1] || '').split(/\s+/).filter(Boolean);
  const out = [];
  for (let i = 0; i < words.length; i++) {
    if (/^(?:--import|--loader|--experimental-loader|--require|-r|--conditions|-C|--env-file)$/.test(words[i])) out.push(words[i], words[++i]);
    else if (/^--(?:import|loader|require|conditions|env-file|experimental-(?!test-coverage)[\w-]+|no-warnings|enable-source-maps|disable-warning)(?:=|$)/.test(words[i])) out.push(words[i]);
  }
  return out.filter(Boolean);
}

/** Decide how to run `file`. `home` is the original repository, for its virtualenv. */
function detect(root, file, home = root) {
  if (isPython(file)) {
    const bin = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
    for (let d = path.dirname(path.join(home, file)); d.length >= home.length; d = path.dirname(d)) {
      for (const v of ['.venv', 'venv']) {
        const p = path.join(d, v, ...bin);
        if (fs.existsSync(p)) return { kind: 'pytest', cwd: path.join(root, path.relative(home, d)), python: p };
      }
    }
    return { kind: 'pytest', cwd: root, python: 'python' };
  }
  if (!/\.[cm]?[jt]sx?$/.test(file)) return null;
  const cwd = packageDir(root, file);
  const chain = [readJson(path.join(cwd, 'package.json')), readJson(path.join(root, 'package.json'))].filter(Boolean);
  let source = '';
  try { source = fs.readFileSync(path.join(root, file), 'utf8'); } catch { /* restored later */ }
  const imports = (m) => new RegExp(`["']${m}["']`).test(source);
  const scripts = chain.map((p) => Object.entries(p.scripts || {}).filter(([k]) => /^test/.test(k)).map(([, v]) => v).join(' ; ')).join(' ; ');

  if (!imports('node:test') && (imports('vitest') || /\bvitest\b/.test(scripts))) {
    const bin = findBin(cwd, root, 'vitest/vitest.mjs');
    if (bin) return { kind: 'vitest', cwd, bin };
  }
  if (!imports('node:test') && (imports('@jest/globals') || /\bjest\b/.test(scripts))) {
    const bin = findBin(cwd, root, 'jest/bin/jest.js') || findBin(cwd, root, 'jest-cli/bin/jest.js');
    if (bin) return { kind: 'jest', cwd, bin };
  }
  if (imports('node:test') || /\bnode\b.*--test\b/.test(scripts)) return { kind: 'node', cwd, flags: nodeFlags(scripts) };
  return null;
}

const entity = (s) => s.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (m, d, h, n) =>
  d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[n] ?? m);

/** Case name → 'pass' | 'fail' | 'skip', from a JUnit report. */
function parseJunit(xml) {
  const cases = new Map();
  const suites = [];
  for (const m of xml.matchAll(/<testsuite\b([^>]*?)(\/?)>|<\/testsuite>|<testcase\b((?:[^>"]|"[^"]*")*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const attr = (s, n) => entity(new RegExp(`\\b${n}="([^"]*)"`).exec(s || '')?.[1] ?? '');
    if (m[0].startsWith('</')) suites.pop();
    else if (m[0].startsWith('<testsuite')) { if (!m[2]) suites.push(attr(m[1], 'name')); }
    else {
      const body = m[4] || '';
      let name = [...suites.filter((s) => !/[\\/]|^pytest$/.test(s)), attr(m[3], 'name')].join(' > ');
      while (cases.has(name)) name += ' (again)';
      cases.set(name, /<(?:failure|error)\b/.test(body) ? 'fail' : /<skipped\b/.test(body) ? 'skip' : 'pass');
    }
  }
  return cases;
}

/**
 * Run one test file inside a copy.
 * @returns {Promise<{kind: string|null, ok: boolean, cases: Map<string,string>, loaded: boolean, timedOut: boolean, out: string, ms: number}>}
 *   `loaded` is false when the file could not even start: a syntax or import error.
 */
async function runFile(root, file, { timeout = 60000, home = root } = {}) {
  const r = detect(root, file, home);
  if (!r) return { kind: null, ok: false, cases: new Map(), loaded: false, timedOut: false, out: 'no supported test runner', ms: 0 };
  const rel = slash(path.relative(r.cwd, path.join(root, file)));
  const report = path.join(os.tmpdir(), `veredicto-report-${process.pid}-${++seq}`);
  const t0 = Date.now();
  let res;
  let cases = new Map();
  if (r.kind === 'node') {
    res = await run(process.execPath, [...r.flags, '--test', '--test-reporter=junit', `--test-reporter-destination=${report}`, rel], { cwd: r.cwd, timeout });
  } else if (r.kind === 'vitest') {
    res = await run(process.execPath, [r.bin, 'run', '--reporter=junit', `--outputFile=${report}`, '--coverage.enabled=false', rel], { cwd: r.cwd, timeout });
  } else if (r.kind === 'jest') {
    res = await run(process.execPath, [r.bin, '--json', `--outputFile=${report}`, '--coverage=false', '--runTestsByPath', rel], { cwd: r.cwd, timeout });
  } else {
    res = await run(r.python, ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', `--junitxml=${report}`, rel], { cwd: r.cwd, timeout });
  }
  const ms = Date.now() - t0;
  try {
    const text = fs.readFileSync(report, 'utf8');
    if (r.kind === 'jest') {
      for (const f of JSON.parse(text).testResults || []) {
        for (const a of f.assertionResults || []) {
          cases.set([...(a.ancestorTitles || []), a.title].join(' > '), a.status === 'passed' ? 'pass' : a.status === 'failed' ? 'fail' : 'skip');
        }
      }
    } else cases = parseJunit(text);
  } catch {
    /* no report: the run never got that far */
  }
  fs.rmSync(report, { force: true });
  // node:test reports a file that crashes on import as one failed case named after the file.
  const self = [...cases.keys()].find((k) => slash(k).endsWith(path.basename(file)));
  if (self && cases.get(self) === 'fail') cases.delete(self);
  // pytest reports a collection error the same way.
  if (r.kind === 'pytest' && res.status >= 2) cases.clear();
  return { kind: r.kind, ok: res.status === 0, cases, loaded: cases.size > 0, timedOut: res.timedOut, out: res.out.slice(-4000), ms };
}

module.exports = { runFile, detect, parseJunit, nodeFlags };
