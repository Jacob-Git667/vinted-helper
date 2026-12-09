import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as AI from '../js/ai.js';

const img = [{ mime: 'image/jpeg', data: 'AAAA' }];
const apiReply = (obj) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });
const good = {
  title: 'Blazer Zara noir taille M',
  description: 'Blazer en bon état.\nEnvoi rapide et soigné.',
  brand: 'Zara', size: 'M', condition: 'Très bon état', category: 'Femmes > Vêtements > Vestes',
  keywords: ['blazer', 'Zara', 'zara', 'noir'], priceQuick: 12.4, priceMax: 18,
};
const res = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

test('buildRequest puts images before prompt and asks for JSON', () => {
  const r = AI.buildRequest(img, 'taille 38');
  const parts = r.contents[0].parts;
  assert.equal(parts[0].inline_data.mime_type, 'image/jpeg');
  assert.match(parts.at(-1).text, /taille 38/);
  assert.equal(r.generationConfig.responseMimeType, 'application/json');
  assert.throws(() => AI.buildRequest([]), /photo/);
});

test('parseListing normalises prices, keywords and condition', () => {
  const out = AI.parseListing(apiReply({ ...good, priceQuick: 30, priceMax: 20, condition: 'Comme neuf' }));
  assert.equal(out.priceQuick, 20);
  assert.equal(out.priceMax, 30);
  assert.equal(out.condition, 'Bon état');
  assert.deepEqual(out.keywords, ['blazer', 'zara', 'noir']);
  assert.equal(AI.parseListing(apiReply(good)).priceQuick, 12);
});

test('parseListing truncates long titles on a word boundary', () => {
  const out = AI.parseListing(apiReply({ ...good, title: 'Robe longue fleurie '.repeat(6) }));
  assert.ok(out.title.length <= AI.TITLE_MAX);
  assert.ok(!out.title.endsWith(' '));
});

test('parseListing tolerates code fences, rejects junk and empty', () => {
  const fenced = { candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify(good) + '\n```' }] } }] };
  assert.equal(AI.parseListing(fenced).brand, 'Zara');
  assert.throws(() => AI.parseListing({ candidates: [{ content: { parts: [{ text: 'hello' }] } }] }), /illisible/);
  assert.throws(() => AI.parseListing({}), /vide/);
  assert.throws(() => AI.parseListing({ promptFeedback: { blockReason: 'SAFETY' } }), /refusée/);
  assert.throws(() => AI.parseListing(apiReply({ ...good, title: '' })), /titre/);
});

test('parseListing defaults brand and minimum price', () => {
  const out = AI.parseListing(apiReply({ ...good, brand: '', priceQuick: 0, priceMax: -3 }));
  assert.equal(out.brand, 'Sans marque');
  assert.equal(out.priceQuick, 1);
  assert.equal(out.priceMax, 1);
});

test('generateListing sends key in header and returns model used', async () => {
  let seen;
  const fetchImpl = async (url, opts) => { seen = { url, opts }; return res(200, apiReply(good)); };
  const out = await AI.generateListing({ apiKey: ' k123 ', images: img, fetchImpl });
  assert.equal(out.model, AI.DEFAULT_MODELS[0]);
  assert.equal(seen.opts.headers['x-goog-api-key'], 'k123');
  assert.ok(!seen.url.includes('k123'), 'key must not be in the URL');
});

test('generateListing falls back to next model on quota, stops on bad key', async () => {
  const calls = [];
  const quotaThenOk = async (url) => { calls.push(url); return calls.length === 1 ? res(429, 'quota') : res(200, apiReply(good)); };
  const out = await AI.generateListing({ apiKey: 'k', images: img, fetchImpl: quotaThenOk });
  assert.equal(out.model, AI.DEFAULT_MODELS[1]);

  let n = 0;
  const badKey = async () => { n++; return res(400, 'API key not valid'); };
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: badKey }), /Clé IA invalide/);
  assert.equal(n, 1);

  const allQuota = async () => res(429, 'quota');
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: allQuota }), /Quota/);
});

test('testKey hits the models list with header auth', async () => {
  let url;
  assert.equal(await AI.testKey('k', async (u) => { url = u; return res(200, {}); }), true);
  assert.match(url, /\/v1beta\/models\?pageSize=1$/);
  await assert.rejects(AI.testKey('k', async () => res(400, 'API key not valid')), /invalide/);
  await assert.rejects(AI.testKey(' '), /Collez/);
});

