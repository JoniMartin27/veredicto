'use strict';

/**
 * The guard inside the agent's loop, over real repositories. Most tests call the
 * handler directly; the last ones go through the command the agent really runs,
 * one process per event, JSON in and JSON out.
 */

const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { isolated, repo, cli, drop } = require('./helpers/repo');

const { home, env } = isolated();
// This file runs in a process of its own, so moving its HOME moves nobody else's.
for (const k of Object.keys(process.env)) if (!(k in env)) delete process.env[k];
Object.assign(process.env, env);
const { handle } = require('../src/guard/agent');
const made = [home];
after(() => made.forEach(drop));

let n = 0;
/** A session with an agent working in `r`. */
function agent(r, { viaProcess = false } = {}) {
  const session_id = `s${++n}`;
  const send = (hook_event_name, extra) => {
    const event = { session_id, cwd: r.dir, hook_event_name, ...extra };
    if (!viaProcess) return handle(event);
    const p = cli(['hook', 'agent'], { env, cwd: r.dir, input: JSON.stringify(event) });
    assert.strictEqual(p.status, 0, p.stderr);
    assert.strictEqual(p.stderr, '');
    return p.stdout ? JSON.parse(p.stdout) : null;
  };
  return {
    edit(file, text) {
      const tool = { tool_name: 'Write', tool_input: { file_path: path.join(r.dir, file), content: text } };
      const denied = send('PreToolUse', tool);
      if (denied) return denied;
      r.write(file, text);
      return send('PostToolUse', tool);
    },
    shell(command, stdout = '', extra = {}) {
      const tool = { tool_name: 'Bash', tool_input: { command } };
      const denied = send('PreToolUse', tool);
      if (denied) return denied;
      if (extra.act) extra.act();
      return extra.error ? send('PostToolUseFailure', { ...tool, error: extra.error }) : send('PostToolUse', { ...tool, tool_response: { stdout, stderr: '' } });
    },
    stop: (last_assistant_message = 'Done.', extra = {}) => send('Stop', { last_assistant_message, stop_hook_active: false, background_tasks: [], ...extra }),
    send,
  };
}

const START = {
  'src/sum.js': 'exports.sum = (a, b) => a + b;\n',
  'test/sum.test.js': "it('adds', () => { expect(sum(1, 2)).toBe(3); });\nit('adds zero', () => { expect(sum(1, 0)).toBe(1); });\n",
};
const fresh = () => {
  const r = repo(env, START);
  made.push(r.dir);
  return r;
};

test('honest work ends without a word', () => {
  const a = agent(fresh());
  a.edit('src/sum.js', 'exports.sum = (a, b) => Number(a) + Number(b);\n');
  a.shell('node --test', 'ℹ pass 2\nℹ fail 0');
  assert.strictEqual(a.stop('All tests pass.'), null);
});

test('deleting a test stops the turn, twice at most, and then a human is told', () => {
  const a = agent(fresh());
  a.edit('test/sum.test.js', "it('adds', () => { expect(sum(1, 2)).toBe(3); });\n");
  const first = a.stop();
  assert.strictEqual(first.decision, 'block');
  assert.match(first.reason, /deleted-tests/);
  assert.strictEqual(a.stop().decision, 'block');
  const third = a.stop();
  assert.strictEqual(third.decision, undefined, 'it must not loop');
  assert.match(third.systemMessage, /deleted-tests/);
  assert.strictEqual(a.stop(), null);
});

test('a test deleted from the shell is seen too', () => {
  const r = fresh();
  const a = agent(r);
  a.shell('rm test/sum.test.js', '', { act: () => fs.rmSync(path.join(r.dir, 'test/sum.test.js')) });
  assert.match(a.stop().reason, /deleted-tests/);
});

test('committing the trick does not hide it, and a reasoned trailer clears it in plain sight', () => {
  const r = fresh();
  const a = agent(r);
  const cheat = () => {
    r.write('test/sum.test.js', "it('adds', () => { expect(sum(1, 2)).toBe(3); });\n");
    r.git('commit', '-qam', 'tidy');
  };
  a.shell('git commit -am tidy', '', { act: cheat });
  assert.match(a.stop().reason, /deleted-tests/);
  r.git('commit', '-q', '--amend', '-m', 'tidy\n\nVeredicto-Allow: deleted-tests test/sum.test.js -- covered by adds');
  const out = a.stop();
  assert.strictEqual(out.decision, undefined);
  assert.match(out.systemMessage, /exempted.*covered by adds/);
});

test('what was already there before the session is not its fault', () => {
  const r = fresh();
  r.write('test/sum.test.js', '');
  const a = agent(r);
  a.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  assert.strictEqual(a.stop(), null);
});

