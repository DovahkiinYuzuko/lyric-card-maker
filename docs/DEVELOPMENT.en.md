# Development Guide

[日本語](./DEVELOPMENT.md) | English

This reference covers file structure, local preview, internationalization (i18n) extension, automated tests, and runtime dependency assumptions for `lyric-card-maker`.

## Structure & Hosting Model

The project uses native ES Modules with no build step, so the static files at the repository root can be served directly on GitHub Pages.

| Path | Responsibility |
| :--- | :--- |
| `index.html` | Application markup (UI text is bound via `data-i18n*` attributes) |
| `style.css` | Application stylesheet |
| `app.js` | Entry point, rendering, LRC parsing, export, and UI wiring |
| `src/i18n.js` | Locale candidate resolution, dynamic dictionary loading, English fallback, and DOM application |
| `locales/en.json` | Single Source of Truth (SSoT) and fallback translation dictionary |
| `locales/<lang>.json` | Language-specific translation dictionaries (e.g., `locales/ja.json`) |

## Running Locally

Because the app uses ES Modules and `fetch` to load `locales/*.json`, serve the directory over any static HTTP server (such as a Node.js static server or VS Code Live Server) rather than opening `index.html` via `file://`.

```bash
npx serve .
```

Then open the local URL in your browser:

- Auto-detect browser language: `http://localhost:<PORT>/`
- Force a specific locale: `http://localhost:<PORT>/?lang=ja`, `http://localhost:<PORT>/?lang=en`, etc.

## Internationalization (i18n) & Adding Locales

- Define all UI copy and notice strings in `locales/*.json` instead of hardcoding them in `index.html` or JS files.
- `locales/en.json` is the SSoT for key structure and fallback values.
- `src/i18n.js` does not hardcode a fixed list of supported locales. It builds a prioritized list of BCP-47 candidates from `?lang=<tag>` and `navigator.languages`, loads the first available `locales/<tag>.json`, and falls back to `locales/en.json` if none match.
- **Adding a new language**: Copy `locales/en.json` to `locales/<locale>.json` (lowercase BCP-47 tag, e.g., `locales/ko.json` or `locales/zh-cn.json`) and translate its values—no JS code changes are required.

## Automated Tests

Run pure-logic and locale-parity tests with the built-in Node.js test runner:

```bash
node --test tests/i18n.test.mjs
```

`tests/i18n.test.mjs` verifies:

- `normalizeLocaleTag`: BCP-47 tag normalization and rejection of path-traversal inputs
- `resolveLocaleCandidates` / `loadLocaleBundle`: dynamic resolution for arbitrary future locales without hardcoded language lists, plus `en.json` fallback
- `createTranslator` / `formatMessage`: lookup, English fallback, and placeholder interpolation
- Full locale parity: automatically scans every `*.json` file in `locales/` and confirms exact match of all leaf keys and `{placeholder}` names against `locales/en.json` (SSoT)

## External Dependencies & Browser APIs

The following libraries are dynamically imported at runtime from jsDelivr. See [NOTICE.md](./NOTICE.md) for versions, licenses, and copyright notices.

- **budoux (`0.10.5`)**: Phrase-boundary segmentation for Japanese lyrics. Falls back to built-in `Intl.Segmenter` if unavailable.
- **mediabunny (`1.66.5`)**: Offline WebM encoding using WebCodecs (`VideoEncoder`). Falls back to real-time `MediaRecorder` capture when WebCodecs is unavailable.
