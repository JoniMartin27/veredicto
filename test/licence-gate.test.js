'use strict';

// End-to-end check of the licence gate through the REAL entrypoint.
//
// The unit tests in entitlement.test.js prove the verifier says no. This proves
// the Action *behaves* as if it said no — which is a different claim, and the one
// that matters. The failure mode being guarded against is not "someone uses it
// free"; it is an unlicensed run that prints nothing and goes green, which a
// buyer would read as "Veredicto ran and my PR is clean".

const { test, after } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ENTRY = path.join(__dirname, '..', 'src', 'index.js');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'veredicto-gate-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function run(env) {
  const limpio = { ...process.env };
  // El entorno heredado trae VEREDICTO_DEV=1 en el CI de este repo (se
  // dogfoodea). Si no se borra, esta prueba pasaria sin probar nada.
  delete limpio.VEREDICTO_DEV;
  delete limpio.VEREDICTO_LICENSE;
  delete limpio.INPUT_LICENSE;
  // Y el evento de la PR que lanza esta batería, que puede venir de un fork.
  for (const k of Object.keys(limpio)) if (/^(?:GITHUB_|GITLAB_)/.test(k)) delete limpio[k];

  return spawnSync(process.execPath, [ENTRY], {
    env: { ...limpio, ...env },
    encoding: 'utf8',
    cwd: path.join(__dirname, '..'),
    timeout: 30000,
  });
}

test('an unlicensed run FAILS the step', () => {
  const r = run({ GITHUB_REPOSITORY: 'acme/web' });
  assert.strictEqual(r.status, 1, `salida ${r.status}\n${r.stdout}\n${r.stderr}`);
});

test('an unlicensed run says what is wrong and where to fix it', () => {
  const r = run({ GITHUB_REPOSITORY: 'acme/web' });
  assert.match(r.stdout, /::error::/);
  assert.match(r.stdout, /licence/i);
  assert.match(r.stdout, /VEREDICTO_LICENSE/);
  assert.match(r.stdout, /fervon\.dev\/veredicto/);
});

test('an unlicensed run NEVER looks like a clean result', () => {
  // Sin esto, la peor version del fallo: la Action no corre, no dice nada
  // reconocible, y el PR se pone verde. El comprador cree que esta cubierto.
  const r = run({ GITHUB_REPOSITORY: 'acme/web' });
  const salida = r.stdout + r.stderr;
  assert.doesNotMatch(salida, /signal\(s\)/, 'no debe publicar un recuento de hallazgos');
  assert.doesNotMatch(salida, /nothing to analyze/, 'no debe informar de un diff vacio');
  assert.doesNotMatch(salida, /::warning::.*veredicto-disable/i);
});

test('an expired licence is refused by the entrypoint, not just by the verifier', () => {
  // Token con forma correcta pero firmado por nadie: recorre el mismo camino
  // que uno caducado hasta el punto en que la Action decide parar.
  const payload = Buffer.from(
    JSON.stringify({ plan: 'repo', repo: 'acme/web', exp: '2020-01-01T00:00:00.000Z' })
  ).toString('base64url');
  const r = run({ GITHUB_REPOSITORY: 'acme/web', VEREDICTO_LICENSE: `VEREDICTO.${payload}.bm8` });
  assert.strictEqual(r.status, 1);
  assert.doesNotMatch(r.stdout + r.stderr, /signal\(s\)/);
});

test('the dev bypass is not readable from an untrusted input', () => {
  // VEREDICTO_DEV solo puede venir del entorno del proceso. Que alguien pase
  // `license: VEREDICTO_DEV=1` como input de la Action no debe abrir la puerta.
  const r = run({ GITHUB_REPOSITORY: 'acme/web', INPUT_LICENSE: 'VEREDICTO_DEV=1' });
  assert.strictEqual(r.status, 1);
});

// ---- pull requests to which GitHub does not give the key ----

const OURS = { full_name: 'acme/web' };
const FORK = { full_name: 'someone/web' };
let n = 0;