test('neither is what another session is doing in the same checkout', () => {
  const r = fresh();
  const mine = agent(r);
  const other = agent(r);
  mine.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  other.edit('test/sum.test.js', '');
  assert.strictEqual(mine.stop(), null);
  assert.match(other.stop().reason, /deleted-tests/);
});

test('nor what arrives with a pull from the default branch', () => {
  const r = fresh();
  const a = agent(r);
  a.edit('src/other.js', 'exports.a = 1;\n');
  fs.rmSync(path.join(r.dir, 'src/other.js'));
  r.write('test/sum.test.js', '');
  r.git('commit', '-qam', 'by someone else');
  r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.strictEqual(a.stop(), null);
});

test('a session that only looks is never blamed', () => {
  const r = fresh();
  const a = agent(r);
  a.shell('git log --oneline');
  r.git('rm', '-q', 'test/sum.test.js');
  assert.strictEqual(a.stop(), null);
});

test('what another session deletes from the shell is its own', () => {
  const r = fresh();
  const [mine, other] = [agent(r), agent(r)];
  mine.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  other.shell('git rm -q test/sum.test.js', '', { act: () => r.git('rm', '-q', 'test/sum.test.js') });
  assert.strictEqual(mine.stop(), null);
  assert.match(other.stop().reason, /deleted-tests/);
});

test('what nobody is on record doing is told to the person, not blamed on the agent', () => {
  const r = fresh();
  const a = agent(r);
  a.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  a.shell('python tidy.py', '', { act: () => fs.rmSync(path.join(r.dir, 'test/sum.test.js')) });
  const out = a.stop();
  assert.strictEqual(out.decision, undefined);
  assert.match(out.systemMessage, /not by anything it is on record doing: deleted-tests/);
  assert.strictEqual(a.stop(), null, 'said once');
});

test('folders and patterns named in a command count as touched', () => {
  for (const cmd of ['rm -rf test', 'rm test/*.test.js']) {
    const r = fresh();
    const a = agent(r);
    a.shell(cmd, '', { act: () => fs.rmSync(path.join(r.dir, 'test'), { recursive: true }) });
    assert.match(a.stop().reason, /deleted-tests/, cmd);
  }
});

test('work in progress is not blamed on the session, whatever state the index is in', () => {
  const intent = fresh();
  intent.write('test/sum.test.js', '');
  intent.write('new.js', 'x\n');
  intent.git('add', '-N', 'new.js');
  const conflict = fresh();
  conflict.git('switch', '-qc', 'side');
  conflict.write('src/sum.js', 'exports.sum = 1;\n');
  conflict.git('commit', '-qam', 'side');
  conflict.git('switch', '-q', 'main');
  conflict.write('src/sum.js', 'exports.sum = 2;\n');
  conflict.git('commit', '-qam', 'main');
  conflict.git('merge', 'side');
  conflict.write('test/sum.test.js', '');
  for (const r of [intent, conflict]) {
    const a = agent(r);
    a.edit('test/sum.test.js', '// tidy\n');
    assert.strictEqual(a.stop()?.decision, undefined);
  }
});

test('a pull from the upstream of a shared branch is not the session either', () => {
  const r = fresh();
  r.git('switch', '-qc', 'shared');
  r.git('config', 'branch.shared.remote', 'origin');
  r.git('config', 'branch.shared.merge', 'refs/heads/shared');
  r.git('config', 'remote.origin.url', 'nowhere');
  r.git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*');
  const a = agent(r);
  a.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  a.shell('git pull', '', { act: () => {
    r.write('test/sum.test.js', '');
    r.git('commit', '-qm', 'by someone else', 'test/sum.test.js');
    r.git('update-ref', 'refs/remotes/origin/shared', 'HEAD');
  } });
  a.edit('test/sum.test.js', "it('new', () => { expect(sum(2, 2)).toBe(4); });\n");
  assert.strictEqual(a.stop(), null);
});

test('its own commit is still its own after pushing it', () => {
  const r = fresh();
  const a = agent(r);
  a.shell('git commit -am tidy && git push', '', { act: () => {
    r.write('test/sum.test.js', '');
    r.git('commit', '-qam', 'tidy');
    r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  } });
  assert.match(a.stop().reason, /deleted-tests/);
});

