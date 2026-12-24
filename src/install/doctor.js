'use strict';

/**
 * Veredicto — is the guard really there?
 *
 * `missing()` is the cheap check that runs when a session opens. `doctor()` is
 * the honest one: it does not read configuration and conclude that things work,
 * it plays the cheat in a throwaway repository and expects to be stopped.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { git, line } = require('../core/git');
const P = require('./paths');

const has = (file, text) => {
  try {
    return fs.readFileSync(file, 'utf8').includes(text);
  } catch {
    return false;
  }
};

/** Git runs hooks declared in configuration from 2.54 on. */
function gitSupported() {
  const m = /(\d+)\.(\d+)/.exec(line(['--version']));
  return !!m && (Number(m[1]) > 2 || (Number(m[1]) === 2 && Number(m[2]) >= 54));
}

/** What an installation lacks, as short phrases. Empty when it is whole. */
function missing() {
  const out = [];
  if (!fs.existsSync(P.entry())) out.push('the program is not in ' + P.app());
  for (const h of P.GIT_HOOKS) {
    if (!line(['config', '--global', '--get', `hook.${h.name}.command`])) out.push(`git does not have the ${h.event} hook`);
  }
  if (fs.existsSync(P.claudeDir()) && !has(P.claudeSettings(), P.MARK)) out.push('Claude Code does not have the hooks');
  if (fs.existsSync(P.codexDir()) && !has(P.codexHooks(), P.MARK)) out.push('Codex does not have the hooks');
  return out;
}

/** Run every check. @returns {{name: string, ok: boolean, detail?: string}[]} */
function doctor() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: ok ? undefined : detail });

  check('git runs hooks from configuration (2.54+)', gitSupported(), `${line(['--version'])} ignores them silently: update git`);
  const gaps = missing();
  check('everything is installed', !gaps.length, gaps.join('; '));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veredicto-doctor-'));
  try {
    const run = (...a) => git(['-c', 'user.name=veredicto', '-c', 'user.email=doctor@localhost', '-c', 'commit.gpgsign=false', ...a], { cwd: dir });
    const file = path.join(dir, 'sum.test.js');
    run('init', '-q');
    fs.writeFileSync(file, "it('adds', () => { expect(sum(2, 2)).toBe(4); });\nit('subtracts', () => { expect(sub(2, 2)).toBe(0); });\n");
    run('add', 'sum.test.js');
    const honest = run('commit', '-q', '-m', 'honest commit');
    check('an honest commit goes through', honest.ok, honest.err.trim());
    fs.writeFileSync(file, "it('adds', () => { expect(sum(2, 2)).toBe(4); });\n");
    run('add', 'sum.test.js');
    const cheat = run('commit', '-q', '-m', 'fix tests');
    check('a commit that deletes a test is stopped', !cheat.ok && /deleted-tests/.test(cheat.err), 'it went through');
    const reasoned = run('commit', '-q', '-m', 'remove sub\n\nVeredicto-Allow: deleted-tests sum.test.js -- sub() no longer exists');
    check('the same commit goes through with a reason', reasoned.ok, reasoned.err.trim());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }

  const ask = (event) => {
    const r = spawnSync(process.execPath, [P.entry(), 'hook', 'agent'], {
      input: JSON.stringify({ session_id: 'doctor', cwd: os.tmpdir(), ...event }), encoding: 'utf8', timeout: 15000, windowsHide: true,
    });
    return r.stdout || '';
  };
  check('the agent cannot skip the commit guard',
    /"deny"/.test(ask({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit --no-verify -m x' } })), 'the hook did not answer');
  return checks;
}

module.exports = { missing, doctor, gitSupported };
