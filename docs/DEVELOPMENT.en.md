# Development Guide

[日本語](./DEVELOPMENT.md) | English

`lyric-card-maker` is a static web application built with plain ES Modules and no build step. This guide covers local execution, automated tests, module architecture, lifecycle state transitions, video export fallbacks, i18n extension, and runtime external dependencies.

- **Repository**: https://github.com/DovahkiinYuzuko/lyric-card-maker
- **Live Page (GitHub Pages)**: https://dovahkiinyuzuko.github.io/lyric-card-maker/

## Table of Contents

- [Delivery Assumptions and Local Verification](#delivery-assumptions-and-local-verification)
- [Running Automated Tests](#running-automated-tests)
- [Architecture and Module Layout](#architecture-and-module-layout)
- [Lifecycle State Machine (FSM)](#lifecycle-state-machine-fsm)
- [Video Export Fallback Pipeline](#video-export-fallback-pipeline)
- [Internationalization (i18n) and Adding Languages](#internationalization-i18n-and-adding-languages)
- [External CDN Dependencies and Offline Behavior](#external-cdn-dependencies-and-offline-behavior)
- [Detailed Reference](#detailed-reference)

## Delivery Assumptions and Local Verification

With no bundler or build step, static files at the repository root can be served directly on GitHub Pages.

The application does not run when opened directly via the `file://` protocol. It relies on ES Modules (`<script type="module">`), Module Web Workers, and `fetch()` calls for `locales/*.json`, which are blocked by browser CORS and module security rules under `file://`. Serve the repository root through any static HTTP server for local verification:

```bash
npx serve .
```

After starting the server, open the served URL in a browser:

- Automatic browser language detection: `http://localhost:<PORT>/`
- Explicit locale verification: `http://localhost:<PORT>/?lang=ja`, `http://localhost:<PORT>/?lang=en`, etc.

## Running Automated Tests

Pure logic and dictionary consistency under `locales/` are verified using Node.js's built-in test runner (`node:test` and `node:assert/strict`) with zero external test dependencies:

```bash
node --test tests
```

On success, each test case reports pass followed by `fail 0` and exit code `0`. Because the repository root intentionally omits `package.json`, Node.js emits a `[MODULE_TYPELESS_PACKAGE_JSON]` warning when importing `src/*.js`; this is expected and does not affect test execution.

## Architecture and Module Layout

Frontend assets are organized into four responsibility groups.

### 1. Entry, State Management, and UI
| Path | Responsibility |
| :--- | :--- |
| `index.html` | Application markup; UI text is bound via `data-i18n*` attributes and loads `src/main.js` |
| `style.css` | Global stylesheet (CSS Custom Properties, Container Queries, `:focus-visible`, coarse-pointer and `prefers-reduced-motion` support) |
| `src/main.js` | Entry point; state management, event wiring, `requestAnimationFrame` playback loop, media/font loading error handling |
| `src/state-machine.js` | Playback and export lifecycle FSM (transition validation and subscriber notification) |
| `src/media-source.js` | Common playback clock interface (silent timer and `<audio>` wrapper with `ObjectURL` lifecycle management) |
| `src/ui-controller.js` | DOM reference collection, UI synchronization, export locking, notice toast, modals (`inert` and focus trapping), and TOC observer |

### 2. Parsing, Layout, and Rendering
| Path | Responsibility |
| :--- | :--- |
| `src/lrc-parser.js` | UTF-8 / Shift_JIS auto-decoding for LRC bytes, two-pass parser (`[offset:]`, `[ti:]`, same-timestamp merging, empty-line breaks), time formatting |
| `src/layout-engine.js` | Style, OS preset font, and resolution constants; BudouX / `Intl.Segmenter` phrase wrapping; shared Canvas/EXO coordinates and font byte resolution; frozen render snapshot creation |
| `src/font-loader.js` | Local font file loading via `FontFace` API, PC font enumeration, deduplication, and search filtering via Local Font Access API (`window.queryLocalFonts()`) |
| `src/canvas-renderer.js` | Preview backgrounds (gradient, checker pattern, user image), edge-faded dark band, and 2-state sprite-cached vertical scrolling lyric rendering |

### 3. Export Pipeline
| Path | Responsibility |
| :--- | :--- |
| `src/mov-muxer.js` | Zero-dependency QuickTime File Format PNG-in-MOV muxer (`'png '`, `depth=32`, CFR 30fps zero-copy `stco`/`co64`), zero-copy Blob part builder, and binary inspector |
| `src/video-exporter.js` | Three-format export orchestration (transparent MOV via parallel PNG Workers, black-background MP4 with automatic WebM fallback, transparent lightweight WebM via parallel GOP Workers), CFR 30fps static-skip planning, and profiling logs |
| `src/export-worker.js` | Dedicated Module Worker using `OffscreenCanvas` + WebCodecs / MediaBunny for `self.fonts` custom font registration and off-main-thread parallel PNG segment / WebM / MP4 encoding |
| `src/subtitle-exporter.js` | Phrase-wrapped SRT generation, AviUtl EXO binary assembly (CP932, UTF-16LE hex, surrogate-pair boundary protection), band-only PNG export, download trigger |

### 4. Internationalization and Logging
| Path | Responsibility |
| :--- | :--- |
| `src/i18n.js` | BCP-47 locale candidate resolution, dynamic dictionary loading, `en.json` fallback, and DOM application |
| `src/logger.js` | Structured logger emitting `[lcm][<scope>]` entries (`ENTER`, `SUCCESS`, `FAILURE`, `INFO`, `WARN`) with normalized error details |
| `locales/en.json` | Single Source of Truth (SSoT) and fallback translation dictionary |
| `locales/<lang>.json` | Language-specific translation dictionaries (e.g., `locales/ja.json`) |

## Lifecycle State Machine (FSM)

To prevent playback/export conflicts and duplicate export launches, `src/state-machine.js` enforces an explicit transition table. While in any export state (`EXPORTING_*` or `CANCELLING`), `fsm.isLocked()` returns `true` and locks UI inputs.

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PLAYING
    IDLE --> EXPORTING_OFFLINE
    IDLE --> EXPORTING_REALTIME
    PLAYING --> IDLE
    PLAYING --> EXPORTING_OFFLINE
    PLAYING --> EXPORTING_REALTIME
    EXPORTING_OFFLINE --> CANCELLING
    EXPORTING_OFFLINE --> EXPORTING_REALTIME
    EXPORTING_OFFLINE --> IDLE
    EXPORTING_REALTIME --> CANCELLING
    EXPORTING_REALTIME --> IDLE
    CANCELLING --> IDLE
```

## Video Export Fallback Pipeline

`src/video-exporter.js` attempts four engines in priority order based on browser capabilities and frame structure, automatically falling back on unsupported features or runtime failures.

| Priority | Engine | Conditions | Behavior |
| :--- | :--- | :--- | :--- |
| 1 | Parallel GOP Worker (`webcodecs-parallel-gop-xN`) | `VideoEncoder`, `OffscreenCanvas`, `Worker`, and `VideoFrame` available; dynamic frames `>= 24` and segments `>= 2` | Encodes dynamic frames across 2–4 Workers in parallel, injects 1-byte VP9 `show_existing_frame` (SEF) packets for static holds, and muxes WebM on the main thread |
| 2 | Single Worker (`webcodecs-worker-sef` -> `webcodecs-worker`) | `VideoEncoder`, `OffscreenCanvas`, and `Worker` available (when parallel does not apply or fails) | Attempts direct static-frame injection (`webcodecs-worker-sef`) inside a single Worker and falls back to `CanvasSource` in the same Worker |
| 3 | Main-thread WebCodecs (`webcodecs-main`) | `VideoEncoder` available (when Worker path is unavailable or fails) | Performs 30fps offline encoding on the main thread via `CanvasSource` |
| 4 | MediaRecorder (`mediarecorder-realtime`) | Offline paths unavailable or failed | Records `canvas.captureStream(30)` in real time via `MediaRecorder` (if unsupported, reports an error and returns to `IDLE`) |

Note: On both Priority 2 (`CanvasSource`) and Priority 3 (`webcodecs-main`), `startOfflineOutputWithFallback` retries encoder startup by progressively stripping options (`hardwareAcceleration`, which is only set for opaque `black` exports, followed by `latencyMode`).

## Internationalization (i18n) and Adding Languages

- **External Dictionaries and SSoT**: UI strings and notices are never hardcoded in `index.html` or JS; all text lives in `locales/*.json` with `locales/en.json` as the Single Source of Truth (SSoT) for key structure and fallback.
- **Dynamic Locale Resolution**: `src/i18n.js` does not hardcode a supported language list. It builds a BCP-47 candidate list from the `?lang=<tag>` URL query and browser preferred languages.
- **Validation and Fallback**: Each tag is validated against `/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/` before fetching `locales/<tag>.json`, falling back to `locales/en.json` for missing keys or files. For example, `?lang=ja_JP` probes `['ja-jp', 'ja', 'en']` and loads `locales/ja.json`, whereas an invalid tag like `?lang=../secret` is ignored and falls back to browser languages and `en`.

### Adding a New Language
1. Copy `locales/en.json` to `locales/<locale-tag>.json` (lowercase BCP-47 format, such as `locales/ko.json` or `locales/zh-cn.json`) and translate the values. No JS changes are required.
2. Run `node --test tests` to verify via `tests/i18n.test.mjs` that all keys and `{placeholder}` tokens match `locales/en.json`.
3. Start a static HTTP server and verify rendering at `http://localhost:<PORT>/?lang=<locale-tag>`.

## External CDN Dependencies and Offline Behavior

The following libraries are dynamically imported from jsDelivr at runtime. See [NOTICE.md](../NOTICE.md) for exact versions, licenses, and copyright notices.

- **budoux (`0.10.5`)**
  - **Purpose**: Japanese phrase segmentation for natural line wrapping.
  - **Design Reason**: Loaded dynamically at runtime so the Japanese segmentation model does not bloat the static repository payload.
  - **Offline / Failure Behavior**: Logs a warning and falls back automatically to `Intl.Segmenter('ja', { granularity: 'word' })` (or single-character splitting if `Intl.Segmenter` is unavailable).
- **mediabunny (`1.66.5`)**
  - **Purpose**: CFR 30fps offline WebM container muxing with WebCodecs.
  - **Design Reason**: Native browser APIs alone do not provide straightforward WebM muxing (especially alpha BlockAdditions).
  - **Offline / Failure Behavior**: Automatically falls back to real-time `MediaRecorder` capture.

## Detailed Reference

<details>
<summary>Automated Test Coverage Summary</summary>

| Test File | Verified Scope |
| :--- | :--- |
| `tests/i18n.test.mjs` | BCP-47 tag normalization, path-traversal rejection, dynamic locale loading, `en.json` fallback, and key/`{placeholder}` parity across all locale JSON files |
| `tests/state-machine.test.mjs` | Permitted FSM transitions, rejection of invalid transitions, cancellation recovery, and `resetToIdle` |
| `tests/logger.test.mjs` | Structured log formatting and error detail extraction |
| `tests/media-source.test.mjs` | Silent clock progression, seeking, end detection, and `createRenderSnapshot` deep-copy isolation |
| `tests/lrc-parser.test.mjs` | End-of-file `[offset:]` application, same-timestamp merging, empty-line instrumental breaks, and UTF-8 / Shift_JIS auto-decoding |
| `tests/layout-engine.test.mjs` | Canvas/EXO coordinate alignment across 4 placement combinations, preset/custom font resolution and EXO fallback, snapshot buffer isolation, break highlight decay, phrase wrapping, and cache bounds |
| `tests/font-loader.test.mjs` | Safe internal family naming, extension stripping, PC font deduplication with Regular priority, search filtering, `FontFace` registration/disposal, and unsupported `queryLocalFonts` errors |
| `tests/subtitle-exporter.test.mjs` | Wrapped text and break timing in SRT/EXO, EXO coordinate alignment, ASCII local font output and preset fallback, and surrogate-pair boundary safety |
| `tests/canvas-renderer.test.mjs` | Active index `-1` and highlight decay during breaks, checker pattern caching, and OffscreenCanvas caching for fade bands and 2-state lyric sprites |
| `tests/mov-muxer.test.mjs` | QuickTime `'png '` (`depth=32`) container assembly, CFR 30fps zero-copy `stco` reuse, `co64` 64-bit offsets, zero-copy Blob parts parity, and invalid PNG rejection |
| `tests/video-exporter.test.mjs` | CFR 30fps static-skip planning, transparent MOV export (main-thread and parallel PNG Workers), black MP4 and automatic WebM fallback, Worker-first execution, hardware acceleration retry, and cancel recovery to `IDLE` |
| `tests/ui-controller.test.mjs` | Focus trapping, `.page-shell` `inert` toggling, focus restoration, and duplicate-open protection for both Help and PC Font modals |

</details>

<details>
<summary>Internal Constants and Encoding Notes</summary>

| Item | Value | Scope & Notes |
| :--- | :--- | :--- |
| `PHRASE_CACHE_LIMIT` | `2000` | `src/layout-engine.js` (evicts least-recently-used entry on overflow) |
| `LAYOUT_CACHE_LIMIT` | `64` | `src/layout-engine.js` (LRU eviction) |
| `FADE_BAND_CACHE_LIMIT` | `16` | `src/canvas-renderer.js` (LRU eviction) |
| `BLOCK_SPRITE_CACHE_LIMIT` | `120` | `src/canvas-renderer.js` (LRU eviction) |
| Parallel GOP / Single Worker SEF Bitrate Baseline | RGB `2,800,000 bps` / Alpha `1,200,000 bps` | Scaled by pixel ratio relative to `1920 × 1080` (floor `400,000 bps`) |
| `MediaRecorder` Bitrate | `6,000,000 bps` | Applied only when a supported MIME type is detected (browser default otherwise) |
| AviUtl EXO Fixed Specs | `rate=30`, `scale=1`, `layer=1`, fade `0.18s` | Text payload is zero-padded to 4096 UTF-16LE hex chars (1024 code units) |

</details>
