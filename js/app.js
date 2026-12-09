/**
 * UI wiring for Vinted Helper. All business logic lives in store.js / ai.js /
 * photos.js / replies.js (unit-tested); this file only reads the DOM, calls them
 * and renders.
 */
import * as Store from './store.js?v=v8';
import * as AI from './ai.js?v=v8';
import * as Photos from './photos.js?v=v8';
import * as Replies from './replies.js?v=v8';
import * as Report from './report.js?v=v8';

export const APP_VERSION = 'v8';
const SETTINGS_KEY = 'vh_settings_v1';
const PHOTO_TIMEOUT_MS = 30000;
const MAX_PHOTOS = 8;
const AI_PHOTOS = 4; // photos sent to the AI (front, back, label, detail is enough)

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let state = Store.load(localStorage);
let replies = Replies.loadReplies(localStorage);
let settings = loadSettings();
/** Photos as small JPEG Blobs only (see the memory rule in photos.js).
 * @type {{base: Blob, out: Blob, thumb: string}[]} */
let photos = [];
let whiteBlob = null; // cached white-background version of photo 1
/** Final photos for the result screen, built before the save tap (Safari share rule). */
let resultFiles = [];
let resultUrls = [];
const BUSY_KEY = 'vh_busy'; // set during heavy work; if still set at boot, the phone killed the page
let stockFilter = 'online';

/* ---------------- helpers ---------------- */

function loadSettings() {
  const defaults = { apiKey: '', reports: true };
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; } catch { return defaults; }
}

/** One-line device summary for reports. */
function deviceLine() {
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  return `${APP_VERSION} · ${standalone ? 'écran d’accueil' : 'navigateur'} · ${navigator.onLine ? 'en ligne' : 'HORS LIGNE'} · ${navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 120)}`;
}

/** Fire-and-forget remote report (see report.js). */
function report(kind, lines) {
  Report.sendReport(kind, [deviceLine(), ...lines], { enabled: settings.reports !== false });
}
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }

function persist() {
  try {
    Store.save(localStorage, state);
  } catch (e) {
    toast(e.message, true);
  }
  renderBadge();
}

let toastTimer;
function toast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, isError ? 4000 : 2000);
}

async function copy(text, label = 'Copié') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast(label + ' ✓');
}

/**
 * Small modal. Returns the form values as an object, or null if cancelled.
 * @param {string} title
 * @param {string} bodyHtml trusted markup (values must be escaped by caller)
 */
let pendingAsk = null; // resolver of the dialog currently shown; only one dialog at a time

function finishAsk(result) {
  const resolve = pendingAsk;
  pendingAsk = null;
  if ($('dlg').open) $('dlg').close();
  if (resolve) resolve(result);
}

$('dlg-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const ok = e.submitter && e.submitter.value === 'ok';
  finishAsk(ok ? Object.fromEntries(new FormData($('dlg-form'))) : null);
});
$('dlg').addEventListener('cancel', (e) => { e.preventDefault(); finishAsk(null); }); // Esc / back gesture

function ask(title, bodyHtml, okLabel = 'OK', danger = false) {
  finishAsk(null); // never stack dialogs: a still-open one counts as cancelled
  const dlg = $('dlg');
  $('dlg-title').textContent = title;
  $('dlg-body').innerHTML = bodyHtml;
  const ok = $('dlg-ok');
  ok.textContent = okLabel;
  ok.className = 'btn ' + (danger ? 'danger' : 'primary');
  return new Promise((resolve) => {
    pendingAsk = resolve;
    dlg.showModal();
    const first = dlg.querySelector('#dlg-body input, #dlg-body textarea');
    if (first) setTimeout(() => first.focus(), 50);
  });
}

/* ---------------- tabs ---------------- */

