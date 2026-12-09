/**
 * Listing generation with Google Gemini (vision). Pure request/response helpers
 * plus one network call that takes an injectable fetch for tests.
 *
 * Flow: photos (base64 JPEG) -> generateContent with a strict JSON schema ->
 * parseListing() validates and normalises -> fields for the form.
 *
 * Model choice: free-tier quotas are per model and change often, so we try
 * Google's moving aliases in order and fall back on quota / not-found errors.
 */

export const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
/**
 * Order matters. Field reports from her iPhone (2026-12-09):
 * - flash-latest once gave no answer within 55 s; flash-lite answered in 1.5 s -> Lite first.
 * - Both returned 503 "high demand" at peak on the free tier -> retry with pauses (OVERLOAD_RETRY_DELAYS).
 * - gemini-2.5-flash: 404 "no longer available to new users", Google points to gemini-3.5-flash-lite.
 */
export const DEFAULT_MODELS = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];

/** Pauses before retrying the same model after a 5xx "overloaded" answer. */
export const OVERLOAD_RETRY_DELAYS = [2000, 5000];

/** Vinted's condition labels (France). */
export const CONDITIONS = [
  'Neuf avec étiquette',
  'Neuf sans étiquette',
  'Très bon état',
  'Bon état',
  'Satisfaisant',
];

export const TITLE_MAX = 60;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    title: { type: 'STRING' },
    description: { type: 'STRING' },
    brand: { type: 'STRING' },
    size: { type: 'STRING' },
    condition: { type: 'STRING', enum: CONDITIONS },
    category: { type: 'STRING' },
    color: { type: 'STRING' },
    material: { type: 'STRING' },
    keywords: { type: 'ARRAY', items: { type: 'STRING' } },
    priceQuick: { type: 'NUMBER' },
    priceMax: { type: 'NUMBER' },
    priceReason: { type: 'STRING' },
    photoTips: { type: 'STRING' },
  },
  required: ['title', 'description', 'brand', 'size', 'condition', 'category', 'keywords', 'priceQuick', 'priceMax'],
};

