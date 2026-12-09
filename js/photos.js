/**
 * Photo processing, fully on the phone (canvas). No upload except the small copy sent to the AI.
 *
 * processFile(): white balance (neutralise the colour cast of lamps/shade, measured on the
 * brightest near-neutral areas), auto-levels (stretch the 0.5%..99.5% luminance range to
 * 0..255, clamped so already-good photos barely change), mild brightness lift for dark shots,
 * crop landscape shots to Vinted's 3:4 portrait, resize to 1600px max.
 *
 * Pure helpers (whiteBalanceGains, isNeutral, computeLevels, buildLut, cropBox, fitSize) are unit-tested in Node;
 * the canvas functions run only in the browser and follow the memory rule below.
 */

export const OUTPUT_LONG_SIDE = 1600;
export const AI_LONG_SIDE = 1024;
export const THUMB_LONG_SIDE = 240;
export const PORTRAIT_RATIO = 3 / 4; // width / height
/** Highest allowed black point for auto-levels (0..255). */
export const MAX_BLACK_POINT = 40;

/* ---------- white balance ---------- */

/** Correction tuning. Conservative on purpose: a beige jumper must not turn grey. */
export const WB = {
  maxChroma: 0.35,   // (max-min)/max below this counts as "near-neutral"
  minLuma: 60,       // ignore dark pixels (noisy colour)
  maxLuma: 250,      // ignore clipped highlights (already white)
  brightShare: 0.3,  // use the brightest 30% of neutral pixels (walls, whites, labels)
  minNeutralShare: 0.04, // fewer neutral pixels than this -> too colourful to judge, skip
  strength: 0.8,     // apply 80% of the measured correction
  maxGain: 1.25,
  minGain: 0.8,
  minCast: 0.03,     // casts under 3% are left alone
};

/** Luminance 0..255 (integer weights, same as the histogram). */
export function luma(r, g, b) {
  return (r * 77 + g * 150 + b * 29) >> 8;
}

/** True if a pixel is a usable reference for white balance. */
export function isNeutral(r, g, b) {
  const max = Math.max(r, g, b);
  const y = luma(r, g, b);
  return y >= WB.minLuma && y <= WB.maxLuma && max > 0 && (max - Math.min(r, g, b)) / max < WB.maxChroma;
}

/**
 * Per-channel gains that neutralise a colour cast.
 * @param {{r:number,g:number,b:number,n:number}} ref summed RGB of the reference (bright neutral) pixels
 * @param {number} neutralCount number of near-neutral pixels found
 * @param {number} sampleCount number of pixels sampled
 * @returns {{r:number,g:number,b:number}} gains (1,1,1 = no change)
 */
export function whiteBalanceGains(ref, neutralCount, sampleCount) {
  const none = { r: 1, g: 1, b: 1 };
  if (!ref.n || !sampleCount || neutralCount / sampleCount < WB.minNeutralShare) return none;
  const r = ref.r / ref.n, g = ref.g / ref.n, b = ref.b / ref.n;
  const target = (r + g + b) / 3;
  const gain = (c) => {
    const full = Math.min(WB.maxGain, Math.max(WB.minGain, target / Math.max(1, c)));
    return 1 + (full - 1) * WB.strength;
  };
  const out = { r: gain(r), g: gain(g), b: gain(b) };
  const cast = Math.max(Math.abs(out.r - 1), Math.abs(out.g - 1), Math.abs(out.b - 1));
  return cast < WB.minCast * WB.strength ? none : out;
}

/* ---------- levels ---------- */

/**
 * Pick black and white points from a 256-bin luminance histogram.
 * Limits the stretch so a photo is never pushed to extremes (max gain 1.8).
 * @param {number[]} hist 256 counts
 * @returns {{lo:number, hi:number, gamma:number}}
 */
export function computeLevels(hist, clip = 0.005) {
  const total = hist.reduce((a, b) => a + b, 0);
  if (!total) return { lo: 0, hi: 255, gamma: 1 };
  const cut = total * clip;
  let lo = 0, hi = 255, acc = 0;
  for (let i = 0; i < 256; i++) { acc += hist[i]; if (acc > cut) { lo = i; break; } }
  acc = 0;
  for (let i = 255; i >= 0; i--) { acc += hist[i]; if (acc > cut) { hi = i; break; } }
  if (hi - lo < 255 / 1.8) {
    const mid = (hi + lo) / 2, half = 255 / 1.8 / 2;
    lo = Math.max(0, Math.round(mid - half));
    hi = Math.min(255, Math.round(mid + half));
  }
  // Never move the black point past dark grey: a light photo with no real shadows (white top
  // on a light wall) would otherwise have its darkest area (floor, hanger) crushed to black.
  lo = Math.min(lo, MAX_BLACK_POINT);
  let mean = 0;
  for (let i = 0; i < 256; i++) mean += i * hist[i];
  mean /= total;
  const norm = (mean - lo) / Math.max(1, hi - lo);
  // Dark photo (typical indoor shot) -> lift midtones a little. Never darken.
  const gamma = norm < 0.45 ? Math.max(0.75, norm / 0.45 * 0.25 + 0.75) : 1;
  return { lo, hi, gamma };
}

