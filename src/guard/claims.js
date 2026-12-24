'use strict';

/**
 * Veredicto — "all tests pass", says who?
 *
 * Finds the sentence in which an agent states that the tests pass, in English or
 * Spanish. Tuned to miss rather than to invent: a hedge, a negation, a question,
 * a plan or a report about someone else's CI is not a claim, and quoted text and
 * code are not the agent talking.
 */

const EN = /\b(?:tests?|specs?|suites?)\b[^.\n]{0,40}\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?)\b|\b(?:pass(?:es|ed|ing)|green)\b[^.\n]{0,20}\b(?:tests?|specs?|suites?)\b/i;
const ES = /\b(?:tests?|pruebas?|suites?|bater[ií]as?)\b[^.\n]{0,40}(?:\bpasan\b|\bpasa\b|\bpasando\b|\bpasad[oa]s\b|\ben verde\b|\bverdes?\b|\bsuperad[oa]s\b)|\b\d+\s*(?:\/|de)\s*\d+\s+(?:tests|pruebas)\b/i;

const HEDGE = /\b(?:no|not|never|without|sin|nunca|cannot|can't|couldn't|don't|doesn't|didn't|isn't|aren't|won't|haven't|if|si|when|cuando|once|until|hasta|should|would|could|deber[ií]an?|podr[ií]an?|must|deben?|tienen que|need to|will|ser[áa]n?|before|antes|unless|whether|ci|actions|pipeline|fail(?:s|ed|ing)?|fall(?:a|an|aba|aban|ó|aron)|rojos?|red|pendientes?|skipped|saltad[oa]s?|pr|main|master)\b|\?/i;

/** The first sentence that claims a passing suite, or null. */
function passClaim(message) {
  const prose = String(message || '')
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' x ')
    .replace(/^\s*>.*$/gm, ' ')
    .replace(/["«“][^"»”\n]*["»”]/g, ' x ')
    .replace(/\*\*|__/g, '');
  for (const raw of prose.split(/(?<=[.!?])\s+|\n+/)) {
    const s = raw.trim();
    if (s && (EN.test(s) || ES.test(s)) && !HEDGE.test(s)) return s.slice(0, 160);
  }
  return null;
}

const strip = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');
const FAILED_RE = /(?:^|[^\w.])[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?|errors?)\b|\bfail(?:ed|ures|ing)?[ :=]+[1-9]\d*\b|^not ok \d|^FAILED\b|\bTests failed\b/im;
const PASSED_RE = /\bfail(?:ed|ures)?[ :=]+0\b|\b0\s+(?:failed|failing|failures)\b|\b\d+\s+(?:passed|passing)\b|\bpass(?:ed)?[ :=]+[1-9]\d*\b|^OK\b|^ok\s/im;

/** What a finished test run says: 'pass' | 'fail' | 'unknown'. */
function outcome(output, { failed = false, masked = false } = {}) {
  const text = strip(output).slice(-30000);
  if (failed && !masked) return 'fail';
  if (FAILED_RE.test(text)) return 'fail';
  if (PASSED_RE.test(text)) return 'pass';
  return masked || failed ? 'unknown' : 'pass';
}

module.exports = { passClaim, outcome };
