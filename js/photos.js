/**
 * Photo processing, fully on the phone (canvas). No upload except the small copy sent to the AI.
 *
 * processFile(): auto-levels (stretch the 0.5%..99.5% luminance range to 0..255, clamped so
 * already-good photos barely change), mild brightness lift for dark shots,
 * crop landscape shots to Vinted's 3:4 portrait, resize to 1600px max.
 *
 * Pure helpers (computeLevels, buildLut, cropBox, fitSize) are unit-tested in Node;
 * the canvas functions run only in the browser and follow the memory rule below.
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

/** Apply auto-levels to a canvas in place. */
function autoLevels(c) {
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const data = ctx.getImageData(0, 0, c.width, c.height);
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
    if (autoFix) autoLevels(c);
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
    autoLevels(c);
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
