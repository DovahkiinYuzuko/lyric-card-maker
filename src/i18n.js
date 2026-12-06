const DEFAULT_LOCALE = 'en';
const SAFE_LOCALE_TAG_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/;

export function normalizeLocaleTag(raw) {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().replace(/_/g, '-').toLowerCase();
  if (!SAFE_LOCALE_TAG_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

function pushTagWithBase(target, raw) {
  const tag = normalizeLocaleTag(raw);
  if (!tag) return;
  if (!target.includes(tag)) {
    target.push(tag);
  }
  const dashIdx = tag.indexOf('-');
  if (dashIdx > 0) {
    const base = tag.slice(0, dashIdx);
    if (!target.includes(base)) {
      target.push(base);
    }
  }
}

export function resolveLocaleCandidates(search = '', languages = []) {
  const candidates = [];

  if (typeof search === 'string' && search.length > 0) {
    const params = new URLSearchParams(search);
    pushTagWithBase(candidates, params.get('lang'));
  }

  if (Array.isArray(languages)) {
    for (const lang of languages) {
      pushTagWithBase(candidates, lang);
    }
  }

  if (!candidates.includes(DEFAULT_LOCALE)) {
    candidates.push(DEFAULT_LOCALE);
  }

  return candidates;
}

export function resolveLocale(search = '', languages = []) {
  return resolveLocaleCandidates(search, languages)[0];
}

export function getNestedValue(dict, key) {
  if (!dict || typeof dict !== 'object' || typeof key !== 'string' || !key) {
    return undefined;
  }
  const parts = key.split('.');
  let current = dict;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) {
      return undefined;
    }
    current = current[part];
  }
  return typeof current === 'string' ? current : undefined;
}

export function formatMessage(template, params) {
  if (!params || typeof params !== 'object') {
    return template;
  }
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    if (Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined && params[name] !== null) {
      return String(params[name]);
    }
    return match;
  });
}

export function createTranslator(primaryDict, fallbackDict) {
  return (key, params) => {
    const raw = getNestedValue(primaryDict, key) ?? getNestedValue(fallbackDict, key) ?? key;
    return formatMessage(raw, params);
  };
}

export function collectLeafKeys(dict, prefix = '') {
  const keys = [];
  if (!dict || typeof dict !== 'object') {
    return keys;
  }
  for (const [k, v] of Object.entries(dict)) {
    const fullKey = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v, fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys.sort();
}

async function fetchJson(url, fetchImpl) {
  const res = await fetchImpl(url);
  if (!res.ok) {
    throw new Error(`Failed to load locale file: ${url} (${res.status})`);
  }
  return res.json();
}

export async function loadLocaleBundle(
  candidatesOrLocale,
  baseUrl = new URL('../locales/', import.meta.url),
  fetchImpl = globalThis.fetch
) {
  const rawList = Array.isArray(candidatesOrLocale) ? candidatesOrLocale : [candidatesOrLocale];
  const candidates = [];
  for (const item of rawList) {
    pushTagWithBase(candidates, item);
  }
  if (!candidates.includes(DEFAULT_LOCALE)) {
    candidates.push(DEFAULT_LOCALE);
  }

  const fallbackUrl = new URL(`${DEFAULT_LOCALE}.json`, baseUrl);
  const fallbackDict = await fetchJson(fallbackUrl, fetchImpl);

  for (const candidate of candidates) {
    if (candidate === DEFAULT_LOCALE) {
      return {
        locale: DEFAULT_LOCALE,
        t: createTranslator(fallbackDict, fallbackDict),
        primaryDict: fallbackDict,
        fallbackDict
      };
    }
    try {
      const candidateUrl = new URL(`${candidate}.json`, baseUrl);
      const primaryDict = await fetchJson(candidateUrl, fetchImpl);
      return {
        locale: candidate,
        t: createTranslator(primaryDict, fallbackDict),
        primaryDict,
        fallbackDict
      };
    } catch {
      // Try next locale candidate until DEFAULT_LOCALE fallback
    }
  }

  return {
    locale: DEFAULT_LOCALE,
    t: createTranslator(fallbackDict, fallbackDict),
    primaryDict: fallbackDict,
    fallbackDict
  };
}

function sanitizeI18nHtml(raw) {
  const withoutBlockedBlocks = String(raw || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

  return withoutBlockedBlocks.replace(/<\/?[^>]+>/g, (tag) => {
    const normalized = tag.trim();
    if (/^<wbr\s*\/?>$/i.test(normalized)) return '<wbr>';
    if (/^<strong>$/i.test(normalized)) return '<strong>';
    if (/^<\/strong>$/i.test(normalized)) return '</strong>';
    if (/^<span\s+class=(["'])inline-code\1>$/i.test(normalized)) return '<span class="inline-code">';
    if (/^<\/span>$/i.test(normalized)) return '</span>';
    return '';
  });
}

export function applyI18nToDocument(doc, locale, t) {
  doc.documentElement.lang = locale;
  doc.title = t('meta.title');

  doc.querySelectorAll('[data-i18n]').forEach((node) => {
    const key = node.getAttribute('data-i18n');
    if (key) {
      node.textContent = t(key);
    }
  });

  doc.querySelectorAll('[data-i18n-html]').forEach((node) => {
    const key = node.getAttribute('data-i18n-html');
    if (key) {
      node.innerHTML = sanitizeI18nHtml(t(key));
    }
  });

  doc.querySelectorAll('[data-i18n-attr]').forEach((node) => {
    const spec = node.getAttribute('data-i18n-attr');
    if (!spec) return;
    spec.split(';').forEach((pair) => {
      const idx = pair.indexOf(':');
      if (idx <= 0) return;
      const attr = pair.slice(0, idx).trim();
      const key = pair.slice(idx + 1).trim();
      if (attr && key) {
        node.setAttribute(attr, t(key));
      }
    });
  });
}