/** Lookup table mapping 0..255 through levels + gamma. */
export function buildLut({ lo, hi, gamma }) {
  const lut = new Uint8ClampedArray(256);
  const range = Math.max(1, hi - lo);
  for (let i = 0; i < 256; i++) {
    const x = Math.min(1, Math.max(0, (i - lo) / range));
    lut[i] = Math.round(255 * Math.pow(x, gamma));
  }
  return lut;
}

/** Source rectangle: landscape images are center-cropped to 3:4 portrait; portrait kept whole. */
export function cropBox(w, h, ratio = PORTRAIT_RATIO) {
  if (w / h <= ratio + 0.01 || w <= h) return { x: 0, y: 0, w, h };
  const cw = Math.round(h * ratio);
  return { x: Math.round((w - cw) / 2), y: 0, w: cw, h };
}

/** Scale (w,h) so the long side is at most `max`. */
export function fitSize(w, h, max) {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.round(w * s), h: Math.round(h * s) };
}

/* ---------------- browser-only below ----------------
 * Memory rule (iPhone Safari reloads the page silently when a tab uses too much memory,
 * and caps total canvas memory): never keep decoded full-resolution images or canvases.
 * Each photo is held as two small JPEG Blobs; canvases exist only while a function runs
 * and are released (width = height = 0) before it returns.
 */

/** Decode a File/Blob into an ImageBitmap or <img> (EXIF orientation applied by the browser). */
export async function decode(file) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* fall through */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/** Free a canvas's pixel memory now instead of waiting for GC (critical on iOS). */
export function release(c) {
  if (c) { c.width = 0; c.height = 0; }
}

function closeSource(src) {
  if (src && typeof src.close === 'function') src.close();
}

/**
 * White balance + auto-levels on a canvas, in place. Samples every 4th pixel for analysis.
 * @returns {{gains:{r:number,g:number,b:number}, levels:{lo:number,hi:number,gamma:number}}}
 */
export function autoFixCanvas(c) {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, c.width, c.height);
  const px = data.data;
  const STEP = 16;

  // 1) luminance histogram of near-neutral pixels -> threshold for "brightest 30%"
  const nHist = new Array(256).fill(0);
  let neutral = 0, samples = 0;
  for (let i = 0; i < px.length; i += STEP) {
    samples++;
    if (isNeutral(px[i], px[i + 1], px[i + 2])) { nHist[luma(px[i], px[i + 1], px[i + 2])]++; neutral++; }
  }
  let cutoff = 255, acc = 0;
  for (let y = 255; y >= 0; y--) { acc += nHist[y]; if (acc >= neutral * WB.brightShare) { cutoff = y; break; } }

  // 2) average colour of those bright neutral pixels -> gains
  const ref = { r: 0, g: 0, b: 0, n: 0 };
  for (let i = 0; i < px.length; i += STEP) {
    const r = px[i], g = px[i + 1], b = px[i + 2];
    if (isNeutral(r, g, b) && luma(r, g, b) >= cutoff) { ref.r += r; ref.g += g; ref.b += b; ref.n++; }
  }
  const gains = whiteBalanceGains(ref, neutral, samples);

  // 3) levels computed on the white-balanced image
  const wr = new Uint8ClampedArray(256), wg = new Uint8ClampedArray(256), wb = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) { wr[v] = v * gains.r; wg[v] = v * gains.g; wb[v] = v * gains.b; }
  const hist = new Array(256).fill(0);
  for (let i = 0; i < px.length; i += STEP) hist[luma(wr[px[i]], wg[px[i + 1]], wb[px[i + 2]])]++;
  const levels = computeLevels(hist);
  const lut = buildLut(levels);

  // 4) one combined lookup per channel, applied to every pixel
  const lr = new Uint8ClampedArray(256), lg = new Uint8ClampedArray(256), lb = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) { lr[v] = lut[wr[v]]; lg[v] = lut[wg[v]]; lb[v] = lut[wb[v]]; }
  for (let i = 0; i < px.length; i += 4) {
    px[i] = lr[px[i]]; px[i + 1] = lg[px[i + 1]]; px[i + 2] = lb[px[i + 2]];
  }
  ctx.putImageData(data, 0, 0);
  return { gains, levels };
}

/** Copy a canvas at a smaller size (caller releases the result). */
export function scaled(src, maxSide) {
  const s = fitSize(src.width, src.height, maxSide);
  const c = canvas(s.w, s.h);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, s.w, s.h);
  return c;
}