test('generateListing times out a hanging model, falls back, and logs attempts', async () => {
  const log = [];
  let n = 0;
  const hangThenOk = (url, opts) => {
    n++;
    if (n === 1) return new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    return Promise.resolve(res(200, apiReply(good)));
  };
  const out = await AI.generateListing({ apiKey: 'k', images: img, fetchImpl: hangThenOk, timeoutMs: 30, onAttempt: (a) => log.push(a) });
  assert.equal(out.model, AI.DEFAULT_MODELS[1]);
  assert.deepEqual(log.map((a) => a.status), ['timeout', 200]);

  const hangForever = () => new Promise(() => {});
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: hangForever, timeoutMs: 20 }), /ne répond pas/);
});

test('generateListing surfaces unreadable answers without trying other models', async () => {
  let n = 0;
  const junk = async () => { n++; return res(200, { candidates: [{ content: { parts: [{ text: 'not json' }] } }] }); };
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: junk }), /illisible/);
  assert.equal(n, 1);
});

test('when all models fail, the most useful error wins over a retired model 404', async () => {
  // lite: quota, flash: hangs, 2.5: retired -> user must see the quota message
  const byModel = (url, opts) => {
    if (url.includes('flash-lite')) return Promise.resolve(res(429, 'RESOURCE_EXHAUSTED'));
    if (url.includes('flash-latest')) return new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('a'), { name: 'AbortError' }))));
    return Promise.resolve(res(404, 'not found'));
  };
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: byModel, timeoutMs: 20 }), /Quota/);

  const timeoutThen404 = (url, opts) => url.includes('2.5')
    ? Promise.resolve(res(404, 'x'))
    : new Promise((_, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('a'), { name: 'AbortError' }))));
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: timeoutThen404, timeoutMs: 20 }), /ne répond pas/);

  const all404 = async () => res(404, 'x');
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: all404 }), /indisponible/);
});

test('listModels keeps generateContent models with short names', async () => {
  const body = { models: [
    { name: 'models/gemini-flash-lite-latest', supportedGenerationMethods: ['generateContent', 'countTokens'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
  ] };
  assert.deepEqual(await AI.listModels('k', async () => res(200, body)), ['gemini-flash-lite-latest']);
  await assert.rejects(AI.listModels('k', async () => res(403, 'no')), /refusée/);
});

test('503 overload is retried on the same model after a pause, then succeeds', async () => {
  const urls = [];
  const slept = [];
  const overloadedTwice = async (url) => { urls.push(url); return urls.length <= 2 ? res(503, 'high demand') : res(200, apiReply(good)); };
  const out = await AI.generateListing({ apiKey: 'k', images: img, fetchImpl: overloadedTwice, sleep: async (ms) => slept.push(ms) });
  assert.equal(out.model, AI.DEFAULT_MODELS[0]);
  assert.equal(urls.length, 3);
  assert.ok(urls.every((u) => u.includes(AI.DEFAULT_MODELS[0])));
  assert.deepEqual(slept, AI.OVERLOAD_RETRY_DELAYS);
});

test('persistent overload moves to next model; quota does not wait', async () => {
  const seen = [];
  const slept = [];
  const f = async (url) => {
    seen.push(url.match(/models\/([^:]+)/)[1]);
    if (url.includes(AI.DEFAULT_MODELS[0])) return res(503, 'high demand');
    if (url.includes(AI.DEFAULT_MODELS[1])) return res(429, 'quota');
    return res(200, apiReply(good));
  };
  const out = await AI.generateListing({ apiKey: 'k', images: img, fetchImpl: f, sleep: async (ms) => slept.push(ms) });
  assert.equal(out.model, AI.DEFAULT_MODELS[2]);
  assert.deepEqual(seen, [AI.DEFAULT_MODELS[0], AI.DEFAULT_MODELS[0], AI.DEFAULT_MODELS[0], AI.DEFAULT_MODELS[1], AI.DEFAULT_MODELS[2]]);
  assert.equal(slept.length, 2, 'only the overloaded model waits');
});

test('retired gemini-2.5-flash is no longer in the model list', () => {
  assert.ok(!AI.DEFAULT_MODELS.includes('gemini-2.5-flash'));
});

test('withTimeout rejects slow promises and passes fast ones', async () => {
  assert.equal(await AI.withTimeout(Promise.resolve(1), 50, 'slow'), 1);
  await assert.rejects(AI.withTimeout(new Promise(() => {}), 10, 'trop lent'), /trop lent/);
});

test('generateListing reports missing key and offline', async () => {
  await assert.rejects(AI.generateListing({ apiKey: '', images: img }), /clé IA/);
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  await assert.rejects(AI.generateListing({ apiKey: 'k', images: img, fetchImpl: offline }), /connexion/);
});
