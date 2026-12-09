/**
 * Remote diagnostic reports, so problems on her phone can be read without copy-pasting.
 *
 * Reports go to an ntfy.sh topic (free, no account, messages kept ~12 h). Read them with:
 *   curl -s "https://ntfy.sh/<topic>/json?poll=1&since=12h"
 *
 * Privacy: the topic name is in this public repo, so anyone who reads the code could read
 * the reports. Reports therefore contain only app version, browser, step timings, Google's
 * error text and the generated title: never the API key (scrubbed), photos, or stock data.
 * Can be switched off in Réglages.
 */

export const REPORT_TOPIC = 'vh-diag-65af9a9bb46e6b07';
export const REPORT_URL = 'https://ntfy.sh/' + REPORT_TOPIC;
export const REPORT_MAX = 3900; // ntfy message limit is 4096 bytes

/** Remove anything that looks like a Google API key (classic "AIza…" or newer "AQ.…"). */
export function scrub(text) {
  return String(text ?? '')
    .replace(/AIza[0-9A-Za-z_\-]{20,}/g, '[clé masquée]')
    .replace(/\bAQ\.[0-9A-Za-z_\-.]{10,}/g, '[clé masquée]');
}

/** Build the message body: scrubbed and truncated to fit ntfy's limit. */
export function buildReport(kind, lines) {
  const body = scrub(`[${kind}] ${new Date().toISOString()}\n${[].concat(lines).join('\n')}`);
  return body.length > REPORT_MAX ? body.slice(0, REPORT_MAX - 12) + '\n…(coupé)' : body;
}

/**
 * Send a report. Never throws and never blocks the UI for long: reporting must not break the app.
 * Uses a "simple" CORS request (text body, no custom headers) so no preflight is needed.
 * @returns {Promise<boolean>} true if the relay accepted it
 */
export async function sendReport(kind, lines, { enabled = true, fetchImpl = globalThis.fetch, url = REPORT_URL } = {}) {
  if (!enabled || typeof fetchImpl !== 'function') return false;
  try {
    const res = await Promise.race([
      fetchImpl(url, { method: 'POST', body: buildReport(kind, lines), keepalive: true }),
      new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    return !!(res && res.ok);
  } catch {
    return false;
  }
}