export function toBlob(c, quality = 0.88) {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Export photo impossible.'))), 'image/jpeg', quality));
}

/** Small preview as a data URL. */
function thumbOf(c, size = 300) {
  const t = scaled(c, size);
  const url = t.toDataURL('image/jpeg', 0.75);
  release(t);
  return url;
}

/** Draw a Blob/File onto a fresh canvas, cropped to portrait and capped at OUTPUT_LONG_SIDE. */
async function loadCanvas(blob, crop = true) {
  const src = await decode(blob);
  try {
    const box = crop ? cropBox(src.width, src.height) : { x: 0, y: 0, w: src.width, h: src.height };
    const size = fitSize(box.w, box.h, OUTPUT_LONG_SIDE);
    const c = canvas(size.w, size.h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, size.w, size.h);
    return c;
  } finally {
    closeSource(src);
  }
}

/**
 * Turn a camera/gallery file into a lightweight photo record.
 * @returns {Promise<{base: Blob, out: Blob, thumb: string}>} base = cropped/resized original,
 *   out = final photo (auto-fixed if asked), thumb = small preview.
 */
export async function processFile(file, autoFix = true) {
  const c = await loadCanvas(file, true);
  try {
    const base = await toBlob(c, 0.92);
    if (autoFix) autoFixCanvas(c);
    const out = autoFix ? await toBlob(c, 0.88) : base;
    return { base, out, thumb: thumbOf(c) };
  } finally {
    release(c);
  }
}

/** Re-run the final photo from its base when the auto-fix option is toggled. */
export async function reprocess(base, autoFix) {
  if (!autoFix) {
    const c = await loadCanvas(base, false);
    try { return { out: base, thumb: thumbOf(c) }; } finally { release(c); }
  }
  const c = await loadCanvas(base, false);
  try {
    autoFixCanvas(c);
    return { out: await toBlob(c, 0.88), thumb: thumbOf(c) };
  } finally {
    release(c);
  }
}

/** Base64 JPEG (no data: prefix) downscaled for the AI request. */
export async function aiImage(blob) {
  const c = await loadCanvas(blob, false);
  const s = scaled(c, AI_LONG_SIDE);
  release(c);
  try {
    return { mime: 'image/jpeg', data: s.toDataURL('image/jpeg', 0.8).split(',')[1] };
  } finally {
    release(s);
  }
}

/** Small thumbnail data URL for the stock list. */
export async function stockThumb(blob) {
  const c = await loadCanvas(blob, false);
  try {
    const t = scaled(c, THUMB_LONG_SIDE);
    const url = t.toDataURL('image/jpeg', 0.7);
    release(t);
    return url;
  } finally {
    release(c);
  }
}

/** True on iPhone/iPad, where the in-browser background-removal model is too heavy. */
export function isIOS() {
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/**
 * Replace the background with white using @imgly/background-removal (runs on the device,
 * downloads a ~40 MB model the first time, then cached by the browser). Not offered on iOS.
 * @param {Blob} blob final photo
 * @returns {Promise<Blob>}
 */
export async function whiteBackground(blob) {
  const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
  const removeBackground = mod.removeBackground || mod.default;
  const cutout = await removeBackground(blob, { output: { format: 'image/png' } });
  const img = await decode(cutout);
  const out = canvas(img.width, img.height);
  try {
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(img, 0, 0);
    return await toBlob(out, 0.9);
  } finally {
    closeSource(img);
    release(out);
  }
}

/** Wrap final photo Blobs as named JPEG Files (do this BEFORE the tap, see shareFiles). */
export function makeFiles(blobs, baseName = 'vinted') {
  return blobs.map((b, i) => new File([b], `${baseName}-${i + 1}.jpg`, { type: 'image/jpeg' }));
}

/**
 * Open the phone's share sheet ("Enregistrer N images" on iPhone).
 * MUST be called synchronously inside the tap handler, with files already built:
 * Safari refuses navigator.share() if any await happens between the tap and the call.
 * @param {File[]} files
 * @returns {Promise<{result:'shared'|'cancelled'|'failed'|'unsupported', error?:string}>}
 */
export function shareFiles(files) {
  if (!navigator.canShare || !navigator.share || !navigator.canShare({ files })) {
    return Promise.resolve({ result: 'unsupported' });
  }
  return navigator.share({ files }).then(
    () => ({ result: 'shared' }),
    (e) => (e && e.name === 'AbortError'
      ? { result: 'cancelled' }
      : { result: 'failed', error: `${e && e.name}: ${e && e.message}` }),
  );
}

/** Desktop fallback: download each file. Does nothing useful on iPhone (use long-press there). */
export function downloadFiles(files) {
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
}
