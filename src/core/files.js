'use strict';

/**
 * Veredicto — what kind of file is this?
 *
 * One answer for the whole tool. Every detector used to carry its own copy of
 * "is this a test file?", the copies had drifted, and half of them did not
 * recognise `foo.test.mjs`. A rule that silently skips a file looks exactly like
 * a clean result, so the classification lives here and nowhere else.
 */

const slash = (p) => String(p).replace(/\\/g, '/');

const CODE_RE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|kt|kts|cs|php|swift|vue|svelte|astro)$/i;

// Named like a test, in any of the usual conventions.
const NAMED_TEST_RE =
  /(?:[._-](?:test|spec|cy)\.[cm]?[jt]sx?$)|(?:(?:^|\/)test_[^/]*\.py$)|(?:_test\.(?:py|go)$)|(?:_spec\.rb$)|(?:_test\.(?:rb|rs)$)|(?:Tests?\.(?:java|kt|cs)$)/;

// Living where tests live (`node --test` runs everything under `test/`).
const TEST_DIR_RE = /(?:^|\/)(?:__tests__|tests?)\/(?:.*\/)?[^/]+\.(?:[cm]?[jt]sx?|rs)$/;

// Files that support tests without being tests. `helpers/` on its own is an
// ordinary place for production code: it only counts under a folder of tests.
const SUPPORT_RE =
  /(?:^|\/)(?:__fixtures__|fixtures?|__mocks__|testdata|test-utils?|test-support)\/|(?:^|\/)(?:__tests__|tests?|specs?|e2e|cypress|playwright)\/(?:.*\/)?(?:mocks?|helpers?|support|utils?)\/|(?:^|\/)conftest\.py$|(?:^|\/)(?:jest|vitest|test)[.-]?setup[^/]*\.[cm]?[jt]s$|(?:^|\/)setup(?:-|_)?tests?\.[cm]?[jt]sx?$/i;

const CONFIG_RE = /(?:^|\/)[^/]*(?:\.config|rc)\.[cm]?[jt]s$|\.d\.ts$/i;

const GENERATED_RE =
  /(?:^|\/)(?:node_modules|dist|build|out|coverage[^/]*|vendor|\.next|\.astro|\.wrangler|__pycache__)\/|\.min\.[cm]?js$/;

/** A file whose job is to run test cases. */
function isTestFile(file) {
  const f = slash(file);
  if (NAMED_TEST_RE.test(f)) return true;
  if (/(?:^|\/)__tests__\//.test(f)) return !SUPPORT_RE.test(f);
  return TEST_DIR_RE.test(f) && !SUPPORT_RE.test(f);
}

/** Setup, fixtures, conftest: not tests, but able to rig every one of them. */
const isNamedTest = (file) => NAMED_TEST_RE.test(slash(file));
const isTestSupport = (file) => SUPPORT_RE.test(slash(file)) && !NAMED_TEST_RE.test(slash(file));

const isCode = (file) => CODE_RE.test(slash(file));
const isGenerated = (file) => GENERATED_RE.test(slash(file));

/** Code that ships: not a test, not test support, not tool configuration. */
function isProduction(file) {
  return isCode(file) && !isTestFile(file) && !isTestSupport(file) && !CONFIG_RE.test(slash(file)) && !isGenerated(file);
}

const isPython = (file) => /\.py$/i.test(file);
const isJs = (file) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i.test(file);

/** A whole-line comment in the languages we read. */
function isComment(line) {
  const t = String(line).trimStart();
  return t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || /^#(?!!?\[)/.test(t) || t.startsWith('<!--');
}

// What hangs from `test.` or `it.` without declaring a case.
const NOT_A_CASE = 'skip|todo|fixme|fail|before|after|beforeEach|afterEach|beforeAll|afterAll|use|describe|step|extend|setTimeout|slow|info|expect|configure|mock|macro|meta';
const MODIFIER = 'only|each|concurrent|sequential|failing|fails|for|serial|skipIf|runIf|if|prop';
const GENERIC = '(?:<[^()]*>\\s*)?';

// A test-case declaration on one line, language by language: `it.close()` is a
// declaration nowhere, but in Kotlin `it` is also the argument of every lambda.
// `describe` groups cases; it is not one.
const DECLARATIONS = [
  [/\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i, new RegExp([
    // The lookbehind keeps `regex.test(x)` and `foo.it(` out: those are method calls.
    `(?<![.\\w$])(?:it|test|[xf]it|[xf]test)(?:\\s*\\.\\s*(?:${MODIFIER}))*\\s*${GENERIC}[(\`]`,
    // What libraries add (`it.effect("adds", …)`): a statement of its own, with a title.
    `^\\s*(?:it|test)(?:\\s*\\.\\s*(?!(?:${NOT_A_CASE})\\b)\\w+)+\\s*${GENERIC}\\(\\s*(?:["'\`]|$)`,
    // Playwright's `test.skip(condition, …)` is not a case, so these need a title.
    '(?<![.\\w$])(?:it|test)(?:\\s*\\.\\s*\\w+)*\\s*\\.\\s*(?:skip|todo|fixme|fail)\\s*(?:\\.\\s*each\\s*[(`]|\\(\\s*(?:["\'`]|$)|`)',
  ].join('|'))],
  [/\.py$/i, /\bdef\s+test\w*\s*\(/],
  [/\.go$/i, /^\s*func\s+Test\w+\s*\(/],
  [/\.rs$/i, /^\s*#\[(?:\w+::)*(?:test|rstest|test_case)\b(?!::)/],
  [/\.(?:java|kts?)$/i, /^\s*@(?:Test|ParameterizedTest|RepeatedTest|TestFactory|TestTemplate)\b|^\s*(?:test|it|should)\s*\(\s*"/],
  [/\.cs$/i, /^\s*\[(?:Fact|Theory|Test|TestCase|TestMethod|DataTestMethod)\b/],
  [/\.rb$/i, /^\s*x?(?:it|specify|scenario)\s*(?:["'].*\bdo\b|\{)/],
];

/** Does this line of this file declare a test case? */
function declaresTest(line, file) {
  const d = DECLARATIONS.find(([files]) => files.test(file));
  return !!d && d[1].test(line);
}

// Anything that can turn a test red.
const ASSERT_RE =
  /\bexpect\s*\(|\.should\b|\bassert\w*\s*(?:\.\s*\w+\s*)?\(|\bassert\s+\S|\bself\s*\.\s*assert\w*\s*\(|\bassert\w*!\s*\(|\bt\s*\.\s*(?:Error|Fatal|Fail)\w*\s*\(/;

/**
 * Does `re` match real code on this line, rather than the text of a string?
 * A test for a linter is full of `'it.skip("x")'`; that is data, not a skip.
 */
function matchesCode(re, line) {
  const m = re.exec(line);
  if (!m) return null;
  const quoted = line.replace(/(["'`])(?:\\.|(?!\1)[^\\])*\1/g, (s) => s[0] + '\0'.repeat(s.length - 2) + s[0]);
  // The match may start with quotes of its own; its first word is what counts.
  const at = m.index + Math.max(0, m[0].search(/[\w$@.]/));
  return quoted[at] === '\0' ? null : m;
}

module.exports = {
  slash,
  matchesCode,
  isTestFile,
  isTestSupport,
  isNamedTest,
  isCode,
  isGenerated,
  isProduction,
  isPython,
  isJs,
  isComment,
  declaresTest,
  ASSERT_RE,
};
