import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalizeLocaleTag,
  resolveLocaleCandidates,
  resolveLocale,
  getNestedValue,
  formatMessage,
  createTranslator,
  collectLeafKeys,
  loadLocaleBundle,
  applyI18nToDocument
} from '../src/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');

test('normalizeLocaleTag accepts arbitrary valid BCP-47 tags and rejects unsafe paths', () => {
  assert.equal(normalizeLocaleTag('ja-JP'), 'ja-jp');
  assert.equal(normalizeLocaleTag('zh_CN'), 'zh-cn');
  assert.equal(normalizeLocaleTag('ko'), 'ko');
  assert.equal(normalizeLocaleTag('../secret'), null);
  assert.equal(normalizeLocaleTag('en/../../etc'), null);
  assert.equal(normalizeLocaleTag(''), null);
});

test('resolveLocaleCandidates supports arbitrary future locales without hardcoded language lists', () => {
  assert.deepEqual(resolveLocaleCandidates('?lang=ko', ['ja-JP']), ['ko', 'ja-jp', 'ja', 'en']);
  assert.deepEqual(resolveLocaleCandidates('?lang=zh-CN', ['en-US']), ['zh-cn', 'zh', 'en-us', 'en']);
  assert.deepEqual(resolveLocaleCandidates('', ['fr-FR', 'de']), ['fr-fr', 'fr', 'de', 'en']);
  assert.deepEqual(resolveLocaleCandidates('', []), ['en']);
  assert.equal(resolveLocale('?lang=es-MX', ['ja-JP']), 'es-mx');
});

test('loadLocaleBundle dynamically loads any available third locale and falls back to en SSoT', async () => {
  const virtualFiles = {
    'https://example.test/locales/en.json': { hello: 'Hello', onlyEn: 'English fallback' },
    'https://example.test/locales/ko.json': { hello: '안녕하세요' }
  };
  const fakeFetch = async (url) => {
    const key = String(url);
    if (key in virtualFiles) {
      return { ok: true, status: 200, json: async () => virtualFiles[key] };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const koBundle = await loadLocaleBundle(['ko-KR', 'ko', 'en'], 'https://example.test/locales/', fakeFetch);
  assert.equal(koBundle.locale, 'ko');
  assert.equal(koBundle.t('hello'), '안녕하세요');
  assert.equal(koBundle.t('onlyEn'), 'English fallback');

  const missingBundle = await loadLocaleBundle(['fr-FR', 'fr', 'en'], 'https://example.test/locales/', fakeFetch);
  assert.equal(missingBundle.locale, 'en');
  assert.equal(missingBundle.t('hello'), 'Hello');
});

test('getNestedValue resolves dot-separated keys safely', () => {
  const dict = { a: { b: { c: 'hello' }, num: 42 } };
  assert.equal(getNestedValue(dict, 'a.b.c'), 'hello');
  assert.equal(getNestedValue(dict, 'a.b.missing'), undefined);
  assert.equal(getNestedValue(dict, 'a.num'), undefined);
  assert.equal(getNestedValue(null, 'a.b.c'), undefined);
});

test('formatMessage interpolates placeholders and preserves missing ones', () => {
  assert.equal(formatMessage('{count} lines', { count: 12 }), '12 lines');
  assert.equal(formatMessage('{cur} / {total}', { cur: '00:05.00', total: '01:00.00' }), '00:05.00 / 01:00.00');
  assert.equal(formatMessage('Hello {name}', {}), 'Hello {name}');
});

test('createTranslator uses primary dictionary and falls back to en SSoT', () => {
  const en = { greeting: 'Hello {name}', onlyInEn: 'Fallback value' };
  const custom = { greeting: 'Bonjour {name}' };
  const t = createTranslator(custom, en);
  assert.equal(t('greeting', { name: 'World' }), 'Bonjour World');
  assert.equal(t('onlyInEn'), 'Fallback value');
  assert.equal(t('completely.missing'), 'completely.missing');
});

test('all locale JSON files under locales/ match locales/en.json (SSoT) keys and placeholders', async () => {
  const localesDir = path.join(repoRoot, 'locales');
  const entries = (await readdir(localesDir)).filter((f) => f.endsWith('.json')).sort();
  assert.ok(entries.includes('en.json'), 'locales/en.json (SSoT) must exist');

  const enDict = JSON.parse(await readFile(path.join(localesDir, 'en.json'), 'utf8'));
  const enKeys = collectLeafKeys(enDict);
  assert.ok(enKeys.length > 0, 'en.json must contain translation keys');

  const placeholderRe = /\{([a-zA-Z0-9_]+)\}/g;

  for (const file of entries) {
    const dict = JSON.parse(await readFile(path.join(localesDir, file), 'utf8'));
    const keys = collectLeafKeys(dict);
    assert.deepEqual(keys, enKeys, `${file} keys must exactly match en.json (SSoT)`);

    for (const key of enKeys) {
      const enVal = getNestedValue(enDict, key);
      const val = getNestedValue(dict, key);
      assert.equal(typeof val, 'string', `${file}[${key}] must be a string`);
      assert.ok(val.trim().length > 0, `${file}[${key}] must not be empty`);

      const enVars = [...enVal.matchAll(placeholderRe)].map((m) => m[1]).sort();
      const vars = [...val.matchAll(placeholderRe)].map((m) => m[1]).sort();
      assert.deepEqual(vars, enVars, `Placeholders mismatch in ${file} at key "${key}"`);
    }
  }
});

test('applyI18nToDocument strips disallowed HTML tags and attributes in data-i18n-html', () => {
  const htmlNode = {
    getAttribute: (name) => (name === 'data-i18n-html' ? 'unsafe' : null),
    innerHTML: ''
  };
  const doc = {
    documentElement: { lang: '' },
    title: '',
    querySelectorAll: (sel) => (sel === '[data-i18n-html]' ? [htmlNode] : [])
  };
  const dict = {
    meta: { title: 'Test' },
    unsafe: 'OK<wbr><strong>Bold</strong><span class="inline-code">code</span><img src="x" onerror="alert(1)"><script>evil()</script>'
  };
  const t = createTranslator(dict, dict);
  applyI18nToDocument(doc, 'en', t);
  assert.doesNotMatch(htmlNode.innerHTML, /<img|<script|onerror/i);
  assert.match(htmlNode.innerHTML, /<wbr>/);
  assert.match(htmlNode.innerHTML, /<strong>Bold<\/strong>/);
  assert.match(htmlNode.innerHTML, /<span class="inline-code">code<\/span>/);
});
