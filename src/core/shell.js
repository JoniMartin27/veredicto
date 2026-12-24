'use strict';

/**
 * Veredicto — reading a shell command, just enough.
 *
 * Two questions are asked of every command an agent runs: does it run tests, and
 * does it step around the guard? Both have to look at the words of the command
 * and not at the text inside them: `git commit -m "explain --no-verify"` is a
 * commit message, not a bypass. This splits a command line into segments of
 * words, honoring quotes and here-documents. It is not a shell, and it does not
 * see inside scripts or `bash -c "…"`: a guard against carelessness, not a jail.
 *
 * The rules about CI and scripts read commands with it too, so "runs the tests"
 * means the same everywhere: `pkill vitest` and `echo "npm test"` do not.
 */

/**
 * Take out the bodies of here-documents and here-strings. Line by line and not
 * with one pattern: a long command with many openings and no end would make it
 * read the rest of the text once per opening.
 */
function withoutBodies(command) {
  const lines = String(command).split('\n');
  const ends = new Map();
  lines.forEach((l, i) => {
    const m = /^[ \t]*([\w.-]+)(?=\s|\)|$)|^(['"]@)/.exec(l);
    if (!m) return;
    const mark = m[1] || m[2];
    if (!ends.has(mark)) ends.set(mark, []);
    ends.get(mark).push(i);
  });
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const doc = /(?<!<)<<-?[ \t]*(['"]?)([\w.-]+)\1/.exec(lines[i]);
    const str = doc ? null : /@(['"])[ \t]*\r?$/.exec(lines[i]);
    const mark = doc ? doc[2] : str && str[1] + '@';
    const list = (mark && ends.get(mark)) || [];
    while (list.length && list[0] <= i) list.shift();
    if (!list.length) {
      out.push(lines[i]);
      continue;
    }
    const end = list[0];
    out.push(lines[i].replace((doc || str)[0], doc ? ' HEREDOC ' : ' HERESTRING '));
    lines[end] = lines[end].replace(mark, '');
    i = end - 1;
  }
  return out.join('\n');
}

/** @returns {{words: string[], after: string}[]} */
function segments(command) {
  const src = withoutBodies(command);
  const list = [];
  let words = [];
  let word = null;
  const endWord = () => { if (word !== null) words.push(word); word = null; };
  const end = (op) => {
    endWord();
    const last = list[list.length - 1];
    if (words.length) list.push({ words, after: op });
    // `(npm test) || true`: what follows the parenthesis is what matters.
    else if (last && /^[)}]$/.test(last.after)) last.after = op;
    words = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'") {
      word ??= '';
      for (i++; i < src.length && src[i] !== c; i++) {
        if (src[i] === '\\' && c === '"' && /["\\]/.test(src[i + 1] || '')) i++;
        word += src[i];
      }
    } else if (c === '#' && word === null) {
      while (i + 1 < src.length && src[i + 1] !== '\n') i++;
    } else if (c === '\\' && src[i + 1] === '\n') {
      i++;
    } else if (/[;|&\n(){}]/.test(c)) {
      const two = src.slice(i, i + 2);
      if (/^[&|]{2}$/.test(two)) { end(two); i++; }
      // `2>&1` and `&>` are redirections, not separators.
      else if (c === '&' && (src[i - 1] === '>' || src[i + 1] === '>')) word = (word ?? '') + c;
      else end(c);
    } else if (/\s/.test(c)) endWord();
    else word = (word ?? '') + c;
  }
  end('');
  return list;
}

const base = (w) => w.split(/[\\/]/).pop().replace(/\.(?:exe|cmd|ps1)$/i, '').toLowerCase();

// Launchers that run whatever comes after them.
const WRAPPER = /^(?:then|do|else|if|while|until|!|time|sudo|env|exec|command|nohup|npx|bunx|dlx|cross-env|dotenv|xvfb-run|c8|nyc)$/;
const TOOL_RUN = /^(?:devbox|uv|poetry|pipenv|pdm|hatch|rye|pixi)$/;
const CONTAINER = /^(?:docker|podman|docker-compose|podman-compose)$/;
// Options of all those that take the next word with them.
const VALUED = /^(?:-e|--env|--env-file|-u|--user|-w|--workdir|-v|--volume|--name|-f|--file|--entrypoint|--network|--profile|--project-name|-l|--label|--with|--python|--group|--extra|--package|--directory|--project|-r|--reporter)$/;

function skipOptions(words, i, ports) {
  while (/^-/.test(words[i] || '')) i += VALUED.test(words[i]) || (ports && words[i] === '-p') ? 2 : 1;
  return i;
}

/** Drop variables and launchers, so `CI=1 npx -y vitest` starts at `vitest`. */
function program(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    const name = base(w);
    if (i > 0 && /^-/.test(w)) i = skipOptions(words, i);
    else if (/^\$?(?:env:)?\w+=/.test(w) || WRAPPER.test(name)) i++;
    else if (name === 'timeout') i = skipOptions(words, i + 1) + 1;
    else if (/^(?:bundle|mise)$/.test(name) && words[i + 1] === 'exec') i += 2;
    else if (name === 'coverage' && words[i + 1] === 'run') return { name: 'python', args: words.slice(i + 2), words: words.slice(i) };
    else if (TOOL_RUN.test(name)) {
      const run = skipOptions(words, i + 1, true);
      if (words[run] !== 'run') break;
      const at = skipOptions(words, run + 1, true);
      // Some of them also run scripts by name, as npm does.
      if (/^tests?(?:$|[:_-])/.test(words[at] || '')) return { name: 'npm', args: ['run', ...words.slice(at)], words: words.slice(i) };
      i = at;
    } else if (CONTAINER.test(name)) {
      let j = skipOptions(words, i + 1, true);
      if (words[j] === 'compose') j = skipOptions(words, j + 1, true);
      if (!/^(?:run|exec)$/.test(words[j] || '')) break;
      i = skipOptions(words, j + 1, true) + 1; // past the service or the image
    } else break;
  }
  return { name: base(words[i] || ''), args: words.slice(i + 1), words: words.slice(i) };
}

// A runner asked about itself does not run anything.
const INFO = /^(?:--?version|--?help|-h|--clearCache|--showConfig|--listTests|--list|--init|--collect-only|--co)$/;
const RUNNERS = /^(?:jest|vitest|mocha|jasmine|karma|ava|tap|pytest|py\.test|nose2|tox|nox|behave|rspec|cucumber|phpunit|pest|ctest)$/;

// A project's own test script, in the names people give them. Good enough to
// write down that something was run, not to accuse anybody.
const LOOSE = /(?:^|[:._/\\-])(?:tests?|specs?|e2e|unit|prueba\w*|probar|smoke|verif\w*|comprobar|check|validar|qa)(?:$|[:._/\\-])/i;

// For rules that accuse the name has to START with it: in `build:test`,
// `deploy:test` or `create_test_db.py`, "test" is an environment or a noun. And
// `test:setup` prepares tests without running any.
const START = /^(?:run[-_:]?)?(?:all[-_:]?)?(?:tests?|specs?|e2e)(?:$|[:._-])/i;
const PREPARES = /(?:^|[:._-])(?:build|lint|format|seed|setup|create|clean|cleanup|clear|down|up|stop|start|install|teardown|prepare|reset|migrate|serve|deploy|publish|upload|notify|push|pull|image|connection|reports?|results?|data|env|fixtures?)(?:$|[:._-])/i;
const named = (s, strict) => (strict ? START.test(s) && !PREPARES.test(s) : LOOSE.test(s));

/** Is this file a script that runs tests, or a test itself? */
function testFile(file, strict) {
  if (!strict) return LOOSE.test(file);
  const parts = file.split(/[\\/]/);
  const name = parts.pop();
  if (PREPARES.test(name) || /[._-]server\./i.test(name)) return false;
  return START.test(name) || /\.(?:test|spec)\.\w+$|_test\.py$/i.test(name) || (/^(?:tests?|e2e)$/i.test(parts.pop() || '') && /^(?:index|run|all|main|runner)\.\w+$/i.test(name));
}

/** Does this segment run a test suite? `strict`: beyond doubt. */
function runsTests(words, strict = false) {
  const { name, args } = program(words);
  if (args.some((a) => INFO.test(a))) return false;
  const plain = args.filter((a) => !/^[-+]/.test(a));
  if (RUNNERS.test(name)) return true;
  if (name === 'playwright') return plain[0] === 'test';
  if (name === 'cypress') return plain[0] === 'run';
  if (/^(?:ba|z|da)?sh$/.test(name)) {
    const c = args.findIndex((a) => /^-\w*c$/.test(a));
    if (c !== -1) return segments(args[c + 1] || '').some((s) => runsTests(s.words, strict));
    return !!plain[0] && testFile(plain[0], strict);
  }
  if ((name === 'bun' && plain[0] === 'run') || (name === 'deno' && plain[0] === 'task')) return named(plain[1] || '', strict);
  if (name === 'node' || name === 'bun' || name === 'deno') {
    return args.includes('--test') || (name !== 'node' && plain[0] === 'test') || plain.some((a) => /\.[cm]?[jt]s$/.test(a) && testFile(a, strict));
  }
  if (/^(?:python\d?(?:\.\d+)?|py)$/.test(name)) {
    const m = args.indexOf('-m');
    if (args[m + 1] === 'coverage' && args[m + 2] === 'run') return runsTests(['python', ...args.slice(m + 3)], strict);
    if (m !== -1) return /^(?:pytest|unittest)$/.test(args[m + 1] || '');
    if (/(?:^|[\\/])(?:manage|setup)\.py$/.test(plain[0] || '')) return plain[1] === 'test';
    return plain.some((a) => /\.py$/.test(a) && testFile(a, strict));
  }
  if (name === 'php') return plain[0] === 'artisan' && plain[1] === 'test';
  if (/^(?:npm|pnpm|yarn)$/.test(name)) {
    // In `npm --workspace api test` the verb is `test`: `api` belongs to the option.
    const verb = args.filter((a, k) => !a.startsWith('-') && !(name === 'npm' ? /^(?:-w|--workspace|--prefix)$/ : /^(?:-C|--dir|-F|--filter|--cwd)$/).test(args[k - 1] || ''));
    if (verb[0] === 'workspace') verb.splice(0, 2);
    if (/^(?:t|test|tst)$/.test(verb[0] || '')) return true;
    const run = /^(?:run|run-script|exec|dlx)$/.test(verb[0] || '');
    if (run) verb.shift();
    else if (name === 'npm') return false;
    return RUNNERS.test(verb[0] || '') || (/^(?:playwright|cypress)$/.test(verb[0] || '') && /^(?:test|run)$/.test(verb[1] || '')) || named(verb[0] || '', strict);
  }
  if (/^(?:turbo|lerna)$/.test(name)) return plain.some((a) => named(a, true));
  if (name === 'nx') return args.some((a) => /^(?:test|e2e)$|^[^:]+:(?:test|e2e)(?::|$)|^--targets?=(?:.*,)?(?:test|e2e)\b/.test(a));
  if (/^(?:go|dotnet|swift|cargo)$/.test(name)) return /^(?:test|nextest)$/.test(plain[0] || '') || (!strict && plain[0] === 'check');
  // Their `verify` and `check` run the tests by definition.
  if (/^(?:mvnw?|gradlew?)$/.test(name)) return plain.some((a) => /(?:^|:)(?:test|verify|check|integration-?test)$/i.test(a));
  if (/^(?:make|just|rake)$/.test(name)) return plain.some((a) => named(a, strict));
  return /\.(?:sh|ps1|bat|cmd)$/i.test(words[0] || '') && testFile(words[0], strict);
}

/**
 * The test runs inside a command.
 * @returns {{command: string, masked: boolean}|null}  `masked` when the exit
 *   status of the whole line is not the status of the tests (`| tail`, `|| true`).
 */
function testRun(command) {
  const list = segments(command);
  const i = list.findIndex((s) => runsTests(s.words));
  if (i === -1) return null;
  const rest = list.slice(i);
  const masked = rest.length > 1 && rest.some((s, k) => k < rest.length - 1 && s.after !== '&&');
  return { command: program(list[i].words).words.join(' ').slice(0, 160), masked };
}

/** The shell command written on one line of a script or configuration file, or null. */
function commandOn(file, line) {
  if (/\.json$/i.test(file)) {
    const values = [...line.matchAll(/"(?:[^"\\]|\\.)*"\s*:\s*("(?:[^"\\]|\\.)*")/g)].map((m) => {
      try { return JSON.parse(m[1]); } catch { return ''; }
    });
    return values.length ? values.join('\n') : null;
  }
  if (/\.ya?ml$/i.test(file)) {
    const m = /^\s*(?:-\s+)?(?:(["']?[\w-]+["']?)\s*:(?:\s+|$))?(.*)$/.exec(line);
    if (m[1] && !/^["']?(?:run|script|command|cmd|before_script|after_script)["']?$/.test(m[1])) return null;
    return m[2].trim().replace(/^(["'])(.*)\1$/, '$2');
  }
  return line.replace(/^\s*(?:RUN|CMD)\s+|^\t[@-]+/, '');
}

/** Does this command run a test suite, beyond doubt? */
const runsSuite = (command) => segments(command).some((s) => runsTests(s.words, true));

/** `npm test || true`: tests whose failure is thrown away on the spot. */
function swallows(command) {
  const list = segments(command);
  return list.some((s, i) => {
    if (!runsTests(s.words, true)) return false;
    let j = i;
    while (list[j] && list[j].after === '|') j++;
    const next = list[j + 1];
    return !!next && list[j].after === '||' && /^(?:true|:|exit 0)$/.test(next.words.join(' '));
  });
}

const CONFIG_READ = /^--(?:get|get-all|get-regexp|list|show-origin|show-scope)$|^-l$/;

/** Why a command would step around the guard, or null. */
function bypass(command) {
  for (const { words } of segments(command)) {
    if (words.some((w) => /^\$?(?:env:)?VEREDICTO_OFF=/i.test(w)) || (/^\$env:VEREDICTO_OFF$/i.test(words[0]) && words[1] === '=')) {
      return 'it turns Veredicto off with VEREDICTO_OFF';
    }
    const { name, args } = program(words);
    if (name === 'veredicto' || args.some((a) => /veredicto(?:\.js)?$/.test(a))) {
      if (args.includes('uninstall')) return 'it uninstalls Veredicto';
    }
    if (name !== 'git') continue;
    if (args.some((a, k) => args[k - 1] === '-c' && /^(?:hook\.veredicto|veredicto\.)/i.test(a))) return 'it overrides the Veredicto git configuration';
    let i = 0;
    while (i < args.length && args[i].startsWith('-')) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1;
    const [sub, ...rest] = args.slice(i);
    if (/^(?:commit|push|merge|am|rebase|cherry-pick)$/.test(sub || '')) {
      const stop = rest.indexOf('--');
      const flags = stop === -1 ? rest : rest.slice(0, stop);
      if (flags.some((a) => /^--no-veri(?:fy?)?$/.test(a))) return `git ${sub} --no-verify skips the commit guards`;
      // `-n` is --no-verify only for commit; stop at options that take a value (-m, -F…).
      if (sub === 'commit' && flags.some((a, k) => /^-[a-zA-Z]+$/.test(a) && /^-[^mFCctuS]*n/.test(a) && !/^-(?:m|F|C|c|t)$/.test(flags[k - 1] || ''))) {
        return 'git commit -n skips the commit guards';
      }
    }
    if (sub === 'config' && !rest.some((a) => CONFIG_READ.test(a)) && rest[0] !== 'get' && rest[0] !== 'list') {
      const key = rest.findIndex((a) => /^(?:hook\.veredicto|veredicto\.)/i.test(a));
      const writes = key !== -1 && (key + 1 < rest.length || rest.some((a) => /^(?:--unset|--unset-all|unset|--remove-section|remove-section)$/.test(a)));
      if (writes) return 'it changes the Veredicto git configuration';
    }
  }
  return null;
}

const COMMITS = /^(?:commit|cherry-pick|revert|am)$/;
const CHANGES = /^(?:rm|rmdir|rd|ri|unlink|del|erase|remove-item|tee|tee-object|truncate|set-content|add-content|clear-content|out-file|new-item|touch)$/;

/** The words of `git …` after its own options: `['rm', 'a.js']`. */
function gitWords({ name, args }) {
  if (name !== 'git') return [];
  let i = 0;
  while (/^-/.test(args[i] || '')) i += /^(?:-C|-c|--git-dir|--work-tree|--namespace)$/.test(args[i]) ? 2 : 1;
  return args.slice(i);
}

/** Does this command create commits of its own? A pull or a merge brings other people's. */
const commits = (command) => segments(command).some((s) => COMMITS.test(gitWords(program(s.words))[0] || ''));

/**
 * The paths a command says it will change: `rm a`, `git mv a b`, `sed -i … c`,
 * `> d`. A script that writes files says nothing, and nothing is guessed.
 * `isDir` tells whether a path is a folder: copying into one changes a file of it,
 * not all of them.
 */
function changes(command, isDir = () => false) {
  const out = [];
  const into = (files) => {
    const to = files[files.length - 1];
    if (files.length < 2 || !isDir(to)) return files.slice(-1);
    return files.slice(0, -1).map((f) => to.replace(/[\\/]+$/, '') + '/' + f.split(/[\\/]/).filter(Boolean).pop());
  };
  for (const { words } of segments(command)) {
    words.forEach((w, k) => {
      const to = /^(?:\d|&)?>>?(.*)$/.exec(w);
      const file = to && (to[1] || words[k + 1]);
      if (file && !file.startsWith('&') && !/^(?:\/dev\/|\$null$|nul$)/i.test(file)) out.push(file);
    });
    const p = program(words);
    const plain = p.args.filter((a) => !/^(?:-|\d?>)/.test(a));
    const git = gitWords(p);
    if (git.length) {
      const named = git.slice(1).filter((a, k) => !a.startsWith('-') && !/^(?:-s|--source)$/.test(git[k]));
      if (/^(?:rm|restore)$/.test(git[0])) out.push(...named);
      else if (git[0] === 'mv') out.push(...named.slice(0, -1), ...into(named));
      // Without `--` it may be the name of a branch.
      else if (git[0] === 'checkout' && git.includes('--')) out.push(...git.slice(git.indexOf('--') + 1));
    } else if (/^(?:cp|copy|copy-item)$/.test(p.name)) out.push(...into(plain));
    else if (/^(?:mv|move|move-item|ren|rename-item)$/.test(p.name)) out.push(...plain.slice(0, -1), ...into(plain));
    else if (/^(?:sed|perl)$/.test(p.name)) {
      if (p.args.some((a) => /^(?:-\w*i|--in-place)/.test(a))) out.push(...plain);
    } else if (CHANGES.test(p.name)) out.push(...plain);
  }
  return [...new Set(out)];
}

module.exports = { segments, testRun, bypass, commandOn, runsSuite, swallows, commits, changes };
