import { createLogger } from './logger.js';

const defaultLogger = createLogger('font-loader');

export function buildCustomFontFamilyName(seq) {
  const safeNum = Number.isFinite(seq) && seq >= 0 ? Math.floor(seq) : 0;
  return `lcm-custom-font-${safeNum}`;
}

export function stripFontFileExtension(filename) {
  const raw = String(filename || '').trim();
  if (!raw) return 'Custom Font';
  return raw.replace(/\.(?:ttf|otf|woff2?|ttc)$/i, '') || raw;
}

function getStylePriority(style) {
  const s = String(style || '').trim().toLowerCase();
  if (s === 'regular' || s === 'normal' || s === 'book' || s === 'medium') return 0;
  if (s === '' || s === 'standard') return 1;
  return 2;
}

export function dedupeAndSortLocalFonts(fontDataList) {
  const byFamily = new Map();
  if (!fontDataList) return [];

  for (const item of fontDataList) {
    if (!item || typeof item.family !== 'string') continue;
    const family = item.family.trim();
    if (!family) continue;

    const entry = {
      family,
      fullName: typeof item.fullName === 'string' && item.fullName.trim() ? item.fullName.trim() : family,
      style: typeof item.style === 'string' ? item.style.trim() : '',
      postscriptName: typeof item.postscriptName === 'string' ? item.postscriptName.trim() : '',
      raw: item
    };

    const existing = byFamily.get(family);
    if (!existing || getStylePriority(entry.style) < getStylePriority(existing.style)) {
      byFamily.set(family, entry);
    }
  }

  return Array.from(byFamily.values()).sort((a, b) =>
    a.family.localeCompare(b.family, undefined, { sensitivity: 'base' })
  );
}

export function filterLocalFonts(fonts, query) {
  if (!Array.isArray(fonts)) return [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [...fonts];
  return fonts.filter((item) => {
    const fam = String(item.family || '').toLowerCase();
    const full = String(item.fullName || '').toLowerCase();
    return fam.includes(q) || full.includes(q);
  });
}

export async function loadCustomFontFromBuffer({
  buffer,
  family,
  fontFaceCtor = typeof FontFace === 'function' ? FontFace : null,
  fontSet = typeof document !== 'undefined' && document.fonts
    ? document.fonts
    : (typeof self !== 'undefined' && self.fonts ? self.fonts : null)
} = {}) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength === 0) {
    throw new Error('Font buffer is empty or invalid');
  }
  if (!family || typeof family !== 'string') {
    throw new Error('Font family name is required');
  }
  if (typeof fontFaceCtor !== 'function' || !fontSet || typeof fontSet.add !== 'function') {
    throw new Error('FontFace API is unsupported in this environment');
  }

  const face = new fontFaceCtor(family, buffer);
  const loaded = await face.load();
  fontSet.add(loaded);

  return {
    face: loaded,
    family,
    dispose() {
      if (typeof fontSet.delete === 'function') {
        try {
          fontSet.delete(loaded);
        } catch (_e) {
          // ignore
        }
      }
    }
  };
}

function sanitizeCssLocalName(name) {
  return String(name || '').replace(/["\\\r\n]/g, '').trim();
}

export function buildLocalFontSourceCandidates(item) {
  if (!item || typeof item !== 'object') return [];
  const rawList = [item.postscriptName, item.fullName, item.family];
  const seen = new Set();
  const result = [];
  for (const raw of rawList) {
    const clean = sanitizeCssLocalName(raw);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export async function loadLocalFontByName({
  family,
  localNames,
  fontFaceCtor = typeof FontFace === 'function' ? FontFace : null,
  fontSet = typeof document !== 'undefined' && document.fonts
    ? document.fonts
    : (typeof self !== 'undefined' && self.fonts ? self.fonts : null)
} = {}) {
  if (!family || typeof family !== 'string') {
    throw new Error('Font family name is required');
  }
  if (!Array.isArray(localNames) || localNames.length === 0) {
    return null;
  }
  if (typeof fontFaceCtor !== 'function' || !fontSet || typeof fontSet.add !== 'function') {
    return null;
  }

  for (const rawName of localNames) {
    const clean = sanitizeCssLocalName(rawName);
    if (!clean) continue;
    try {
      const face = new fontFaceCtor(family, `local("${clean}")`);
      const loaded = await face.load();
      fontSet.add(loaded);
      return {
        face: loaded,
        family,
        matchedLocalName: clean,
        dispose() {
          if (typeof fontSet.delete === 'function') {
            try {
              fontSet.delete(loaded);
            } catch (_e) {
              // ignore
            }
          }
        }
      };
    } catch (_err) {
      // Try next local() candidate
    }
  }
  return null;
}

export function isLocalFontAccessSupported(globalObj = globalThis) {
  return Boolean(globalObj && typeof globalObj.queryLocalFonts === 'function');
}

export async function queryAvailableLocalFonts({
  queryLocalFontsFn = typeof globalThis !== 'undefined' && typeof globalThis.queryLocalFonts === 'function'
    ? () => globalThis.queryLocalFonts()
    : null,
  logger = defaultLogger
} = {}) {
  logger.enter('queryAvailableLocalFonts');
  if (typeof queryLocalFontsFn !== 'function') {
    const err = new Error('Local Font Access API is unsupported');
    logger.failure('queryAvailableLocalFonts', err);
    throw err;
  }

  try {
    const rawList = await queryLocalFontsFn();
    const sorted = dedupeAndSortLocalFonts(rawList);
    logger.success('queryAvailableLocalFonts', { count: sorted.length });
    return sorted;
  } catch (err) {
    logger.failure('queryAvailableLocalFonts', err);
    throw err;
  }
}
