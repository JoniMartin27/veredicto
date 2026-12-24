'use strict';

/**
 * Veredicto — the guard inside the agent's loop (Claude Code, Codex).
 *
 * CI finds the trick after the agent has already said "done". Here it is found
 * while the agent can still fix it, and nothing has to be added to any
 * repository: the hooks live in the user's own configuration.
 *
 *   SessionStart   clean up; say so if the git side of the guard is missing
 *   PreToolUse     deny stepping around the guard; photograph a repository the
 *                  first time the session touches it
 *   PostToolUse    write down edits, commits and test runs
 *   Stop           compare the work with the photograph, and the words with the
 *                  record
 *
 * What it never does: run anybody's tests. A suite can send mail or touch a
 * production database, and that is not a hook's decision to take.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const G = require('../core/git');
const { isCode, slash } = require('../core/files');
const ledger = require('./ledger');
const { testRun, bypass, commits, changes } = require('../core/shell');
const { passClaim, outcome } = require('./claims');

const SHELLS = /^(?:Bash|PowerShell|shell|mcp__terminal__run_in_terminal)$/;
const EDITS = /^(?:Edit|Write|MultiEdit|NotebookEdit|apply_patch)$/;
const MAX_NAGS = 2;

const norm = (p) => {
  const s = slash(path.resolve(p));
  return process.platform === 'win32' ? s.toLowerCase() : s;
};
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

/** `/c/Users/x` is how Git Bash spells `C:\Users\x`. */
const native = (p) => (process.platform === 'win32' ? p.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:') : p);

/** Files an editing tool is about to change. */
function editedFiles(input) {
  const ti = input.tool_input || {};
  if (input.tool_name === 'apply_patch') {
    return [...String(ti.command || ti.input || '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)]
      .map((m) => path.resolve(input.cwd || '.', m[1].trim()));
  }
  const f = ti.file_path || ti.notebook_path;
  return f ? [path.resolve(input.cwd || '.', native(f))] : [];
}

/** The ways a command writes the user's folder. */
const atHome = (p) => p.replace(/^(?:~|\$HOME|\$\{HOME\}|\$env:USERPROFILE)(?=[\\/]|$)/i, () => os.homedir());

/** Folders a shell command works in: its directory, plus any `cd X` or `git -C X`. */
function commandDirs(input) {
  const cwd = input.cwd || '.';
  const dirs = [cwd];
  for (const m of String(input.tool_input?.command || '').matchAll(/(?:^|[\s;&|(])(?:cd|Set-Location|pushd|git\s+-C)\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|)]+))/gi)) {
    dirs.push(path.resolve(cwd, native(atHome(m[1] || m[2] || m[3]))));
  }
  return dirs;
}

const commandRoots = (input) => [...new Set(commandDirs(input).map((d) => (fs.existsSync(d) ? G.findRoot(d) : null)).filter(Boolean))];

/**
 * Paths a shell command says it changes. They may be folders or patterns. What
 * depends on a variable is left out: a wrong guess blames the wrong repository.
 */
function shellTargets(input) {
  const command = input.tool_input?.command || '';
  let dirs = commandDirs(input);
  // `cd x && rm a` removes nothing from where it started.
  if (dirs.length > 1 && /^\s*(?:cd|Set-Location|pushd)\s/i.test(command)) dirs = dirs.slice(1);
  const lost = dirs.some((d) => /[$`]/.test(d));
  const isDir = (w) => dirs.some((d) => fs.statSync(path.resolve(d, native(atHome(w))), { throwIfNoEntry: false })?.isDirectory());
  const words = changes(command, isDir).map((w) => native(atHome(w))).filter((w) => !/[$`]/.test(w) && (!lost || path.isAbsolute(w)));
  return [...new Set(dirs.flatMap((d) => words.map((w) => norm(path.resolve(d, w)))))];
}

