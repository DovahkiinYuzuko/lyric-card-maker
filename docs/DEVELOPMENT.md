# 開発者向けガイド

日本語 | [English](./DEVELOPMENT.en.md)

`lyric-card-maker` はビルド工程を持たない素の ES Modules 構成の静的 Web アプリです。ローカル起動・自動テストから、モジュール設計・状態遷移・動画書き出しパイプライン・i18n 拡張までをまとめた開発者向けリファレンスです。

- **リポジトリ**: https://github.com/DovahkiinYuzuko/lyric-card-maker
- **公開ページ（GitHub Pages）**: https://dovahkiinyuzuko.github.io/lyric-card-maker/

## 目次

- [配信前提とローカル動作確認](#配信前提とローカル動作確認)
- [自動テストの実行](#自動テストの実行)
- [アーキテクチャとモジュール構成](#アーキテクチャとモジュール構成)
- [ライフサイクル状態遷移（FSM）](#ライフサイクル状態遷移fsm)
- [動画書き出しの段階的フォールバック](#動画書き出しの段階的フォールバック)
- [国際化（i18n）と新言語の追加](#国際化i18nと新言語の追加)
- [外部 CDN 依存とオフライン時の挙動](#外部-cdn-依存とオフライン時の挙動)
- [詳細リファレンス](#詳細リファレンス)

## 配信前提とローカル動作確認

バンドラやビルド工程を持たず、リポジトリ直下の静的ファイルをそのまま GitHub Pages で配信できます。

本アプリは `file://` プロトコルでの直開きでは動作しません。ES Modules（`<script type="module">`）、Module Web Worker、および `fetch()` による `locales/*.json` 読み込みを使用しており、ブラウザの CORS やモジュール制約を受けるためです。ローカル確認時は任意の静的 HTTP サーバー経由でリポジトリルートを配信します。

```bash
npx serve .
```

起動後、ブラウザで対象 URL を開いて確認します。

- ブラウザ言語の自動判定: `http://localhost:<PORT>/`
- 特定言語の明示確認: `http://localhost:<PORT>/?lang=ja`、`http://localhost:<PORT>/?lang=en` 等

## 自動テストの実行

外部テストフレームワークへの依存を持たず、Node.js 標準のテストランナー（`node:test` / `node:assert/strict`）だけで純粋ロジックと `locales/` 配下の辞書整合性を検証できます。

```bash
node --test tests
```

成功時は各テストケースの結果に続き、全テスト通過（`fail 0`、終了コード `0`）が出力されます。なお、リポジトリ直下に `package.json` を置かない構成のため、実行時に `[MODULE_TYPELESS_PACKAGE_JSON]` 警告が出ます。これは構成上の挙動であり、テスト自体は正常に完了します。

## アーキテクチャとモジュール構成

フロントエンド資産は責務ごとに 4 つのグループへ分離しています。

### 1. エントリ・状態管理・UI
| パス | 役割 |
| :--- | :--- |
| `index.html` | アプリのマークアップ構造。UI 文言は `data-i18n*` 属性で外部辞書を参照し、`src/main.js` を読み込む |
| `style.css` | 全体のスタイルシート（CSS Custom Properties、Container Queries、`:focus-visible`、タッチ端末・`prefers-reduced-motion` 対応） |
| `src/main.js` | エントリポイント。状態管理、イベント結線、再生ループ（`requestAnimationFrame`）、メディア・書体読込のエラー処理 |
| `src/state-machine.js` | 再生・書き出しのライフサイクル FSM（許可遷移の検証と購読通知） |
| `src/media-source.js` | 再生クロック共通インターフェース（無音タイマーと `<audio>` ラッパー・`ObjectURL` 管理） |
| `src/ui-controller.js` | DOM 参照収集と表示同期、書き出し中 UI ロック、通知トースト、各種モーダル（`inert`・フォーカストラップ）と目次追従 |

### 2. 解析・レイアウト・描画
| パス | 役割 |
| :--- | :--- |
| `src/lrc-parser.js` | LRC バイト列の UTF-8 / Shift_JIS 自動判別デコード、2 パス解析（`[offset:]`・`[ti:]`・同時刻結合・空行間奏区切り）、時刻フォーマット |
| `src/layout-engine.js` | スタイル・OS 標準書体プリセット・解像度定数、BudouX / `Intl.Segmenter` 文節折り返し、Canvas / EXO 共通座標・書体解決、書き出し用凍結スナップショット生成 |
| `src/font-loader.js` | `FontFace` API によるフォントファイル読込、Local Font Access API（`window.queryLocalFonts()`）による PC 書体取得・重複排除・検索フィルタ |
| `src/canvas-renderer.js` | プレビュー背景描画（グラデーション / チェッカー / 画像）、端フェード黒帯と 2 状態スプライトキャッシュによる縦スクロール歌詞カード描画 |

### 3. 書き出しパイプライン
| パス | 役割 |
| :--- | :--- |
| `src/mov-muxer.js` | QuickTime File Format 準拠の純 JS 透過 PNG-in-MOV（`'png '` / `depth=32` / CFR 30fps ゼロコピー `stco`・`co64`）組み立て・ゼロコピー Blob 部品生成・バイナリ検査 |
| `src/video-exporter.js` | 透過 MOV（並列 PNG Worker）・黒背景 MP4（WebM 自動フォールバック付）・透過軽量 WebM（並列 GOP Worker）の 3 本立て制御、CFR 30fps 静止スキップ計画、プロファイリングログ |
| `src/export-worker.js` | `OffscreenCanvas` + WebCodecs / MediaBunny を用い、カスタム書体の `self.fonts` 登録と裏スレッドでの並列 PNG セグメント・WebM・MP4 生成を担う Module Worker |
| `src/subtitle-exporter.js` | 文節折り返し反映 SRT、AviUtl EXO バイナリ（CP932・UTF-16LE hex・サロゲートペア境界保護）、背景帯 PNG 生成、ダウンロード起動 |

### 4. 国際化・ロギング
| パス | 役割 |
| :--- | :--- |
| `src/i18n.js` | BCP-47 ロケール候補解決、動的辞書ロード、`en.json` フォールバック、DOM への一括適用 |
| `src/logger.js` | `[lcm][<scope>]` 形式で `ENTER` / `SUCCESS` / `FAILURE` / `INFO` / `WARN` とエラー詳細を出力する構造化ロガー |
| `locales/en.json` | 翻訳辞書の Single Source of Truth（SSoT）兼フォールバック辞書 |
| `locales/<lang>.json` | 各言語の翻訳辞書（例: `locales/ja.json`） |

## ライフサイクル状態遷移（FSM）

再生と動画書き出しの競合や二重起動を防ぐため、`src/state-machine.js` で許可された遷移のみを通す FSM を採用しています。書き出し状態（`EXPORTING_*` / `CANCELLING`）の間は `fsm.isLocked()` が真となり、UI 入力を一括ロックします。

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

## 動画書き出しの段階的フォールバック

`src/video-exporter.js` はブラウザの対応状況とフレーム構成に応じて、以下の 4 段階を上から順に試行し、失敗または非対応時に下位経路へ自動で切り替えます。

| 優先順 | エンジン | 適用条件 | 処理の概要 |
| :--- | :--- | :--- | :--- |
| 1 | Parallel GOP Worker (`webcodecs-parallel-gop-xN`) | `VideoEncoder`・`OffscreenCanvas`・`Worker`・`VideoFrame` 対応、かつ動的フレーム `>= 24`・分割セグメント `>= 2` | 2〜4 個の Worker で動的フレームを並列エンコードし、静止フレームは VP9 `show_existing_frame`（SEF、1 バイト）を注入してメイン側で WebM 結合 |
| 2 | Single Worker (`webcodecs-worker-sef` → `webcodecs-worker`) | `VideoEncoder`・`OffscreenCanvas`・`Worker` 対応（並列不適用または失敗時） | 単一 Worker 内で静止フレーム直接注入経路（`webcodecs-worker-sef`）を試行し、失敗時は同 Worker 内の `CanvasSource` へ切替 |
| 3 | Main-thread WebCodecs (`webcodecs-main`) | `VideoEncoder` 対応（Worker 利用不可または失敗時） | メインスレッドで `CanvasSource` により 30fps オフラインエンコード |
| 4 | MediaRecorder (`mediarecorder-realtime`) | 上記オフライン経路が非対応または失敗時 | `canvas.captureStream(30)` を `MediaRecorder` で実時間録画（`MediaRecorder` 未対応時はエラー通知して `IDLE` 復帰） |

※ 優先順 2（`CanvasSource` 経路）および優先順 3（`webcodecs-main`）では、`startOfflineOutputWithFallback` により起動失敗時にオプションを段階除去して再試行します（非透過 `black` 時にのみ付与される `hardwareAcceleration` の除去 → `latencyMode` の除去）。

## 国際化（i18n）と新言語の追加

- **外部辞書と SSoT**: UI テキストや通知文言は `index.html` や JS に直書きせず、`locales/*.json` へ外部化しています。`locales/en.json` をキー構造とフォールバックの Single Source of Truth（SSoT）としています。
- **動的ロケール解決**: `src/i18n.js` はサポート言語一覧をコード内に固定列挙せず、URL クエリ（`?lang=<tag>`）とブラウザの優先言語から BCP-47 候補列を生成します。
- **検証とフォールバック**: 安全なタグ形式（`/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/`）を検証したうえで `locales/<tag>.json` を順に読み込み、未定義キーや辞書未存在時は `locales/en.json` へフォールバックします（例: `?lang=ja_JP` は `['ja-jp', 'ja', 'en']` を順に探索して `locales/ja.json` を採用し、`?lang=../secret` のような不正タグは無視してブラウザ言語・`en` へフォールバックします）。

### 新しい言語を追加する手順
1. `locales/en.json` をコピーし、`locales/<言語コード>.json`（小文字 BCP-47 形式、例: `locales/ko.json`、`locales/zh-cn.json`）を作成して値を翻訳します。JS コードの変更は不要です。
2. `node --test tests` を実行し、`tests/i18n.test.mjs` で全キーおよび `{placeholder}` が `locales/en.json` と完全一致することを確認します。
3. 静的 HTTP サーバーを起動し、`http://localhost:<PORT>/?lang=<言語コード>` で画面表示を確認します。

## 外部 CDN 依存とオフライン時の挙動

実行時に以下のライブラリを CDN（jsDelivr）から動的 `import()` します。詳細なバージョン・ライセンス・著作権表記は [NOTICE.md](../NOTICE.md) を参照してください。

- **budoux (`0.10.5`)**
  - **用途**: 日本語歌詞の文節区切りによる自然な折り返し。
  - **設計上の理由**: 日本語分かち書きの学習済みモデルをリポジトリへ同梱せず、アプリ本体の配信サイズを抑えるため実行時に動的取得しています。
  - **オフライン・障害時の挙動**: 読み込みに失敗した場合は警告ログを出し、ブラウザ標準の `Intl.Segmenter('ja', { granularity: 'word' })`（未対応時は 1 文字単位）へ自動フォールバックします。
- **mediabunny (`1.66.5`)**
  - **用途**: WebCodecs を用いた CFR 30fps オフライン WebM コンテナ生成。
  - **設計上の理由**: ブラウザ標準 API だけでは WebM マルチプレックス（特にアルファチャンネルの BlockAdditions 格納）を簡潔に組めないため利用しています。
  - **オフライン・障害時の挙動**: 読み込みに失敗した場合は `MediaRecorder` による実時間録画へ自動フォールバックします。

## 詳細リファレンス

<details>
<summary>自動テストの検証対象一覧</summary>

| テストファイル | 主な検証対象 |
| :--- | :--- |
| `tests/i18n.test.mjs` | BCP-47 タグ正規化、パストラバーサル拒否、任意言語の動的読み込み、`en.json` フォールバック、全ロケール JSON のキー・`{placeholder}` 一致 |
| `tests/state-machine.test.mjs` | ライフサイクル FSM の許可遷移、禁止遷移拒否、キャンセル復帰、`resetToIdle` |
| `tests/logger.test.mjs` | 構造化ロガーの出力フォーマットおよびエラー詳細抽出 |
| `tests/media-source.test.mjs` | 無音クロックの進行・シーク・終了判定、`createRenderSnapshot` のディープコピー独立性 |
| `tests/lrc-parser.test.mjs` | 末尾 `[offset:]` の全行適用、同時刻結合、空行間奏区切り、UTF-8 / Shift_JIS 自動判別デコード |
| `tests/layout-engine.test.mjs` | Canvas / EXO 座標 4 パターン一致、プリセット・カスタム書体解決と EXO フォールバック、スナップショット独立コピー、間奏ハイライト減衰、文節折り返し、キャッシュ上限管理 |
| `tests/font-loader.test.mjs` | 安全な内部ファミリ名生成、拡張子除去、PC 書体重複排除・Regular 優先ソート、検索フィルタ、`FontFace` 登録・解放、`queryLocalFonts` 非対応エラー処理 |
| `tests/subtitle-exporter.test.mjs` | 折り返し改行と間奏時刻の SRT / EXO 反映、EXO 座標一致、ASCII ローカル書体出力とフォールバック、サロゲートペア境界保護 |
| `tests/canvas-renderer.test.mjs` | 間奏中のアクティブ行 `-1` 返却・ハイライト減衰・スクロール維持、チェッカーパターンキャッシュ、黒帯・2 状態スプライトキャッシュ再利用 |
| `tests/mov-muxer.test.mjs` | QuickTime `'png '` (`depth=32`) コンテナ組み立て、CFR 30fps ゼロコピー `stco` 再利用、`co64` 64-bit オフセット、ゼロコピー Blob 部品一致、不正 PNG 拒否 |
| `tests/video-exporter.test.mjs` | CFR 30fps 静止スキップ計画、透過 MOV（メイン／並列 PNG Worker）書き出し、黒背景 MP4 と WebM 自動フォールバック、Worker 優先起動・ハードウェア加速リトライ、キャンセル時 `IDLE` 復帰 |
| `tests/ui-controller.test.mjs` | ヘルプモーダル・PC 書体検索モーダル開閉時のフォーカストラップ、背面 `.page-shell` の `inert` 切替、元トリガーへのフォーカス復帰、重複オープン保護 |

</details>

<details>
<summary>内部定数・エンコード仕様メモ</summary>

| 項目 | 値 | 適用先・補足 |
| :--- | :--- | :--- |
| `PHRASE_CACHE_LIMIT` | `2000` | `src/layout-engine.js`（上限到達時は最終参照が最古のエントリを LRU 削除） |
| `LAYOUT_CACHE_LIMIT` | `64` | `src/layout-engine.js`（LRU 削除） |
| `FADE_BAND_CACHE_LIMIT` | `16` | `src/canvas-renderer.js`（LRU 削除） |
| `BLOCK_SPRITE_CACHE_LIMIT` | `120` | `src/canvas-renderer.js`（LRU 削除） |
| 並列 GOP / 単一 Worker SEF ビットレート基準 | RGB `2,800,000 bps` / Alpha `1,200,000 bps` | `1920 × 1080` 基準の画素数比スケーリング（下限 `400,000 bps`） |
| `MediaRecorder` ビットレート | `6,000,000 bps` | 対応 MIME タイプ検出時のみ指定（未検出時はブラウザ既定） |
| AviUtl EXO 固定仕様 | `rate=30`, `scale=1`, `layer=1`, フェード `0.18s` | 本文は UTF-16LE の 16 進文字列 4096 文字（1024 コード単位）ゼロパディング |

</details>