const TITLES = { new: 'Nouvelle annonce', stock: 'Mon stock', replies: 'Réponses rapides', settings: 'Réglages' };
function showTab(name) {
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + name));
  document.querySelectorAll('.tabbtn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $('screen-title').textContent = TITLES[name];
  if (name === 'stock') renderStock();
  if (name === 'replies') renderReplies();
  if (name === 'settings') $('set-key').value = settings.apiKey;
  window.scrollTo(0, 0);
}
document.querySelectorAll('.tabbtn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

/* ---------------- new listing: photos ---------------- */

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => !f.type || f.type.startsWith('image/'));
  if (!files.length) return;
  const room = MAX_PHOTOS - photos.length;
  if (room <= 0) return toast(`Maximum ${MAX_PHOTOS} photos.`, true);
  if (files.length > room) toast(`Seules ${room} photo(s) ajoutée(s) (max ${MAX_PHOTOS}).`);
  showError('');
  setProgress('Lecture des photos…');
  markBusy('lecture des photos');
  try {
    for (const f of files.slice(0, room)) {
      try {
        photos.push(await AI.withTimeout(Photos.processFile(f, $('opt-autofix').checked), PHOTO_TIMEOUT_MS, 'lecture trop longue'));
        renderStrip();
      } catch (e) {
        showError('Une photo n’a pas pu être lue (' + (e && e.message ? e.message : 'format inconnu') + ').');
        report('PHOTO-ÉCHEC', [`fichier ${f.type || '?'} ${Math.round(f.size / 1024)} Ko : ${e && e.message}`]);
      }
    }
  } finally {
    clearBusy();
    setProgress('');
  }
  whiteBlob = null;
  renderStrip();
}

function renderStrip() {
  $('photo-strip').innerHTML = photos.map((p, i) => `
    <div class="thumb"><img src="${p.thumb}" alt="Photo ${i + 1}">
      ${i === 0 ? '<span class="main">Principale</span>' : ''}
      <button class="del" data-del="${i}" aria-label="Retirer la photo">✕</button></div>`).join('');
  $('btn-generate').disabled = photos.length === 0 || !$('progress').hidden;
}

$('photo-strip').addEventListener('click', (e) => {
  const b = e.target.closest('[data-del]');
  if (!b) return;
  const i = Number(b.dataset.del);
  photos.splice(i, 1);
  if (i === 0) whiteBlob = null;
  renderStrip();
});
for (const id of ['in-camera', 'in-gallery']) {
  $(id).addEventListener('change', async (e) => { const files = [...e.target.files]; e.target.value = ''; await addFiles(files); });
}
$('opt-autofix').addEventListener('change', async () => {
  const autoFix = $('opt-autofix').checked;
  setProgress('Mise à jour des photos…');
  try {
    for (let i = 0; i < photos.length; i++) photos[i] = { ...photos[i], ...(await Photos.reprocess(photos[i].base, autoFix)) };
  } catch (e) {
    showError(e.message);
  } finally {
    setProgress('');
  }
  whiteBlob = null;
  renderStrip();
});

if (Photos.isIOS()) {
  // The background-removal model needs more memory than iPhone Safari allows a page.
  $('opt-whitebg').checked = false;
  $('opt-whitebg').closest('label').hidden = true;
}

/** Final photo Blobs in order, with the white-background version of photo 1 if requested. */
async function finalPhotos(onStatus) {
  const list = photos.map((p) => p.out);
  if ($('opt-whitebg').checked && list.length) {
    if (!whiteBlob) {
      onStatus('Fond blanc… (1re fois : téléchargement ~40 Mo)');
      try {
        whiteBlob = await Photos.whiteBackground(list[0]);
      } catch {
        toast('Fond blanc impossible, photo d’origine gardée.', true);
        return list;
      }
    }
    list[0] = whiteBlob;
  }
  return list;
}

let progressTimer = null;
let progressStart = 0;
let progressBase = '';
/** Spinner with the current step and a live seconds counter, so a stuck step is visible. */
function setProgress(text) {
  progressBase = text || '';
  $('progress').hidden = !text;
  $('btn-generate').disabled = !!text || photos.length === 0;
  if (!text) {
    clearInterval(progressTimer);
    progressTimer = null;
    $('progress-text').textContent = '';
    return;
  }
  if (!progressTimer) {
    progressStart = Date.now();
    progressTimer = setInterval(renderProgress, 1000);
  }
  renderProgress();
}
function renderProgress() {
  const sec = Math.round((Date.now() - progressStart) / 1000);
  $('progress-text').textContent = `${progressBase} ${sec} s`;
}