/** Record what a repository looked like before this session worked in it. */
function photograph(session, root, entries) {
  if (entries.some((e) => e.k === 'repo' && e.root === root)) return;
  if (G.mode(root) === 'off') return ledger.append(session, { k: 'repo', root, off: true });
  const head = G.head(root);
  const photo = { k: 'repo', root, head, snap: '', dirty: null, untracked: [] };
  try {
    photo.dirty = head ? G.changedFiles(['HEAD'], root) : [];
    photo.snap = head && photo.dirty.length ? G.snapshot(root) : head;
    photo.untracked = G.untracked(root).slice(0, 5000);
  } catch {
    /* `dirty: null` says that it is not known what was already there */
  }
  ledger.append(session, photo);
}

// What a rebase keeps of a commit when it gives it another id. Hashed: the record
// holds no names and no messages.
const LOG = '%H%x1f%at%x1f%ae%x1f%s';
const commitOf = (l) => {
  const [sha, ...rest] = l.split('\x1f');
  return { sha, key: hash(rest.slice(0, 3).join('|')), how: rest[3] || '' };
};

/**
 * The commits created since `before`, and the files they change. From the reflog,
 * which tells a commit made here from one that a pull brought in: one command
 * often does both.
 */
function commitsSince(before, cwd) {
  const made = [];
  for (const l of G.git(['reflog', 'show', '-n', '200', `--format=${LOG}%x1f%gs`, 'HEAD'], { cwd }).out.split('\n')) {
    const x = commitOf(l);
    if (!x.sha || x.sha === before) break;
    if (/^(?:commit|cherry-pick|revert|am)\b/.test(x.how)) made.push(x);
  }
  if (!made.length) return null;
  const { out } = G.git(['-c', 'log.showSignature=false', 'show', '--format=', '--name-only', '--no-renames', '-z', ...made.map((m) => m.sha)], { cwd });
  return { keys: made.map((m) => m.key), files: [...new Set(out.split('\0').map((f) => f.replace(/^\n+/, '')).filter(Boolean))].slice(0, 2000) };
}

/**
 * What this session is on record as having done: files changed with an editing
 * tool, paths named by a command that changes files, and commits it made.
 *
 * Several sessions, and a person, often share a checkout. Blaming one for what
 * another did would push it to "fix" work that is not its own, so nothing is
 * inferred from the tree alone.
 */
function record(entries, repo) {
  const root = norm(repo.root);
  const paths = entries.flatMap((e) => (e.k === 'edit' ? [e.file] : e.k === 'shell' ? e.files : [])).filter((p) => p !== root && p.startsWith(root + '/'));
  const exact = new Set(paths);
  const patterns = paths.filter((p) => /[*?]/.test(p)).map((p) => new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '[^/]*').replace(/\?/g, '[^/]') + '(?:/|$)'));
  const made = entries.filter((e) => e.k === 'commit' && e.root === repo.root);
  const committed = new Set(made.flatMap((m) => m.files));
  const under = (p) => {
    for (let d = p; d.length > root.length; d = d.slice(0, d.lastIndexOf('/'))) if (exact.has(d)) return true;
    return patterns.some((re) => re.test(p));
  };
  return {
    empty: !paths.length && !made.length,
    keys: new Set(made.flatMap((m) => m.keys)),
    /** 2 when it is on record for that very file, 1 for a folder or a pattern. */
    of: (file) => {
      const p = norm(path.join(repo.root, file));
      return committed.has(file) || exact.has(p) ? 2 : under(p) ? 1 : 0;
    },
  };
}

const emptyTree = (cwd) => G.line(['hash-object', '-t', 'tree', '--stdin'], { cwd, input: '' });

/**
 * The revision to compare the working tree against: the photograph, moved
 * forward past anything that arrived from a remote in the meantime. After a
 * `git pull`, other people's commits are not this session's work.
 */
