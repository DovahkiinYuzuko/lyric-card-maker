import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCustomFontFamilyName,
  stripFontFileExtension,
  dedupeAndSortLocalFonts,
  filterLocalFonts,
  loadCustomFontFromBuffer,
  buildLocalFontSourceCandidates,
  loadLocalFontByName,
  queryAvailableLocalFonts
} from '../src/font-loader.js';

test('buildCustomFontFamilyName and stripFontFileExtension produce safe identifiers and display labels', () => {
  assert.equal(buildCustomFontFamilyName(1), 'lcm-custom-font-1');
  assert.equal(buildCustomFontFamilyName(42), 'lcm-custom-font-42');
  assert.equal(stripFontFileExtension('NotoSansJP-Bold.otf'), 'NotoSansJP-Bold');
  assert.equal(stripFontFileExtension('my.font.woff2'), 'my.font');
  assert.equal(stripFontFileExtension('PlainName'), 'PlainName');
});

test('dedupeAndSortLocalFonts deduplicates by family preferring Regular style and sorts alphabetically', () => {
  const input = [
    { family: 'Zebra', fullName: 'Zebra Bold', style: 'Bold', postscriptName: 'Zebra-Bold' },
    { family: 'Arial', fullName: 'Arial Italic', style: 'Italic', postscriptName: 'Arial-Italic' },
    { family: 'Arial', fullName: 'Arial', style: 'Regular', postscriptName: 'ArialMT' },
    { family: 'Meiryo', fullName: 'Meiryo Bold', style: 'Bold', postscriptName: 'Meiryo-Bold' },
    { family: '', fullName: 'Broken', style: 'Regular', postscriptName: 'Broken' }
  ];
  const result = dedupeAndSortLocalFonts(input);
  assert.deepEqual(result.map((f) => f.family), ['Arial', 'Meiryo', 'Zebra']);
  assert.equal(result[0].style, 'Regular');
  assert.equal(result[0].postscriptName, 'ArialMT');
});

test('filterLocalFonts filters case-insensitively and returns full list on blank query', () => {
  const fonts = [
    { family: 'BIZ UDPGothic', fullName: 'BIZ UDPGothic Regular' },
    { family: 'Noto Sans JP', fullName: 'Noto Sans JP Regular' },
    { family: 'Yu Mincho', fullName: 'Yu Mincho Regular' }
  ];
  assert.equal(filterLocalFonts(fonts, '   ').length, 3);
  assert.deepEqual(filterLocalFonts(fonts, 'noto').map((f) => f.family), ['Noto Sans JP']);
  assert.deepEqual(filterLocalFonts(fonts, 'MINCHO').map((f) => f.family), ['Yu Mincho']);
  assert.deepEqual(filterLocalFonts(fonts, 'nonexistent'), []);
});

test('loadCustomFontFromBuffer loads FontFace, adds it to fontSet, and supports dispose', async () => {
  const added = [];
  const deleted = [];
  class FakeFontFace {
    constructor(family, source) {
      this.family = family;
      this.source = source;
      this.loaded = false;
    }
    async load() {
      this.loaded = true;
      return this;
    }
  }
  const fakeFontSet = {
    add(face) { added.push(face); },
    delete(face) { deleted.push(face); }
  };

  const buf = new Uint8Array([1, 2, 3]).buffer;
  const handle = await loadCustomFontFromBuffer({
    buffer: buf,
    family: 'lcm-custom-font-7',
    fontFaceCtor: FakeFontFace,
    fontSet: fakeFontSet
  });

  assert.equal(handle.family, 'lcm-custom-font-7');
  assert.equal(added.length, 1);
  assert.equal(added[0].loaded, true);

  handle.dispose();
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0], added[0]);
});

test('queryAvailableLocalFonts rejects when unsupported and returns sorted fonts when available', async () => {
  await assert.rejects(
    () => queryAvailableLocalFonts({ queryLocalFontsFn: null }),
    /unsupported/i
  );

  const list = await queryAvailableLocalFonts({
    queryLocalFontsFn: async () => [
      { family: 'B Font', style: 'Regular', fullName: 'B Font', postscriptName: 'BFont' },
      { family: 'A Font', style: 'Regular', fullName: 'A Font', postscriptName: 'AFont' }
    ]
  });
  assert.deepEqual(list.map((f) => f.family), ['A Font', 'B Font']);
});

test('buildLocalFontSourceCandidates orders postscriptName, fullName, family and deduplicates/sanitizes', () => {
  const candidates = buildLocalFontSourceCandidates({
    family: 'Corporate Logo ver3',
    fullName: 'Corporate Logo Medium ver3',
    postscriptName: 'Corporate-Logo-Medium-ver3'
  });
  assert.deepEqual(candidates, [
    'Corporate-Logo-Medium-ver3',
    'Corporate Logo Medium ver3',
    'Corporate Logo ver3'
  ]);

  const deduped = buildLocalFontSourceCandidates({
    family: '  "Bad\\Name"\n ',
    fullName: 'BadName',
    postscriptName: ''
  });
  assert.deepEqual(deduped, ['BadName']);
  assert.deepEqual(buildLocalFontSourceCandidates(null), []);
});

test('loadLocalFontByName falls through rejected local() candidates, registers first match, and returns null if all fail', async () => {
  const attempted = [];
  const added = [];
  const deleted = [];
  class PartialLocalFontFace {
    constructor(family, source) {
      this.family = family;
      this.source = source;
      attempted.push(source);
    }
    async load() {
      if (this.source === 'local("Corporate Logo Medium ver3")') {
        return this;
      }
      throw new Error('Not found');
    }
  }
  const fakeFontSet = {
    add(face) { added.push(face); },
    delete(face) { deleted.push(face); }
  };

  const handle = await loadLocalFontByName({
    family: 'lcm-custom-font-11',
    localNames: ['Corporate-Logo-Medium-ver3', 'Corporate Logo Medium ver3', 'Corporate Logo ver3'],
    fontFaceCtor: PartialLocalFontFace,
    fontSet: fakeFontSet
  });

  assert.ok(handle);
  assert.equal(handle.family, 'lcm-custom-font-11');
  assert.equal(handle.matchedLocalName, 'Corporate Logo Medium ver3');
  assert.deepEqual(attempted, [
    'local("Corporate-Logo-Medium-ver3")',
    'local("Corporate Logo Medium ver3")'
  ]);
  assert.equal(added.length, 1);

  handle.dispose();
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0], added[0]);

  const allFail = await loadLocalFontByName({
    family: 'lcm-custom-font-12',
    localNames: ['MissingA', 'MissingB'],
    fontFaceCtor: PartialLocalFontFace,
    fontSet: fakeFontSet
  });
  assert.equal(allFail, null);
});