/** Error that stays visible until the next action (a toast is too easy to miss). */
function showError(msg) {
  const box = $('gen-error');
  box.hidden = !msg;
  box.textContent = msg ? '⚠️ ' + msg : '';
  if (msg) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/** Format one model attempt for logs. */
function attemptLine(a) {
  return `${a.model} : ${a.status} en ${(a.ms / 1000).toFixed(1)} s${a.detail ? ' · ' + a.detail.replace(/\s+/g, ' ').slice(0, 200) : ''}`;
}

function markBusy(what) {
  try { localStorage.setItem(BUSY_KEY, JSON.stringify({ what, at: Date.now() })); } catch { /* ignore */ }
}
function clearBusy() {
  try { localStorage.removeItem(BUSY_KEY); } catch { /* ignore */ }
}

/* ---------------- new listing: AI + form ---------------- */

const conditionSelect = $('f-condition');
conditionSelect.innerHTML = AI.CONDITIONS.map((c) => `<option>${esc(c)}</option>`).join('');

let lastListing = null;

function fillForm(l) {
  $('f-title').value = l.title || '';
  $('f-description').value = l.description || '';
  $('f-brand').value = l.brand || '';
  $('f-size').value = l.size || '';
  conditionSelect.value = AI.CONDITIONS.includes(l.condition) ? l.condition : 'Très bon état';
  $('f-category').value = l.category || '';
  $('f-keywords').value = (l.keywords || []).join(', ');
  $('f-price').value = l.priceQuick ? String(l.priceQuick) : '';
  $('price-range').innerHTML = l.priceQuick
    ? `<button class="btn small" data-price="${l.priceQuick}">Vente rapide ${l.priceQuick} €</button>
       <button class="btn small" data-price="${l.priceMax}">Max ${l.priceMax} €</button>`
    : '';
  $('price-reason').textContent = l.priceReason ? l.priceReason + ' Vérifiez 2-3 annonces similaires sur Vinted.' : '';
  $('tips').hidden = !l.photoTips;
  $('tips').textContent = l.photoTips ? '💡 ' + l.photoTips : '';
  updateTitleCount();
  $('step-photos').hidden = true;
  $('step-result').hidden = false;
  window.scrollTo(0, 0);
}

function updateTitleCount() {
  const n = $('f-title').value.length;
  $('title-count').textContent = `${n}/${AI.TITLE_MAX}`;
}
$('f-title').addEventListener('input', updateTitleCount);
$('price-range').addEventListener('click', (e) => {
  const b = e.target.closest('[data-price]');
  if (b) $('f-price').value = b.dataset.price;
});

$('btn-generate').addEventListener('click', async () => {
  if (!settings.apiKey) {
    toast('Ajoutez d’abord la clé IA dans Réglages.', true);
    return showTab('settings');
  }
  showError('');
  markBusy('création de l’annonce');
  const attempts = [];
  try {
    const finals = await finalPhotos(setProgress);
    setProgress('Préparation des photos…');
    const images = [];
    for (const b of finals.slice(0, AI_PHOTOS)) images.push(await AI.withTimeout(Photos.aiImage(b), PHOTO_TIMEOUT_MS, 'Préparation des photos trop longue. Réessayez avec moins de photos.'));
    lastListing = await AI.generateListing({
      apiKey: settings.apiKey, images, hint: $('in-hint').value.trim(),
      onModel: (m) => setProgress(`L’IA rédige l’annonce (${m.replace('gemini-', '')})…`),
      onAttempt: (a) => attempts.push(attemptLine(a)),
    });
    fillForm(lastListing);
    try { await prepareResultPhotos(); } catch (pe) { toast('Photos : ' + pe.message, true); }
    report('ANNONCE-OK', [`${images.length} photo(s) · « ${lastListing.title} » · ${lastListing.priceQuick}-${lastListing.priceMax} €`, ...attempts]);
  } catch (e) {
    const msg = e && e.message ? e.message : 'Erreur inattendue : ' + String(e);
    showError(msg);
    report('ANNONCE-ÉCHEC', [`${photos.length} photo(s) · erreur affichée : ${msg}`, ...attempts]);
  } finally {
    clearBusy();
    setProgress('');
  }
});

$('btn-manual').addEventListener('click', async () => {
  lastListing = null;
  fillForm({ condition: 'Très bon état' });
  try { await prepareResultPhotos(); } catch (e) { toast(e.message, true); }
});

document.querySelectorAll('[data-copy]').forEach((b) =>
  b.addEventListener('click', () => copy($(b.dataset.copy).value)));

$('btn-copy-all').addEventListener('click', () =>
  copy(Store.listingText({ title: $('f-title').value, description: $('f-description').value }), 'Titre + description copiés'));

/** Build the final photo files and show them full-size on the result screen. */
async function prepareResultPhotos() {
  resultUrls.forEach((u) => URL.revokeObjectURL(u));
  resultFiles = [];
  resultUrls = [];
  $('save-hint').hidden = true;
  if (photos.length) {
    const blobs = await finalPhotos(() => {});
    resultFiles = Photos.makeFiles(blobs, 'vinted-' + new Date().toISOString().slice(0, 10));
    resultUrls = resultFiles.map((f) => URL.createObjectURL(f));
  }
  $('result-photos').innerHTML = resultUrls.map((u, i) => `<img src="${u}" alt="Photo ${i + 1}">`).join('');
  $('result-photos-block').hidden = resultUrls.length === 0;
  $('btn-save-photos').hidden = resultUrls.length === 0;
}

function showSaveHint(msg) {
  const h = $('save-hint');
  h.hidden = !msg;
  h.textContent = msg || '';
}

// No await before shareFiles(): Safari only opens the share sheet straight from the tap.
$('btn-save-photos').addEventListener('click', () => {
  if (!resultFiles.length) return toast('Aucune photo.', true);
  const n = resultFiles.length;
  Photos.shareFiles(resultFiles).then((r) => {
    report('PHOTOS', [`${n} photo(s) · ${r.result}${r.error ? ' · ' + r.error : ''}`]);
    if (r.result === 'shared') showSaveHint('');
    else if (r.result === 'cancelled') showSaveHint('Partage annulé. Dans le menu, choisissez « Enregistrer les images ».');
    else if (r.result === 'unsupported' && !Photos.isIOS()) { Photos.downloadFiles(resultFiles); toast('Photos téléchargées ✓'); }
    else showSaveHint('Le partage n’a pas marché sur ce téléphone. Appuyez longuement sur chaque photo ci-dessus, puis « Enregistrer dans Photos ».');
  });
});

$('btn-add-stock').addEventListener('click', async () => {
  let thumb = '';
  if (photos.length) {
    const first = $('opt-whitebg').checked && whiteBlob ? whiteBlob : photos[0].out;
    try { thumb = await Photos.stockThumb(first); } catch { thumb = ''; }
  }
  try {
    state = Store.addItem(state, {
      title: $('f-title').value,
      description: $('f-description').value,
      brand: $('f-brand').value,
      size: $('f-size').value,
      condition: conditionSelect.value,
      category: $('f-category').value,
      keywords: $('f-keywords').value.split(',').map((s) => s.trim()).filter(Boolean),
      price: $('f-price').value,
      cost: $('in-cost').value,
      thumb,
    });
  } catch (e) {
    return toast(e.message, true);
  }
  persist();
  toast('Ajouté au stock ✓');
  resetNew();
});

function resetNew() {
  resultUrls.forEach((u) => URL.revokeObjectURL(u));
  resultUrls = [];
  resultFiles = [];
  $('result-photos').innerHTML = '';
  photos = [];
  whiteBlob = null;
  showError('');
  lastListing = null;
  $('in-hint').value = '';
  $('in-cost').value = '';
  renderStrip();
  $('step-result').hidden = true;
  $('step-photos').hidden = false;
  window.scrollTo(0, 0);
}
$('btn-restart').addEventListener('click', async () => {
  if (await ask('Recommencer ?', '<p class="hint">L’annonce en cours sera effacée.</p>', 'Recommencer', true)) resetNew();
});

/* ---------------- stock ---------------- */

function renderBadge() {
  const n = Store.stats(state).toRelist;
  const b = $('badge-relist');
  b.hidden = n === 0;
  b.textContent = n;
}

function renderStock() {
  const now = new Date();
  const st = Store.stats(state, now);
  $('stats').innerHTML = `
    <div class="stat"><b>${st.online}</b><span>en ligne · ${Store.formatEuro(st.stockValue)}</span></div>
    <div class="stat"><b>${st.soldThisMonth}</b><span>vendus ce mois</span></div>
    <div class="stat"><b>${Store.formatEuro(st.revenueThisMonth)}</b><span>encaissé ce mois · bénéfice ${Store.formatEuro(st.profitThisMonth)}</span></div>
    <div class="stat"><b>${st.avgDaysToSell === null ? '–' : st.avgDaysToSell + ' j'}</b><span>délai moyen de vente</span></div>`;


  document.querySelectorAll('#stock-filter .chip').forEach((c) => c.classList.toggle('active', c.dataset.filter === stockFilter));
  const items = Store.sortedItems(state, now).filter((it) =>
    stockFilter === 'all' ? true
    : stockFilter === 'relist' ? Store.needsRelist(it, now)
    : it.status === stockFilter);

  $('stock-list').innerHTML = items.length ? items.map((it) => {
    const stale = Store.needsRelist(it, now);
    const days = Store.daysOnline(it, now);
    const meta = it.status === 'sold'
      ? `<span class="soldtag">Vendu ${Store.formatEuro(it.salePrice)}</span> · bénéfice ${Store.formatEuro(Store.profit(it))}`
      : `${Store.formatEuro(it.price)} · ${days} j en ligne${stale ? ' · <span class="flag">à reposter ou baisser</span>' : ''}`;
    const acts = it.status === 'sold'
      ? `<button class="btn small" data-act="unsold" data-id="${it.id}">Annuler la vente</button>
         <button class="btn small danger" data-act="delete" data-id="${it.id}">Supprimer</button>`
      : `<button class="btn small primary" data-act="sold" data-id="${it.id}">Vendu</button>
         <button class="btn small" data-act="relist" data-id="${it.id}">Reposté</button>
         <button class="btn small" data-act="copy" data-id="${it.id}">⧉ Texte</button>
         <button class="btn small danger" data-act="delete" data-id="${it.id}" aria-label="Supprimer">🗑</button>`;
    return `<div class="item${stale ? ' stale' : ''}">
      ${it.thumb ? `<img src="${it.thumb}" alt="">` : '<div class="noimg"></div>'}
      <div><div class="t">${esc(it.title)}</div>
        <div class="meta">${esc([it.brand, it.size].filter(Boolean).join(' · '))}<br>${meta}</div>
        <div class="acts">${acts}</div></div></div>`;
  }).join('') : `<div class="empty">${stockFilter === 'relist' ? 'Rien à reposter 👍' : 'Aucun article ici.'}</div>`;
}

$('stock-filter').addEventListener('click', (e) => {
  const c = e.target.closest('[data-filter]');
  if (!c) return;
  stockFilter = c.dataset.filter;
  renderStock();
});

$('stock-list').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const it = state.items.find((x) => x.id === b.dataset.id);
  if (!it) return;
  try {
    if (b.dataset.act === 'copy') {
      return copy(Store.listingText(it), 'Texte de l’annonce copié');
    }
    if (b.dataset.act === 'sold') {
      const v = await ask('Article vendu', `
        <p class="hint">${esc(it.title)}</p>
        <label class="field">Prix de vente (€)<input name="salePrice" type="text" inputmode="decimal" value="${esc(String(it.price).replace('.', ','))}"></label>
        <label class="field">Frais d’envoi payés par vous (€)<input name="shippingCost" type="text" inputmode="decimal" value="0"></label>`, 'Valider');
      if (!v) return;
      state = Store.markSold(state, it.id, v);
      toast('Bravo, vente enregistrée ✓');
    } else if (b.dataset.act === 'relist') {
      const v = await ask('Annonce reposée', `
        <p class="hint">Supprimez l’ancienne annonce sur Vinted et republiez-la (le texte est copié). Les nouvelles annonces sont mieux mises en avant.</p>
        <label class="field">Nouveau prix (€)<input name="price" type="text" inputmode="decimal" value="${esc(String(it.price).replace('.', ','))}"></label>`, 'C’est fait');
      if (!v) return;
      state = Store.relist(state, it.id, new Date(), v.price);
      await copy(Store.listingText(it), 'Texte copié');
    } else if (b.dataset.act === 'unsold') {
      state = Store.unmarkSold(state, it.id);
    } else if (b.dataset.act === 'delete') {
      if (!(await ask('Supprimer ?', `<p class="hint">« ${esc(it.title)} » sera retiré de votre stock (pas de Vinted).</p>`, 'Supprimer', true))) return;
      state = Store.removeItem(state, it.id);
    }
    persist();
    renderStock();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ---------------- replies ---------------- */

function renderReplies() {
  $('reply-list').innerHTML = replies.map((r) => `
    <div class="reply">
      <div class="rl"><span class="copy-area" data-copy-reply="${esc(r.id)}">${esc(r.label)}</span>
        <button class="btn small" data-edit-reply="${esc(r.id)}">Modifier</button></div>
      <div class="rt copy-area" data-copy-reply="${esc(r.id)}">${esc(r.text)}</div>
    </div>`).join('') || '<div class="empty">Aucune réponse.</div>';
}

async function editReply(r) {
  const v = await ask(r ? 'Modifier la réponse' : 'Nouvelle réponse', `
    <label class="field">Nom<input name="label" type="text" value="${esc(r ? r.label : '')}" required></label>
    <label class="field">Texte<textarea name="text" rows="5" required>${esc(r ? r.text : '')}</textarea></label>
    ${r ? '<label class="switch"><input type="checkbox" name="delete"> <span>Supprimer cette réponse</span></label>' : ''}`, 'Enregistrer');
  if (!v) return;
  try {
    replies = v.delete ? Replies.deleteReply(replies, r.id) : Replies.upsertReply(replies, { id: r && r.id, label: v.label, text: v.text });
    Replies.saveReplies(localStorage, replies);
    renderReplies();
  } catch (e) {
    toast(e.message, true);
  }
}

$('reply-list').addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy-reply]');
  if (c) {
    const r = replies.find((x) => x.id === c.dataset.copyReply);
    return r && copy(r.text, 'Réponse copiée');
  }
  const ed = e.target.closest('[data-edit-reply]');
  if (ed) editReply(replies.find((x) => x.id === ed.dataset.editReply));
});
$('btn-add-reply').addEventListener('click', () => editReply(null));