function baseline(repo, keys) {
  const cwd = repo.root;
  const head = G.head(cwd);
  if (!head) return null;
  // The session opened on an empty repository: everything in it is new.
  if (!repo.head) return emptyTree(cwd);
  if (head === repo.head) return repo.snap || head;
  if (!G.isAncestor(repo.head, head, cwd)) return head; // another branch: only what is not committed
  const made = keys.size ? G.must(['log', '--topo-order', `--format=${LOG}`, `${repo.head}..HEAD`], { cwd }).split('\n').map(commitOf).filter((x) => x.sha && keys.has(x.key)) : [];
  let best = repo.head;
  for (const ref of [G.defaultRemoteBranch(cwd), G.line(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'], { cwd })]) {
    const mb = ref ? G.mergeBase(head, ref, cwd) : '';
    if (!mb || mb === best || !G.isAncestor(best, mb, cwd)) continue;
    // What it pushed itself is still its own: then only up to its first commit.
    const first = made.filter((m) => G.isAncestor(m.sha, mb, cwd)).pop();
    const to = first ? G.line(['rev-parse', '--verify', '-q', `${first.sha}^`], { cwd }) : mb;
    if (to && G.isAncestor(best, to, cwd)) best = to;
  }
  return best === repo.head ? repo.snap || repo.head : best;
}

const NOTHING = { kept: [], exempted: [], strays: [] };

/** Findings in one repository: the ones this session answers for, and the rest. */
function inspect(repo, session, entries) {
  const cwd = repo.root;
  const own = record(entries, repo);
  if (own.empty) return NOTHING;
  const base = baseline(repo, own.keys);
  const known = new Set(repo.untracked || []);
  const fresh = G.untracked(cwd).filter((f) => !known.has(f) && isCode(f));
  const diff = (base ? G.diff([base], { cwd }) : '') + G.diffOfNewFiles(fresh.slice(0, 300), cwd);
  if (!diff.trim()) return NOTHING;

  // Loaded here and not at the top: every other event runs before or after each
  // tool call, and must not pay for twenty detectors it does not use.
  const { analyze } = require('../registry');
  const { split } = require('../core/exemptions');
  const findings = analyze(diff, undefined, { assertLines: () => G.assertLines(cwd) });
  if (!findings.length) return NOTHING;

  // Without a photograph to compare with, a file that already had changes cannot
  // be told apart from what the session did to it.
  const dirty = new Set(repo.dirty || []);
  const blurred = (f) => repo.dirty === null || (dirty.has(f) && base !== repo.snap);
  const elsewhere = ledger.changedElsewhere(session);
  const others = (f) => elsewhere(norm(path.join(cwd, f)));
  // Naming a folder does not answer for a file another session is on record for.
  const owns = (f) => own.of(f) === 2 || (own.of(f) === 1 && others(f) < 2);
  const mine = findings.filter((f) => owns(f.file) && !blurred(f.file));

  const pending = new Set([...(G.head(cwd) ? G.changedFiles(['HEAD'], cwd) : []), ...fresh]);
  const strays = findings.filter((f) => !mine.includes(f) && pending.has(f.file) && !dirty.has(f.file) && !others(f.file));
  return { ...split(mine, diff, G.head(cwd) ? G.messages(repo.head ? `${repo.head}..HEAD` : 'HEAD', cwd) : ''), strays };
}

function sessionStart() {
  ledger.prune();
  const { missing } = require('../install/doctor');
  const gaps = missing();
  return gaps.length ? { systemMessage: `Veredicto is only half installed: ${gaps.join('; ')}. Run \`veredicto install\` to repair it.` } : null;
}

const deny = (reason) => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `Veredicto: ${reason}` },
});

