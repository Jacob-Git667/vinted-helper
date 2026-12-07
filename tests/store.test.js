import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/store.js';

const d = (s) => new Date(s);
const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) };
};

test('money and formatEuro handle commas, junk and rounding', () => {
  assert.equal(S.money('12,5'), 12.5);
  assert.equal(S.money('abc'), 0);
  assert.equal(S.money(1.005 * 100 / 100), 1);
  assert.equal(S.formatEuro(7), '7,00 €');
});

test('addItem requires a title and does not mutate input', () => {
  const s0 = S.emptyState();
  assert.throws(() => S.addItem(s0, { title: '  ' }), /titre/);
  const s1 = S.addItem(s0, { title: 'Jean Levi’s 501', price: '15' }, d('2026-12-01'));
  assert.equal(s0.items.length, 0);
  assert.equal(s1.items[0].price, 15);
  assert.equal(s1.items[0].status, 'online');
  assert.equal(s1.items[0].relistCount, 0);
});

test('relist flag appears at 21 days and resets on relist', () => {
  let s = S.addItem(S.emptyState(), { title: 'A', price: 10 }, d('2026-11-01T10:00:00Z'));
  const id = s.items[0].id;
  assert.equal(S.needsRelist(s.items[0], d('2026-11-21T10:00:00Z')), false);
  assert.equal(S.needsRelist(s.items[0], d('2026-11-22T10:00:00Z')), true);
  s = S.relist(s, id, d('2026-11-22T10:00:00Z'), '8');
  assert.equal(s.items[0].price, 8);
  assert.equal(s.items[0].relistCount, 1);
  assert.equal(s.items[0].firstListedAt, '2026-11-01T10:00:00.000Z');
  assert.equal(S.needsRelist(s.items[0], d('2026-11-23T10:00:00Z')), false);
});

test('markSold defaults to list price, computes profit, blocks double sale', () => {
  let s = S.addItem(S.emptyState(), { title: 'A', price: 20, cost: 5 }, d('2026-12-01'));
  const id = s.items[0].id;
  s = S.markSold(s, id, { shippingCost: '2' }, d('2026-12-05'));
  assert.equal(s.items[0].salePrice, 20);
  assert.equal(S.profit(s.items[0]), 13);
  assert.throws(() => S.markSold(s, id, {}), /déjà vendu/);
  assert.throws(() => S.markSold(s, 'nope', {}), /introuvable/);
  s = S.unmarkSold(s, id);
  assert.equal(s.items[0].status, 'online');
});

test('markSold rejects zero price', () => {
  const s = S.addItem(S.emptyState(), { title: 'A', price: 0 });
  assert.throws(() => S.markSold(s, s.items[0].id, {}), /invalide/);
});

test('stats: month figures, stock value, average days to sell', () => {
  const now = d('2026-12-20T12:00:00Z');
  let s = S.emptyState();
  s = S.addItem(s, { title: 'old', price: 10 }, d('2026-11-01T12:00:00Z'));
  s = S.addItem(s, { title: 'new', price: 30 }, d('2026-12-15T12:00:00Z'));
  s = S.addItem(s, { title: 'sold', price: 25, cost: 5 }, d('2026-12-01T12:00:00Z'));
  s = S.markSold(s, s.items[0].id, { salePrice: 22 }, d('2026-12-11T12:00:00Z'));
  const st = S.stats(s, now);
  assert.equal(st.online, 2);
  assert.equal(st.toRelist, 1);
  assert.equal(st.stockValue, 40);
  assert.equal(st.soldThisMonth, 1);
  assert.equal(st.revenueThisMonth, 22);
  assert.equal(st.profitThisMonth, 17);
  assert.equal(st.avgDaysToSell, 10);
});

test('stats on empty state', () => {
  const st = S.stats(S.emptyState());
  assert.equal(st.avgDaysToSell, null);
  assert.equal(st.online, 0);
});

test('sortedItems puts relist-needed first and sold last', () => {
  const now = d('2026-12-30T12:00:00Z');
  let s = S.emptyState();
  s = S.addItem(s, { title: 'stale', price: 1 }, d('2026-11-01T12:00:00Z'));
  s = S.addItem(s, { title: 'sold', price: 1 }, d('2026-12-28T12:00:00Z'));
  s = S.markSold(s, s.items[0].id, {}, d('2026-12-29T12:00:00Z'));
  s = S.addItem(s, { title: 'fresh', price: 1 }, d('2026-12-29T12:00:00Z'));
  assert.deepEqual(S.sortedItems(s, now).map((i) => i.title), ['stale', 'fresh', 'sold']);
});

test('editItem only touches allowed fields', () => {
  let s = S.addItem(S.emptyState(), { title: 'A', price: 5 });
  s = S.editItem(s, s.items[0].id, { title: 'B', price: '7,5', status: 'sold' });
  assert.equal(s.items[0].title, 'B');
  assert.equal(s.items[0].price, 7.5);
  assert.equal(s.items[0].status, 'online');
});

test('save/load round trip, corrupt storage falls back to empty', () => {
  const st = memStorage();
  const s = S.addItem(S.emptyState(), { title: 'A', price: 5 });
  S.save(st, s);
  assert.deepEqual(S.load(st), s);
  st.setItem(S.STORAGE_KEY, '{oops');
  assert.deepEqual(S.load(st), S.emptyState());
  assert.throws(() => S.save({ setItem: () => { throw new Error('quota'); } }, s), /pleine/);
});

test('parseBackup accepts wrapped backups and rejects bad files', () => {
  const s = S.addItem(S.emptyState(), { title: 'A' });
  assert.equal(S.parseBackup(JSON.stringify({ state: s })).items.length, 1);
  assert.throws(() => S.parseBackup('nope'), /illisible/);
  assert.throws(() => S.parseBackup('{"a":1}'), /pas une sauvegarde/);
  assert.throws(() => S.parseBackup('{"items":[{"id":1}]}'), /corrompue/);
});

test('listingText joins title and description', () => {
  assert.equal(S.listingText({ title: 'T', description: 'D' }), 'T\n\nD');
});
