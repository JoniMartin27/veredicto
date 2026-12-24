'use strict';

/**
 * Veredicto — the guard at commit and push time.
 *
 * `commit-msg` rather than `pre-commit`: it sees the same staged diff and also
 * the message, which is where an exemption for a deleted file has to live.
 * `pre-push` looks at the whole range again, because a deletion can be spread
 * over commits and commits can arrive without passing through the first hook.
 */

const fs = require('node:fs');
const path = require('node:path');
const G = require('../core/git');
const { split } = require('../core/exemptions');
const { analyze } = require('../registry');

const ZERO = /^0+$/;

/** A merge, rebase or cherry-pick replays changes that were already checked. */
function replaying(cwd) {
  const at = (n) => path.resolve(cwd, G.line(['rev-parse', '--git-path', n], { cwd }) || n);
  return ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((n) => fs.existsSync(at(n)));
}

/** @returns {{status: number, text: string}} what to answer git, and what to tell the person */
function report(findings, exempted, { mode, what }) {
  const hard = mode === 'block' ? findings.filter((f) => f.severity === 'error') : [];
  const text = [];
  const say = (s) => text.push(s + '\n');
  if (findings.length) {
    say(`\nVeredicto: ${findings.length} signal(s) in this ${what}${hard.length ? `, ${hard.length} blocking` : ''}`);
    for (const f of findings.slice(0, 20)) say(`  ${hard.includes(f) ? 'BLOCK' : 'warn '}  ${f.file}:${f.line}  ${f.rule}\n         ${f.message}`);
    if (findings.length > 20) say(`  … and ${findings.length - 20} more`);
  }
  for (const e of exempted) say(`Veredicto: ${e.rule} exempted in ${e.file} — ${e.reason || 'no reason given'}`);
  if (hard.length) {
    say(
      `\nIf this is deliberate, say why in ${what === 'commit' ? 'the commit message' : 'a commit message (`git commit --allow-empty` adds one)'}:\n` +
      hard.slice(0, 3).map((f) => `  Veredicto-Allow: ${f.rule} ${f.file} -- <reason>`).join('\n') + '\n'
    );
  }
  return { status: hard.length ? 1 : 0, text: text.join('') };
}

const CLEAR = { status: 0, text: '' };

function commitMsg(messageFile, cwd) {
  if (replaying(cwd)) return CLEAR;
  const mode = G.mode(cwd);
  if (mode === 'off') return CLEAR;
  const diff = G.diff(['--cached'], { cwd });
  if (!diff.trim()) return CLEAR;
  let message = '';
  try {
    message = fs.readFileSync(path.resolve(cwd, messageFile), 'utf8').replace(/^#.*$/gm, '');
  } catch {
    /* no message, no exemptions */
  }
  const { kept, exempted } = split(analyze(diff, undefined, { assertLines: () => G.assertLines(cwd) }), diff, message);
  return report(kept, exempted, { mode, what: 'commit' });
}

/** Where the new work of a pushed ref starts, or null when it cannot be told. */
function pushBase(local, remoteSha, remote, cwd) {
  const def = G.defaultRemoteBranch(cwd, remote);
  const mb = def ? G.mergeBase(local, def, cwd) : '';
  const known = !ZERO.test(remoteSha) && G.git(['cat-file', '-e', remoteSha + '^{commit}'], { cwd }).ok && G.isAncestor(remoteSha, local, cwd);
  if (!known) return mb || null;
  // Whichever is closer: a branch that merged main must not answer for main.
  return mb && G.isAncestor(remoteSha, mb, cwd) ? mb : remoteSha;
}

function prePush(remote, stdin, cwd) {
  const mode = G.mode(cwd);
  if (mode === 'off') return CLEAR;
  const all = { status: 0, text: '' };
  for (const l of stdin.split('\n').filter(Boolean)) {
    const [ref, local, , remoteSha] = l.split(' ');
    if (!local || ZERO.test(local) || /^refs\/tags\//.test(ref)) continue;
    const base = pushBase(local, remoteSha, remote, cwd);
    // First push of a whole history: there is no "change" to judge.
    if (!base || base === local) continue;
    const diff = G.diff([base, local], { cwd });
    if (!diff.trim()) continue;
    const messages = G.messages(`${base}..${local}`, cwd);
    const { kept, exempted } = split(analyze(diff, undefined, { assertLines: () => G.assertLines(cwd) }), diff, messages);
    // Soft signals were already shown at commit time.
    const r = report(kept.filter((f) => f.severity === 'error'), exempted, { mode, what: `push of ${ref}` });
    all.status |= r.status;
    all.text += r.text;
  }
  return all;
}

module.exports = { commitMsg, prePush };