/** A `pull_request` run of acme/web without a key, unless `env` says otherwise. */
function pr(head, env = {}) {
  const id = ++n;
  const event = path.join(TMP, `event-${id}.json`);
  const summary = path.join(TMP, `summary-${id}.md`);
  const output = path.join(TMP, `output-${id}`);
  fs.writeFileSync(event, JSON.stringify({ pull_request: { base: { sha: '1'.repeat(40), repo: OURS }, head: { sha: '2'.repeat(40), ...head } } }));
  const r = run({
    GITHUB_REPOSITORY: 'acme/web',
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_EVENT_PATH: event,
    GITHUB_STEP_SUMMARY: summary,
    GITHUB_OUTPUT: output,
    GITHUB_ACTOR: 'someone',
    ...env,
  });
  const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '');
  return { status: r.status, out: r.stdout + r.stderr, summary: read(summary), output: read(output) };
}

const WITHHELD = [
  ['a fork', { repo: FORK }, {}, /comes from a fork/],
  ['a fork that has been deleted', { repo: null }, {}, /comes from a fork/],
  ['Dependabot', { repo: OURS }, { GITHUB_ACTOR: 'dependabot[bot]' }, /Secrets and variables > Dependabot/],
  // What the workflow really passes: `${{ secrets.X }}` of a missing secret is ''.
  ['a fork, with the variable empty', { repo: FORK }, { VEREDICTO_LICENSE: '' }, /comes from a fork/],
];

for (const [who, head, env, why] of WITHHELD) {
  test(`warn: a pull request from ${who} passes, and says that it was not checked`, () => {
    for (const mode of [{}, { INPUT_MODE: 'warn' }]) {
      const r = pr(head, { ...env, ...mode });
      assert.strictEqual(r.status, 0, r.out);
      assert.match(r.out, /^::warning title=[^:]*::.*NOT checked/m);
      assert.match(r.out, why);
      assert.doesNotMatch(r.out, /::error|signal\(s\)|nothing to analyze/);
      assert.match(r.summary, /Not checked/);
      assert.doesNotMatch(r.summary, /No test-gaming signals/);
      assert.strictEqual(r.output, 'findings=unknown\nerrors=unknown\nchecked=false\n', 'no findings=0 for something that was not checked');
    }
  });

  test(`block: a pull request from ${who} fails, and says that it was not checked`, () => {
    const r = pr(head, { ...env, INPUT_MODE: ' Block ' });
    assert.strictEqual(r.status, 1, r.out);
    assert.match(r.out, /^::error title=[^:]*::.*NOT checked/m);
    assert.match(r.out, why);
    assert.match(r.summary, /Not checked/);
    assert.strictEqual(r.output, 'findings=unknown\nerrors=unknown\nchecked=false\n');
  });
}

// `status` is always 1: none of these is GitHub withholding the key.
const FORGED = `VEREDICTO.${Buffer.from('{"plan":"repo","repo":"acme/web"}').toString('base64url')}.bm8`;
// Genuine payloads need the private key; the verifier's own reasons are in entitlement.test.js.
const STILL_FAIL = [
  ['a branch of the same repository', { repo: OURS }, {}],
  ['a fork that did get a key, and it is no good', { repo: FORK }, { VEREDICTO_LICENSE: FORGED }],
  ['a fork with a bad key in the input', { repo: FORK }, { INPUT_LICENSE: FORGED }],
  ['a fork with a blank variable and a bad key in the input', { repo: FORK }, { VEREDICTO_LICENSE: ' ', INPUT_LICENSE: FORGED }],
  ['Dependabot with a bad key', { repo: OURS }, { GITHUB_ACTOR: 'dependabot[bot]', VEREDICTO_LICENSE: FORGED }],
  ['a fork under pull_request_target, which does get secrets', { repo: FORK }, { GITHUB_EVENT_NAME: 'pull_request_target' }],
  ['Dependabot on a push', { repo: OURS }, { GITHUB_EVENT_NAME: 'push', GITHUB_ACTOR: 'dependabot[bot]' }],
  ['somebody with a similar name', { repo: OURS }, { GITHUB_ACTOR: 'dependabot' }],
  ['an event that does not say where it comes from', {}, {}],
  ['an event that cannot be read', { repo: FORK }, { GITHUB_EVENT_PATH: path.join(TMP, 'missing.json') }],
];

for (const [who, head, env] of STILL_FAIL) {
  test(`without a valid key, ${who} still fails in warn mode`, () => {
    const r = pr(head, env);
    assert.strictEqual(r.status, 1, r.out);
    assert.match(r.out, /^::error::Veredicto: /m);
    assert.doesNotMatch(r.out, /NOT checked/);
    assert.strictEqual(r.output, 'findings=unknown\nerrors=unknown\nchecked=false\n');
  });
}
