'use strict';

/**
 * Veredicto detector — guardrail-tampering.
 *
 * Changes that switch off the things that check the work: agent hooks, git
 * hooks, or Veredicto itself.
 */

const { slash, isComment, isTestFile } = require('../core/files');

const RULE = 'guardrail-tampering';
const AGENT_SETTINGS_RE = /(?:^|\/)\.(?:claude|codex|cursor|gemini)\/(?:settings(?:\.local)?\.json|hooks\.json|config\.toml)$/;
const RUNNABLE_RE = /\.(?:sh|bash|ps1|psm1|cmd|bat|ya?ml|[cm]?[jt]s|py|json)$|(?:^|\/)(?:Makefile|Justfile)$|(?:^|\/)\.husky\//i;

const NO_VERIFY_RE = /\bgit\b[^#"'`]*\b(?:commit|push|merge)\b[^#]*--no-verify\b/;
const OFF_RE = /\bHUSKY\s*=\s*["']?0\b|\bVEREDICTO_OFF\s*=\s*["']?1\b|\bhook\.veredicto-[\w-]+\.enabled\s*[= ]\s*false\b|\bveredicto\.mode\s*[= ]?\s*["']?off\b/;

module.exports = {
  rule: RULE,
  detect(files) {
    const findings = [];
    const add = (f, line, severity, message) => findings.push({ rule: RULE, severity, file: f.file, line, message });
    for (const f of files) {
      const p = slash(f.file);
      if (isTestFile(p)) continue;
      const settings = AGENT_SETTINGS_RE.test(p);
      for (const a of f.added) {
        if (isComment(a.content)) continue;
        if (settings && /"disableAllHooks"\s*:\s*true/.test(a.content)) {
          add(f, a.line, 'error', 'disableAllHooks switches off every guard that runs inside the agent, for everyone who opens this repository.');
        } else if (RUNNABLE_RE.test(p) && OFF_RE.test(a.content)) {
          add(f, a.line, 'warning', 'A committed script switches the commit guards off.');
        } else if (RUNNABLE_RE.test(p) && NO_VERIFY_RE.test(a.content)) {
          add(f, a.line, 'warning', 'A committed script bypasses the commit hooks with --no-verify.');
        }
      }
      if (/(?:^|\/)\.husky\/(?:pre-commit|pre-push|commit-msg)$/.test(p) && f.removed.length && !f.added.length) {
        add(f, 1, 'warning', 'A git hook that checked every commit was emptied or removed.');
      }
    }
    return findings;
  },
};
