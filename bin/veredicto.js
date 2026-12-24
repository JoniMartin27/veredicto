#!/usr/bin/env node
'use strict';

/** Veredicto — command line. `veredicto help` lists everything. */

const fs = require('node:fs');
const path = require('node:path');

const HELP = `veredicto — did the tests pass, or were they made to?

  veredicto install            guard every repository of this machine, present and future
  veredicto uninstall          remove it
  veredicto doctor             cheat in a throwaway repository and check that it is caught

  veredicto check [<range>]    static rules over the uncommitted work, or over a range (main..HEAD)
  veredicto check --all        static rules over every tracked file, not only what changed
  veredicto prove [<base>]     run the evidence: old tests on new code, new tests on old
                               code, and the new code broken on purpose
  veredicto repos [<folder>]   which repositories under a folder are guarded, and how

  --json                       machine-readable output (check, prove, repos)
  --budget <seconds>           time limit for prove (default 180)
  --mutants <n>                how many breakages prove tries (default 20)

Per repository, for the developer only:  git config veredicto.mode off|warn|block
Everything runs on this machine. Nothing is sent anywhere.`;

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i !== -1 && !!argv.splice(i, 1); };
const option = (n, d) => { const i = argv.indexOf(n); return i === -1 ? d : Number(argv.splice(i, 2)[1]); };
const print = (s) => process.stdout.write(s + '\n');

const stdin = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };

function requireLicence() {
  const { checkMachine, entitlementMessage } = require('../src/entitlement');
  const r = checkMachine();
  if (r.ok) return;
  throw new Error(entitlementMessage(r.reason));
}

/** Repository of the current directory. */
function here() {
  const root = require('../src/core/git').findRoot(process.cwd());
  if (!root) throw new Error('not inside a git repository');
  return root;
}

function check() {
  const G = require('../src/core/git');
  const { analyze } = require('../src/registry');
  const { split } = require('../src/core/exemptions');
  const json = flag('--json');
  const all = flag('--all');
  const cwd = here();
  const range = argv[1];
  let diff;
  let messages = '';
  if (all) {
    const empty = G.line(['hash-object', '-t', 'tree', '--stdin'], { cwd, input: '' });
    diff = G.diff([empty, 'HEAD'], { cwd });
  } else if (range) {
    const [a, b] = range.split(/\.{2,3}/);
    const to = b || 'HEAD';
    const from = G.mergeBase(a, to, cwd) || a;
    if (!G.line(['rev-parse', '--verify', '-q', from], { cwd })) throw new Error(`unknown revision: ${a}`);
    diff = G.diff([from, to], { cwd });
    messages = G.messages(`${from}..${to}`, cwd);
  } else {
    diff = (G.head(cwd) ? G.diff(['HEAD'], { cwd }) : G.diff(['--cached'], { cwd })) + G.diffOfNewFiles(G.untracked(cwd), cwd);
  }
  const { kept, exempted } = split(analyze(diff, undefined, { assertLines: () => G.assertLines(cwd) }), diff, messages);
  const hard = kept.filter((f) => f.severity === 'error').length;
  if (json) print(JSON.stringify({ findings: kept, exempted }, null, 2));
  else {
    for (const f of kept) print(`${f.severity === 'error' ? 'HARD' : 'soft'}  ${f.file}:${f.line}  ${f.rule}\n      ${f.message}`);
    for (const e of exempted) print(`exempt  ${e.file}  ${e.rule} — ${e.reason || 'no reason given'}`);
    print(diff.trim() ? `${kept.length} signal(s): ${hard} hard, ${kept.length - hard} soft.` : 'No changes to check.');
  }
  return hard ? 1 : 0;
}

async function prove() {
  const { prove: run, format } = require('../src/prove');
  const json = flag('--json');
  const budgetMs = option('--budget', 180) * 1000;
  const maxMutants = option('--mutants', 20);
  const log = json || !process.stderr.isTTY ? undefined : (s) => process.stderr.write(`\r\x1b[K  ${s.slice(0, 100)}`);
  const [a, b] = (argv[1] || '').split(/\.{2,3}/);
  const r = await run({ root: here(), base: a || undefined, head: b || null, budgetMs, maxMutants, log });
  if (log) process.stderr.write('\r\x1b[K');
  print(json ? JSON.stringify(r, null, 2) : format(r));
  return r.deletedWitnesses.length ? 1 : 0;
}

