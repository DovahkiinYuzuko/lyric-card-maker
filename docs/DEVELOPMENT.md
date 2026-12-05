# 開発者向けガイド (Development Guide)

日本語 | [English](./DEVELOPMENT.en.md)

`lyric-card-maker` のファイル構成、ローカル確認方法、国際化（i18n）の拡張手順、自動テスト、および実行時の外部依存をまとめた開発者向けリファレンスです。

## 構成と配信前提

ビルド工程を持たない素の ES Modules 構成を採用しており、リポジトリ直下の静的ファイルをそのまま GitHub Pages で配信できます。

| パス | 役割 |
| :--- | :--- |
| `index.html` | アプリのマークアップ構造（UI 文言は `data-i18n*` 属性で外部参照、`<script type="module" src="src/main.js">`） |
| `style.css` | 全体のスタイルシート |
| `src/main.js` | エントリポイント・各モジュール結線・再生ループ・メディア読込エラー処理 |
| `src/i18n.js` | ロケール候補解決・動的辞書読み込み・英語フォールバック・DOM 適用 |
| `src/logger.js` | 主要処理の入口/出口・`SUCCESS`/`FAILURE`・詳細コンテキストの構造化ロガー |
| `src/state-machine.js` | 再生/書き出しライフサイクル FSM（`IDLE` / `PLAYING` / `EXPORTING_OFFLINE` / `EXPORTING_REALTIME` / `CANCELLING`） |
| `src/media-source.js` | 再生ソース共通インターフェース（無音クロックおよび `<audio>` 要素ラップ・`ObjectURL` 管理） |
| `src/lrc-parser.js` | LRC バイト列の UTF-8 / Shift_JIS 自動判別デコード、2 パス解析（同時刻結合・空行間奏対応）、および表示・SRT 時刻フォーマット |
| `src/layout-engine.js` | スタイル/書体/解像度定数、BudouX/`Intl.Segmenter` 文節折り返し（上限付きキャッシュ・ブロック折り返しキャッシュ）、Canvas/EXO 共通座標計算、間奏対応タイミング計算、書き出し用スナップショット固定 |
| `src/canvas-renderer.js` | Canvas 2D 背景・オフスクリーンキャッシュ付き端フェード黒帯・2状態スプライトキャッシュによる縦スクロール歌詞カード描画（間奏ハイライト減衰対応） |
| `src/video-exporter.js` | CFR 30fps 静止スキップ計画、複数 Web Worker による並列 GOP エンコード＋VP9 `show_existing_frame` 結合オーケストレーション、単一 Worker / メインスレッド WebCodecs / `MediaRecorder` 段階フォールバック、および工程別プロファイリング計測ログ |
| `src/export-worker.js` | `OffscreenCanvas` と WebCodecs / MediaBunny（`EncodedVideoPacketSource`）を用い、並列 GOP セグメントエンコードおよび単一 Worker での VP9 `show_existing_frame`（1 バイト）静止 0ms 直接注入＋GPU アルファ抽出を担う専用モジュール Worker（非対応時は `CanvasSource` へフォールバック） |
| `src/subtitle-exporter.js` | 文節折り返し反映 SRT・AviUtl EXO バイナリ（サロゲートペア保護）・黒帯 PNG 生成およびダウンロード補助 |
| `src/ui-controller.js` | DOM 参照収集・表示同期・通常/エラー通知・書き出し中 UI 一括ロック・モーダル/目次制御 |
| `locales/en.json` | 翻訳辞書の Single Source of Truth（SSoT）兼フォールバック辞書 |
| `locales/<lang>.json` | 各言語の翻訳辞書（例: `locales/ja.json`） |

## ローカルでの動作確認

ES Modules と `fetch` による `locales/*.json` の読み込みを使用しているため、`file://` 直開きではなく任意の静的 HTTP サーバー経由で開きます（VS Code の Live Server 拡張や Node.js ベースの静的サーバー等）。

```bash
npx serve .
```

起動後、ブラウザで対象 URL を開いて確認します。

- ブラウザ言語の自動判定: `http://localhost:<PORT>/`
- 特定言語の明示確認: `http://localhost:<PORT>/?lang=ja`、`http://localhost:<PORT>/?lang=en` 等

## 国際化（i18n）と新言語の追加

