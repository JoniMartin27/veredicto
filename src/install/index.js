'use strict';

/**
 * Veredicto — install once, present in every repository.
 *
 * Nothing is written inside any repository. Three places in the user's own
 * configuration are enough, and they reach repositories that do not exist yet:
 *
 *   git          `hook.<name>.command` in the global config. Runs next to a
 *                repository's own hooks and next to husky, instead of replacing
 *                them the way a global `core.hooksPath` would.
 *   Claude Code  hooks in ~/.claude/settings.json
 *   Codex        hooks in ~/.codex/hooks.json
 *
 * The hooks run a COPY of the program under ~/.veredicto/app. Pointing them at a
 * working checkout would let a half-finished branch stop every commit on the
 * machine.
 */

const fs = require('node:fs');
const path = require('node:path');
const { git } = require('../core/git');
const { slash } = require('../core/files');
const P = require('./paths');

const SOURCE = path.join(__dirname, '..', '..');
const SHIPPED = ['bin', 'src', 'package.json', 'LICENSE'];

function copyProgram() {
  if (path.resolve(SOURCE) === path.resolve(P.app())) return;
  const fresh = P.app() + '.new';
  const old = P.app() + '.old';
  const clear = (d) => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5 });
  clear(fresh);
  clear(old);
  fs.mkdirSync(fresh, { recursive: true });
  for (const f of SHIPPED) fs.cpSync(path.join(SOURCE, f), path.join(fresh, f), { recursive: true });
  // The version in use is moved aside, not deleted: if anything holds it open, it
  // stays where it was and the machine is never left without a guard.
  const had = fs.existsSync(P.app());
  try {
    if (had) fs.renameSync(P.app(), old);
  } catch (e) {
    clear(fresh);
    throw new Error(`${P.app()} is in use (${e.code}); the version already installed is still working. Close whatever is open there and run this again`);
  }
  try {
    fs.renameSync(fresh, P.app());
  } catch (e) {
    if (had) fs.renameSync(old, P.app());
    throw e;
  }
  try { clear(old); } catch { /* the next install clears it */ }
}

/** Read JSON, or refuse: a settings file we cannot parse is not ours to rewrite. */
function readJson(file) {
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e.message}); fix it and run this again`);
  }
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(data, null, 2) + '\n';
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, 'utf8') === text) return;
    const backup = file + '.before-veredicto';
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  }
  const tmp = file + '.veredicto-tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Remove our entries and leave everyone else's exactly where they were. */
function withoutOurs(hooks) {
  const out = {};
  // By the path of the program, not by its name: somebody else's hook may well
  // mention Veredicto.
  const entry = slash(P.entry()).toLowerCase();
  const mine = (h) => slash([h && h.command, ...((h && h.args) || [])].join(' ')).toLowerCase().includes(entry);
  for (const [event, groups] of Object.entries(hooks || {})) {
    if (!Array.isArray(groups)) {
      if (groups) out[event] = groups;
      continue;
    }
    const kept = [];
    for (const g of groups) {
      if (!g || !Array.isArray(g.hooks) || !g.hooks.some(mine)) kept.push(g);
      else if (!g.hooks.every(mine)) kept.push({ ...g, hooks: g.hooks.filter((h) => !mine(h)) });
    }
    if (kept.length) out[event] = kept;
  }
  return out;
}

const WATCHED = 'Bash|PowerShell|Edit|Write|MultiEdit|NotebookEdit|mcp__terminal__run_in_terminal';

function agentHooks(kind) {
  const codex = kind === 'codex';
  const hook = (timeout, statusMessage) => ({
    type: 'command',
    ...(codex
      ? { command: process.platform === 'win32' ? `node '${path.win32.normalize(P.entry())}' hook agent` : `node "${P.entry()}" hook agent` }
      : { command: 'node', args: [slash(P.entry()), 'hook', 'agent'] }),
    timeout,
    ...(statusMessage ? { statusMessage } : {}),
  });
  const matcher = codex ? 'Bash|apply_patch' : WATCHED;
  const events = {
    SessionStart: [{ ...(codex ? {} : { matcher: 'startup|clear' }), hooks: [hook(10)] }],
    PreToolUse: [{ matcher, hooks: [hook(15)] }],
    PostToolUse: [{ matcher, hooks: [hook(10)] }],
    Stop: [{ hooks: [hook(45, 'Veredicto')] }],
  };
  // Codex reports failed commands through PostToolUse and has no such event.
  if (!codex) events.PostToolUseFailure = [{ matcher: 'Bash|PowerShell|mcp__terminal__run_in_terminal', hooks: [hook(10)] }];
  return events;
}

function installAgent(file, kind) {
  const cfg = readJson(file);
  const hooks = withoutOurs(cfg.hooks);
  for (const [event, groups] of Object.entries(agentHooks(kind))) hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), ...groups];
  writeJson(file, { ...cfg, hooks });
}

function uninstallAgent(file) {
  if (!fs.existsSync(file)) return;
  const cfg = readJson(file);
  if (!cfg.hooks) return;
  const hooks = withoutOurs(cfg.hooks);
  if (Object.keys(hooks).length) cfg.hooks = hooks;
  else delete cfg.hooks;
  writeJson(file, cfg);
}

function setGlobal(key, value) {
  const r = git(['config', '--global', '--replace-all', key, value]);
  if (!r.ok) throw new Error(`git config ${key}: ${r.err.trim()}`);
}

/**
 * The shell line git runs. It lets the commit through when the program or node
 * is not there, and says so: a guard that has been deleted must not lock the
 * repository, nor pass for one that looked. Git appends the hook's arguments to
 * the end, so the call has to come last.
 */
function gitCommand(event) {
  const entry = slash(P.entry());
  return `{ [ -f "${entry}" ] && command -v node >/dev/null 2>&1; } || { echo "Veredicto: the program or node is missing, nothing was checked" >&2; exit 0; }; node "${entry}" hook ${event}`;
}

/** @returns {string[]} what was set up */
function install() {
  const done = [];
  // Before touching anything: half an installation is worse than none.
  readJson(P.claudeSettings());
  readJson(P.codexHooks());
  copyProgram();
  done.push(`program copied to ${P.app()}`);
  for (const h of P.GIT_HOOKS) {
    setGlobal(`hook.${h.name}.event`, h.event);
    setGlobal(`hook.${h.name}.command`, gitCommand(h.event));
  }
  done.push('git: commit-msg and pre-push, in every repository of this user');
  if (fs.existsSync(P.claudeDir())) {
    installAgent(P.claudeSettings(), 'claude');
    done.push(`Claude Code: ${P.claudeSettings()}`);
  }
  if (fs.existsSync(P.codexDir())) {
    installAgent(P.codexHooks(), 'codex');
    done.push(`Codex: ${P.codexHooks()} — Codex runs a new hook only after you approve it with /hooks`);
  }
  return done;
}

function uninstall() {
  readJson(P.claudeSettings());
  readJson(P.codexHooks());
  for (const h of P.GIT_HOOKS) {
    const r = git(['config', '--global', '--remove-section', `hook.${h.name}`]);
    if (git(['config', '--global', '--get', `hook.${h.name}.command`]).ok) throw new Error(`git still has hook.${h.name}: ${r.err.trim()}`);
  }
  uninstallAgent(P.claudeSettings());
  uninstallAgent(P.codexHooks());
  fs.rmSync(P.app(), { recursive: true, force: true, maxRetries: 5 });
}

module.exports = { install, uninstall };
