# 開発者向けガイド (Development Guide)

日本語 | [English](./DEVELOPMENT.en.md)

`lyric-card-maker` のファイル構成、ローカル確認方法、国際化（i18n）の拡張手順、自動テスト、および実行時の外部依存をまとめた開発者向けリファレンスです。

## 構成と配信前提

ビルド工程を持たない素の ES Modules 構成を採用しており、リポジトリ直下の静的ファイルをそのまま GitHub Pages で配信できます。

| パス | 役割 |
| :--- | :--- |
| `index.html` | アプリのマークアップ構造（UI 文言は `data-i18n*` 属性で外部参照） |
| `style.css` | 全体のスタイルシート |
| `app.js` | エントリポイントおよび描画・解析・書き出し・UI 制御 |
| `src/i18n.js` | ロケール候補解決・動的辞書読み込み・英語フォールバック・DOM 適用 |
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
node --test tests/i18n.test.mjs
```

`tests/i18n.test.mjs` では以下を検証します。

- `normalizeLocaleTag`: BCP-47 タグ正規化とパストラバーサル入力の拒否
- `resolveLocaleCandidates` / `loadLocaleBundle`: 固定言語リストに依存しない任意言語の動的読み込みと `en.json` フォールバック
- `createTranslator` / `formatMessage`: 翻訳解決・英語フォールバック・プレースホルダー展開
- 全辞書整合性: `locales/` 内のすべての `*.json` を自動走査し、`locales/en.json`（SSoT）と全リーフキーおよび `{placeholder}` 名が一致することを確認

## 外部依存とブラウザ API

実行時に以下のライブラリを CDN（jsDelivr）から動的 `import` します。詳細なバージョン・ライセンス・著作権表記は [NOTICE.md](./NOTICE.md) を参照してください。

- **budoux (`0.10.5`)**: 日本語歌詞の文節分割に使用。読み込み不可時はブラウザ標準の `Intl.Segmenter` へフォールバックします。
- **mediabunny (`1.66.5`)**: `VideoEncoder`（WebCodecs）を用いたオフライン WebM 動画生成に使用。非対応環境では `MediaRecorder` による実時間録画へフォールバックします。