/* ---------------- settings ---------------- */

$('btn-show-key').addEventListener('click', () => {
  const i = $('set-key');
  i.type = i.type === 'password' ? 'text' : 'password';
});
$('btn-test-key').addEventListener('click', async () => {
  settings.apiKey = $('set-key').value.trim();
  saveSettings();
  const b = $('btn-test-key');
  b.disabled = true;
  b.textContent = 'Test…';
  try {
    await AI.testKey(settings.apiKey);
    toast('Clé valide ✓ Vous pouvez créer des annonces.');
  } catch (e) {
    toast(e.message, true);
  } finally {
    b.disabled = false;
    b.textContent = 'Enregistrer et tester';
  }
});

$('btn-export').addEventListener('click', () => {
  const data = { app: 'vinted-helper', exportedAt: new Date().toISOString(), state, replies };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = `vinted-helper-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  toast('Sauvegarde téléchargée ✓');
});

$('in-import').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const text = await f.text();
    const restored = Store.parseBackup(text);
    if (!(await ask('Restaurer ?', `<p class="hint">${restored.items.length} article(s). Votre stock actuel sera remplacé.</p>`, 'Restaurer', true))) return;
    state = restored;
    const data = JSON.parse(text);
    if (Array.isArray(data.replies)) {
      replies = data.replies;
      Replies.saveReplies(localStorage, replies);
    }
    persist();
    toast('Sauvegarde restaurée ✓');
  } catch (err) {
    toast(err.message, true);
  }
});

/* ---------------- diagnostic ---------------- */

/** Self-test that pinpoints which step fails on her phone; output is meant to be screenshotted. */
$('btn-diag').addEventListener('click', async () => {
  const out = $('diag-out');
  const btn = $('btn-diag');
  const lines = [];
  const log = (l) => { lines.push(l); out.textContent = lines.join('\n'); };
  const step = async (label, fn) => {
    const t0 = Date.now();
    const idx = lines.length;
    log(`… ${label}`);
    const secs = () => ((Date.now() - t0) / 1000).toFixed(1);
    try {
      const r = await fn();
      lines[idx] = `OK ${label} (${secs()} s)${r ? ' : ' + r : ''}`;
      return true;
    } catch (e) {
      lines[idx] = `ÉCHEC ${label} (${secs()} s) : ${e && e.message ? e.message : e}`;
      return false;
    } finally {
      out.textContent = lines.join('\n');
    }
  };
  btn.disabled = true;
  out.hidden = false;
  $('btn-diag-copy').hidden = true;
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  log(`Version ${APP_VERSION} · ${standalone ? 'app écran d’accueil' : 'navigateur'} · ${navigator.onLine ? 'en ligne' : 'HORS LIGNE'}`);
  log(navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 140));
  log(`Clé : ${settings.apiKey ? 'présente (' + settings.apiKey.length + ' car.)' : 'AUCUNE'}`);

  let sample = photos.length ? photos[0].out : null;
  await step(sample ? 'Photo 1 (la vôtre)' : 'Photo test', async () => {
    if (!sample) {
      const c = document.createElement('canvas');
      c.width = 3000; c.height = 4000;
      const x = c.getContext('2d');
      x.fillStyle = '#d8d2c8'; x.fillRect(0, 0, 3000, 4000);
      x.fillStyle = '#1f3a6b'; x.fillRect(800, 900, 1400, 2000); x.fillRect(400, 900, 400, 900); x.fillRect(2200, 900, 400, 900);
      const blob = await Photos.toBlob(c, 0.9);
      Photos.release(c);
      sample = (await AI.withTimeout(Photos.processFile(blob, true), PHOTO_TIMEOUT_MS, 'lecture trop longue')).out;
    }
    const img = await AI.withTimeout(Photos.aiImage(sample), PHOTO_TIMEOUT_MS, 'préparation trop longue');
    return `${Math.round(img.data.length * 0.75 / 1024)} Ko envoyés`;
  });
  const keyOk = await step('Clé Gemini', () => AI.withTimeout(AI.testKey(settings.apiKey), 20000, 'pas de réponse en 20 s').then(() => 'valide'));
  if (keyOk) {
    await step('Modèles disponibles', async () => {
      const names = await AI.withTimeout(AI.listModels(settings.apiKey), 20000, 'pas de réponse en 20 s');
      const used = AI.DEFAULT_MODELS.map((m) => `${names.includes(m) ? '✓' : '✗'} ${m}`).join(', ');
      const flash = names.filter((n) => /flash/.test(n) && !/tts|image|live|audio/.test(n));
      return `${used}
  Flash dispo : ${flash.join(', ') || 'aucun'}`;
    });
  }
  if (keyOk && sample) {
    await step('Annonce IA', async () => {
      const img = await Photos.aiImage(sample);
      const r = await AI.generateListing({
        apiKey: settings.apiKey, images: [img],
        onModel: (m) => log(`  → essai ${m}`),
        onAttempt: (a) => log(`  ← ${attemptLine(a)}`),
      });
      return `« ${r.title} » via ${r.model}`;
    });
  }
  const sent = await Report.sendReport('DIAG', lines, { enabled: settings.reports !== false });
  log(sent ? 'Fin. Rapport envoyé automatiquement ✓' : 'Fin. Rapport non envoyé : faites une capture d’écran de ce cadre.');
  btn.disabled = false;
  $('btn-diag-copy').hidden = false;
});
$('btn-diag-copy').addEventListener('click', () => copy($('diag-out').textContent, 'Diagnostic copié'));
$('set-reports').checked = settings.reports !== false;
$('set-reports').addEventListener('change', () => { settings.reports = $('set-reports').checked; saveSettings(); });

/* ---------------- boot ---------------- */

renderStrip();
renderBadge();
$('app-version').textContent = APP_VERSION;
(() => {
  // If the phone killed the page during heavy work, say so instead of failing silently.
  let busy = null;
  try { busy = JSON.parse(localStorage.getItem(BUSY_KEY) || 'null'); } catch { /* ignore */ }
  clearBusy();
  if (busy && Date.now() - busy.at < 10 * 60 * 1000) {
    showError(`L’app a redémarré pendant « ${busy.what} » : le téléphone a manqué de mémoire. Fermez les autres onglets/apps et réessayez avec 2 à 4 photos.`);
    report('CRASH', [`redémarrage pendant « ${busy.what} », ${Math.round((Date.now() - busy.at) / 1000)} s avant`]);
  }
})();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
