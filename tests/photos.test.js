import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLevels, buildLut, cropBox, fitSize } from '../js/photos.js';

const histOf = (values) => {
  const h = new Array(256).fill(0);
  for (const v of values) h[v]++;
  return h;
};

test('computeLevels stretches a dull, low-contrast photo', () => {
  const vals = [];
  for (let i = 0; i < 1600; i++) vals.push(40 + (i % 160)); // 40..199, wider than the gain cap
  const lv = computeLevels(histOf(vals));
  assert.ok(lv.lo >= 40 && lv.lo <= 42, `lo=${lv.lo}`);
  assert.ok(lv.hi >= 197 && lv.hi <= 199, `hi=${lv.hi}`);
});

test('computeLevels leaves a full-range photo almost untouched', () => {
  const vals = [];
  for (let i = 0; i < 2560; i++) vals.push(i % 256);
  const lv = computeLevels(histOf(vals));
  assert.ok(lv.lo <= 2 && lv.hi >= 253);
  assert.equal(lv.gamma, 1);
});

test('computeLevels caps gain on near-flat images and handles empty', () => {
  const lv = computeLevels(histOf(new Array(500).fill(128)));
  assert.ok(lv.hi - lv.lo >= Math.floor(255 / 1.8) - 1);
  assert.deepEqual(computeLevels(new Array(256).fill(0)), { lo: 0, hi: 255, gamma: 1 });
});

test('dark photos get midtone lift, never darkened', () => {
  const vals = [];
  for (let i = 0; i < 1000; i++) vals.push(i < 900 ? 30 + (i % 40) : 250);
  const lv = computeLevels(histOf(vals));
  assert.ok(lv.gamma < 1 && lv.gamma >= 0.75);
  const lut = buildLut(lv);
  assert.ok(lut[50] >= Math.round(255 * (50 - lv.lo) / (lv.hi - lv.lo)));
});

test('buildLut is monotonic and clamps', () => {
  const lut = buildLut({ lo: 20, hi: 200, gamma: 0.8 });
  assert.equal(lut[0], 0);
  assert.equal(lut[255], 255);
  for (let i = 1; i < 256; i++) assert.ok(lut[i] >= lut[i - 1]);
});

test('cropBox center-crops landscape to 3:4 and keeps portrait', () => {
  assert.deepEqual(cropBox(4000, 3000), { x: 875, y: 0, w: 2250, h: 3000 });
  assert.deepEqual(cropBox(3000, 4000), { x: 0, y: 0, w: 3000, h: 4000 });
  assert.deepEqual(cropBox(1000, 1000), { x: 0, y: 0, w: 1000, h: 1000 });
});

test('fitSize never upscales', () => {
  assert.deepEqual(fitSize(3000, 4000, 1600), { w: 1200, h: 1600 });
  assert.deepEqual(fitSize(800, 600, 1600), { w: 800, h: 600 });
});