- UI テキストや通知文言は `index.html` や JS に直書きせず、`locales/*.json` に定義します。
- `locales/en.json` をキー構造とフォールバックの SSoT とします。
- `src/i18n.js` はサポート言語をコード内に固定列挙していません。URL クエリ（`?lang=<tag>`）とブラウザの優先言語配列から BCP-47 候補列を生成し、`locales/<tag>.json` を順に読み込み、見つからない場合は `locales/en.json` へフォールバックします。
- **新しい言語を追加する手順**: `locales/en.json` をコピーして `locales/<言語コード>.json`（小文字 BCP-47 形式、例: `locales/ko.json`、`locales/zh-cn.json`）を作成して翻訳するだけで、JS コードを変更せずに反映されます。

## 自動テスト

Node.js 標準のテストランナーで純粋ロジックおよび `locales/` 配下の全辞書整合性を検証できます。

```bash
node --test tests
```

主な検証内容は以下の通りです。

- `tests/i18n.test.mjs`: BCP-47 タグ正規化・任意言語の動的読み込み・`en.json` フォールバック・全翻訳辞書のキーおよび `{placeholder}` 完全一致
- `tests/state-machine.test.mjs`: 再生/書き出しライフサイクル FSM の許可遷移・禁止遷移拒否・キャンセル後の `IDLE` 復帰・`resetToIdle`
- `tests/logger.test.mjs`: 構造化ロガーの `ENTER`/`SUCCESS`/`FAILURE`/`WARN` フォーマットおよびエラー詳細抽出
- `tests/media-source.test.mjs`: 無音クロック再生ソースの進行・シーク・終了判定、および `createRenderSnapshot` のディープコピー独立性
- `tests/lrc-parser.test.mjs`: 末尾 `[offset]` の全行適用・同時刻複数行の `\n` 結合・空行による間奏区切り・UTF-8 / Shift_JIS（CP932）自動判別デコード
- `tests/layout-engine.test.mjs`: `computeTextPlacement` による Canvas / AviUtl EXO 座標の 4 パターン一致、`getCueTiming` の間奏ハイライト減衰とアンカー保持、`wrapTextLines` の文節折り返し、`buildLayoutBlocks` のキャッシュおよび `phraseCache` 上限管理
- `tests/subtitle-exporter.test.mjs`: 折り返し改行と間奏時刻の SRT / EXO 反映、EXO 座標一致、`encodeAviUtlTextHex` のサロゲートペア境界保護
- `tests/canvas-renderer.test.mjs`: 間奏中のアクティブ行 `-1` 返却、ハイライト減衰、スクロール位置維持、透過確認モードの 2×2 `CanvasPattern` キャッシュ描画、および黒帯・2状態歌詞スプライトのオフスクリーンキャッシュ再利用
- `tests/video-exporter.test.mjs`: CFR 30fps 静止スキップ計画（終了フェードアウト含む）、エンコーダ設定解決（`latencyMode: 'realtime'`・非透過時 `no-preference`）、Worker 優先起動・メインスレッドフォールバック、プロファイリング計測ログ、およびキャンセル時の `IDLE` 復帰
- `tests/ui-controller.test.mjs`: ヘルプモーダル開閉時のフォーカストラップ（単一/複数要素の `Tab`・`Shift+Tab` 循環）、背面 `.page-shell` の `inert` 切替、元トリガーへのフォーカス復帰、および閉状態・重複オープン時の保護

## 外部依存とブラウザ API

実行時に以下のライブラリを CDN（jsDelivr）から動的 `import` します。詳細なバージョン・ライセンス・著作権表記は [NOTICE.md](./NOTICE.md) を参照してください。

- **budoux (`0.10.5`)**: 日本語歌詞の文節分割に使用。読み込み不可時はブラウザ標準の `Intl.Segmenter` へフォールバックします。
- **mediabunny (`1.66.5`)**: `OffscreenCanvas` + Web Worker（`src/export-worker.js`）および `VideoEncoder`（WebCodecs）を用いた CFR 30fps オフライン WebM 動画生成に使用。Worker / `OffscreenCanvas` 非対応時はメインスレッド WebCodecs へ、WebCodecs 非対応時は `MediaRecorder` による実時間録画へ段階フォールバックします。書き出し完了時には使用エンジン・再描画/再利用フレーム数・描画/エンコード所要時間がコンソールへ出力されます。
