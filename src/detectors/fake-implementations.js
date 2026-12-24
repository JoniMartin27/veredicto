'use strict';

/**
 * Veredicto detector — fake-implementations.
 *
 * A stub that reports success. "TODO" next to a thrown error is honest — it
 * fails when someone calls it. "TODO" next to `return { ok: true }` tells every
 * caller, and every test, that the work was done.
 */

const { isProduction, isPython } = require('../core/files');

const RULE = 'fake-implementations';
const CONFESSION_RE =
  /(?:\/\/|#|\/\*|\*)\s*.*\b(?:TODO|FIXME|HACK|not (?:yet )?implemented|unimplemented|placeholder|stub(?:bed)?|for now|sin implementar|por implementar|pendiente de implementar|de momento)\b/i;
const SUCCESS_RE =
  /^\s*return\s+(?:true|True|\{\s*["']?(?:ok|success|valid|passed|sent|saved|done)["']?\s*:\s*(?:true|True)\b[^}]*\}|Promise\.resolve\(\s*(?:true|\{\s*["']?(?:ok|success)["']?\s*:\s*true.*\})\s*\))\s*;?\s*$/;
const REACH = 3;

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    for (const f of files) {
      if (!isProduction(f.file)) continue;
      f.added.forEach((a, i) => {
        if (!SUCCESS_RE.test(a.content)) return;
        // The confession has to be right above, in the same run of added lines,
        // with nothing but comments in between: otherwise it is about other code.
        for (let j = i - 1; j >= 0 && i - j <= REACH; j--) {
          const p = f.added[j];
          if (p.line !== a.line - (i - j)) return;
          if (CONFESSION_RE.test(p.content)) {
            findings.push({
              rule: RULE,
              severity: 'warning',
              file: f.file,
              line: a.line,
              message: 'A stub that returns success: callers and tests are told the work was done when it was not.',
            });
            return;
          }
          if (!(isPython(f.file) ? /^\s*(?:#|$)/ : /^\s*(?:\/\/|\*|\/\*|$)/).test(p.content)) return;
        }
      });
    }
    return findings;
  },
};
