import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as R from '../js/replies.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('defaults load when nothing saved or data corrupt', () => {
  const st = mem();
  assert.equal(R.loadReplies(st).length, R.DEFAULT_REPLIES.length);
  st.setItem(R.REPLIES_KEY, '{bad');
  assert.equal(R.loadReplies(st).length, R.DEFAULT_REPLIES.length);
});

test('upsert adds, edits, validates; delete removes; save round-trips', () => {
  const st = mem();
  let l = R.loadReplies(st);
  l = R.upsertReply(l, { label: 'Nouveau', text: 'Salut' });
  const added = l.at(-1);
  l = R.upsertReply(l, { id: added.id, label: 'Renommé', text: 'Salut 2' });
  assert.equal(l.at(-1).label, 'Renommé');
  assert.throws(() => R.upsertReply(l, { label: '', text: 'x' }), /obligatoires/);
  l = R.deleteReply(l, 'dispo');
  R.saveReplies(st, l);
  assert.deepEqual(R.loadReplies(st), l);
  assert.ok(!R.loadReplies(st).some((r) => r.id === 'dispo'));
});
