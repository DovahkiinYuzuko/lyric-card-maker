# Development Guide

[日本語](./DEVELOPMENT.md) | English

This reference covers file structure, local preview, internationalization (i18n) extension, automated tests, and runtime dependency assumptions for `lyric-card-maker`.

## Structure & Hosting Model

The project uses native ES Modules with no build step, so the static files at the repository root can be served directly on GitHub Pages.

| Path | Responsibility |
| :--- | :--- |
| `index.html` | Application markup (UI text bound via `data-i18n*`, loads `src/main.js` as an ES Module) |
| `style.css` | Application stylesheet |
| `src/main.js` | Entry point, module wiring, playback loop, and media load error handling |
| `src/i18n.js` | Locale candidate resolution, dynamic dictionary loading, English fallback, and DOM application |
| `src/logger.js` | Structured logger emitting `ENTER`/`SUCCESS`/`FAILURE` and error context |
| `src/state-machine.js` | Playback and export lifecycle FSM (`IDLE` / `PLAYING` / `EXPORTING_OFFLINE` / `EXPORTING_REALTIME` / `CANCELLING`) |
| `src/media-source.js` | Common playback source interface (silent clock and `<audio>` wrapper with safe `ObjectURL` lifecycle) |
| `src/lrc-parser.js` | LRC text parsing and display/SRT timestamp formatters |
| `src/layout-engine.js` | Style/font/resolution constants, BudouX/`Intl.Segmenter` wrapping, easing, and immutable export snapshots |
| `src/canvas-renderer.js` | Canvas 2D backdrop, edge-fade band, and scrolling lyric card rendering |
| `src/video-exporter.js` | Offline WebM encoding via WebCodecs (`mediabunny`) and real-time `MediaRecorder` fallback |
| `src/subtitle-exporter.js` | SRT, AviUtl EXO binary, and background band PNG generation plus download helper |
| `src/ui-controller.js` | DOM references, view sync, standard/error notices, export UI lock, and modal/TOC controls |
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
node --test tests/i18n.test.mjs tests/state-machine.test.mjs tests/logger.test.mjs tests/media-source.test.mjs
```

The test suite verifies:

- `tests/i18n.test.mjs`: BCP-47 tag normalization, dynamic loading for arbitrary future locales with `en.json` fallback, and full key/`{placeholder}` parity across all `locales/*.json` files
- `tests/state-machine.test.mjs`: allowed/disallowed lifecycle FSM transitions, cancel recovery to `IDLE`, and `resetToIdle`
- `tests/logger.test.mjs`: structured `ENTER`/`SUCCESS`/`FAILURE`/`WARN` formatting and error normalization
- `tests/media-source.test.mjs`: silent clock playback/seek/end behavior and deep-copy isolation of `createRenderSnapshot`

## External Dependencies & Browser APIs

The following libraries are dynamically imported at runtime from jsDelivr. See [NOTICE.md](./NOTICE.md) for versions, licenses, and copyright notices.

- **budoux (`0.10.5`)**: Phrase-boundary segmentation for Japanese lyrics. Falls back to built-in `Intl.Segmenter` if unavailable.
- **mediabunny (`1.66.5`)**: Offline WebM encoding using WebCodecs (`VideoEncoder`). Falls back to real-time `MediaRecorder` capture when WebCodecs is unavailable.
