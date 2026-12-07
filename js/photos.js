/**
 * Photo processing, fully on the phone (canvas). No upload except the small copy sent to the AI.
 *
 * enhance(): auto-levels (stretch the 0.5%..99.5% luminance range to 0..255, clamped so
 * already-good photos barely change), mild brightness lift for dark shots,
 * crop landscape shots to Vinted's 3:4 portrait, resize to 1600px max.
 *
 * Pure helpers (computeLevels, buildLut, cropBox, fitSize) are unit-tested in Node;
 * the canvas functions run only in the browser.
 */

export const OUTPUT_LONG_SIDE = 1600;
export const AI_LONG_SIDE = 1024;
export const THUMB_LONG_SIDE = 240;
export const PORTRAIT_RATIO = 3 / 4; // width / height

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

/* ---------------- browser-only below ---------------- */

/** Decode a File/Blob into an ImageBitmap (EXIF orientation applied). */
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

/**
 * Enhance one photo. Returns a canvas at output size.
 * @param {ImageBitmap|HTMLImageElement} src
 * @param {{autoFix?:boolean}} opts
 */
export function enhance(src, { autoFix = true } = {}) {
  const sw = src.width, sh = src.height;
  const box = cropBox(sw, sh);
  const size = fitSize(box.w, box.h, OUTPUT_LONG_SIDE);
  const c = canvas(size.w, size.h);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, box.x, box.y, box.w, box.h, 0, 0, size.w, size.h);
  if (!autoFix) return c;
  const data = ctx.getImageData(0, 0, size.w, size.h);
  const px = data.data;
  const hist = new Array(256).fill(0);
  for (let i = 0; i < px.length; i += 16) { // sample every 4th pixel
    hist[(px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29) >> 8]++;
  }
  const lut = buildLut(computeLevels(hist));
  for (let i = 0; i < px.length; i += 4) {
    px[i] = lut[px[i]]; px[i + 1] = lut[px[i + 1]]; px[i + 2] = lut[px[i + 2]];
  }
  ctx.putImageData(data, 0, 0);
  return c;
}

/** Copy a canvas at a smaller size. */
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

/** Base64 JPEG (no data: prefix) for the AI request. */
export function toBase64(c, quality = 0.8) {
  return c.toDataURL('image/jpeg', quality).split(',')[1];
}

/**
 * Replace the background with white using @imgly/background-removal (runs on the phone,
 * downloads a ~40 MB model the first time, then cached by the browser).
 * @param {HTMLCanvasElement} c
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function whiteBackground(c, onProgress) {
  const mod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
  const removeBackground = mod.removeBackground || mod.default;
  const cutout = await removeBackground(await toBlob(c, 0.92), {
    output: { format: 'image/png' },
    progress: onProgress ? (key, cur, total) => onProgress(key, cur, total) : undefined,
  });
  const img = await decode(cutout);
  const out = canvas(c.width, c.height);
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(img, 0, 0, out.width, out.height);
  return out;
}

/**
 * Hand photos to the phone: native share sheet (save to gallery / open Vinted) when
 * available, otherwise download each file.
 * @param {Blob[]} blobs
 */
export async function savePhotos(blobs, baseName = 'vinted') {
  const files = blobs.map((b, i) => new File([b], `${baseName}-${i + 1}.jpg`, { type: 'image/jpeg' }));
  if (navigator.canShare && navigator.canShare({ files })) {
    try {
      await navigator.share({ files });
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
  }
  for (const f of files) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  return 'downloaded';
}