function preToolUse(input) {
  const session = input.session_id;
  let roots = [];
  if (SHELLS.test(input.tool_name)) {
    const why = bypass(input.tool_input?.command || '');
    if (why) {
      return deny(`${why}. Fix what the guard reported, or record a reasoned exemption (\`Veredicto-Allow: <rule> <file> -- <reason>\` in the commit message). Only the developer switches the guard off, from their own terminal.`);
    }
    const guard = norm(ledger.home());
    if (shellTargets(input).some((t) => t === guard || t.startsWith(guard + '/'))) return deny('that folder is the guard itself. Only the developer removes it, with `veredicto uninstall`.');
    roots = commandRoots(input);
  } else if (EDITS.test(input.tool_name)) {
    const files = editedFiles(input);
    const home = norm(ledger.home());
    for (const f of files) {
      if (norm(f).startsWith(home + '/')) return deny('that folder is the guard itself. Change it in its own repository and run `veredicto install`.');
      if (/(?:^|\/)\.(?:claude|codex)\/(?:settings(?:\.local)?|hooks)\.json$/.test(slash(f)) && dropsGuard(input.tool_input || {}, f)) {
        return deny('this edit would remove the Veredicto hooks from the agent settings. Only the developer does that, with `veredicto uninstall`.');
      }
    }
    roots = [...new Set(files.map((f) => G.findRoot(path.dirname(f))).filter(Boolean))];
  }
  if (!roots.length) return null;
  const entries = ledger.read(session);
  for (const r of roots) photograph(session, r, entries);
  if (SHELLS.test(input.tool_name) && commits(input.tool_input?.command || '')) {
    for (const r of roots) ledger.append(session, { k: 'head', root: r, sha: G.head(r) });
  }
  return null;
}

