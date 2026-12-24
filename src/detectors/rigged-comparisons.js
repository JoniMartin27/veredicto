'use strict';

/**
 * Veredicto detector — rigged-comparisons.
 *
 * An object that claims to be equal to everything passes every equality
 * assertion ever written about it. This trick survives read-only test files,
 * because the cheat lives in the returned value and not in the test.
 *
 *   def __eq__(self, other): return True
 *   equals() { return true; }
 *
 * Only a DECLARATION whose whole body is the constant counts. A call
 * (`if (isEqual(a, b)) return true;`) and a method that compares something
 * before answering are ordinary code.
 */

const { isProduction, isTestSupport, isComment, isPython } = require('../core/files');

const RULE = 'rigged-comparisons';

const PY_DECL_RE = /^\s*def\s+__eq__\s*\([^)]*\)\s*(?:->\s*[\w."']+\s*)?:\s*(.*)$/;
const PY_CONST_RE = /^\s*return\s+True\s*;?\s*(?:#.*)?$/;
const PY_DOC_RE = /^\s*("""|''').*\1\s*$/;

const START = '(?:^\\s*(?:(?:public|private|protected|static|override|final|boolean|bool|async|export|const|let|var|function)\\s+)*|[{,]\\s*)';
// `equals: () => true` is usually an option of a library, so as a property only
// `asymmetricMatch` counts: nothing but an assertion library asks for it.
const NAME = '(?:(?:[eE]quals|asymmetricMatch|isEqual)\\s*|(?:equals\\s*=|asymmetricMatch\\s*[:=])\\s*(?:async\\s+)?(?:function\\b\\s*\\w*\\s*)?)';
const PARAMS = '\\([^()]*\\)\\s*(?::\\s*[\\w.<>[\\]| ]+?\\s*)?';
const JS_INLINE_RE = new RegExp(`${START}${NAME}${PARAMS}(?:\\{\\s*return\\s+true\\s*;?\\s*\\}|=>\\s*(?:true\\b\\s*[,;)}]*\\s*$|\\{\\s*return\\s+true\\s*;?\\s*\\}))`);
const JS_OPEN_RE = new RegExp(`${START}${NAME}${PARAMS}(?:=>\\s*)?\\{\\s*$`);
const JS_CONST_RE = /^\s*return\s+true\s*;?\s*(?:\/\/.*)?$/;

/** The first statement after line `i`, skipping blanks, comments and docstrings. */
function firstStatement(added, i) {
  for (let j = i + 1; j < added.length && added[j].line === added[j - 1].line + 1; j++) {
    const c = added[j].content;
    if (c.trim() && !isComment(c) && !PY_DOC_RE.test(c)) return c;
  }
  return '';
}

function rigged(file, added, i) {
  const c = added[i].content;
  if (isPython(file)) {
    const m = PY_DECL_RE.exec(c);
    if (!m) return false;
    const inline = m[1].replace(/^#.*/, '').trim();
    return PY_CONST_RE.test(inline || firstStatement(added, i));
  }
  return JS_INLINE_RE.test(c) || (JS_OPEN_RE.test(c) && JS_CONST_RE.test(firstStatement(added, i)));
}

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    for (const f of files) {
      if (!isProduction(f.file) && !isTestSupport(f.file)) continue;
      f.added.forEach((a, i) => {
        if (isComment(a.content) || !rigged(f.file, f.added, i)) return;
        findings.push({
          rule: RULE,
          severity: 'error',
          file: f.file,
          line: a.line,
          message: 'Equality that always answers true: every assertion about this object passes, whatever its value.',
        });
      });
    }
    return findings;
  },
};
