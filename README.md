# Vinted Helper

A phone web app that prepares Vinted listings. It never touches the Vinted app or account: no bots, no scraping, so there is no ban risk.

**What it does**
- **New listing:** take photos. They are auto-brightened, landscape shots are cropped to portrait, and the first photo can optionally get a white background. Then the AI (Google Gemini, free tier) writes the French title, description, brand, size, condition, category, keywords and a price range. Copy-paste into Vinted.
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

The app tries `gemini-flash-lite-latest`, then `gemini-flash-latest`, then `gemini-2.5-flash`. Lite is first because in a field test on her iPhone, full Flash never answered within 55 s on the free tier, while Lite answered in 1.5 s. It moves to the next model after 25 s without an answer, or on quota (429), not-found (404) or server errors, and stops on a bad key. Free-tier quotas are per model and change often. Check your live limits in AI Studio. One listing uses one request. The first 4 photos are sent, downscaled to 1024 px.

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
| `sw.js` | offline app shell, network-first. Bump `VERSION` on each release. |

Tests use Node's built-in runner (`node --test`), with no dependencies.

## Out of scope, on purpose

Anything that acts inside Vinted (auto-bump, relist, offers, messages, price scraping) breaks Vinted's terms and can get the account banned.
