export function formatTimeShort(sec) {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor((safe - Math.floor(safe)) * 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export function formatSrtTime(sec) {
  const msTotal = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 1000));
  const h = Math.floor(msTotal / 3600000);
  const m = Math.floor((msTotal % 3600000) / 60000);
  const s = Math.floor((msTotal % 60000) / 1000);
  const ms = msTotal % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function decodeLrcBytes(input) {
  const bytes = input instanceof Uint8Array
    ? input
    : new Uint8Array(input || new ArrayBuffer(0));
  try {
    const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
    return { text: utf8Decoder.decode(bytes), encoding: 'utf-8' };
  } catch {
    const sjisDecoder = new TextDecoder('shift-jis', { fatal: false });
    return { text: sjisDecoder.decode(bytes), encoding: 'shift-jis' };
  }
}

export function parseLrc(rawText, lastDurSec = 4) {
  const safeLastDur = Number.isFinite(lastDurSec) && lastDurSec > 0 ? lastDurSec : 4;
  const lines = String(rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  let offsetMs = 0;
  let title = 'lyrics';
  const timeTagRe = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const inlineTagRe = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

  // Pass 1: Extract metadata tags regardless of position in file
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const offsetMatch = trimmed.match(/^\[offset:\s*([+-]?\d+)\s*\]$/i);
    if (offsetMatch) {
      offsetMs = parseInt(offsetMatch[1], 10) || 0;
      continue;
    }
    const tiMatch = trimmed.match(/^\[ti:\s*(.+?)\s*\]$/i);
    if (tiMatch) {
      title = tiMatch[1].replace(/[\\/:*?"<>|]/g, '_').trim() || 'lyrics';
    }
  }

  // Pass 2: Parse timestamped lyric lines with final offsetMs applied
  const rawEntries = [];
  let seq = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^\[[a-zA-Z]+:.*\]$/.test(trimmed)) continue;

    const matches = [...trimmed.matchAll(timeTagRe)];
    if (matches.length === 0) continue;

    const rawLyric = trimmed
      .replace(timeTagRe, '')
      .replace(inlineTagRe, '')
      .replace(/^[ \t]+/, '')
      .trimEnd();
    const textOnly = rawLyric.trim() ? rawLyric : '';

    for (const m of matches) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      let frac = 0;
      if (m[3]) {
        frac = m[3].length === 3
          ? parseInt(m[3], 10) / 1000
          : m[3].length === 2
            ? parseInt(m[3], 10) / 100
            : parseInt(m[3], 10) / 10;
      }
      const t = Math.max(0, min * 60 + sec + frac + offsetMs / 1000);
      rawEntries.push({ start: t, keyMs: Math.round(t * 1000), text: textOnly, seq: seq++ });
    }
  }

  rawEntries.sort((a, b) => (a.start - b.start) || (a.seq - b.seq));

  // Group entries sharing the exact same timestamp (ms precision)
  const grouped = [];
  for (const entry of rawEntries) {
    const prev = grouped[grouped.length - 1];
    if (prev && prev.keyMs === entry.keyMs) {
      if (entry.text) {
        prev.texts.push(entry.text);
      }
    } else {
      grouped.push({
        start: entry.start,
        keyMs: entry.keyMs,
        texts: entry.text ? [entry.text] : []
      });
    }
  }

  const cues = [];
  for (let i = 0; i < grouped.length; i++) {
    const cur = grouped[i];
    const next = grouped[i + 1];
    if (cur.texts.length === 0) continue;
    const end = next ? next.start : cur.start + safeLastDur;
    cues.push({
      id: cues.length + 1,
      start: cur.start,
      end,
      text: cur.texts.join('\n')
    });
  }

  const maxEnd = cues.length > 0 ? cues[cues.length - 1].end : 10;
  return { cues, title, totalDuration: Math.max(4, maxEnd) };
}