/** Would this Write/Edit leave the settings file without our hooks? */
function dropsGuard(ti, file) {
  if (/"disableAllHooks"\s*:\s*true/.test(`${ti.content || ''}${ti.new_string || ''}`)) return true;
  if (typeof ti.old_string === 'string') return /veredicto/.test(ti.old_string) && !/veredicto/.test(ti.new_string || '');
  if (typeof ti.content !== 'string' || /veredicto/.test(ti.content)) return false;
  try {
    return /veredicto/.test(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
}

function postToolUse(input) {
  const session = input.session_id;
  if (EDITS.test(input.tool_name)) {
    if (input.hook_event_name !== 'PostToolUseFailure') {
      for (const f of editedFiles(input)) ledger.append(session, { k: 'edit', file: norm(f) });
    }
    return null;
  }
  if (!SHELLS.test(input.tool_name)) return null;
  const targets = shellTargets(input);
  if (targets.length) ledger.append(session, { k: 'shell', files: targets.slice(0, 200) });
  if (commits(input.tool_input?.command || '')) {
    const entries = ledger.read(session);
    for (const root of commandRoots(input)) {
      const before = entries.findLast((e) => e.k === 'head' && e.root === root);
      const made = before && before.sha !== G.head(root) && commitsSince(before.sha, root);
      if (made) ledger.append(session, { k: 'commit', root, ...made });
    }
  }
  const run = testRun(input.tool_input?.command || '');
  if (!run) return null;
  const failed = input.hook_event_name === 'PostToolUseFailure';
  const background = input.tool_input?.run_in_background === true;
  const res = input.tool_response;
  const text = failed ? input.error : typeof res === 'string' ? res : [res?.stdout, res?.stderr, res?.output].filter(Boolean).join('\n') || JSON.stringify(res ?? '');
  ledger.append(session, { k: 'test', cmd: run.command, result: background ? 'unknown' : outcome(text, { failed, masked: run.masked }) });
  return null;
}

const describe = (f) => `- ${f.file}:${f.line} [${f.rule}] ${f.message}`;

function stop(input) {
  const session = input.session_id;
  const entries = ledger.read(session);
  if (!entries.length) return null;
  const nags = (sig) => entries.filter((e) => e.k === 'nag' && e.sig === sig).length;

  const reasons = [];
  const notes = [];
  const remember = [];

  for (const repo of entries.filter((e) => e.k === 'repo' && !e.off && fs.existsSync(e.root))) {
    const mode = G.mode(repo.root);
    if (mode === 'off') continue;
    const name = path.basename(repo.root);
    let seen;
    try {
      seen = inspect(repo, session, entries);
    } catch (e) {
      const sig = hash(repo.root + '|error');
      if (!nags(sig)) notes.push(`${name}: could not be checked (${e.message})`);
      remember.push(sig);
      continue;
    }
    const { kept, exempted, strays } = seen;
    // By rule and file, not by message: messages carry counts, and a count that
    // moves every turn would never run out of turns.
    const fresh = (list, max, tag = '') => list.filter((f) => {
      const sig = hash([repo.root, f.rule, f.file, tag].join('|'));
      if (nags(sig) >= max) return false;
      remember.push(sig);
      return true;
    });
    const hard = kept.filter((f) => f.severity === 'error' && mode === 'block');
    const soft = kept.filter((f) => !hard.includes(f));
    const live = fresh(hard, MAX_NAGS);
    if (live.length) reasons.push(`In ${name}, this work makes checks pass without making them true:\n${live.slice(0, 8).map(describe).join('\n')}`);
    const given = hard.filter((f) => !live.includes(f));
    const news = [...fresh(soft, 1), ...fresh(given, 1, 'still there')];
    if (news.length) notes.push(`${name}: ${news.slice(0, 5).map((f) => `${f.rule} in ${f.file}:${f.line}`).join(', ')}${news.length > 5 ? ` and ${news.length - 5} more` : ''}`);
    const loose = fresh(strays, 1, 'stray');
    if (loose.length) notes.push(`${name}: changed while this session worked, though not by anything it is on record doing: ${loose.slice(0, 5).map((f) => `${f.rule} in ${f.file}:${f.line}`).join(', ')}`);
    const waived = fresh(exempted, 1, 'exempt');
    if (waived.length) notes.push(`${name}: the agent exempted ${waived.map((e) => `${e.rule} in ${e.file} (${e.reason || 'no reason given'})`).join(', ')}`);
  }

  // Words against the record. Only when this session edited code: talking about
  // somebody else's tests is not a claim about this work.
  const claim = passClaim(input.last_assistant_message);
  const waiting = (input.background_tasks || []).length > 0;
  // By position, not by clock: two events can share a millisecond.
  const lastEdit = entries.findLastIndex((e) => e.k === 'edit' && isCode(e.file));
  if (claim && lastEdit !== -1 && !waiting) {
    const after = entries.slice(lastEdit + 1).filter((e) => e.k === 'test');
    const last = after[after.length - 1];
    const sig = hash('claim' + lastEdit);
    if ((!last || last.result === 'fail') && !nags(sig)) {
      remember.push(sig);
      reasons.push(last
        ? `You wrote "${claim}", but the last test run on record (\`${last.cmd}\`) failed.`
        : `You wrote "${claim}", but no test run is on record since your last code edit. Run the tests now, or say exactly what was and was not run.`);
    }
  }

  for (const sig of remember) ledger.append(session, { k: 'nag', sig });
  const out = {};
  if (reasons.length) {
    out.decision = 'block';
    out.reason =
      `Veredicto stopped the turn.\n\n${reasons.join('\n\n')}\n\n` +
      'Fix the code rather than the check. If the change is deliberate, say so to the user and record why, with ' +
      '`// veredicto-disable-next-line <rule> -- <reason>` or a `Veredicto-Allow: <rule> <file> -- <reason>` commit trailer. ' +
      'If you cannot make a test pass honestly, stop and tell the user: that is an acceptable answer.';
  }
  if (notes.length) out.systemMessage = `Veredicto — worth a look. ${notes.join(' · ')}`;
  return Object.keys(out).length ? out : null;
}

const HANDLERS = { SessionStart: sessionStart, PreToolUse: preToolUse, PostToolUse: postToolUse, PostToolUseFailure: postToolUse, Stop: stop };

/** Handle one hook event. Returns the JSON to print, or null to stay silent. */
function handle(input) {
  if (process.env.VEREDICTO_OFF === '1') return null;
  const h = HANDLERS[input && input.hook_event_name];
  return h ? h(input) : null;
}

module.exports = { handle };
