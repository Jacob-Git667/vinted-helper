/**
 * Stock and sales logic. Pure functions over a plain state object, plus a thin
 * persistence layer (localStorage in the browser, any {getItem,setItem} in tests).
 *
 * State shape:
 *   { version: 1, items: Item[] }
 * Item:
 *   { id, title, description, brand, size, condition, category, keywords: string[],
 *     price, cost, thumb, status: 'online'|'sold', listedAt, firstListedAt,
 *     relistCount, soldAt?, salePrice?, shippingCost? }
 * Dates are ISO strings. Money is in euros (number, 2 decimals max).
 */

export const STORAGE_KEY = 'vh_state_v1';
export const RELIST_AFTER_DAYS = 21;

const DAY_MS = 24 * 60 * 60 * 1000;

/** @returns {{version:number, items:Array}} an empty state */
export function emptyState() {
  return { version: 1, items: [] };
}

/** Round to cents; non-numbers become 0. */
export function money(value) {
  const n = Number(String(value ?? '').replace(',', '.'));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

/** Format euros the French way: "12,50 €". */
export function formatEuro(value) {
  return money(value).toFixed(2).replace('.', ',') + ' €';
}

function newId(now) {
  return now.getTime().toString(36) + Math.random().toString(36).slice(2, 7);
}

/**
 * Add a listed item to the state. Returns a NEW state (input is not mutated).
 * @param {object} state
 * @param {object} fields listing fields (title is required)
 * @param {Date} now
 */
export function addItem(state, fields, now = new Date()) {
  if (!fields || !String(fields.title || '').trim()) {
    throw new Error('Le titre est obligatoire.');
  }
  const iso = now.toISOString();
  const item = {
    id: newId(now),
    title: String(fields.title).trim(),
    description: String(fields.description || ''),
    brand: String(fields.brand || ''),
    size: String(fields.size || ''),
    condition: String(fields.condition || ''),
    category: String(fields.category || ''),
    keywords: Array.isArray(fields.keywords) ? fields.keywords.map(String) : [],
    price: money(fields.price),
    cost: money(fields.cost),
    thumb: String(fields.thumb || ''),
    status: 'online',
    listedAt: iso,
    firstListedAt: iso,
    relistCount: 0,
  };
  return { ...state, items: [item, ...state.items] };
}

function updateItem(state, id, patch) {
  let found = false;
  const items = state.items.map((it) => {
    if (it.id !== id) return it;
    found = true;
    return { ...it, ...patch };
  });
  if (!found) throw new Error('Article introuvable.');
  return { ...state, items };
}

/** Mark an item sold. Returns a new state. */
export function markSold(state, id, { salePrice, shippingCost = 0 } = {}, now = new Date()) {
  const item = state.items.find((it) => it.id === id);
  if (!item) throw new Error('Article introuvable.');
  if (item.status === 'sold') throw new Error('Article déjà vendu.');
  const price = salePrice === undefined || salePrice === '' ? item.price : money(salePrice);
  if (price <= 0) throw new Error('Prix de vente invalide.');
  return updateItem(state, id, {
    status: 'sold',
    soldAt: now.toISOString(),
    salePrice: price,
    shippingCost: money(shippingCost),
  });
}

/** Undo a sale (mistap). Returns a new state. */
export function unmarkSold(state, id) {
  return updateItem(state, id, {
    status: 'online',
    soldAt: undefined,
    salePrice: undefined,
    shippingCost: undefined,
  });
}

/** Record that the item was deleted and re-posted on Vinted today, optionally at a new price. */
export function relist(state, id, now = new Date(), newPrice) {
  const item = state.items.find((it) => it.id === id);
  if (!item) throw new Error('Article introuvable.');
  const patch = { listedAt: now.toISOString(), relistCount: (item.relistCount || 0) + 1 };
  if (newPrice !== undefined && newPrice !== '') patch.price = money(newPrice);
  return updateItem(state, id, patch);
}

/** Edit listing fields of an item. */
export function editItem(state, id, fields) {
  const allowed = ['title', 'description', 'brand', 'size', 'condition', 'category', 'price', 'cost'];
  const patch = {};
  for (const k of allowed) {
    if (k in fields) patch[k] = k === 'price' || k === 'cost' ? money(fields[k]) : String(fields[k]);
  }
  return updateItem(state, id, patch);
}

export function removeItem(state, id) {
  return { ...state, items: state.items.filter((it) => it.id !== id) };
}

/** Whole days since the item was last (re)listed. */
export function daysOnline(item, now = new Date()) {
  return Math.max(0, Math.floor((now - new Date(item.listedAt)) / DAY_MS));
}

/** True when an online item has sat long enough that it should be re-posted or discounted. */
export function needsRelist(item, now = new Date(), days = RELIST_AFTER_DAYS) {
  return item.status === 'online' && daysOnline(item, now) >= days;
}

/** Profit of a sold item: sale price minus what she paid minus shipping she paid. */
export function profit(item) {
  if (item.status !== 'sold') return 0;
  return money((item.salePrice || 0) - (item.cost || 0) - (item.shippingCost || 0));
}

function sameMonth(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}

/**
 * Dashboard numbers.
 * @returns {{online:number, toRelist:number, stockValue:number, soldThisMonth:number,
 *   revenueThisMonth:number, profitThisMonth:number, soldTotal:number, revenueTotal:number,
 *   avgDaysToSell:number|null}}
 */
export function stats(state, now = new Date()) {
  const online = state.items.filter((it) => it.status === 'online');
  const sold = state.items.filter((it) => it.status === 'sold');
  const soldMonth = sold.filter((it) => sameMonth(new Date(it.soldAt), now));
  const sum = (arr, f) => money(arr.reduce((s, it) => s + f(it), 0));
  const days = sold.map((it) => (new Date(it.soldAt) - new Date(it.firstListedAt || it.listedAt)) / DAY_MS);
  return {
    online: online.length,
    toRelist: online.filter((it) => needsRelist(it, now)).length,
    stockValue: sum(online, (it) => it.price),
    soldThisMonth: soldMonth.length,
    revenueThisMonth: sum(soldMonth, (it) => it.salePrice),
    profitThisMonth: sum(soldMonth, profit),
    soldTotal: sold.length,
    revenueTotal: sum(sold, (it) => it.salePrice),
    avgDaysToSell: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
  };
}


/** Sort for the stock screen: items to relist first, then online newest, then sold newest. */
export function sortedItems(state, now = new Date()) {
  const rank = (it) => (needsRelist(it, now) ? 0 : it.status === 'online' ? 1 : 2);
  const date = (it) => (it.status === 'sold' ? it.soldAt : it.listedAt);
  return [...state.items].sort((a, b) => rank(a) - rank(b) || (date(b) > date(a) ? 1 : -1));
}

/** Text to paste back into Vinted when re-posting. */
export function listingText(item) {
  return [item.title, '', item.description].join('\n').trim();
}

/** Validate an imported backup; returns a clean state or throws. */
export function parseBackup(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Fichier de sauvegarde illisible.');
  }
  const state = data && data.state ? data.state : data;
  if (!state || !Array.isArray(state.items)) throw new Error('Ce fichier n’est pas une sauvegarde Vinted Helper.');
  for (const it of state.items) {
    if (!it || typeof it.id !== 'string' || typeof it.title !== 'string' || !it.listedAt) {
      throw new Error('Sauvegarde corrompue (article invalide).');
    }
  }
  return { version: 1, items: state.items };
}

/** Load state from a Storage-like object. Corrupt data yields an empty state rather than a crash. */
export function load(storage) {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    return raw ? parseBackup(raw) : emptyState();
  } catch {
    return emptyState();
  }
}

/** Persist state. Throws a readable error when the phone's storage is full. */
export function save(storage, state) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    throw new Error('Mémoire du navigateur pleine : supprimez de vieux articles vendus ou faites une sauvegarde.');
  }
}
