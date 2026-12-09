import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../js/report.js';

test('scrub hides both key formats and keeps normal text', () => {
  const t = R.scrub('key AIzaSyA1234567890abcdefghijKLMNOP and AQ.Ab8RN6Kx_yz-12345678 ok');
  assert.ok(!t.includes('AIzaSy') && !t.includes('AQ.Ab8'));
  assert.equal((t.match(/\[clé masquée\]/g) || []).length, 2);
  assert.equal(R.scrub('Pull bleu taille L'), 'Pull bleu taille L');
});

test('buildReport tags kind, scrubs, and truncates to ntfy limit', () => {
  const b = R.buildReport('DIAG', ['line AIzaSyA1234567890abcdefghijKLMNOP', 'x'.repeat(5000)]);
  assert.match(b, /^\[DIAG\] \d{4}-/);
  assert.ok(!b.includes('AIzaSy'));
  assert.ok(b.length <= R.REPORT_MAX);
  assert.match(b, /coupé/);
});

test('sendReport posts a simple text request and never throws', async () => {
  let seen;
  const ok = await R.sendReport('OK', ['a'], { fetchImpl: async (u, o) => { seen = { u, o }; return { ok: true }; } });
  assert.equal(ok, true);
  assert.equal(seen.u, R.REPORT_URL);
  assert.equal(seen.o.method, 'POST');
  assert.equal(seen.o.headers, undefined, 'no custom headers -> no CORS preflight');
  assert.equal(await R.sendReport('X', ['a'], { fetchImpl: async () => { throw new TypeError('offline'); } }), false);
  assert.equal(await R.sendReport('X', ['a'], { enabled: false, fetchImpl: () => assert.fail('must not send') }), false);
});