/** Instructions sent with the photos. Kept in French because the output is French. */
export function buildPrompt(hint = '') {
  return [
    'Tu es une vendeuse experte sur Vinted France. Analyse les photos de cet article de seconde main',
    '(lis l’étiquette si elle est visible : marque, taille, composition).',
    'Rédige une annonce qui se vend vite :',
    `- title : max ${TITLE_MAX} caractères, format « Type Marque taille couleur » (ex. « Blazer Zara noir taille M »). Pas d’emoji, pas de majuscules partout.`,
    '- description : 3 à 6 lignes courtes, ton simple et honnête. Matière, coupe, état réel (mentionne tout défaut visible), occasion de port. Termine par « Envoi rapide et soigné. Remise sur les lots. »',
    '- brand : marque exacte, ou « Sans marque » si inconnue.',
    '- size : taille lue sur l’étiquette (XS/S/M/L/XL, 36/38…, âge pour enfant). « Non visible » si illisible.',
    `- condition : une valeur parmi ${CONDITIONS.join(', ')}. Sois prudente : en cas de doute choisis l’état inférieur.`,
    '- category : catégorie Vinted (ex. « Femmes > Vêtements > Robes »).',
    '- keywords : 5 à 8 mots-clés que les acheteuses tapent dans la recherche.',
    '- priceQuick : prix en euros pour vendre en moins d’une semaine sur Vinted. priceMax : prix maximum réaliste. Base-toi sur les prix habituels de seconde main de cette marque sur Vinted, pas sur le prix neuf. Arrondis à l’euro, minimum 1.',
    '- priceReason : une phrase qui justifie le prix.',
    '- photoTips : un conseil court si les photos peuvent être améliorées, sinon vide.',
    hint ? `Informations données par la vendeuse (prioritaires) : ${hint}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Build the generateContent request body.
 * @param {{mime:string, data:string}[]} images base64 without data: prefix
 * @param {string} hint optional seller notes
 */
export function buildRequest(images, hint = '') {
  if (!images || images.length === 0) throw new Error('Ajoutez au moins une photo.');
  return {
    contents: [
      {
        role: 'user',
        parts: [
          ...images.map((img) => ({ inline_data: { mime_type: img.mime, data: img.data } })),
          { text: buildPrompt(hint) },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.4,
      responseMimeType: 'application/json',
      responseSchema: SCHEMA,
    },
  };
}

function clean(s) {
  return String(s ?? '').replace(/\s+\n/g, '\n').trim();
}

function roundPrice(n) {
  const v = Math.round(Number(n));
  return Number.isFinite(v) && v >= 1 ? v : 1;
}

/**
 * Validate and normalise a Gemini response (the full API JSON).
 * @returns {{title,description,brand,size,condition,category,keywords:string[],
 *   priceQuick:number, priceMax:number, priceReason:string, photoTips:string}}
 */
export function parseListing(apiJson) {
  const cand = apiJson && apiJson.candidates && apiJson.candidates[0];
  if (!cand) {
    const blocked = apiJson && apiJson.promptFeedback && apiJson.promptFeedback.blockReason;
    throw new Error(blocked ? 'Photo refusée par l’IA. Essayez une autre photo.' : 'Réponse vide de l’IA. Réessayez.');
  }
  const text = (cand.content && cand.content.parts || []).map((p) => p.text || '').join('');
  let raw;
  try {
    raw = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new Error('Réponse de l’IA illisible. Réessayez.');
  }
  let title = clean(raw.title).replace(/\s+/g, ' ');
  if (title.length > TITLE_MAX) title = title.slice(0, TITLE_MAX).replace(/\s+\S*$/, '');
  if (!title) throw new Error('L’IA n’a pas trouvé de titre. Réessayez avec une photo plus nette.');
  let priceQuick = roundPrice(raw.priceQuick);
  let priceMax = roundPrice(raw.priceMax);
  if (priceMax < priceQuick) [priceQuick, priceMax] = [priceMax, priceQuick];
  const keywords = Array.isArray(raw.keywords)
    ? [...new Set(raw.keywords.map((k) => clean(k).toLowerCase()).filter(Boolean))].slice(0, 8)
    : [];
  return {
    title,
    description: clean(raw.description),
    brand: clean(raw.brand) || 'Sans marque',
    size: clean(raw.size),
    condition: CONDITIONS.includes(raw.condition) ? raw.condition : 'Bon état',
    category: clean(raw.category),
    color: clean(raw.color),
    material: clean(raw.material),
    keywords,
    priceQuick,
    priceMax,
    priceReason: clean(raw.priceReason),
    photoTips: clean(raw.photoTips),
  };
}

/**
 * Turn an HTTP failure into a French message, whether another model may succeed, and a rank.
 * When every model fails, the error with the highest rank is shown: it is the one that
 * explains the failure best (a retired model's 404 must not hide a quota problem).
 */
export function explainHttpError(status, bodyText = '') {
  if (status === 400 && /API key|API_KEY/i.test(bodyText)) return { message: 'Clé IA invalide. Vérifiez-la dans Réglages.', retryOther: false, rank: 9 };
  if (status === 401 || status === 403) return { message: 'Clé IA refusée. Vérifiez-la dans Réglages.', retryOther: false, rank: 9 };
  if (status === 429) return { message: 'Quota gratuit de l’IA atteint. Réessayez dans 1 minute ; si ça persiste, demain.', retryOther: true, rank: 4 };
  if (status >= 500) return { message: 'Service IA surchargé. Réessayez dans une minute.', retryOther: true, rank: 2 };
  if (status === 404) return { message: 'Modèle IA indisponible.', retryOther: true, rank: 1 };
  if (status === 413) return { message: 'Photos trop lourdes. Mettez-en moins.', retryOther: false, rank: 9 };
  return { message: `Erreur IA (${status}).`, retryOther: false, rank: 9 };
}

/** Rank of a timeout among model failures (between quota and overload). */
const TIMEOUT_RANK = 3;

/**
 * Models this key may call for generateContent (for the self-test).
 * @returns {Promise<string[]>} short names, e.g. 'gemini-flash-lite-latest'
 */
export async function listModels(apiKey, fetchImpl = globalThis.fetch) {
  const res = await fetchImpl(API_BASE.replace(/\/$/, '') + '?pageSize=200', { headers: { 'x-goog-api-key': apiKey.trim() } });
  if (!res.ok) throw new Error(explainHttpError(res.status, await res.text().catch(() => '')).message);
  const json = await res.json();
  return (json.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => String(m.name || '').replace(/^models\//, ''))
    .filter(Boolean);
}

/**
 * Check a key without spending generation quota (lists models).
 * @returns {Promise<true>} or throws a French message
 */
export async function testKey(apiKey, fetchImpl = globalThis.fetch) {
  if (!apiKey || !apiKey.trim()) throw new Error('Collez d’abord la clé.');
  let res;
  try {
    res = await fetchImpl(API_BASE.replace(/\/$/, '') + '?pageSize=1', { headers: { 'x-goog-api-key': apiKey.trim() } });
  } catch {
    throw new Error('Pas de connexion internet.');
  }
  if (res.ok) return true;
  throw new Error(explainHttpError(res.status, await res.text().catch(() => '')).message);
}

/** Max wait for one model before giving up on it (free-tier calls with photos take 5-40 s). */
export const MODEL_TIMEOUT_MS = 25000;

/**
 * Generate a listing from photos. Tries each model until one answers.
 * Every attempt is bounded by `timeoutMs`, so the UI can never wait forever.
 * @param {{apiKey:string, images:{mime:string,data:string}[], hint?:string,
 *   models?:string[], fetchImpl?:typeof fetch, timeoutMs?:number,
 *   onAttempt?:(info:{model:string, status:number|string, ms:number, detail?:string})=>void,
 *   onModel?:(model:string)=>void}} opts
 * @returns {Promise<ReturnType<typeof parseListing> & {model:string}>}
 */
export async function generateListing({
  apiKey, images, hint = '', models = DEFAULT_MODELS, fetchImpl = globalThis.fetch,
  timeoutMs = MODEL_TIMEOUT_MS, onAttempt = () => {}, onModel = () => {},
  retryDelays = OVERLOAD_RETRY_DELAYS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
}) {
  if (!apiKey || !apiKey.trim()) throw new Error('Ajoutez votre clé IA dans Réglages.');
  const body = JSON.stringify(buildRequest(images, hint));
  let best = { rank: 0, error: new Error('Aucun modèle IA disponible.') };
  const keep = (rank, message) => { if (rank >= best.rank) best = { rank, error: new Error(message) }; };
  for (const model of models) {
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      onModel(attempt > 0 ? `${model} (nouvel essai ${attempt})` : model);
      if (attempt > 0) await sleep(retryDelays[attempt - 1]);
      const t0 = Date.now();
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => { if (ctrl) ctrl.abort(); reject(new Error('timeout')); }, timeoutMs);
      });
      let res;
      try {
        res = await Promise.race([
          fetchImpl(API_BASE + encodeURIComponent(model) + ':generateContent', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
            body,
            signal: ctrl ? ctrl.signal : undefined,
          }),
          timeout,
        ]);
        if (res.ok) {
          const json = await Promise.race([res.json(), timeout]);
          clearTimeout(timer);
          onAttempt({ model, status: res.status, ms: Date.now() - t0 });
          return { ...parseListing(json), model };
        }
      } catch (e) {
        clearTimeout(timer);
        const timedOut = (e && e.message === 'timeout') || (e && e.name === 'AbortError');
        const network = !timedOut && e instanceof TypeError;
        const kind = timedOut ? 'timeout' : network ? 'network' : 'bad answer';
        onAttempt({ model, status: kind, ms: Date.now() - t0, detail: e && e.message });
        if (network) throw new Error('Pas de connexion internet (ou réseau bloqué).');
        if (!timedOut) throw e; // unreadable answer: parseListing's French message
        keep(TIMEOUT_RANK, `L’IA ne répond pas (plus de ${Math.round(timeoutMs / 1000)} s). Réessayez.`);
        break; // a model that hangs is not retried; move to the next one
      }
      clearTimeout(timer);
      const text = await res.text().catch(() => '');
      onAttempt({ model, status: res.status, ms: Date.now() - t0, detail: text.slice(0, 300) });
      const info = explainHttpError(res.status, text);
      keep(info.rank, info.message);
      if (!info.retryOther) throw best.error; // bad key etc.: no model can succeed
      if (res.status < 500) break; // quota / retired model: try the next model now
      // 5xx overload: loop retries the same model after a pause
    }
  }
  throw best.error;
}

/** Reject with `message` if `promise` has not settled after `ms`. */
export function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
}