function repos() {
  const G = require('../src/core/git');
  const json = flag('--json');
  const top = path.resolve(argv[1] || '.');
  const rows = [];
  for (const e of fs.readdirSync(top, { withFileTypes: true })) {
    const dir = path.join(top, e.name);
    if (!e.isDirectory() || !fs.existsSync(path.join(dir, '.git'))) continue;
    // Ask git what it would really run there, not what the configuration says.
    const list = (ev) => G.git(['hook', 'list', ev], { cwd: dir }).out.split('\n').map((s) => s.trim()).filter(Boolean);
    const commit = list('commit-msg');
    const guarded = commit.some((h) => h.includes('veredicto')) && list('pre-push').some((h) => h.includes('veredicto'));
    rows.push({ repo: e.name, guarded, mode: G.mode(dir), others: [...commit, ...list('pre-commit'), ...list('pre-push')].filter((h) => !h.includes('veredicto')).length });
  }
  if (json) print(JSON.stringify(rows, null, 2));
  else {
    const w = Math.max(4, ...rows.map((r) => r.repo.length));
    for (const r of rows) print(`${r.guarded && r.mode !== 'off' ? 'guarded ' : 'OPEN    '} ${r.repo.padEnd(w)}  ${r.mode}${r.others ? `  (+${r.others} hook(s) of its own)` : ''}`);
    print(`${rows.filter((r) => r.guarded && r.mode !== 'off').length} of ${rows.length} repositories guarded.`);
  }
  return 0;
}

/**
 * Entry point of every hook. It fails open and says so: an error of ours must
 * not stop somebody's commit or wedge their agent, and must not pass unseen.
 */
async function hook(kind) {
  const failed = (why) => {
    // Written at once: on a deadline the process is about to be cut short.
    try { fs.writeSync(2, `Veredicto: internal error, nothing was checked (${why})\n`); } catch { /* nobody is reading */ }
    return 0;
  };
  try {
    if (process.env.VEREDICTO_OFF === '1') return 0;
    const heavy = (ms, data) => require('../src/guard/limit').limited(path.join(__dirname, '../src/guard/worker.js'), { kind, cwd: process.cwd(), ...data }, ms);
    if (kind === 'commit-msg' || kind === 'pre-push') {
      const r = await heavy(kind === 'pre-push' ? 60000 : 30000, { arg: argv[2], input: kind === 'pre-push' ? stdin() : '' });
      if (r.late) process.exit(failed(r.error));
      if (r.error) return failed(r.error);
      process.stderr.write(r.text);
      return r.status;
    }
    const input = JSON.parse(stdin());
    // Only the end of a turn does real work; the rest must stay quick.
    const r = input.hook_event_name === 'Stop' ? await heavy(24000, { input }) : { out: require('../src/guard/agent').handle(input) };
    if (r.late) process.exit(failed(r.error));
    if (r.error) return failed(r.error);
    if (r.out) process.stdout.write(JSON.stringify(r.out));
  } catch (e) {
    return failed(e && e.message);
  }
  return 0;
}

async function main() {
  switch (argv[0]) {
    case 'hook':
      return hook(argv[1]);
    case 'install': {
      requireLicence();
      const { install } = require('../src/install');
      const { gitSupported } = require('../src/install/doctor');
      for (const l of install()) print('  ' + l);
      if (!gitSupported()) print('\n  WARNING: this git is older than 2.54 and will ignore the commit guard. Update git.');
      print('\nInstalled. Run `veredicto doctor` to see it bite.');
      return 0;
    }
    case 'uninstall':
      require('../src/install').uninstall();
      print('Removed.');
      return 0;
    case 'doctor': {
      const checks = require('../src/install/doctor').doctor();
      for (const c of checks) print(`${c.ok ? 'ok  ' : 'FAIL'}  ${c.name}${c.detail ? `\n      ${c.detail}` : ''}`);
      return checks.every((c) => c.ok) ? 0 : 1;
    }
    case 'check':
      requireLicence();
      return check();
    case 'prove':
      requireLicence();
      return prove();
    case 'repos':
      return repos();
    case '--version':
    case 'version':
      print(require('../package.json').version);
      return 0;
    default:
      print(HELP);
      return argv.length && !['help', '--help', '-h'].includes(argv[0]) ? 2 : 0;
  }
}

main().then(
  (code) => { process.exitCode = code; },
  (e) => {
    process.stderr.write(`veredicto: ${e.message}\n`);
    process.exitCode = 2;
  }
);
