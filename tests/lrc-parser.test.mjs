import test from 'node:test';
import assert from 'node:assert/strict';

import { parseLrc, decodeLrcBytes, formatTimeShort, formatSrtTime } from '../src/lrc-parser.js';

test('formatTimeShort and formatSrtTime format boundaries accurately', () => {
  assert.equal(formatTimeShort(0), '00:00.00');
  assert.equal(formatTimeShort(65.43), '01:05.43');
  assert.equal(formatTimeShort(-5), '00:00.00');

  assert.equal(formatSrtTime(0), '00:00:00,000');
  assert.equal(formatSrtTime(3661.25), '01:01:01,250');
  assert.equal(formatSrtTime(-1), '00:00:00,000');
});

test('parseLrc applies [offset:...] placed at the end of the file to every lyric line', () => {
  const lrc = [
    '[ti:Sample Song]',
    '[00:02.00]First line',
    '[00:05.50]Second line',
    '[offset:+1500]'
  ].join('\n');

  const result = parseLrc(lrc, 4.0);
  assert.equal(result.title, 'Sample Song');
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].start, 3.5);
  assert.equal(result.cues[0].end, 7.0);
  assert.equal(result.cues[1].start, 7.0);
  assert.equal(result.cues[1].end, 11.0);
});

test('parseLrc uses the last [offset:...] tag when multiple exist and clamps negative timestamps to 0', () => {
  const lrc = [
    '[offset:+2000]',
    '[00:01.00]Early line',
    '[00:04.00]Later line',
    '[offset:-1500]'
  ].join('\n');

  const result = parseLrc(lrc, 3.0);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].start, 0);
  assert.equal(result.cues[1].start, 2.5);
});

test('parseLrc merges multiple lines sharing the same timestamp with newline instead of collapsing to 0.1s', () => {
  const lrc = [
    '[00:10.00]Original lyric',
    '[00:10.00]Translated lyric',
    '[00:15.00]Next lyric'
  ].join('\n');

  const result = parseLrc(lrc, 4.0);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].text, 'Original lyric\nTranslated lyric');
  assert.equal(result.cues[0].start, 10.0);
  assert.equal(result.cues[0].end, 15.0);
  assert.equal(result.cues[1].text, 'Next lyric');
});

test('parseLrc ends previous cue cleanly on an empty timestamp line (instrumental break)', () => {
  const lrc = [
    '[00:05.00]Before break',
    '[00:08.50]',
    '[00:14.00]After break'
  ].join('\n');

  const result = parseLrc(lrc, 4.0);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].start, 5.0);
  assert.equal(result.cues[0].end, 8.5);
  assert.equal(result.cues[1].start, 14.0);
  assert.equal(result.cues[1].end, 18.0);
});

test('parseLrc keeps non-empty text when a timestamp has both lyric and empty line', () => {
  const lrc = [
    '[00:10.00]',
    '[00:10.00]Visible line',
    '[00:14.00]Next line'
  ].join('\n');

  const result = parseLrc(lrc, 4.0);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].text, 'Visible line');
  assert.equal(result.cues[0].end, 14.0);
});

test('decodeLrcBytes decodes valid UTF-8 and falls back to Shift_JIS (CP932) without garbling', () => {
  const utf8Bytes = new TextEncoder().encode('[00:01.00]日本語テスト');
  const utf8Res = decodeLrcBytes(utf8Bytes.buffer);
  assert.equal(utf8Res.encoding, 'utf-8');
  assert.equal(utf8Res.text, '[00:01.00]日本語テスト');

  // Shift_JIS (CP932) bytes for "[00:01.00]歌詞" -> 歌詞 = 0x89 0xCC 0x8E 0x8C
  const sjisBytes = new Uint8Array([
    0x5b, 0x30, 0x30, 0x3a, 0x30, 0x31, 0x2e, 0x30, 0x30, 0x5d,
    0x89, 0xcc, 0x8e, 0x8c
  ]);
  const sjisRes = decodeLrcBytes(sjisBytes.buffer);
  assert.equal(sjisRes.encoding, 'shift-jis');
  assert.equal(sjisRes.text, '[00:01.00]歌詞');
});

test('parseLrc prevents cue overlap for sub-100ms gaps and defaults non-finite lastDurSec', () => {
  const lrc = [
    '[00:01.00]Line A',
    '[00:01.05]Line B'
  ].join('\n');

  const result = parseLrc(lrc);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0].start, 1.0);
  assert.equal(result.cues[0].end, 1.05);
  assert.ok(result.cues[0].end <= result.cues[1].start);
  assert.ok(Number.isFinite(result.cues[1].end) && result.cues[1].end > result.cues[1].start);
  assert.ok(Number.isFinite(result.totalDuration) && result.totalDuration >= result.cues[1].end);
});

test('issue-9.1: parseLrc preserves leading fullwidth space indent while trimming ASCII delimiter spaces and treating whitespace-only lines as breaks', () => {
  const lrc = [
    '[00:01.00]\u3000\u3000\u3000あいうえお 次の言葉です',
    '[00:05.00] \u3000半角区切り後の全角字下げ\u3000',
    '[00:09.00]   半角区切りのみの行  ',
    '[00:13.00]\u3000\u3000',
    '[00:18.00]間奏あけの歌詞'
  ].join('\n');

  const result = parseLrc(lrc, 4.0);
  assert.equal(result.cues.length, 4);
  assert.equal(result.cues[0].text, '\u3000\u3000\u3000あいうえお 次の言葉です');
  assert.equal(result.cues[1].text, '\u3000半角区切り後の全角字下げ');
  assert.equal(result.cues[2].text, '半角区切りのみの行');
  assert.equal(result.cues[2].end, 13.0);
  assert.equal(result.cues[3].text, '間奏あけの歌詞');
});
