# Vinted Helper

A phone web app that prepares Vinted listings. It never touches the Vinted app or account: no bots, no scraping, so there is no ban risk.

**What it does**
- **New listing:** take photos. They are colour-corrected (lamp/shade tint removed, measured on the brightest near-neutral areas, 80% strength, capped) and auto-brightened (black point capped so light photos are never crushed). Landscape shots are cropped to portrait, and the first photo can optionally get a white background. Then the AI (Google Gemini, free tier) writes the French title, description, brand, size, condition, category, keywords and a price range. Copy-paste into Vinted.
- **Stock:** days online per item, a red flag after 21 days (relist or lower the price), sold and profit tracking, and monthly stats.
- **Quick replies:** editable French answer templates, copied with one tap.
- **Settings:** AI key, and backup/restore as a JSON file.

All data stays on the phone (browser localStorage). There is no server and no account.

## Setup (once, about 10 minutes)

1. **AI key:** go to https://aistudio.google.com/apikey, then "Create API key". It's free, with no card. On the free tier, Google may use prompts to improve its products.
2. **Hosting:** GitHub Pages (static files, free). Push this folder to a repo, then go to Settings → Pages → Deploy from branch `main` / root.
3. **On her phone:** open the Pages URL. Then:
   - iPhone: Safari → Share → "Sur l'écran d'accueil".
   - Android: Chrome → ⋮ → "Installer l'application".
4. In the app, go to **Réglages**, paste the key, then tap **Enregistrer et tester**.

## Mode d'emploi (pour elle)

1. **Annonce:** prenez 2 à 4 photos (devant, dos, étiquette), puis touchez « Créer l'annonce ».
2. Vérifiez le texte et le prix, puis touchez « Enregistrer les photos » et « Copier titre + description ».
3. Ouvrez Vinted, publiez avec les photos et collez le texte. Revenez ici et touchez « Ajouter à mon stock ».
4. **Stock:** quand un article est vendu, touchez « Vendu ». Les articles en rouge (21 jours et plus) : supprimez l'annonce sur Vinted, republiez-la (le texte est copié), puis touchez « Reposté ».
5. **Réponses:** touchez une réponse pour la copier dans la messagerie Vinted.

## AI models and limits

The app tries `gemini-flash-lite-latest`, then `gemini-3.5-flash-lite`, then `gemini-flash-latest`. These choices come from field reports from her iPhone. Lite is fast (1.5 s). At peak, the free tier returns 503 "high demand", so an overloaded model is retried after 2 s and then 5 s before moving to the next one. `gemini-2.5-flash` was retired by Google (404). A model is skipped after 25 s without an answer, or on quota (429) or not-found (404). A bad key stops at once. When everything fails, the most useful error is shown.

## Remote reports (no copy-paste needed)

The app sends a short report to ntfy.sh (free, no account) after every self-test, every listing attempt (success or failure), every unreadable photo and every crash-restart. To read the last 12 hours:

```powershell
curl.exe -s "https://ntfy.sh/vh-diag-65af9a9bb46e6b07/json?poll=1&since=12h"
```

Reports contain the app version, browser, step timings, Google's error text and the generated title. They never contain photos, stock data or the API key, which is masked by `js/report.js` and tested. The topic name is in this public repo, so treat reports as readable by anyone. Turn reports off in Réglages → Diagnostic.

## White background

This option uses `@imgly/background-removal` (open source), loaded from jsDelivr and running on the phone. The first use downloads a model of about 40 MB, which took about 45 s on desktop broadband. After that it is cached. It applies only to the main photo. If it fails, the original photo is kept.

## Development

No build step. These are plain ES modules.

```powershell
npm test
```
```powershell
python -m http.server 8080
```

| File | Role |
|---|---|
| `js/store.js` | stock, sales, stats, relist flag, backup parsing (pure, tested) |
| `js/ai.js` | Gemini request/response, validation, model fallback, French error messages (tested with a mock fetch) |
| `js/photos.js` | auto-levels, crop and resize math (tested); canvas, white background, share/save (browser only) |
| `js/replies.js` | reply templates (tested) |
| `js/app.js` | UI wiring only |
| `sw.js` | offline app shell, network-first with revalidation (`cache: 'no-cache'`) |
| `scripts/release.py` | sets the version everywhere (`python scripts/release.py v9`): APP_VERSION, SW cache, `?v=` on every file URL |

**Release:** run `python scripts/release.py vN`, run `npm test`, commit, push. Always use the script: the per-version URLs stop phones from mixing old and new files.

Photo saving on iPhone: `shareFiles()` must be called synchronously in the tap handler with files already built, because Safari rejects `navigator.share()` after any `await`. The final photos are therefore built as soon as the listing appears.

Tests use Node's built-in runner (`node --test`), with no dependencies.

## Out of scope, on purpose

Anything that acts inside Vinted (auto-bump, relist, offers, messages, price scraping) breaks Vinted's terms and can get the account banned.
