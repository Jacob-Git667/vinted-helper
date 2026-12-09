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

/* ---------- white balance ---------- */
import { whiteBalanceGains, isNeutral, autoFixCanvas, WB } from '../js/photos.js';

/** Minimal stand-in for a canvas: RGBA pixels from a per-pixel function. */
function fakeCanvas(w, h, pixel) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const [r, g, b] = pixel(i % w, Math.floor(i / w));
    data.set([r, g, b, 255], i * 4);
  }
  const img = { data };
  return { width: w, height: h, img, getContext: () => ({ getImageData: () => img, putImageData: () => {} }) };
}
const avg = (c, pred) => {
  const d = c.img.data; let r = 0, g = 0, b = 0, n = 0;
  for (let i = 0; i < d.length; i += 4) {
    const x = (i / 4) % c.width, y = Math.floor(i / 4 / c.width);
    if (pred(x, y)) { r += d[i]; g += d[i + 1]; b += d[i + 2]; n++; }
  }
  return [r / n, g / n, b / n];
};
const spread = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b);

test('isNeutral accepts greys/off-whites, rejects saturated, dark and clipped pixels', () => {
  assert.equal(isNeutral(200, 195, 185), true);
  assert.equal(isNeutral(200, 60, 40), false);
  assert.equal(isNeutral(20, 20, 20), false);
  assert.equal(isNeutral(255, 255, 255), false);
});

test('whiteBalanceGains: yellow cast is pulled toward neutral (80% strength, clamped)', () => {
  const g = whiteBalanceGains({ r: 230 * 100, g: 210 * 100, b: 160 * 100, n: 100 }, 500, 1000);
  assert.ok(g.b > 1.1 && g.r < 1, JSON.stringify(g));
  assert.ok(g.b <= 1 + (WB.maxGain - 1) * WB.strength + 1e-9);
  const after = [230 * g.r, 210 * g.g, 160 * g.b];
  assert.ok(spread(after) < spread([230, 210, 160]) * 0.5, 'cast at least halved');
});

test('whiteBalanceGains: no change for neutral photos, tiny casts, or too-colourful photos', () => {
  assert.deepEqual(whiteBalanceGains({ r: 200, g: 200, b: 200, n: 1 }, 500, 1000), { r: 1, g: 1, b: 1 });
  assert.deepEqual(whiteBalanceGains({ r: 202, g: 200, b: 199, n: 1 }, 500, 1000), { r: 1, g: 1, b: 1 });
  assert.deepEqual(whiteBalanceGains({ r: 230, g: 210, b: 160, n: 1 }, 10, 1000), { r: 1, g: 1, b: 1 });
  assert.deepEqual(whiteBalanceGains({ r: 0, g: 0, b: 0, n: 0 }, 0, 0), { r: 1, g: 1, b: 1 });
});

test('autoFixCanvas: lamp-lit photo (yellow wall, red jumper) -> wall more neutral, jumper stays red', () => {
  // Wall everywhere except a red jumper in the middle; everything tinted yellow like a bulb.
  const inJumper = (x, y) => x >= 30 && x < 70 && y >= 30 && y < 90;
  const c = fakeCanvas(100, 120, (x, y) => (inJumper(x, y) ? [170, 50, 40] : [215, 195, 140]));
  const before = avg(c, (x, y) => !inJumper(x, y));
  const { gains } = autoFixCanvas(c);
  const wall = avg(c, (x, y) => !inJumper(x, y));
  const jumper = avg(c, inJumper);
  assert.ok(gains.b > 1 && gains.r < 1, JSON.stringify(gains));
  assert.ok(spread(wall) < spread(before) * 0.6, `wall cast ${spread(before)} -> ${spread(wall)}`);
  assert.ok(jumper[0] > jumper[1] + 60 && jumper[0] > jumper[2] + 60, 'jumper still clearly red');
});

test('autoFixCanvas: well-balanced grey photo keeps its colours', () => {
  const c = fakeCanvas(60, 80, (x) => (x < 30 ? [120, 120, 120] : [210, 210, 210]));
  const { gains } = autoFixCanvas(c);
  assert.deepEqual(gains, { r: 1, g: 1, b: 1 });
  const [r, g, b] = avg(c, () => true);
  assert.ok(Math.abs(r - g) < 1 && Math.abs(g - b) < 1);
});

test('computeLevels never crushes a light photo with no shadows (black point capped)', () => {
  const vals = [];
  for (let i = 0; i < 1000; i++) vals.push(i < 150 ? 110 : 170 + (i % 60)); // floor ~110, rest light
  const lv = computeLevels(histOf(vals));
  assert.ok(lv.lo <= 40, `lo=${lv.lo}`);
  const lut = buildLut(lv);
  assert.ok(lut[110] >= 80, `floor 110 -> ${lut[110]} (must stay a mid-tone)`);
});