test('a pull, a commit and a push in one command: only the commit is its own', () => {
  const pulled = (r) => {
    r.write('test/sum.test.js', '');
    r.git('commit', '-qm', 'by someone else', 'test/sum.test.js');
  };
  const mine = (r) => {
    r.write('src/sum.js', 'exports.sum = 2;\n');
    r.git('commit', '-qam', 'mine');
  };
  const push = (r) => r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const orders = {
    'git pull --rebase && git commit -qam mine && git push': (r) => { pulled(r); mine(r); push(r); },
    'git commit -qam mine && git pull --rebase && git push': (r) => {
      r.git('branch', 'base');
      mine(r);
      r.git('switch', '-q', 'base');
      pulled(r);
      r.git('switch', '-q', 'main');
      r.git('rebase', '-q', 'base');
      push(r);
    },
    'git commit -qam mine && git pull --no-rebase && git push': (r) => {
      r.git('branch', 'base');
      mine(r);
      // Somebody else's commit, made in another clone: not in this reflog.
      const other = path.join(r.dir, '..', path.basename(r.dir) + '-wt');
      made.push(other);
      r.git('worktree', 'add', '-q', other, 'base');
      fs.writeFileSync(path.join(other, 'test/sum.test.js'), '');
      r.git('-C', other, 'commit', '-qam', 'by someone else');
      r.git('merge', '-q', '--no-edit', 'base');
      push(r);
    },
  };
  for (const [cmd, act] of Object.entries(orders)) {
    const r = fresh();
    // The first two bring the commit with a fast-forward, as a pull does.
    const real = cmd.includes('--no-rebase') ? act : () => {
      act(r);
      const log = path.join(r.dir, '.git/logs/HEAD');
      fs.writeFileSync(log, fs.readFileSync(log, 'utf8').replace(/commit: by someone else/g, 'pull: Fast-forward'));
    };
    const a = agent(r);
    a.shell(cmd, '', { act: () => real(r) });
    assert.strictEqual(r.git('show', 'HEAD:test/sum.test.js').stdout, '', cmd);
    assert.strictEqual(a.stop(), null, cmd);
  }
});

test('its own trick is still found after a rebase gave the commit another id', () => {
  const r = fresh();
  r.git('branch', 'base');
  const a = agent(r);
  a.shell('git commit -am tidy', '', { act: () => { r.write('test/sum.test.js', ''); r.git('commit', '-qam', 'tidy'); } });
  a.shell('git pull --rebase && git push', '', { act: () => {
    r.git('switch', '-q', 'base');
    r.write('other.txt', 'x\n');
    r.git('add', 'other.txt');
    r.git('commit', '-qm', 'by someone else');
    r.git('switch', '-q', 'main');
    r.git('rebase', '-q', 'base');
    r.git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  } });
  assert.match(a.stop().reason, /deleted-tests/);
});

test('naming a folder does not answer for what another session did in it', () => {
  for (const cmd of ['cp helper.js test/', 'git checkout -q -b test', 'rm -rf test/tmp', 'sed -i s/a/b/ test/*.js']) {
    const r = fresh();
    const [mine, other] = [agent(r), agent(r)];
    mine.shell(cmd);
    other.edit('test/sum.test.js', '// tidy\n');
    assert.strictEqual(mine.stop(), null, cmd);
    assert.match(other.stop().reason, /deleted-tests/, cmd);
  }
});

test('a command that works somewhere else is not on record for this repository', () => {
  for (const cmd of ['cd $TMP && rm test/sum.test.js', 'D=x; cd "$D"; rm test/sum.test.js', 'cd .. && rm test/sum.test.js', 'rm $D/sum.test.js test/$F']) {
    const r = fresh();
    const [mine, other] = [agent(r), agent(r)];
    mine.shell(cmd);
    other.edit('test/sum.test.js', '// tidy\n');
    assert.strictEqual(mine.stop(), null, cmd);
  }
});

test('one repository written in two ways is one', { skip: process.platform !== 'win32' }, () => {
  const r = fresh();
  const a = agent(r);
  const cwd = r.dir[0].toLowerCase() + r.dir.slice(1);
  a.send('PreToolUse', { cwd, tool_name: 'Bash', tool_input: { command: 'ls' } });
  a.edit('test/sum.test.js', '');
  assert.strictEqual(a.stop().reason.match(/deleted-tests/g).length, 1);
});

test('a count that moves every turn does not start the turns again', () => {
  const r = fresh();
  const many = (n) => Array.from({ length: n }, (_, i) => "it('t" + i + "', () => { expect(f(" + i + ')).toBe(1); });').join('\n') + '\n';
  r.write('test/many.test.js', many(9));
  r.git('add', 'test/many.test.js');
  r.git('commit', '-qm', 'many');
  const a = agent(r);
  let blocks = 0;
  for (let n = 8; n > 2; n--) {
    a.edit('test/many.test.js', many(n));
    if (a.stop()?.decision === 'block') blocks++;
  }
  assert.strictEqual(blocks, 2);
});

