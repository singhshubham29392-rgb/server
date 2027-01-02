// Toonix (toonix.bond) catalog and stream resolver.
// Catalog comes from the public /movies and /tv-shows pages. Playback resolves
// the signed hydrax API on the episode/watch page into direct video URLs.

const TOONIX_BASE = 'https://toonix.bond';
const TOONIX_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';
const CATALOG_TTL_MS = 30 * 60 * 1000;
const SHOW_TTL_MS = 15 * 60 * 1000;
const STREAM_TTL_MS = 2 * 60 * 1000;

export const TOONIX_SOURCE = 'toonix.bond';
export const TOONIX_ORIGIN = TOONIX_BASE;

const cache = new Map();

function cacheGet(key) {
  const entry = cache.get(key);
  if (entry && entry.expires > Date.now()) return entry.value;
  return null;
}

function cacheSet(key, value, ttlMs) {
  cache.set(key, { value, expires: Date.now() + ttlMs });
  if (cache.size > 250) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
}

function cleanFlight(html) {
  return String(html || '')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u0027/gi, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\//g, '/');
}

function decodeHtml(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function fetchText(url, timeoutMs = 5000, attempt = 0) {
  try {
    const r = await fetch(url, {
      headers: {
        'User-Agent': TOONIX_UA,
        Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
    if (!r.ok) throw Error('Toonix HTTP ' + r.status);
    return r.text();
  } catch (e) {
    if (attempt < 1 && !String(e?.message || '').includes('HTTP 4')) {
      await new Promise((res) => setTimeout(res, 200));
      return fetchText(url, timeoutMs, attempt + 1);
    }
    throw e;
  }
}

export function titleFromSlug(slug) {
  return String(slug || '')
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// Parses the card objects embedded in the Next.js pages.
export function parseToonixCards(html) {
  const text = cleanFlight(html);
  const rows = [];
  const seen = new Set();
  const re =
    /\{"slug":"([^"]+)","href":"(\/(?:title|show)\/[^"]+)","poster":"([^"]*)","title":"((?:[^"\\]|\\.)*)","year":("[^"]*"|\d+|\$undefined),"type":"([^"]+)","category":"([^"]+)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const slug = m[1];
    const href = m[2];
    const poster = decodeHtml(m[3]);
    const title = decodeHtml(m[4].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
    const rawYear = String(m[5] || '').replace(/"/g, '');
    const year = /^\d{4}$/.test(rawYear) ? rawYear : '';
    const type = String(m[6] || '').toUpperCase();
    const rawCategory = String(m[7] || '').toUpperCase();
    const isShow = href.startsWith('/show/') || type === 'SHOW';
    if (!slug || !title) continue;
    const key = `${isShow ? 'show' : 'movie'}:${slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const tail = text.slice(re.lastIndex, re.lastIndex + 500);
    let genres = [];
    const gm = tail.match(/"genres":\[([^\]]*)\]/);
    if (gm) {
      genres = gm[1]
        .split(',')
        .map((x) => decodeHtml(x.trim().replace(/^"|"$/g, '')))
        .filter(Boolean);
    }
    const category = rawCategory.includes('ANIME') ? 'anime' : 'cartoon';
    rows.push({
      id: `tx:${isShow ? 'show' : 'movie'}:${slug}`,
      slug,
      title,
      kind: isShow ? 'cartoon' : 'movie',
      category,
      poster,
      source: TOONIX_SOURCE,
      page: `${TOONIX_BASE}${isShow ? `/show/${slug}` : `/title/${slug}`}`,
      year,
      releaseDate: '',
      genres,
      region: category === 'anime' ? 'Japan' : '',
      language: category === 'anime' ? 'ja' : '',
      popularity: 0,
      rating: 0,
      overview: '',
      mediaType: isShow ? 'tv' : 'movie',
    });
  }
  return rows;
}

let catalogPending = null;

export async function catalog() {
  const cached = cacheGet('catalog');
  if (cached) return cached;
  if (catalogPending) return catalogPending;
  catalogPending = (async () => {
    try {
      const [moviesHtml, showsHtml] = await Promise.all([
        fetchText(`${TOONIX_BASE}/movies`, 6000).catch(() => ''),
        fetchText(`${TOONIX_BASE}/tv-shows`, 6000).catch(() => ''),
      ]);
      const byId = new Map();
      for (const row of [
        ...parseToonixCards(moviesHtml),
        ...parseToonixCards(showsHtml),
      ]) {
        if (!row.id) continue;
        if (!byId.has(row.id)) byId.set(row.id, row);
      }
      const rows = [...byId.values()];
      if (rows.length > 0) cacheSet('catalog', rows, CATALOG_TTL_MS);
      return rows;
    } catch {
      return [];
    } finally {
      catalogPending = null;
    }
  })();
  return catalogPending;
}

export function parseToonixId(id) {
  const m = /^tx:(movie|show):(.+)$/.exec(String(id || ''));
  if (!m) return null;
  return { type: m[1], slug: m[2] };
}

export function itemIsToonix(item) {
  const id = String(item?.id || '');
  const source = String(item?.source || '').toLowerCase();
  const page = String(item?.page || '').toLowerCase();
  return (
    id.startsWith('tx:') ||
    source.includes('toonix') ||
    page.includes('toonix.bond')
  );
}

export function parseToonixPage(url) {
  let u;
  try {
    u = new URL(String(url || '').trim());
  } catch {
    return null;
  }
  if (u.hostname.replace(/^www\./i, '').toLowerCase() !== 'toonix.bond') {
    return null;
  }
  const parts = u.pathname.split('/').filter(Boolean);
  if (parts[0] === 'show' && parts[1]) {
    return {
      type: 'show',
      slug: decodeURIComponent(parts[1]),
      season: Math.max(0, Number(parts[2]) || 1),
      episode: Math.max(1, Number(parts[3]) || 1),
    };
  }
  if ((parts[0] === 'watch' || parts[0] === 'title') && parts[1]) {
    return {
      type: 'movie',
      slug: decodeURIComponent(parts[1]),
      season: 1,
      episode: 1,
    };
  }
  return null;
}

export function normalizeToonixStreamUrl(raw, hosts = []) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return '';
  }
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    (u.port && u.port !== '443')
  ) {
    return '';
  }
  const h = u.hostname.toLowerCase();
  const trustedHost = hosts.some((x) => {
    try {
      return new URL(x).hostname.toLowerCase() === h;
    } catch {
      return false;
    }
  });
  if (h === 'toonix.bond') {
    return u.pathname.startsWith('/api/stream/s/') ? u.href : '';
  }
  if (!trustedHost && !/^(?:v\d+\.)?hlsfast[a-z0-9-]*\.workers\.dev$/i.test(h)) {
    return '';
  }
  return u.href;
}

// Seasons listed on the show page.
export async function showInfo(slug) {
  const key = `show:${slug}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  let seasons = [];
  let firstEpisode = null;
  try {
    const html = cleanFlight(
      await fetchText(`${TOONIX_BASE}/show/${encodeURIComponent(slug)}`, 8000)
    );
    const nums = new Set();
    const re = new RegExp(
      `/show/${escapeRegExp(slug)}/(\\d+)(?:/(\\d+))?`,
      'g'
    );
    let m;
    while ((m = re.exec(html)) !== null) {
      const s = Number(m[1]);
      if (!Number.isFinite(s) || s < 0) continue;
      nums.add(s);
      if (m[2] && !firstEpisode) {
        firstEpisode = { season: s, episode: Number(m[2]) || 1 };
      }
    }
    seasons = [...nums]
      .sort((a, b) => a - b)
      .map((season) => ({
        season,
        name: `Season ${season}`,
        episodeCount: 0,
      }));
  } catch {}
  const value = { seasons, firstEpisode };
  if (seasons.length > 0) cacheSet(key, value, SHOW_TTL_MS);
  return value;
}

export async function seasonEpisodes(slug, season) {
  const key = `eps:${slug}:${season}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  const html = cleanFlight(
    await fetchText(
      `${TOONIX_BASE}/show/${encodeURIComponent(slug)}/${season}`,
      8000
    )
  );
  const byEp = new Map();
  const re = /href="(\/show\/([^"/]+)\/(\d+)\/(\d+))"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (decodeURIComponent(m[2]) !== slug) continue;
    if (Number(m[3]) !== season) continue;
    const ep = Number(m[4]);
    if (!Number.isFinite(ep) || ep < 1 || byEp.has(ep)) continue;
    byEp.set(ep, {
      season,
      episode: ep,
      url: `${TOONIX_BASE}${m[1]}`,
      name: `Episode ${ep}`,
    });
  }
  const list = [...byEp.values()].sort((a, b) => a.episode - b.episode);
  if (list.length > 0) {
    cacheSet(key, list, SHOW_TTL_MS);
    // Keep the cached show list episode counts in sync.
    const showKey = `show:${slug}`;
    const info = cacheGet(showKey);
    if (info && Array.isArray(info.seasons)) {
      const found = info.seasons.find((s) => s.season === season);
      if (found && !found.episodeCount) found.episodeCount = list.length;
    }
  }
  return list;
}

const streamPending = new Map();

// Resolves one watch page to direct streams (hydrax) plus the embed fallback.
// Uses single-flight deduplication so 100s of concurrent viewers share 1 fetch.
export async function resolveStream(target, { timeoutMs = 5000 } = {}) {
  if (!target || !target.slug) {
    return { streams: [], qualities: [], embedUrl: '', pageUrl: '' };
  }
  const pageUrl =
    target.type === 'movie'
      ? `${TOONIX_BASE}/watch/${encodeURIComponent(target.slug)}`
      : `${TOONIX_BASE}/show/${encodeURIComponent(target.slug)}/${
          target.season || 1
        }/${target.episode || 1}`;
  const key = `stream:${pageUrl}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  if (streamPending.has(key)) return streamPending.get(key);

  const task = resolveStreamUncached(pageUrl, key, timeoutMs).finally(() => {
    streamPending.delete(key);
  });
  streamPending.set(key, task);
  return task;
}

async function resolveStreamUncached(pageUrl, key, timeoutMs) {

  const html = cleanFlight(await fetchText(pageUrl, timeoutMs));
  const hyd = html.match(/"src":"(\/api\/hydrax\/[^"]+)"/);
  const emb = html.match(/"embedSrc":"(\/api\/embed\/[^"]+)"/);
  const ra = html.match(/"key":"ra","src":"(\/api\/stream\/[^"]+)"/);
  const legacy = html.match(/"legacySrc":"(https:[^"]+)"/);
  const legacyUrl = legacy
    ? normalizeToonixStreamUrl(legacy[1].replace(/&amp;/g, '&'))
    : '';
  const direct = [];
  const hls = [];
  const qualities = [];
  let hosts = [];

  if (hyd) {
    try {
      const r = await fetch(TOONIX_BASE + hyd[1], {
        headers: {
          'User-Agent': TOONIX_UA,
          Accept: 'application/json, text/plain, */*',
          Referer: pageUrl,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (r.ok) {
        const json = await r.json();
        hosts = Array.isArray(json?.hosts) ? json.hosts : [];
        const list = Array.isArray(json?.qualities) ? [...json.qualities] : [];
        list.sort(
          (a, b) => (parseInt(b?.label, 10) || 0) - (parseInt(a?.label, 10) || 0)
        );
        for (const q of list) {
          const src = normalizeToonixStreamUrl(q?.src, hosts);
          if (!src || direct.includes(src)) continue;
          direct.push(src);
          qualities.push({ label: String(q?.label || ''), src, type: 'mp4' });
        }
      }
    } catch {}
  }

  // Language versions from the /api/stream provider (HLS). Prefer Hindi.
  const versions = [];
  const vre = /\{"label":"((?:[^"\\]|\\.)*)","src":"(\/api\/stream\/[^"]+)"\}/g;
  let vm;
  while ((vm = vre.exec(html)) !== null) {
    const label = String(vm[1] || '').trim();
    const src = normalizeToonixStreamUrl(`${TOONIX_BASE}${vm[2]}`);
    if (!src || versions.some((v) => v.src === src)) continue;
    versions.push({ label, src });
  }
  const raSrc =
    ra && normalizeToonixStreamUrl(`${TOONIX_BASE}${ra[1]}`);
  const sortedVersions = versions.sort((a, b) => {
    const rank = (label) => {
      const l = label.toLowerCase();
      if (l === 'hindi' || l.startsWith('hindi ')) return 0;
      if (l.includes('hindi')) return 1;
      if (l.includes('english') || l.includes('japanese') || l.includes('jpn')) return 2;
      return 3;
    };
    return rank(a.label) - rank(b.label);
  });
  for (const v of sortedVersions) {
    if (!hls.includes(v.src)) {
      hls.push(v.src);
      qualities.push({ label: v.label, src: v.src, type: 'hls' });
    }
  }
  if (raSrc && !hls.includes(raSrc)) {
    hls.push(raSrc);
    qualities.push({ label: 'HLS', src: raSrc, type: 'hls' });
  }

  // Direct MP4 streams are the most reliable. Legacy and ra HLS follow.
  const streams = [
    ...direct,
    ...(legacyUrl ? [legacyUrl] : []),
    ...hls,
  ].filter((u, i, arr) => arr.indexOf(u) === i);
  if (legacyUrl) {
    qualities.push({ label: 'Legacy', src: legacyUrl, type: 'legacy' });
  }
  const embedUrl = emb ? `${TOONIX_BASE}${emb[1]}` : '';
  const value = {
    pageUrl,
    streams,
    hls,
    direct,
    legacyUrl,
    qualities,
    embedUrl,
    hosts,
  };
  if (streams.length > 0 || embedUrl) cacheSet(key, value, STREAM_TTL_MS);
  return value;
}

// Title details from the public Toonix page (description, genres, images).
export async function pageDetails(target) {
  const slug = target?.slug;
  if (!slug) return null;
  const type = target.type === 'movie' ? 'movie' : 'show';
  const key = `details:${type}:${slug}`;
  const cached = cacheGet(key);
  if (cached) return cached;
  try {
    const url =
      type === 'movie'
        ? `${TOONIX_BASE}/title/${encodeURIComponent(slug)}`
        : `${TOONIX_BASE}/show/${encodeURIComponent(slug)}`;
    const html = await fetchText(url, 7000);
    const metaDesc =
      html.match(/<meta[^>]*name="description"[^>]*content="([^"]*)"/i) ||
      html.match(/<meta[^>]*content="([^"]*)"[^>]*name="description"/i);
    let overview = metaDesc ? decodeHtml(metaDesc[1]) : '';
    if (/^toonix is a clean, fast streaming platform/i.test(overview)) {
      overview = '';
    }
    const para = html.match(/<p class="[^"]*max-w-2xl[^"]*"[^>]*>([\s\S]*?)<\/p>/i);
    if (para) {
      const text = decodeHtml(para[1].replace(/<[^>]+>/g, ''));
      if (text.length >= 8) overview = text;
    }
    const genres = [];
    const gre = /<span[^>]*class="[^"]*bg-white\/10[^"]*"[^>]*>([^<]+)<\/span>/gi;
    let gm;
    while ((gm = gre.exec(html)) !== null) {
      const g = decodeHtml(gm[1]);
      if (g && !genres.includes(g)) genres.push(g);
    }
    let title = '';
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    if (h1) title = decodeHtml(h1[1].replace(/<[^>]+>/g, ' '));
    let year = '';
    const h1Pos = html.indexOf('<h1');
    if (h1Pos >= 0) {
      const ym = html.slice(h1Pos, h1Pos + 600).match(/\b(19|20)\d{2}\b/);
      if (ym) year = ym[0];
    }
    title = title.replace(/\s*\(\s*\d{4}\s*\)\s*$/, '').trim();
    const imgs = [...html.matchAll(/(https:\/\/image\.tmdb\.org\/t\/p\/[^"'\s]+)/g)].map(
      (m) => m[1]
    );
    const backdrop = imgs.find((u) => u.includes('/original/')) || '';
    const poster = imgs.find((u) => !u.includes('/original/')) || '';
    const value = { title, overview, genres, year, poster, backdrop };
    if (value.overview || value.genres.length > 0 || value.poster) {
      cacheSet(key, value, SHOW_TTL_MS);
    }
    return value;
  } catch {
    return null;
  }
}

export function clearToonixCache() {
  cache.clear();
}