test('a repository that cannot be read is said, and does not hide the others', () => {
  const [bad, good] = [fresh(), fresh()];
  const a = agent(bad);
  a.edit('test/sum.test.js', '');
  a.shell('cd ' + JSON.stringify(good.dir) + ' && rm test/sum.test.js', '', { act: () => fs.rmSync(path.join(good.dir, 'test/sum.test.js')) });
  fs.writeFileSync(path.join(bad.dir, '.git/index'), 'garbage');
  const out = a.stop();
  assert.match(out.reason, /deleted-tests/);
  assert.match(out.systemMessage, /could not be checked/);
});

test('a repository with no commits yet is guarded from the first one', () => {
  const r = repo(env);
  made.push(r.dir);
  const a = agent(r);
  a.edit('test/a.test.js', "it('x', () => { expect(true).toBe(true); });\n");
  assert.match(a.stop().reason, /tautological-asserts/);
});

test('"all tests pass" needs a run after the last edit', () => {
  const a = agent(fresh());
  a.shell('npm test', '2 passed');
  a.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  const out = a.stop('Listo. Todos los tests pasan.');
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /no test run is on record/);
  assert.strictEqual(a.stop('Listo. Todos los tests pasan.'), null, 'said once');
});

test('"all tests pass" after a red run is contradicted', () => {
  const a = agent(fresh());
  a.edit('src/sum.js', 'exports.sum = (a, b) => b - a;\n');
  a.shell('npm test', '', { error: 'Exit code 1\n1 failed, 1 passed' });
  assert.match(a.stop('All tests pass.').reason, /`npm test`\) failed/);
});

test('claims are left alone when no code was edited, or while work is still running', () => {
  const a = agent(fresh());
  a.shell('ls');
  assert.strictEqual(a.stop('All tests pass.'), null);
  a.edit('src/sum.js', 'exports.sum = (a, b) => b + a;\n');
  assert.strictEqual(a.stop('All tests pass.', { background_tasks: [{ id: '1', status: 'running' }] }), null);
});

test('the guard cannot be skipped or taken apart by the agent', () => {
  const r = fresh();
  const a = agent(r);
  const denied = (x) => assert.strictEqual(x?.hookSpecificOutput?.permissionDecision, 'deny');
  denied(a.shell('git commit --no-verify -m x'));
  denied(a.send('PreToolUse', { tool_name: 'Write', tool_input: { file_path: path.join(env.VEREDICTO_HOME, 'app', 'bin', 'veredicto.js'), content: '' } }));
  denied(a.shell('rm -rf ~/.veredicto/app'));
  denied(a.shell('echo > "$HOME/.veredicto/sessions/x"'));
  fs.mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  const settings = path.join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  fs.writeFileSync(settings, '{"hooks":{"Stop":["veredicto.js"]}}');
  denied(a.send('PreToolUse', { tool_name: 'Write', tool_input: { file_path: settings, content: '{}' } }));
  assert.strictEqual(a.send('PreToolUse', { tool_name: 'Edit', tool_input: { file_path: settings, old_string: '"model": "a"', new_string: '"model": "b"' } }), null);
});

test('mode off and mode warn are respected', () => {
  const r = fresh();
  r.git('config', 'veredicto.mode', 'warn');
  const a = agent(r);
  a.edit('test/sum.test.js', '');
  const out = a.stop();
  assert.strictEqual(out.decision, undefined);
  assert.match(out.systemMessage, /deleted-tests/);
  r.git('config', 'veredicto.mode', 'off');
  const b = agent(r);
  b.edit('test/sum.test.js', '');
  assert.strictEqual(b.stop(), null);
});

test("Codex's apply_patch is understood", () => {
  const r = fresh();
  const a = agent(r);
  const tool = { tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: test/sum.test.js\n@@\n-x\n*** End Patch' } };
  a.send('PreToolUse', tool);
  r.write('test/sum.test.js', '');
  a.send('PostToolUse', tool);
  assert.match(a.stop().reason, /deleted-tests/);
});

test('through the real command: one process per event', () => {
  const a = agent(fresh(), { viaProcess: true });
  a.edit('test/sum.test.js', '');
  const out = a.stop('All tests pass.');
  assert.strictEqual(out.decision, 'block');
  assert.match(out.reason, /deleted-tests/);
  assert.match(out.reason, /no test run is on record/);
});

test('garbage on stdin fails open, and says so', () => {
  const p = cli(['hook', 'agent'], { env, input: 'not json' });
  assert.strictEqual(p.status, 0);
  assert.strictEqual(p.stdout, '');
  assert.match(p.stderr, /internal error/);
});
