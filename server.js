import express from 'express';
import { AsyncCache } from './async_cache.js';
import { installLiveRoutes } from './live.js';
import admin from 'firebase-admin';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { load } from 'cheerio';
import * as Room from './room_engine.js';
import * as Toonix from './toonix.js';

const ROOM_CONFIG = Room.roomConfig();

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ limit: '1mb', extended: true }));

app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*');
  res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.set('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

const ADMIN = (process.env.ADMIN_EMAIL || 'singhshubham29392@gmail.com').toLowerCase();
const HELLO_ANIME_SOURCE = 'https://helloanime.in/';
const ANIMOSTREAM_SOURCE = 'https://www.animostream.xyz/';
const DEFAULT = {
  sources: ['https://vidrift.net/'],
  ads: [],
  order: ['movie', 'series', 'anime'],
  priority: [],
  hidden: [],
};

// Streaming servers used by MovieDeck for movies and series. Each provider
// accepts TMDB ids. Playback order matches https://moviedeck.xyz/script.js.
const MOVIEDECK_SERVERS = [
  {
    key: 'vidgold',
    host: 'VidGold',
    movie: (id) => `https://player.vidgold.net/embed/movie/${id}`,
    tv: (id, s, e) => `https://player.vidgold.net/embed/tv/${id}/${s}/${e}`,
  },
  {
    key: 'vidfast',
    host: 'VidFast',
    reportsProgress: true,
    movie: (id) => `https://vidfast.vc/movie/${id}?autoPlay=true`,
    tv: (id, s, e) => `https://vidfast.vc/tv/${id}/${s}/${e}?autoPlay=true`,
  },
  {
    key: 'vidlink',
    host: 'VidLink',
    reportsProgress: true,
    movie: (id) => `https://vidlink.pro/movie/${id}?autoplay=true&primaryColor=ffffff`,
    tv: (id, s, e) => `https://vidlink.pro/tv/${id}/${s}/${e}?autoplay=true&primaryColor=ffffff`,
  },
  {
    key: 'xpass',
    host: 'Xpass',
    movie: (id) => `https://play.xpass.top/e/movie/${id}`,
    tv: (id, s, e) => `https://play.xpass.top/e/tv/${id}/${s}/${e}`,
  },
  {
    key: 'vidrock',
    host: 'VidRock',
    movie: (id) => `https://vidrock.net/embed/movie/${id}?autoplay=true`,
    tv: (id, s, e) => `https://vidrock.net/embed/tv/${id}/${s}/${e}?autoplay=true&nextbutton=false&episodeselector=false`,
  },
  {
    key: 'vidnest',
    host: 'VidNest',
    movie: (id) => `https://vidnest.fun/movie/${id}`,
    tv: (id, s, e) => `https://vidnest.fun/tv/${id}/${s}/${e}`,
  },
  {
    key: 'primesrc',
    host: 'PrimeSrc',
    movie: (id) => `https://primesrc.me/embed/movie?tmdb=${id}`,
    tv: (id, s, e) => `https://primesrc.me/embed/tv?tmdb=${id}&season=${s}&episode=${e}`,
  },
  {
    key: 'vidrift',
    host: 'VidRift',
    downloads: true,
    movie: (id) => `https://embed.vidrift.net/embed/movie/${id}?download=1`,
    tv: (id, s, e) => `https://embed.vidrift.net/embed/tv/${id}/${s}/${e}?download=1`,
  },
  {
    key: 'vidapi',
    host: 'VidAPI',
    movie: (id) => `https://vaplayer.ru/embed/movie/${id}`,
    tv: (id, s, e) => `https://vaplayer.ru/embed/tv/${id}/${s}/${e}`,
  },
  {
    key: 'vidstuck',
    host: 'VidStuck',
    movie: (id) => `https://vidstuck.cc/embed/movie/${id}`,
    tv: (id, s, e) => `https://vidstuck.cc/embed/tv/${id}/${s}/${e}`,
  },
  {
    key: 'vidmario',
    host: 'VidMario',
    movie: (id) => `https://player.vidmario.net/embed/movie/${id}`,
    tv: (id, s, e) => `https://player.vidmario.net/embed/tv/${id}/${s}/${e}`,
  },
];
const DEFAULT_MOVIEDECK_SERVER = MOVIEDECK_SERVERS[0].key;
const HELLO_ANIME_API = 'https://blakiteapi.xyz/api/getAllAnime.php';
const HELLO_ANIME_EMBED_BASE = 'https://blakiteapi.xyz/embed/';

let initPromise;
let refreshPromise = null;
let syncPromise = null;

function host(x) {
  try {
    return new URL(x).hostname;
  } catch {
    return '';
  }
}

const tmdbCache = new AsyncCache(300, 60000);

async function fetchTmdb(path, params = {}) {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey) return null;
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set('api_key', apiKey);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  return tmdbCache.get(url.toString(), async () => {
    const r = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(12000),
    });
    if (!r.ok) throw Error('TMDB HTTP ' + r.status);
    return r.json();
  });
}

async function fetchTmdbSearch(query, mediaType, page = 1) {
  return fetchTmdb(`/search/${mediaType}`, {
    query,
    page,
    include_adult: false,
  });
}

const TMDB_GENRE_NAMES = {
  28: 'Action',
  12: 'Adventure',
  16: 'Animation',
  35: 'Comedy',
  80: 'Crime',
  99: 'Documentary',
  18: 'Drama',
  10751: 'Family',
  14: 'Fantasy',
  36: 'History',
  27: 'Horror',
  10402: 'Music',
  9648: 'Mystery',
  10749: 'Romance',
  878: 'Sci-Fi',
  53: 'Thriller',
  10752: 'War',
  37: 'Western',
  10759: 'Action & Adventure',
  10765: 'Sci-Fi & Fantasy',
  10768: 'War & Politics',
};

function tmdbRowFromItem(item, mediaType) {
  const title = item.title || item.name || '';
  const tmdbId = String(item.id || '');
  const isMovie = mediaType === 'movie';
  const isAnime =
    !isMovie &&
    (item.origin_country || []).includes('JP') &&
    (item.genre_ids || []).includes(16);
  const year = (item.release_date || item.first_air_date || '').slice(0, 4);
  const language = item.original_language || '';
  return {
    id: `tmdb:${mediaType}:${tmdbId}`,
    title,
    kind: isMovie ? 'movie' : isAnime ? 'cartoon' : 'series',
    category: isMovie
      ? 'movie'
      : isAnime
      ? 'anime'
      : language === 'ko'
      ? 'kdrama'
      : 'tv',
    genres: (item.genre_ids || [])
      .map((id) => TMDB_GENRE_NAMES[id])
      .filter(Boolean),
    region: (item.origin_country || [])[0] || 'Other',
    language,
    year,
    releaseDate: item.release_date || item.first_air_date || '',
    popularity: Number(item.popularity) || 0,
    rating: Number(item.vote_average) || 0,
    overview: item.overview || '',
    poster: item.poster_path
      ? `https://image.tmdb.org/t/p/w500${item.poster_path}`
      : '',
    source: 'vidrift.net',
    page: isMovie
      ? `https://embed.vidrift.net/embed/movie/${tmdbId}`
      : `https://embed.vidrift.net/embed/tv/${tmdbId}/1/1`,
    tmdbId,
    mediaType: isMovie ? 'movie' : 'tv',
  };
}

function tmdbSearchRows(json, mediaType) {
  return (json?.results || []).map((item) => tmdbRowFromItem(item, mediaType));
}

function dedupeSources(sources) {
  return [...DEFAULT.sources];
}

function resolveRtdbUrl(serviceAccount) {
  if (process.env.FIREBASE_DATABASE_URL) return process.env.FIREBASE_DATABASE_URL;
  const pid = serviceAccount?.project_id || process.env.FIREBASE_PROJECT_ID || 'databse-b5449';
  return `https://${pid}-default-rtdb.firebaseio.com`;
}

export async function init() {
  if (!admin.apps.length) {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) throw Error('Missing FIREBASE_SERVICE_ACCOUNT_JSON');
    const sa = JSON.parse(raw);
    admin.initializeApp({
      credential: admin.credential.cert(sa),
      databaseURL: resolveRtdbUrl(sa),
    });
  }

  const rtdb = admin.database();
  const settingsRef = rtdb.ref('settings/main');

  try {
    await settingsRef.transaction((settings) => {
      let current = settings || { ...DEFAULT };
      current.sources = dedupeSources(current.sources);
      if (!Array.isArray(current.order) || current.order.length === 0) {
        current.order = DEFAULT.order;
      }
      return current;
    });
  } catch {}

  try {
    const u = await admin.auth().getUserByEmail(ADMIN);
    if (!u.customClaims?.admin) {
      await admin.auth().setCustomUserClaims(u.uid, { ...(u.customClaims || {}), admin: true });
    }
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
  }

  return rtdb;
}

const rtdb = () => {
  initPromise ||= init();
  return initPromise.then(() => admin.database());
};

async function publicHttps(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) {
      return false;
    }
    const ips = await dns.lookup(u.hostname, { all: true });
    return (
      ips.length > 0 &&
      ips.every(
        ({ address: a }) =>
          !a.startsWith('127.') &&
          !a.startsWith('10.') &&
          !a.startsWith('192.168.') &&
          !a.startsWith('169.254.') &&
          !/^172\.(1[6-9]|2[0-9]|3[01])\./.test(a) &&
          a !== '::1' &&
          !a.startsWith('fe80:') &&
          !a.startsWith('fc') &&
          !a.startsWith('fd')
      )
    );
  } catch {
    return false;
  }
}

const cfgCache = new AsyncCache(1, 60 * 1000);

async function cfg() {
  return cfgCache.get('main', async () => {
    const d = await rtdb();
    const s = await d.ref('settings/main').get();
    const val = s.exists() ? s.val() : {};
    const cleanSources = dedupeSources(val.sources);
    return {
      ...DEFAULT,
      ...val,
      sources: cleanSources,
      ads: Array.isArray(val.ads) ? val.ads : [],
      order: Array.isArray(val.order) ? val.order : DEFAULT.order,
      priority: Array.isArray(val.priority) ? val.priority : [],
      hidden: Array.isArray(val.hidden) ? val.hidden : [],
      kinds: val.kinds && typeof val.kinds === 'object' ? val.kinds : {},
    };
  });
}

function allowedWithSources(url, sources) {
  try {
    const u = new URL(url);
    const hostU = u.hostname.toLowerCase().replace(/^www\./, '');
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      (!u.port || u.port === '443') &&
      sources.some((x) => {
        const hostX = host(x).toLowerCase().replace(/^www\./, '');
        return (
          hostX === hostU ||
          hostU.endsWith('.' + hostX) ||
          hostX.endsWith('.' + hostU) ||
          (hostX.includes('helloanime') && hostU.includes('blakite')) ||
          (hostX.includes('blakite') && hostU.includes('helloanime'))
        );
      })
    );
  } catch {
    return false;
  }
}

async function allowed(url, sourceList) {
  const sources = sourceList || (await cfg()).sources;
  return (await publicHttps(url)) && allowedWithSources(url, sources);
}

async function fetchHtml(url, sourceList, attempt = 0, timeoutMs = 12000) {
  if (!(await allowed(url, sourceList))) throw Error('Source URL not allowed');
  try {
    const isJson = url.endsWith('.json') || url.includes('getAllAnime.php') || url.includes('/feeds/posts/');
    const isHelloAnime = url.includes('helloanime.in') || url.includes('blakiteapi.xyz');
    const isAnimoStream = url.includes('animostream.xyz');

    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
      Accept: isJson
        ? 'application/json, text/plain, */*'
        : 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      Origin: isHelloAnime
        ? 'https://helloanime.in'
        : isAnimoStream
        ? 'https://www.animostream.xyz'
        : undefined,
      Referer: isHelloAnime
        ? 'https://helloanime.in/'
        : isAnimoStream
        ? 'https://www.animostream.xyz/'
        : undefined,
    };

    const r = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'manual',
    });
    if (r.status >= 300 && r.status < 400) {
      const next = new URL(r.headers.get('location'), url).href;
      if (!(await allowed(next, sourceList))) throw Error('External redirect blocked');
      return fetchHtml(next, sourceList, 0, timeoutMs);
    }
    if (!r.ok) throw Error('Source HTTP ' + r.status);
    return (await r.text()).slice(0, 5000000);
  } catch (e) {
    if (
      attempt < 2 &&
      !String(e.message || '').includes('blocked') &&
      !String(e.message || '').includes('not allowed') &&
      !String(e.message || '').includes('HTTP 404')
    ) {
      await new Promise((res) => setTimeout(res, 250 * (attempt + 1)));
      return fetchHtml(url, sourceList, attempt + 1, timeoutMs);
    }
    throw e;
  }
}

function parseLinks(html, base) {
  const out = [];
  try {
    const json = JSON.parse(html);
    if (json && json.feed && Array.isArray(json.feed.entry)) {
      for (const entry of json.feed.entry) {
        const title = entry.title?.$t || '';
        const link = entry.link?.find((l) => l.rel === 'alternate')?.href || '';
        let poster = entry.media$thumbnail?.url || '';
        if (poster) {
          poster = poster.replace(/\/s\d+(-c)?\//, '/s500/');
        }
        if (link && title) {
          out.push({ page: link, title, poster });
        }
      }
      return out;
    }
    if (json && json.success && json.data) {
      for (const groupKey of ['movies', 'series', 'dramas']) {
        const group = json.data[groupKey] || {};
        for (const item of Object.values(group)) {
          if (!item || !item.title) continue;
          const tmdbId = item.tmdbId || '';
          const anilistId =
            item.anilistId || item.aniListId || item.anilist_id || item.anilist || '';
          if (!tmdbId && !anilistId) continue;
          const isMovie = item.type === 'Movie';
          const pageUrl = anilistId && !tmdbId
            ? `https://helloanime.in/anilist/${encodeURIComponent(anilistId)}`
            : isMovie
            ? `https://helloanime.in/streaming.html?id=${encodeURIComponent(item.tmdbId)}&type=Movie`
            : `https://helloanime.in/streaming.html?id=${encodeURIComponent(item.tmdbId)}&type=${encodeURIComponent(item.type || 'Series')}&s=1&episode=1`;
          const poster = item.IMAGES?.poster || item.IMAGES?.backdrop || '';
          out.push({
            page: pageUrl,
            title: item.title,
            poster,
            tmdbId,
            anilistId,
            mediaType:
              String(item.type || '').toLowerCase() === 'anime' ||
              anilistId
                ? 'anime'
                : isMovie
                ? 'movie'
                : 'tv',
          });
        }
      }
      return out;
    }
    if (Array.isArray(json)) {
      for (const item of json) {
        if (item && item.slug && item.title) {
          out.push({
            page: new URL(`/anime/${item.slug}`, base).href,
            title: item.title,
            poster: item.poster ? new URL(item.poster, base).href : '',
          });
        }
      }
      return out;
    }
  } catch {}

  const $ = load(html);
  $('a[href]').each((_, el) => {
    const a = $(el);
    const im = a.find('img').first();
    const title = (a.attr('title') || im.attr('alt') || a.text()).trim().replace(/\s+/g, ' ');
    const poster = im.attr('data-src') || im.attr('data-lazy-src') || im.attr('src') || '';
    try {
      out.push({
        page: new URL(a.attr('href'), base).href,
        title,
        poster: poster ? new URL(poster, base).href : '',
      });
    } catch {}
  });
  return out;
}

function isCatalogPath(pathname, sourceUrl = '') {
  const p = pathname.toLowerCase();
  if (sourceUrl.includes('9anime')) {
    return /^\/anime\/[^/]+/.test(p) && !p.startsWith('/anime/list-mode');
  }
  if (sourceUrl.includes('animostream')) {
    return p.endsWith('.html') || p.includes('/search/label/');
  }
  if (sourceUrl.includes('helloanime')) {
    return p.includes('streaming.html') || p.startsWith('/anilist/');
  }
  return (
    ['/watch/', '/series/', '/movie/', '/anime/', '/episode/', '/streaming'].some((x) => p.includes(x)) ||
    /-episode-\d+/.test(p) ||
    p.endsWith('.html')
  );
}

function isEpisodePath(pathname) {
  const p = pathname.toLowerCase();
  return (
    p.includes('/watch/') ||
    p.includes('/episode/') ||
    /-episode-\d+/.test(p) ||
    /\/ep-\d+/.test(p)
  );
}

function extractEpisodeNumber(url) {
  const m = url.match(/(?:episode[-/]|ep[-/])(\d+)/i);
  return m ? Number(m[1]) : null;
}

export function extractEpisodesFromHtml(html, baseUrl, allowedSources) {
  const $ = load(html);
  const baseHost = host(baseUrl);
  const candidates = [];

  const listAnchors = $('.eplister a[href]');
  if (listAnchors.length > 0) {
    listAnchors.each((_, el) => {
      const href = $(el).attr('href');
      if (!href) return;
      try {
        const resolved = new URL(href, baseUrl).href;
        const u = new URL(resolved);
        if (u.protocol === 'https:' && u.hostname === baseHost && isEpisodePath(u.pathname)) {
          candidates.push(resolved);
        }
      } catch {}
    });
  }

  if (candidates.length === 0) {
    for (const link of parseLinks(html, baseUrl)) {
      try {
        const u = new URL(link.page);
        if (
          u.protocol === 'https:' &&
          (!allowedSources || allowedSources.some((s) => host(s) === u.hostname)) &&
          isEpisodePath(u.pathname) &&
          link.page !== baseUrl
        ) {
          candidates.push(link.page);
        }
      } catch {}
    }
  }

  const unique = [...new Set(candidates)];
  if (unique.length >= 2) {
    const firstNum = extractEpisodeNumber(unique[0]);
    const lastNum = extractEpisodeNumber(unique[unique.length - 1]);
    if (firstNum !== null && lastNum !== null && firstNum > lastNum) {
      unique.reverse();
    }
  }
  return unique;
}

function crawlUrlsForSource(source) {
  const origin = new URL(source).origin;
  const h = host(source).toLowerCase();
  if (h.includes('animostream')) {
    return [
      `${origin}/feeds/posts/default?alt=json&max-results=500`,
      `${origin}/feeds/posts/default?alt=json&max-results=500&start-index=501`,
    ];
  }
  if (h.includes('helloanime') || h.includes('blakite')) {
    return ['https://blakiteapi.xyz/api/getAllAnime.php'];
  }
  if (h.includes('multimovies')) {
    const urls = [source, `${origin}/genre/anime-series`, `${origin}/genre/anime-movies`];
    for (let p = 1; p <= 15; p++) {
      urls.push(p === 1 ? `${origin}/movies` : `${origin}/movies?page=${p}`);
      urls.push(p === 1 ? `${origin}/series` : `${origin}/series?page=${p}`);
    }
    for (const q of [
      'harry potter',
      'avengers',
      'spider',
      'batman',
      'marvel',
      'fast',
      'john wick',
      'jurassic',
      'transformers',
      'x-men',
      'pirates',
      'lord of the rings',
      'naruto',
      'one piece',
      'dragon ball',
    ]) {
      urls.push(`${origin}/search?q=${encodeURIComponent(q)}`);
    }
    return urls;
  }
  if (h.includes('hdplay4u')) {
    const urls = [source];
    for (let p = 1; p <= 8; p++) {
      urls.push(`${origin}/?type=movie&page=${p}`);
      urls.push(`${origin}/?type=series&page=${p}`);
    }
    return urls;
  }
  if (h.includes('9anime')) {
    const urls = [`${origin}/most-popular/`];
    for (let p = 1; p <= 15; p++) {
      urls.push(p === 1 ? `${origin}/anime/` : `${origin}/anime/?page=${p}`);
    }
    return urls;
  }
  return [source];
}

function deepCrawlUrlsForSource(source) {
  const origin = new URL(source).origin;
  const h = host(source).toLowerCase();
  if (h.includes('animostream')) {
    const urls = [];
    for (let start = 1; start <= 2000; start += 500) {
      urls.push(`${origin}/feeds/posts/default?alt=json&max-results=500&start-index=${start}`);
    }
    return urls;
  }
  if (h.includes('helloanime') || h.includes('blakite')) {
    return ['https://blakiteapi.xyz/api/getAllAnime.php'];
  }
  if (h.includes('multimovies')) {
    const urls = [source, `${origin}/genre/anime-series`, `${origin}/genre/anime-movies`];
    for (let p = 1; p <= 350; p++) {
      urls.push(`${origin}/movies?page=${p}`);
    }
    for (let p = 1; p <= 200; p++) {
      urls.push(`${origin}/series?page=${p}`);
    }
    for (let p = 1; p <= 30; p++) {
      urls.push(`${origin}/genre/anime-series?page=${p}`);
      urls.push(`${origin}/genre/anime-movies?page=${p}`);
    }
    return [...new Set(urls)];
  }
  if (h.includes('hdplay4u')) {
    const urls = [source];
    for (let p = 1; p <= 100; p++) {
      urls.push(`${origin}/?type=movie&page=${p}`);
      urls.push(`${origin}/?type=series&page=${p}`);
    }
    return urls;
  }
  if (h.includes('9anime')) {
    const urls = [`${origin}/most-popular/`];
    for (let p = 1; p <= 120; p++) {
      urls.push(p === 1 ? `${origin}/anime/` : `${origin}/anime/?page=${p}`);
    }
    return urls;
  }
  return [...new Set(crawlUrlsForSource(source))];
}

function searchUrlForSource(source, query) {
  const origin = new URL(source).origin;
  const q = encodeURIComponent(query);
  const h = host(source).toLowerCase();
  if (h.includes('animostream')) return `${origin}/search?q=${q}`;
  if (h.includes('helloanime') || h.includes('blakite')) return 'https://blakiteapi.xyz/api/getAllAnime.php';
  if (h.includes('multimovies')) return `${origin}/search?q=${q}`;
  if (h.includes('hdplay4u')) return `${origin}/?q=${q}`;
  if (h.includes('9anime')) return `${origin}/?s=${q}`;
  return `${origin}/?s=${q}`;
}

function buildTitleRecord(link, source, existing = {}) {
  let pageUrl = link.page;
  let p = new URL(pageUrl).pathname.toLowerCase();
  if (p.startsWith('/movie/') && source.includes('multimovies')) {
    pageUrl = pageUrl.replace('/movie/', '/watch/movie/');
    p = new URL(pageUrl).pathname.toLowerCase();
  }
  const id = crypto.createHash('sha256').update(pageUrl).digest('hex').slice(0, 24);
  const isCartoon =
    host(source) === 'animostream.xyz' ||
    host(source) === 'helloanime.in' ||
    host(source) === 'blakiteapi.xyz' ||
    source.includes('kartoons') ||
    source.includes('9anime') ||
    p.includes('/anime/');
  const isSeries =
    p.includes('/series/') || p.includes('/episode/') || /-episode-\d+/.test(p);
  const kind = isCartoon ? 'cartoon' : isSeries ? 'series' : 'movie';
  let tmdbId = '';
  let anilistId = '';
  let mediaType = '';
  try {
    const page = new URL(pageUrl);
    tmdbId = page.searchParams.get('id') || '';
    const type = page.searchParams.get('type')?.toLowerCase() || '';
    mediaType =
      type === 'movie'
        ? 'movie'
        : type === 'drama' || type === 'series'
        ? 'tv'
        : '';
  } catch {}
  tmdbId = link.tmdbId || tmdbId;
  anilistId = link.anilistId || '';
  mediaType = link.mediaType || mediaType;
  return {
    ...existing,
    page: pageUrl,
    title: link.title,
    poster: link.poster,
    id,
    source: host(source),
    kind,
    tmdbId: tmdbId || existing.tmdbId || '',
    anilistId: anilistId || existing.anilistId || '',
    mediaType: mediaType || existing.mediaType || '',
  };
}

function vidriftEmbedUrl(item) {
  const anilistId = String(item?.anilistId || '').trim();
  if (item?.mediaType === 'anime' && anilistId) {
    return `https://embed.vidrift.net/embed/anilist/${encodeURIComponent(anilistId)}/1`;
  }
  const tmdbId = String(item?.tmdbId || '').trim();
  if (!tmdbId) return '';
  const mediaType =
    item?.mediaType ||
    (String(item?.kind || '').toLowerCase() === 'movie' ? 'movie' : 'tv');
  if (mediaType === 'movie') {
    return `https://embed.vidrift.net/embed/movie/${encodeURIComponent(tmdbId)}`;
  }
  return `https://embed.vidrift.net/embed/tv/${encodeURIComponent(tmdbId)}/1/1`;
}

function isVidriftEmbedUrl(value) {
  try {
    const u = new URL(value);
    return (
      u.protocol === 'https:' &&
      ['embed.vidrift.net', 'embed.vidrift.in'].includes(u.hostname) &&
      u.pathname.startsWith('/embed/')
    );
  } catch {
    return false;
  }
}

function vidriftPageForItem(item) {
  const page = String(item?.page || '').trim();
  if (isVidriftEmbedUrl(page)) return page;
  return vidriftEmbedUrl(item);
}

function parseTmdbPublicId(id) {
  const match = /^tmdb:(movie|tv):(\d+)$/.exec(String(id || ''));
  if (!match) return null;
  return { mediaType: match[1], tmdbId: match[2] };
}

function parseHelloAnimeId(id) {
  const m = /^ha:(movie|tv):(\d+)$/.exec(String(id || ''));
  return m ? { mediaType: m[1], tmdbId: m[2] } : null;
}

function getMovieDeckServer(key) {
  const found = MOVIEDECK_SERVERS.find((s) => s.key === String(key || ''));
  return found || MOVIEDECK_SERVERS[0];
}

function itemTmdbId(item) {
  const direct = String(item?.tmdbId || '').trim();
  if (direct) return direct;
  const parsed = parseTmdbPublicId(item?.id);
  if (parsed) return parsed.tmdbId;
  const ha = parseHelloAnimeId(item?.id);
  if (ha) return ha.tmdbId;
  try {
    const id = new URL(String(item?.page || '')).searchParams.get('id');
    if (id && /^\d+$/.test(id)) return id;
  } catch {}
  return '';
}

function itemMediaType(item) {
  const mt = String(item?.mediaType || '').toLowerCase();
  if (mt === 'movie' || mt === 'tv') return mt;
  if (mt === 'series' || mt === 'drama') return 'tv';
  if (mt === 'anime') return String(item?.kind || '').toLowerCase() === 'movie' ? 'movie' : 'tv';
  const parsed = parseTmdbPublicId(item?.id) || parseHelloAnimeId(item?.id);
  if (parsed) return parsed.mediaType;
  if (String(item?.kind || '').toLowerCase() === 'movie') return 'movie';
  return 'tv';
}

function itemIsAnime(item) {
  const cat = String(item?.category || '').toLowerCase();
  const mt = String(item?.mediaType || '').toLowerCase();
  const src = String(item?.source || '').toLowerCase();
  const page = String(item?.page || '').toLowerCase();
  return (
    cat === 'anime' ||
    mt === 'anime' ||
    src.includes('helloanime') ||
    src.includes('blakite') ||
    page.includes('helloanime.in') ||
    page.includes('blakiteapi.xyz')
  );
}

function helloAnimeEmbedForItem(item, season = 1, episode = 1) {
  const tmdbId = itemTmdbId(item);
  if (!tmdbId) return '';
  if (itemMediaType(item) === 'movie') {
    return `${HELLO_ANIME_EMBED_BASE}${encodeURIComponent(tmdbId)}`;
  }
  return `${HELLO_ANIME_EMBED_BASE}${encodeURIComponent(tmdbId)}/${season}-${episode}`;
}

function movieDeckUrlForItem(item, serverKey, season = 1, episode = 1) {
  const server = getMovieDeckServer(serverKey);
  const tmdbId = itemTmdbId(item);
  if (!tmdbId) return '';
  return itemMediaType(item) === 'movie'
    ? server.movie(tmdbId)
    : server.tv(tmdbId, season, episode);
}

let helloAnimeCache = null;
let helloAnimePending = null;

async function fetchHelloAnimeCatalog() {
  if (helloAnimeCache && helloAnimeCache.expires > Date.now()) return helloAnimeCache;
  if (helloAnimePending) return helloAnimePending;
  helloAnimePending = (async () => {
    try {
      const r = await fetch(HELLO_ANIME_API, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
          Accept: 'application/json, text/plain, */*',
          Referer: 'https://helloanime.in/',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!r.ok) return null;
      const j = await r.json();
      const groups = j?.data || {};
      const rows = [];
      for (const [groupKey, mediaType] of [
        ['movies', 'movie'],
        ['series', 'tv'],
      ]) {
        const group = groups[groupKey] || {};
        for (const entry of Object.values(group)) {
          if (!entry || !entry.tmdbId || !entry.title) continue;
          const isMovie = mediaType === 'movie';
          const rawTitle = String(entry.title).trim();
          const title =
            rawTitle.replace(/\s*\((?:[^()]*dubbed)\)\s*$/i, '').trim() || rawTitle;
          const meta = entry.TMDB_DATA || {};
          const seasonMap =
            entry.seasons && typeof entry.seasons === 'object' ? entry.seasons : {};
          const seasons = !isMovie
            ? Object.values(seasonMap)
                .map((s) => ({
                  season: Number(s.seasonNumber) || 0,
                  name: `Season ${Number(s.seasonNumber) || 0}`,
                  episodeCount: Number(s.totalEpisodes) || 0,
                }))
                .filter((s) => s.season >= 0 && s.episodeCount > 0)
                .sort((a, b) => a.season - b.season)
            : [];
          rows.push({
            id: `ha:${mediaType}:${entry.tmdbId}`,
            title,
            kind: 'cartoon',
            category: 'anime',
            poster: entry.IMAGES?.poster || entry.IMAGES?.backdrop || '',
            backdrop: entry.IMAGES?.backdrop || '',
            overview: meta.synopsis || '',
            rating: Number(meta.rating) || 0,
            year: String(meta.releaseDate || '').slice(0, 4),
            releaseDate: meta.releaseDate || '',
            genres: Array.isArray(meta.genres) ? meta.genres.filter(Boolean) : [],
            region: 'Japan',
            language: 'ja',
            popularity: Number(meta.rating) || 0,
            tmdbId: String(entry.tmdbId),
            mediaType,
            source: 'helloanime.in',
            page: helloAnimeEmbedForItem({ tmdbId: entry.tmdbId, mediaType }, 1, 1),
            seasons,
          });
        }
      }
      helloAnimeCache = { value: rows, expires: Date.now() + 10 * 60 * 1000 };
      return helloAnimeCache;
    } catch {
      return null;
    } finally {
      helloAnimePending = null;
    }
  })();
  return helloAnimePending;
}

async function helloAnimeCatalogRows(c, isAdminUser) {
  const cache = await fetchHelloAnimeCatalog();
  if (!cache?.value?.length) return [];
  const map = {};
  for (const row of cache.value) map[row.id] = row;
  return formatCatalogRows(map, c, isAdminUser);
}

// ---------------------------------------------------------------------------
// Toonix (toonix.bond) anime and cartoon catalog / playback
// ---------------------------------------------------------------------------

function isLegacyAnimeRow(row) {
  const source = String(row?.source || '').toLowerCase();
  return source.includes('helloanime') || source.includes('blakite');
}

function itemIsToonix(item) {
  return Toonix.itemIsToonix(item);
}

function mixToonixRows(rows) {
  const shows = rows.filter((r) => r.kind === 'cartoon');
  const movies = rows.filter((r) => r.kind !== 'cartoon');
  const out = [];
  const len = Math.max(shows.length, movies.length);
  for (let i = 0; i < len; i++) {
    if (i < shows.length) out.push(shows[i]);
    if (i < movies.length) out.push(movies[i]);
  }
  return out;
}

async function toonixCatalogRows(c, isAdminUser) {
  const rows = await Toonix.catalog();
  if (!rows || rows.length === 0) return [];
  const hidden = new Set(Array.isArray(c?.hidden) ? c.hidden : []);
  const clean = rows
    .filter((row) => isAdminUser || !hidden.has(row.id))
    .map((row) => {
      const out = {
        id: row.id,
        title: row.title,
        kind: row.kind,
        category: row.category,
        poster: row.poster || '',
        source: row.source || Toonix.TOONIX_SOURCE,
        page: row.page || '',
      };
      for (const key of [
        'genres',
        'region',
        'language',
        'year',
        'releaseDate',
        'popularity',
        'rating',
        'overview',
        'tmdbId',
        'mediaType',
      ]) {
        if (row[key] !== undefined && row[key] !== null && row[key] !== '') {
          out[key] = row[key];
        }
      }
      return out;
    });
  return mixToonixRows(clean);
}

async function resolveToonixItem(id) {
  const parsed = Toonix.parseToonixId(id);
  if (!parsed) return null;
  const rows = await Toonix.catalog();
  const found = rows.find((r) => r.id === String(id));
  if (found) return found;
  const isShow = parsed.type === 'show';
  const slug = parsed.slug;
  return {
    id: String(id),
    slug,
    title: Toonix.titleFromSlug(slug),
    kind: isShow ? 'cartoon' : 'movie',
    category: 'cartoon',
    poster: '',
    source: Toonix.TOONIX_SOURCE,
    page: `${Toonix.TOONIX_ORIGIN}${isShow ? '/show/' : '/title/'}${slug}`,
    genres: [],
    year: '',
    releaseDate: '',
    overview: '',
    region: '',
    language: '',
    rating: 0,
    popularity: 0,
    mediaType: isShow ? 'tv' : 'movie',
  };
}

const STREAM_SIGN_SECRET =
  process.env.STREAM_SIGN_SECRET ||
  process.env.FIREBASE_WEB_API_KEY ||
  crypto.randomBytes(24).toString('hex');

function signStreamPayload(payload) {
  return crypto
    .createHmac('sha256', STREAM_SIGN_SECRET)
    .update(payload)
    .digest('base64url');
}

function streamPlayerUrlFor(req, urls, item, hosts = [], embedUrl = '', qualities = []) {
  const safeHosts = Array.isArray(hosts)
    ? hosts.filter((h) => typeof h === 'string' && h.startsWith('https://')).slice(0, 12)
    : [];
  const valid = (urls || [])
    .map((u) => Toonix.normalizeToonixStreamUrl(u, safeHosts))
    .filter(Boolean)
    .slice(0, 6);
  const safeEmbed =
    typeof embedUrl === 'string' && /^https:\/\/toonix\.bond\/api\/embed\//i.test(embedUrl)
      ? embedUrl
      : '';
  if (valid.length === 0 && !safeEmbed) return '';
  const base = (process.env.PUBLIC_BASE_URL || requestOrigin(req)).replace(/\/+$/, '');
  if (!base) return '';
  const labelMap = new Map();
  if (Array.isArray(qualities)) {
    for (const q of qualities) {
      if (q && typeof q.src === 'string' && q.label) {
        labelMap.set(q.src, String(q.label).slice(0, 24));
      }
    }
  }
  const labels = valid.map((u, idx) => labelMap.get(u) || `Server ${idx + 1}`);
  const params = new URLSearchParams({
    urls: JSON.stringify(valid),
    labels: JSON.stringify(labels),
  });
  const sigParts = [JSON.stringify(valid)];
  if (safeHosts.length > 0) {
    const hostsJson = JSON.stringify(safeHosts);
    params.set('hosts', hostsJson);
    sigParts.push(hostsJson);
  }
  if (safeEmbed) {
    params.set('embed', safeEmbed);
    sigParts.push(safeEmbed);
  }
  if (safeHosts.length > 0 || safeEmbed) {
    params.set('sig', signStreamPayload(sigParts.join('|')));
  }
  if (item?.poster) params.set('poster', item.poster);
  if (item?.title) params.set('title', item.title);
  return `${base}/stream-player?${params.toString()}`;
}

async function buildToonixPlayInfo(req, item, requestedEpisode, requestedSeason) {
  const base = Toonix.parseToonixId(item.id) || Toonix.parseToonixPage(item.page);
  if (!base) return null;
  const slug = base.slug;
  const isMovie = base.type === 'movie';
  const seasons = [];
  const episodes = [];
  const episodeInfo = {};
  let target = null;
  const requestedPage = Toonix.parseToonixPage(requestedEpisode || '');
  if (isMovie) {
    target = { type: 'movie', slug, season: 1, episode: 1 };
  } else {
    const info = await Toonix.showInfo(slug);
    const wanted = Number(requestedSeason);
    let activeSeason =
      Number.isFinite(wanted) && wanted >= 0
        ? wanted
        : requestedPage && requestedPage.slug === slug
        ? requestedPage.season
        : info.seasons.find((s) => s.season >= 1)?.season ??
          info.firstEpisode?.season ??
          1;
    if (
      requestedPage &&
      requestedPage.type === 'show' &&
      requestedPage.slug === slug
    ) {
      activeSeason = requestedPage.season;
      target = requestedPage;
    }
    let eps = [];
    try {
      eps = await Toonix.seasonEpisodes(slug, activeSeason);
    } catch {}
    const firstEp = info.firstEpisode;
    if (eps.length === 0 && firstEp && firstEp.season === activeSeason) {
      eps = [
        {
          season: activeSeason,
          episode: firstEp.episode,
          url: `${Toonix.TOONIX_ORIGIN}/show/${slug}/${activeSeason}/${firstEp.episode}`,
          name: `Episode ${firstEp.episode}`,
        },
      ];
    }
    for (const ep of eps) {
      episodes.push(ep.url);
      episodeInfo[ep.url] = {
        season: ep.season,
        episode: ep.episode,
        name: ep.name || `Episode ${ep.episode}`,
      };
    }
    const seasonList =
      info.seasons.length > 0
        ? info.seasons
        : [
            {
              season: activeSeason,
              name: `Season ${activeSeason}`,
              episodeCount: eps.length,
            },
          ];
    for (const s of seasonList) {
      seasons.push({
        season: s.season,
        name: s.name || `Season ${s.season}`,
        episodeCount:
          s.season === activeSeason && eps.length > 0
            ? eps.length
            : s.episodeCount || 0,
      });
    }
    if (!target) {
      target =
        (eps.length > 0 && Toonix.parseToonixPage(episodes[0])) ||
        {
          type: 'show',
          slug,
          season: activeSeason,
          episode: info.firstEpisode?.episode || 1,
        };
    }
  }

  let streams = [];
  let qualities = [];
  let hosts = [];
  let embedUrl = '';
  let pageUrl = '';
  try {
    const resolved = await Toonix.resolveStream(target);
    streams = resolved.streams || [];
    qualities = Array.isArray(resolved.qualities) ? resolved.qualities : [];
    hosts = Array.isArray(resolved.hosts) ? resolved.hosts : [];
    embedUrl = resolved.embedUrl || '';
    pageUrl = resolved.pageUrl || '';
  } catch {}
  let page = '';
  let frameUrl = '';
  if (streams.length > 0) {
    page = streams[0];
    frameUrl = streamPlayerUrlFor(req, streams, item, hosts, embedUrl, qualities);
  } else if (embedUrl) {
    page = embedUrl;
    frameUrl = frameUrlFor(req, embedUrl) || '';
  }
  return {
    streams,
    streamHeaders: {},
    page,
    frameUrl,
    episodes,
    seasons,
    episodeInfo,
    server: 'toonix',
    sourcePage:
      pageUrl ||
      `${Toonix.TOONIX_ORIGIN}${
        isMovie
          ? `/watch/${slug}`
          : `/show/${slug}/${target?.season || 1}/${target?.episode || 1}`
      }`,
  };
}

const toonixMatchCache = new Map();

// Finds the Toonix catalog row for an anime item with a TMDB/legacy id.
async function toonixMatchForItem(item) {
  if (!item) return null;
  if (itemIsToonix(item)) return item;
  const title = String(item.title || '').trim();
  const want = normSearchText(title);
  if (!want) return null;
  const isMovie =
    String(item.mediaType || '').toLowerCase() === 'movie' ||
    String(item.kind || '').toLowerCase() === 'movie';
  const year = String(item.year || '').slice(0, 4);
  const key = `${isMovie ? 'movie' : 'show'}|${want}|${year}`;
  if (toonixMatchCache.has(key)) return toonixMatchCache.get(key);
  let out = null;
  try {
    const rows = await Toonix.catalog();
    const wantTokens = want.split(' ').filter(Boolean);
    let best = null;
    let bestScore = 0;
    for (const row of rows) {
      const rowIsMovie = row.kind !== 'cartoon';
      if (rowIsMovie !== isMovie) continue;
      const name = normSearchText(row.title);
      if (!name) continue;
      let score = 0;
      if (name === want) score += 100;
      else {
        const tokens = name.split(' ').filter(Boolean);
        const common = tokens.filter((t) => wantTokens.includes(t)).length;
        const ratio = common / Math.max(tokens.length, wantTokens.length, 1);
        if (common < 3 || ratio < 0.75) continue;
        score += Math.round(ratio * 70);
      }
      if (year && row.year && String(row.year).slice(0, 4) === year) score += 25;
      if (score > bestScore) {
        bestScore = score;
        best = row;
      }
    }
    out = best;
  } catch {}
  toonixMatchCache.set(key, out);
  if (toonixMatchCache.size > 300) {
    const oldest = toonixMatchCache.keys().next().value;
    if (oldest !== undefined) toonixMatchCache.delete(oldest);
  }
  return out;
}

function toonixServerPayload(item, txItem, season, episode) {
  const tx = Toonix.parseToonixId(txItem.id) || Toonix.parseToonixPage(txItem.page);
  const slug = tx?.slug || '';
  const url =
    tx?.type === 'movie'
      ? `https://toonix.bond/watch/${encodeURIComponent(slug)}`
      : `https://toonix.bond/show/${encodeURIComponent(slug)}/${season}/${episode}`;
  return {
    id: item.id,
    title: item.title || txItem.title,
    anime: true,
    defaultServer: 'toonix',
    activeServer: 'toonix',
    season,
    episode,
    servers: [
      {
        key: 'toonix',
        host: 'Toonix',
        url,
        downloads: false,
        reportsProgress: false,
      },
    ],
  };
}

// Finds a title in RTDB. TMDB search results are not stored in RTDB anymore,
// so ids like "tmdb:movie:603" are resolved from TMDB on demand.
async function resolveTitleItem(id) {
  if (Toonix.parseToonixId(id)) return resolveToonixItem(id);
  const ha = parseHelloAnimeId(id);
  if (ha) {
    const cache = await fetchHelloAnimeCatalog();
    const found = cache?.value?.find(
      (x) => x.tmdbId === ha.tmdbId && x.mediaType === ha.mediaType
    );
    if (found) return found;
    const data = await fetchTmdb(`/${ha.mediaType}/${ha.tmdbId}`);
    if (!data || (!data.title && !data.name)) return null;
    return {
      id: String(id),
      title: data.title || data.name,
      kind: 'cartoon',
      category: 'anime',
      poster: data.poster_path ? `https://image.tmdb.org/t/p/w500${data.poster_path}` : '',
      overview: data.overview || '',
      tmdbId: ha.tmdbId,
      mediaType: ha.mediaType,
      source: 'helloanime.in',
      page: helloAnimeEmbedForItem({ tmdbId: ha.tmdbId, mediaType: ha.mediaType }, 1, 1),
      seasons: [],
    };
  }
  // TMDB ids always resolve from live TMDB first. Stored RTDB rows can be
  // stale (wrong title/type/year) and must not override fresh metadata.
  const parsed = parseTmdbPublicId(id);
  if (parsed) {
    try {
      const data = await fetchTmdb(`/${parsed.mediaType}/${parsed.tmdbId}`);
      if (data && (data.title || data.name)) {
        const enriched = {
          ...data,
          genre_ids: Array.isArray(data.genres)
            ? data.genres.map((genre) => genre.id)
            : [],
        };
        const row = tmdbRowFromItem(enriched, parsed.mediaType);
        return { ...row, id: String(id) };
      }
    } catch {}
  }
  const d = await rtdb();
  const snap = await d.ref('titles/' + id).get();
  if (snap.exists()) return snap.val();
  return null;
}

function withVidriftParams(base, item) {
  try {
    const u = new URL(base);
    if (item?.title && !u.searchParams.has('title')) {
      u.searchParams.set('title', item.title);
    }
    if (item?.poster && !u.searchParams.has('poster')) {
      u.searchParams.set('poster', item.poster);
    }
    if (!u.searchParams.has('fs')) u.searchParams.set('fs', 'parent');
    if (!u.searchParams.has('autonext')) u.searchParams.set('autonext', '0');
    if (!u.searchParams.has('brandColor')) u.searchParams.set('brandColor', 'E50914');
    if (!u.searchParams.has('mobileSheets')) u.searchParams.set('mobileSheets', 'fullscreen');
    if (!u.searchParams.has('uiScale')) u.searchParams.set('uiScale', '0.85');
    if (!u.searchParams.has('download')) u.searchParams.set('download', '1');
    return u.href;
  } catch {
    return base;
  }
}

function isVidriftSeries(item) {
  const mediaType = String(item?.mediaType || '').toLowerCase();
  if (mediaType === 'movie') return false;
  if (mediaType === 'tv' || mediaType === 'anime') return true;
  const kind = String(item?.kind || '').toLowerCase();
  return kind === 'series' || kind === 'cartoon';
}

function vidriftEpisodeUrl(base, season, episode) {
  const u = new URL(base);
  const parts = u.pathname.split('/').filter(Boolean);
  // /embed/tv/{tmdbId}/{season}/{episode}
  if (parts[1] === 'tv') {
    u.pathname = `/embed/tv/${parts[2]}/${season}/${episode}`;
  } else if (parts[1] === 'anilist') {
    u.pathname = `/embed/anilist/${parts[2]}/${episode}`;
  }
  return u.href;
}

const tvSeasonCache = new Map();

async function fetchTmdbTvSeasons(item) {
  const tmdbId = String(item?.tmdbId || '').trim();
  if (!tmdbId) return [];
  const key = `tv:${tmdbId}`;
  const cached = tvSeasonCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value;
  try {
    const data = await fetchTmdb(`/tv/${encodeURIComponent(tmdbId)}`);
    if (!data) return [];
    const seasons = (data.seasons || [])
      .filter((s) => Number(s.season_number) >= 0 && Number(s.episode_count) > 0)
      .map((s) => ({
        season: Number(s.season_number),
        name: s.name || `Season ${s.season_number}`,
        episodeCount: Number(s.episode_count),
      }));
    tvSeasonCache.set(key, {
      value: seasons,
      expires: Date.now() + 6 * 60 * 60 * 1000,
    });
    return seasons;
  } catch {
    return [];
  }
}

function parseVidriftPosition(base) {
  try {
    const parts = new URL(base).pathname.split('/').filter(Boolean);
    if (parts[1] === 'tv') {
      return {
        season: Number(parts[3]) || 1,
        episode: Number(parts[4]) || 1,
      };
    }
    if (parts[1] === 'anilist') {
      return { season: 1, episode: Number(parts[3]) || 1 };
    }
  } catch {}
  return { season: 1, episode: 1 };
}

async function buildVidriftPlayInfo(item, embedBase, requestedEpisode, requestedSeason) {
  const base = embedBase || vidriftEmbedUrl(item);
  const requested = String(requestedEpisode || '').trim();
  const seasons = [];
  const episodes = [];
  const episodeInfo = {};
  let activeSeason = 1;

  if (isVidriftSeries(item) && base) {
    const allSeasons = await fetchTmdbTvSeasons(item);
    const current = parseVidriftPosition(
      requested && isVidriftEmbedUrl(requested) ? requested : base
    );
    activeSeason =
      Number.isFinite(requestedSeason) && requestedSeason >= 0
        ? requestedSeason
        : current.season;
    for (const s of allSeasons) {
      seasons.push({
        season: s.season,
        name: s.name,
        episodeCount: s.episodeCount,
      });
    }
    const activeMeta = allSeasons.find((s) => s.season === activeSeason);
    const count = Math.min(activeMeta?.episodeCount || 0, 300);
    for (let ep = 1; ep <= count; ep++) {
      const url = withVidriftParams(vidriftEpisodeUrl(base, activeSeason, ep), item);
      episodes.push(url);
      episodeInfo[url] = {
        season: activeSeason,
        episode: ep,
        name: `Episode ${ep}`,
      };
    }
  }

  let page;
  if (requested && isVidriftEmbedUrl(requested)) {
    page = requested;
  } else if (episodes.length > 0) {
    page = episodes[0];
  } else if (isVidriftSeries(item) && isVidriftEmbedUrl(base)) {
    page = withVidriftParams(vidriftEpisodeUrl(base, activeSeason, 1), item);
  } else {
    page = withVidriftParams(base, item);
  }
  return { page, seasons, episodes, episodeInfo };
}

// HelloAnime (anime) playback. The site plays through its embed page: the
// embed page is loaded directly in the app WebView.
async function buildHelloAnimePlayInfo(item, requestedEpisode, requestedSeason) {
  const mediaType = itemMediaType(item);
  const isMovie = mediaType === 'movie';
  const tmdbId = itemTmdbId(item);
  let allSeasons =
    Array.isArray(item?.seasons) && item.seasons.length > 0 ? item.seasons : [];
  if (!isMovie && allSeasons.length === 0) {
    const cache = await fetchHelloAnimeCatalog();
    const found = cache?.value?.find(
      (x) => x.tmdbId === tmdbId && x.mediaType === mediaType
    );
    if (found?.seasons?.length) allSeasons = found.seasons;
  }
  if (!isMovie && allSeasons.length === 0) {
    const t = await fetchTmdbTvSeasons({ tmdbId });
    allSeasons = t.map((s) => ({
      season: s.season,
      name: s.name,
      episodeCount: s.episodeCount,
    }));
  }
  const seasons = !isMovie
    ? allSeasons.map((s) => ({
        season: s.season,
        name: s.name || `Season ${s.season}`,
        episodeCount: s.episodeCount,
      }))
    : [];
  const wanted = Number(requestedSeason);
  const activeSeason =
    Number.isFinite(wanted) && wanted >= 0
      ? wanted
      : seasons.find((s) => s.season >= 1)?.season ?? 1;
  const episodes = [];
  const episodeInfo = {};
  if (!isMovie) {
    const meta = seasons.find((s) => s.season === activeSeason) || seasons[0];
    const count = Math.min(meta?.episodeCount || 0, 300);
    for (let ep = 1; ep <= count; ep++) {
      const url = helloAnimeEmbedForItem(item, activeSeason, ep);
      episodes.push(url);
      episodeInfo[url] = {
        season: activeSeason,
        episode: ep,
        name: `Episode ${ep}`,
      };
    }
  }
  const requested = String(requestedEpisode || '').trim();
  let page = '';
  if (requested && episodes.includes(requested)) page = requested;
  else if (requested && requested.includes('blakiteapi.xyz/embed/')) page = requested;
  else if (!isMovie && episodes.length > 0) page = episodes[0];
  else page = helloAnimeEmbedForItem(item, activeSeason, 1);
  return { page, frameUrl: '', episodes, seasons, episodeInfo };
}

// MovieDeck playback for movies and series: build the embed URL for the
// selected server. Frame URLs wrap the embed through /frame.
async function buildMovieDeckPlayInfo(req, item, serverKey, requestedEpisode, requestedSeason) {
  const server = getMovieDeckServer(serverKey);
  const tmdbId = itemTmdbId(item);
  if (!tmdbId) return null;
  const mediaType = itemMediaType(item);
  const isMovie = mediaType === 'movie';
  const seasons = [];
  const episodes = [];
  const episodeInfo = {};
  let activeSeason = 1;
  if (!isMovie) {
    const allSeasons = await fetchTmdbTvSeasons({ tmdbId });
    const wanted = Number(requestedSeason);
    activeSeason =
      Number.isFinite(wanted) && wanted >= 0
        ? wanted
        : allSeasons.find((s) => s.season >= 1)?.season ?? 1;
    for (const s of allSeasons) {
      seasons.push({ season: s.season, name: s.name, episodeCount: s.episodeCount });
    }
    const meta = allSeasons.find((s) => s.season === activeSeason);
    const count = Math.min(meta?.episodeCount || 0, 300);
    for (let ep = 1; ep <= count; ep++) {
      const url = server.tv(tmdbId, activeSeason, ep);
      episodes.push(url);
      episodeInfo[url] = {
        season: activeSeason,
        episode: ep,
        name: `Episode ${ep}`,
      };
    }
  }
  const requested = String(requestedEpisode || '').trim();
  let page = '';
  if (requested && episodes.includes(requested)) {
    page = requested;
  } else if (
    requested &&
    /^https:\/\//i.test(requested) &&
    host(requested).toLowerCase() === host(server.movie(1)).toLowerCase()
  ) {
    page = requested;
  } else if (!isMovie && episodes.length > 0) {
    page = episodes[0];
  } else if (!isMovie) {
    page = server.tv(tmdbId, activeSeason, 1);
  } else {
    page = server.movie(tmdbId);
  }
  return {
    streams: [],
    streamHeaders: {},
    page,
    frameUrl: frameUrlFor(req, page) || '',
    episodes,
    seasons,
    episodeInfo,
    server: server.key,
  };
}

async function refresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const d = await rtdb();
      const c = await cfg();
      const existingSnap = await d.ref('titles').get();
      const existingTitles = existingSnap.exists() ? existingSnap.val() : {};
      const updates = {};

      const results = await Promise.all(
        c.sources.map(async (source) => {
          const urls = [...new Set(crawlUrlsForSource(source))];
          let count = 0;
          let sourceItemsCount = 0;
          let lastErr = null;
          for (let i = 0; i < urls.length; i += 8) {
            const batch = urls.slice(i, i + 8);
            await Promise.all(
              batch.map(async (pageUrl) => {
                try {
                  const htmlText = await fetchHtml(pageUrl, c.sources, 0, 6500);
                  for (const link of parseLinks(htmlText, pageUrl)) {
                    const pathname = new URL(link.page).pathname;
                    if (
                      !allowedWithSources(link.page, c.sources) ||
                      !isCatalogPath(pathname, source) ||
                      !link.title ||
                      !link.poster
                    ) {
                      continue;
                    }
                    const record = buildTitleRecord(
                      link,
                      source,
                      existingTitles[crypto
                        .createHash('sha256')
                        .update(
                          new URL(link.page).pathname.toLowerCase().startsWith('/movie/') &&
                            source.includes('multimovies')
                            ? link.page.replace('/movie/', '/watch/movie/')
                            : link.page
                        )
                        .digest('hex')
                        .slice(0, 24)] || {},
                    );
                    if (!updates[record.id]) count++;
                    updates[record.id] = record;
                    sourceItemsCount++;
                  }
                } catch (e) {
                  lastErr = e;
                }
              })
            );
          }
          return {
            source: host(source) || source,
            count,
            synced: sourceItemsCount,
            error: lastErr ? lastErr.message : null,
          };
        })
      );

      const entries = Object.entries(updates);
      for (let i = 0; i < entries.length; i += 500) {
        await d.ref('titles').update(Object.fromEntries(entries.slice(i, i + 500)));
      }

      return results;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function syncCatalogBatch(batchSize = 20, reset = false) {
  if (syncPromise) return syncPromise;
  syncPromise = (async () => {
    try {
      const d = await rtdb();
      const c = await cfg();
      const allPairs = [];
      for (const source of c.sources) {
        for (const pageUrl of deepCrawlUrlsForSource(source)) {
          allPairs.push({ source, pageUrl });
        }
      }
      const bySource = c.sources.map((s) =>
        deepCrawlUrlsForSource(s).map((pageUrl) => ({ source: s, pageUrl }))
      );
      const interleaved = [];
      const maxLen = Math.max(0, ...bySource.map((a) => a.length));
      for (let idx = 0; idx < maxLen; idx++) {
        for (const arr of bySource) {
          if (idx < arr.length) interleaved.push(arr[idx]);
        }
      }
      const pairs = interleaved.length > 0 ? interleaved : allPairs;

      const cursorSnap = await d.ref('meta/crawlCursor').get();
      let cursor = reset ? 0 : Number(cursorSnap.exists() ? cursorSnap.val() : 0) || 0;
      const existingSnap = await d.ref('titles').get();
      const existingTitles = existingSnap.exists() ? existingSnap.val() : {};
      const existingCount = Object.keys(existingTitles).length;

      if (cursor >= pairs.length) {
        return {
          ok: true,
          done: true,
          crawled: 0,
          added: 0,
          total: existingCount,
          cursor,
          totalUrls: pairs.length,
        };
      }

      const slice = pairs.slice(cursor, cursor + Math.min(Math.max(batchSize, 4), 30));
      const updates = {};
      let added = 0;
      for (let i = 0; i < slice.length; i += 8) {
        const chunk = slice.slice(i, i + 8);
        await Promise.all(
          chunk.map(async ({ source, pageUrl }) => {
            try {
              const htmlText = await fetchHtml(pageUrl, c.sources, 0, 6500);
              for (const link of parseLinks(htmlText, pageUrl)) {
                const pathname = new URL(link.page).pathname;
                if (
                  !allowedWithSources(link.page, c.sources) ||
                  !isCatalogPath(pathname, source) ||
                  !link.title ||
                  !link.poster
                ) {
                  continue;
                }
                const tentativeId = crypto
                  .createHash('sha256')
                  .update(
                    new URL(link.page).pathname.toLowerCase().startsWith('/movie/') &&
                      source.includes('multimovies')
                      ? link.page.replace('/movie/', '/watch/movie/')
                      : link.page
                  )
                  .digest('hex')
                  .slice(0, 24);
                const isNew = !existingTitles[tentativeId] && !updates[tentativeId];
                const record = buildTitleRecord(link, source, existingTitles[tentativeId] || {});
                if (isNew) added++;
                updates[record.id] = record;
              }
            } catch {}
          })
        );
      }

      const entries = Object.entries(updates);
      for (let i = 0; i < entries.length; i += 500) {
        await d.ref('titles').update(Object.fromEntries(entries.slice(i, i + 500)));
      }
      const nextCursor = cursor + slice.length;
      await d.ref('meta/crawlCursor').set(nextCursor);
      return {
        ok: true,
        done: nextCursor >= pairs.length,
        crawled: slice.length,
        added,
        total: existingCount + added,
        cursor: nextCursor,
        totalUrls: pairs.length,
      };
    } finally {
      syncPromise = null;
    }
  })();
  return syncPromise;
}

const titlesCache = new AsyncCache(1, 2 * 60 * 1000);

async function getTitlesMap() {
  return titlesCache.get('all', async () => {
    const d = await rtdb();
    let snap = await d.ref('titles').get();
    if (!snap.exists()) {
      await refresh();
      snap = await d.ref('titles').get();
    }
    return snap.exists() ? snap.val() : {};
  });
}

async function currentUser(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!t) return null;
  try {
    return await admin.auth().verifyIdToken(t, false);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Watch Together helpers
// ---------------------------------------------------------------------------

async function rateLimit(uid, bucket, limit, windowMs) {
  try {
    const d = await rtdb();
    const ref = d.ref(`rateLimits/${uid}/${bucket}`);
    const now = Date.now();
    let allowed = false;
    await ref.transaction((cur) => {
      if (!cur || !cur.resetAt || cur.resetAt <= now) {
        allowed = true;
        return { count: 1, resetAt: now + windowMs };
      }
      if (cur.count >= limit) {
        allowed = false;
        return undefined;
      }
      allowed = true;
      return { count: cur.count + 1, resetAt: cur.resetAt };
    });
    return allowed;
  } catch {
    return false;
  }
}

async function cleanupOldRooms() {
  try {
    const d = await rtdb();
    const snap = await d.ref('rooms').get();
    if (!snap.exists()) return 0;
    const now = Date.now();
    const updates = {};
    let removed = 0;
    for (const [code, room] of Object.entries(snap.val() || {})) {
      if (Room.roomIsExpiredForCleanup(room, now, ROOM_CONFIG)) {
        updates['rooms/' + code] = null;
        removed++;
      }
    }
    if (removed > 0) await d.ref().update(updates);
    return removed;
  } catch {
    return 0;
  }
}

async function readRoom(code) {
  const d = await rtdb();
  const snap = await d.ref('rooms/' + code).get();
  return snap.exists() ? snap.val() : null;
}

// Runs fn inside a transaction on the room so concurrent commands, joins,
// kicks and host transfers are serialized by the database.
async function withRoom(code, fn) {
  const d = await rtdb();
  const ref = d.ref('rooms/' + code);
  let meta = { ran: false };
  const tx = await ref.transaction((current) => {
    meta = { ran: true };
    if (!current) {
      // The Node SDK can call this first with local null before it reads the
      // server value. Returning undefined here cancels the transaction and
      // turns every existing room into a false ROOM_NOT_FOUND. Return null
      // instead: the SDK then fetches the server value and calls this again
      // with the real room. A truly missing room commits null and is handled
      // as not found below.
      return null;
    }
    const working = structuredClone(current);
    const now = Date.now();
    const swept = Room.sweepRoom(working, now, ROOM_CONFIG);
    const base = swept.room;
    let result;
    try {
      result = fn(base, now) || {};
    } catch (e) {
      result = { error: e.message || 'Server error', code: 'SERVER_ERROR', status: 500 };
    }
    meta.result = result;
    meta.after = result.room || base;
    meta.swept = swept.changed;
    if (result.error) {
      meta.aborted = true;
      meta.abortedRoom = base;
      return swept.changed ? base : undefined;
    }
    return result.room || base;
  });
  const committed = tx.snapshot.exists() ? tx.snapshot.val() : null;
  const room = committed || meta.abortedRoom || meta.after || null;
  const result = meta.result || {};
  if (result.error) {
    return { ...result, room: room || result.room || null, errorResult: true };
  }
  if (!meta.ran || !room) {
    return { error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND', status: 404 };
  }
  return { ...result, room: room || result.room || null };
}

function parseRoomCursors(query) {
  const parse = (v) => {
    if (v === undefined || v === null || v === '') return 0;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  };
  return {
    eventSince: parse(query.eventSince),
    chatSince: parse(query.chatSince),
    activitySince: parse(query.activitySince),
  };
}

async function resolveRoomMedia(mediaId, episodeUrl) {
  if (!mediaId) return { error: 'mediaId is required.', status: 400 };
  const c = await cfg();
  let item = null;
  try {
    item = await resolveTitleItem(mediaId);
  } catch {
    item = null;
  }
  if (!item) return { error: 'Title not found.', status: 404 };
  if (c.hidden.includes(item.id) || c.hidden.includes(mediaId)) {
    return { error: 'This title is not available.', status: 403 };
  }
  if (episodeUrl) {
    if (
      typeof episodeUrl !== 'string' ||
      episodeUrl.length > 800 ||
      !normalizeEmbedUrl(episodeUrl)
    ) {
      return { error: 'Episode source is not available.', status: 403 };
    }
  }
  return { item };
}

function roomSnapshotPayload(room, uid, now, cursors = {}) {
  return Room.buildRoomPayload(room, uid, now, { ...cursors, config: ROOM_CONFIG });
}

function slimSnapshot(room, uid, now) {
  return Room.buildRoomPayload(room, uid, now, {
    eventSince: Number(room.eventSeq) || 0,
    chatSince: Number(room.chatSeq) || 0,
    activitySince: Number(room.activitySeq) || 0,
    config: ROOM_CONFIG,
  });
}


async function authRest(method, email, password) {
  const key = process.env.FIREBASE_WEB_API_KEY;
  if (!key) throw Error('Missing FIREBASE_WEB_API_KEY');
  const r = await fetch(
    'https://identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=' + encodeURIComponent(key),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
      signal: AbortSignal.timeout(12000),
    }
  );
  const j = await r.json();
  if (!r.ok) {
    const code = j.error?.message || 'AUTH_FAILED';
    throw Object.assign(Error(code), {
      status: code.includes('EMAIL_EXISTS') ? 409 : code.includes('INVALID') || code.includes('NOT_FOUND') ? 401 : 400,
    });
  }
  return j;
}

const EMBED_ALLOWED_HOSTS = new Set([
  'embed.vidrift.net',
  'embed.vidrift.in',
  'player.vidgold.net',
  'vidfast.vc',
  'vidlink.pro',
  'play.xpass.top',
  'vidrock.net',
  'vidnest.fun',
  'primesrc.me',
  'vaplayer.ru',
  'vidstuck.cc',
  'player.vidmario.net',
  'toonix.bond',
  'player.abyssplayer.com',
  'blakiteapi.xyz',
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'www.youtube-nocookie.com',
  'youtube-nocookie.com',
  'youtu.be',
  'player.vimeo.com',
]);

const EMBED_CSP_SOURCES = [
  'https://embed.vidrift.net',
  'https://embed.vidrift.in',
  'https://player.vidgold.net',
  'https://vidfast.vc',
  'https://vidlink.pro',
  'https://play.xpass.top',
  'https://vidrock.net',
  'https://vidnest.fun',
  'https://primesrc.me',
  'https://vaplayer.ru',
  'https://vidstuck.cc',
  'https://player.vidmario.net',
  'https://toonix.bond',
  'https://player.abyssplayer.com',
  'https://blakiteapi.xyz',
  'https://www.youtube.com',
  'https://www.youtube-nocookie.com',
  'https://player.vimeo.com',
].join(' ');

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeEmbedUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    return '';
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) {
    return '';
  }
  const h = u.hostname.toLowerCase();
  if (!EMBED_ALLOWED_HOSTS.has(h)) return '';

  if (h === 'embed.vidrift.net' || h === 'embed.vidrift.in') {
    return u.pathname.startsWith('/embed/') ? u.href : '';
  }
  if (h === 'player.vimeo.com') {
    return u.pathname.startsWith('/video/') ? u.href : '';
  }

  // MovieDeck partners and the HelloAnime embed.
  const isYouTube = h === 'youtu.be' || h.includes('youtube.com') || h.includes('youtube-nocookie.com');
  if (!isYouTube) {
    if (!u.pathname || u.pathname === '/') return '';
    return u.href;
  }

  let youtubeId = '';
  if (h === 'youtu.be') {
    youtubeId = u.pathname.replace(/^\/+/, '').split('/')[0] || '';
  } else if (u.pathname.startsWith('/embed/')) {
    youtubeId = u.pathname.split('/')[2] || '';
  } else if (u.pathname === '/watch') {
    youtubeId = u.searchParams.get('v') || '';
  } else if (u.pathname.startsWith('/shorts/')) {
    youtubeId = u.pathname.split('/')[2] || '';
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(youtubeId)) return '';
  return `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&playsinline=1&modestbranding=1`;
}

function renderEmbedFramePage(embedUrl, startSeconds, parentOrigin = '') {
  const embedOrigin = new URL(embedUrl).origin;
  const start = Math.max(0, Math.floor(Number(startSeconds) || 0));
  let src = embedUrl;
  const embedHost = new URL(embedUrl).hostname.toLowerCase();
  if (
    parentOrigin &&
    (embedHost.includes('youtube.com') || embedHost.includes('youtube-nocookie.com'))
  ) {
    const sep = src.includes('?') ? '&' : '?';
    src = `${src}${sep}enablejsapi=1&origin=${encodeURIComponent(parentOrigin)}`;
  }
  const srcAttr = escapeHtml(src);
  const originJson = JSON.stringify(embedOrigin).replace(/</g, '\\u003c');
  const embedKind =
    embedHost.includes('youtube.com') || embedHost.includes('youtube-nocookie.com')
      ? 'youtube'
      : embedHost.includes('vidrift')
        ? 'vidrift'
        : 'generic';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<meta name="referrer" content="strict-origin">
<title>NetFix Player</title>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden}
#v{position:fixed;inset:0;width:100%;height:100%;border:0;background:#000;display:block}
body.fills{position:fixed;inset:0;background:#000}
body.fills #v{z-index:9999}
</style>
</head>
<body>
<iframe id="v" src="${srcAttr}" allowfullscreen allow="autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope" referrerpolicy="strict-origin"></iframe>
<script>
(function(){
  var frame = document.getElementById('v');
  var ORIGIN = ${originJson};
  var START = ${start};
  var EMBED_KIND = ${JSON.stringify(embedKind)};
  function post(msg) {
    try { if (frame.contentWindow) frame.contentWindow.postMessage(msg, ORIGIN); } catch (_) {}
  }
  var inApp = !!(window.ShelfBridge && window.ShelfBridge.onPlayerMessage);
  window.ShelfSend = function(json) {
    try { post(typeof json === 'string' ? JSON.parse(json) : json); } catch (_) {}
  };
  function tellBridge(data) {
    try {
      if (window.ShelfBridge && window.ShelfBridge.onPlayerMessage) {
        window.ShelfBridge.onPlayerMessage(JSON.stringify(data));
      }
    } catch (_) {}
  }
  // Watch Together playback control. Cross-origin embeds can only be driven
  // through their documented/supported postMessage API; HTML5 direct pages
  // are controlled by the native layer directly.
  function sendControl(action, value) {
    var v = Number(value);
    if (!isFinite(v)) v = 0;
    try {
      if (EMBED_KIND === 'youtube') {
        if (action === 'play') post({ event: 'command', func: 'playVideo', args: [] });
        else if (action === 'pause') post({ event: 'command', func: 'pauseVideo', args: [] });
        else if (action === 'seek') post({ event: 'command', func: 'seekTo', args: [v, true] });
        else if (action === 'rate') post({ event: 'command', func: 'setPlaybackRate', args: [v] });
      } else if (EMBED_KIND === 'vidrift') {
        if (action === 'play') { post({ type: 'vidrift:play' }); post({ type: 'vidrift:resume' }); }
        else if (action === 'pause') post({ type: 'vidrift:pause' });
        else if (action === 'seek') post({ type: 'vidrift:resume', currentTime: v });
        else if (action === 'rate') post({ type: 'vidrift:set-rate', rate: v });
      }
    } catch (_) {}
    try { post({ type: 'netfix:control', action: action, value: v }); } catch (_) {}
    tellBridge({ event: 'control-ack', action: action, value: v, kind: EMBED_KIND, at: Date.now() });
  }
  window.NetFixControl = sendControl;
  window.addEventListener('message', function(e) {
    if (!e || e.source !== window) return;
    var d = e.data;
    if (d && d.type === 'netfix:control' && typeof d.action === 'string') {
      sendControl(d.action, d.value);
    }
  });
  // The wrapper page itself is ready now. Do not wait for the embed iframe
  // load event: slow third-party scripts inside the embed can delay it for a
  // long time and the app would keep showing its loader.
  tellBridge({ event: 'frame-loaded' });
  frame.addEventListener('load', function() {
    post({ type: 'vidrift:get-state' });
    post({ type: 'vidrift:fullscreen-state', on: false });
    if (START > 0) post({ type: 'vidrift:resume', currentTime: START });
    tellBridge({ event: 'frame-loaded' });
  });
  window.addEventListener('message', function(e) {
    if (!e || e.origin !== ORIGIN) return;
    var data = e.data;
    if (data && data.type === 'vidrift:fullscreen') {
      var on = !!data.on;
      if (inApp) {
        // App WebView owns fullscreen: Dart expands the player to the full
        // screen and rotates to landscape. Just report the change.
        tellBridge({ event: 'fullscreen', on: on, fill: !!data.fill });
        if (data.fill) {
          document.body.classList.toggle('fills', on);
          post({ type: 'vidrift:fullscreen-state', on: on });
        }
      } else if (data.fill) {
        document.body.classList.toggle('fills', on);
        post({ type: 'vidrift:fullscreen-state', on: on });
      } else if (on) {
        try { document.documentElement.requestFullscreen(); } catch (_) {}
      } else {
        try { document.exitFullscreen && document.exitFullscreen(); } catch (_) {}
      }
      return;
    }
    tellBridge({ origin: e.origin, data: data });
  });
  document.addEventListener('fullscreenchange', function() {
    post({ type: 'vidrift:fullscreen-state', on: !!document.fullscreenElement });
  });
})();
</script>
</body>
</html>`;
}

function requestOrigin(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const proto = forwardedProto || req.protocol || 'https';
  const hostHeader = forwardedHost || req.headers.host || '';
  return hostHeader ? `${proto}://${hostHeader}` : '';
}

function frameUrlFor(req, embedUrl, startSeconds = 0) {
  const embed = normalizeEmbedUrl(embedUrl);
  if (!embed) return '';
  const base = (process.env.PUBLIC_BASE_URL || requestOrigin(req)).replace(/\/+$/, '');
  if (!base) return '';
  const params = new URLSearchParams({ src: embed });
  if (Number(startSeconds) > 0) params.set('start', String(Math.floor(Number(startSeconds))));
  return `${base}/frame?${params.toString()}`;
}

app.get('/frame', (req, res) => {
  const embedUrl = normalizeEmbedUrl(req.query.src);
  if (!embedUrl) {
    res.status(400).type('html').send('<!doctype html><html><body style="background:#000;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">Invalid player URL</body></html>');
    return;
  }
  const html = renderEmbedFramePage(embedUrl, req.query.start, requestOrigin(req));
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=300, s-maxage=3600',
    'Referrer-Policy': 'strict-origin',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      `default-src 'none'; frame-src ${EMBED_CSP_SOURCES}; child-src ${EMBED_CSP_SOURCES}; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`,
  });
  res.status(200).send(html);
});

function renderStreamPlayerPage(urls, poster, title, labels = [], embedUrl = '') {
  const safeUrls = JSON.stringify(urls).replace(/</g, '\\u003c');
  const safeLabels = JSON.stringify(labels).replace(/</g, '\\u003c');
  const safeEmbed = JSON.stringify(embedUrl || '').replace(/</g, '\\u003c');
  const safePoster = escapeHtml(poster || '');
  const safeTitle = escapeHtml(title || 'NetFix Player');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<meta name="referrer" content="no-referrer">
<title>${safeTitle}</title>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;background:#000;overflow:hidden;font-family:system-ui,-apple-system,sans-serif}
#v,#emb{position:fixed;inset:0;width:100%;height:100%;border:0;background:#000;display:block}
#v{object-fit:contain}
#emb{display:none;z-index:2}
#bar{position:fixed;top:10px;right:10px;z-index:5;display:none;gap:6px;flex-wrap:wrap;justify-content:flex-end;max-width:calc(100vw - 20px)}
#bar.show{display:flex}
.chip{background:rgba(15,18,26,.85);color:#fff;border:1px solid rgba(255,255,255,.22);border-radius:999px;padding:5px 10px;font-size:11.5px;font-weight:700;cursor:pointer}
.chip.active{background:#E50914;border-color:#E50914}
#msg{position:fixed;inset:0;z-index:6;display:none;flex-direction:column;gap:12px;align-items:center;justify-content:center;color:#fff;font-size:14px;text-align:center;padding:18px;background:rgba(0,0,0,.84)}
#msg button{background:#E50914;color:#fff;border:0;border-radius:999px;padding:9px 18px;font-weight:700;font-size:13px;cursor:pointer}
</style>
<script src="https://cdn.jsdelivr.net/npm/hls.js@1.5.17/dist/hls.min.js" onerror="var s=document.createElement('script');s.src='https://unpkg.com/hls.js@1.5.17/dist/hls.min.js';document.head.appendChild(s);"></script>
</head>
<body>
<video id="v" controls playsinline webkit-playsinline preload="metadata"${safePoster ? ` poster="${safePoster}"` : ''}></video>
<iframe id="emb" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" referrerpolicy="strict-origin"></iframe>
<div id="bar"></div>
<div id="msg"><div id="msgText">Video could not load. Tap Retry.</div><button id="retryBtn">Retry</button></div>
<script>
(function(){
  var video = document.getElementById('v');
  var emb = document.getElementById('emb');
  var bar = document.getElementById('bar');
  var msg = document.getElementById('msg');
  var msgText = document.getElementById('msgText');
  var retryBtn = document.getElementById('retryBtn');
  var urls = ${safeUrls};
  var labels = ${safeLabels};
  var embedUrl = ${safeEmbed};
  var index = 0;
  var usingEmbed = false;
  var hls = null;
  var switching = false;
  var watchdog = null;
  var hideBarTimer = null;
  var lastTimeSent = 0;
  var activeUrl = '';

  function clearWatchdog(){ if (watchdog) { clearTimeout(watchdog); watchdog = null; } }
  function armWatchdog(ms){
    clearWatchdog();
    watchdog = setTimeout(function(){
      if (!usingEmbed && video.readyState < 2) fail();
    }, ms || 15000);
  }
  function post(obj){
    try {
      if (window.ShelfBridge && window.ShelfBridge.onPlayerMessage) {
        window.ShelfBridge.onPlayerMessage(JSON.stringify(obj));
      }
    } catch (_) {}
  }
  function emitState(ev){
    var dur = isFinite(video.duration) ? video.duration : 0;
    var pos = video.currentTime || 0;
    post({
      event: 'playerEvent',
      sourceEvent: ev,
      playing: !video.paused && !video.ended,
      position: pos,
      duration: dur,
      rate: (video.playbackRate && video.playbackRate > 0) ? video.playbackRate : 1,
      hasVideo: dur > 0 || video.readyState >= 1
    });
  }
  function showBar(){
    if (urls.length + (embedUrl ? 1 : 0) <= 1) return;
    bar.classList.add('show');
    if (hideBarTimer) clearTimeout(hideBarTimer);
    hideBarTimer = setTimeout(function(){
      if (!video.paused && !usingEmbed) bar.classList.remove('show');
    }, 4500);
  }
  function renderBar(){
    bar.innerHTML = '';
    if (urls.length + (embedUrl ? 1 : 0) <= 1) return;
    urls.forEach(function(_, i){
      var b = document.createElement('button');
      b.className = 'chip' + (!usingEmbed && i === index ? ' active' : '');
      b.textContent = labels[i] || ('S' + (i + 1));
      b.onclick = function(){ load(i); showBar(); };
      bar.appendChild(b);
    });
    if (embedUrl) {
      var eBtn = document.createElement('button');
      eBtn.className = 'chip' + (usingEmbed ? ' active' : '');
      eBtn.textContent = 'Embed';
      eBtn.onclick = function(){ loadEmbed(); showBar(); };
      bar.appendChild(eBtn);
    }
  }
  function clearHls(){ if (hls) { try { hls.destroy(); } catch (_) {} hls = null; } }
  function tryPlay(){
    var p = video.play();
    if (p && p.catch) p.catch(function(){});
  }
  function loadEmbed(){
    if (!embedUrl) return false;
    clearHls();
    clearWatchdog();
    switching = false;
    usingEmbed = true;
    activeUrl = embedUrl;
    msg.style.display = 'none';
    try { video.pause(); video.removeAttribute('src'); video.load(); } catch (_) {}
    video.style.display = 'none';
    emb.style.display = 'block';
    emb.src = embedUrl;
    renderBar();
    post({ event: 'frame-loaded' });
    post({ event: 'playing' });
    return true;
  }
  function fail(){
    if (switching || usingEmbed) return;
    switching = true;
    clearWatchdog();
    setTimeout(function(){
      switching = false;
      if (index + 1 < urls.length) load(index + 1);
      else if (embedUrl) loadEmbed();
      else {
        msgText.textContent = 'Video could not load. Tap Retry.';
        msg.style.display = 'flex';
        showBar();
        post({ event: 'error', message: 'Video could not load.' });
      }
    }, 80);
  }
  function isHlsUrl(url){
    return /\\.m3u8(\\?|$)/i.test(url) ||
      url.indexOf('/api/stream/s/') !== -1 ||
      url.indexOf('.workers.dev/ep/') !== -1;
  }
  function load(i){
    clearHls();
    clearWatchdog();
    usingEmbed = false;
    emb.style.display = 'none';
    emb.src = 'about:blank';
    video.style.display = 'block';
    index = i;
    if (index >= urls.length) {
      if (embedUrl) { loadEmbed(); return; }
      msgText.textContent = 'Video could not load. Tap Retry.';
      msg.style.display = 'flex';
      showBar();
      post({ event: 'error', message: 'Video could not load.' });
      return;
    }
    msg.style.display = 'none';
    renderBar();
    showBar();
    var url = urls[index];
    activeUrl = url;
    armWatchdog(15000);
    var Hls = window.Hls;
    try {
      if (isHlsUrl(url) && Hls && Hls.isSupported()) {
        hls = new Hls({
          enableWorker: true,
          capLevelToPlayerSize: true,
          lowLatencyMode: false,
          maxBufferLength: 15,
          maxMaxBufferLength: 30,
          fragLoadingTimeOut: 12000,
          manifestLoadingTimeOut: 12000
        });
        hls.on(Hls.Events.MANIFEST_PARSED, function(){
          clearWatchdog();
          tryPlay();
        });
        hls.on(Hls.Events.ERROR, function(_, data){
          if (data && data.fatal) {
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              try { hls.recoverMediaError(); return; } catch (_) {}
            }
            fail();
          }
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else {
        video.src = url;
        video.load();
        tryPlay();
      }
    } catch (_) { fail(); }
  }
  retryBtn.onclick = function(){ load(0); };
  document.addEventListener('pointerdown', showBar, { passive: true });
  video.addEventListener('error', function(){
    if (!usingEmbed && activeUrl) fail();
  });
  video.addEventListener('progress', function(){
    if (video.buffered && video.buffered.length > 0 && video.readyState < 2) {
      armWatchdog(12000);
    }
  });
  video.addEventListener('loadedmetadata', function(){
    clearWatchdog();
    emitState('loadedmetadata');
  });
  video.addEventListener('canplay', function(){
    clearWatchdog();
    tryPlay();
    emitState('canplay');
  });
  video.addEventListener('playing', function(){
    clearWatchdog();
    emitState('playing');
    post({ event: 'playing' });
    showBar();
  });
  video.addEventListener('pause', function(){
    emitState('pause');
    showBar();
  });
  video.addEventListener('seeked', function(){ emitState('seeked'); });
  video.addEventListener('ended', function(){ emitState('ended'); });
  video.addEventListener('timeupdate', function(){
    var now = Date.now();
    if (now - lastTimeSent < 1000) return;
    lastTimeSent = now;
    emitState('timeupdate');
  });
  post({ event: 'frame-loaded' });
  if (urls.length > 0) load(0);
  else if (embedUrl) loadEmbed();
})();
</script>
</body>
</html>`;
}

function normalizeToonixStreams(raw, rawHosts, sig, rawEmbed = '') {
  let list = [];
  let trustedHosts = [];
  let verifiedEmbed = '';
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    if (Array.isArray(parsed)) list = parsed;
  } catch {}
  const sigParts = [JSON.stringify(list)];
  if (rawHosts) sigParts.push(String(rawHosts));
  if (rawEmbed) sigParts.push(String(rawEmbed));
  let sigOk = false;
  if (sig && (rawHosts || rawEmbed)) {
    try {
      const expected = signStreamPayload(sigParts.join('|'));
      const a = Buffer.from(expected);
      const b = Buffer.from(String(sig));
      sigOk = a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {}
  }
  if (sigOk) {
    if (rawHosts) {
      try {
        const parsedHosts = JSON.parse(String(rawHosts));
        if (Array.isArray(parsedHosts)) {
          trustedHosts = parsedHosts.filter((h) => typeof h === 'string' && h.startsWith('https://'));
        }
      } catch {}
    }
    if (rawEmbed && /^https:\/\/toonix\.bond\/api\/embed\//i.test(String(rawEmbed))) {
      verifiedEmbed = String(rawEmbed);
    }
  }
  const out = [];
  for (const value of list) {
    const url = Toonix.normalizeToonixStreamUrl(value, trustedHosts);
    if (url && !out.includes(url)) out.push(url);
    if (out.length >= 6) break;
  }
  return { urls: out, embedUrl: verifiedEmbed };
}

app.get('/stream-player', (req, res) => {
  const { urls, embedUrl } = normalizeToonixStreams(
    req.query.urls,
    req.query.hosts,
    req.query.sig,
    req.query.embed
  );
  if (urls.length === 0 && !embedUrl) {
    res
      .status(400)
      .type('html')
      .send('<!doctype html><html><body style="background:#000;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">Invalid stream URL</body></html>');
    return;
  }
  let labels = [];
  try {
    const parsedLabels = JSON.parse(String(req.query.labels || '[]'));
    if (Array.isArray(parsedLabels)) labels = parsedLabels.map((l) => String(l || '').slice(0, 24));
  } catch {}
  res.set({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: https://cdn.jsdelivr.net https://unpkg.com; style-src 'unsafe-inline'; media-src https: blob:; connect-src https: blob:; img-src https: data:; worker-src blob:; frame-src https://toonix.bond https://player.abyssplayer.com; child-src https://toonix.bond https://player.abyssplayer.com; base-uri 'none'; form-action 'none'",
  });
  res
    .status(200)
    .send(
      renderStreamPlayerPage(
        urls,
        String(req.query.poster || ''),
        String(req.query.title || ''),
        labels,
        embedUrl
      )
    );
});

app.get('/favicon.ico', (_req, res) => res.status(204).end());

app.get('/health', async (_, res) => {
  try {
    await rtdb();
    res.json({ ok: true, database: 'rtdb', frame: '/frame' });
  } catch (e) {
    res.status(503).json({ ok: false, error: e.message });
  }
});

app.get('/', (_, res) =>
  res.json({
    name: 'Netfix API',
    database: 'rtdb',
    status: 'running',
    health: '/health',
    catalog: '/catalog',
    frame: '/frame',
  })
);

async function readUserProfile(uid) {
  try {
    const snap = await (await rtdb()).ref(`users/${uid}/profile`).get();
    const value = snap.exists() ? snap.val() : null;
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

app.post(['/auth/login', '/auth/register'], async (req, res) => {
  try {
    const isRegister = req.path.endsWith('register');
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const fullName = String(req.body?.fullName || '').trim();
    const age = Number(req.body?.age);
    if (!email.includes('@') || password.length < 8 || password.length > 256) {
      return res.status(400).json({ error: 'Valid email and 8+ character password required' });
    }
    if (isRegister && (fullName.length < 2 || !Number.isInteger(age) || age < 13 || age > 120)) {
      return res.status(400).json({ error: 'Name and a valid age (13-120) are required' });
    }
    if (isRegister && email === ADMIN) {
      return res.status(403).json({ error: 'Admin registration disabled' });
    }
    const data = await authRest(isRegister ? 'signUp' : 'signInWithPassword', email, password);
    const decoded = await admin.auth().verifyIdToken(data.idToken);
    const profile = await readUserProfile(decoded.uid);
    let displayName = decoded.name || profile.name || '';
    if (isRegister) {
      await admin.auth().updateUser(decoded.uid, { displayName: fullName });
      await (await rtdb()).ref(`users/${decoded.uid}/profile`).update({
        name: fullName,
        age,
        onboarded: false,
        updatedAt: Date.now(),
      });
      displayName = fullName;
    } else if (!displayName) {
      try {
        displayName = (await admin.auth().getUser(decoded.uid)).displayName || '';
      } catch {}
    }
    res.json({
      token: data.idToken,
      refreshToken: data.refreshToken || null,
      role: decoded.admin ? 'admin' : 'user',
      email: data.email,
      name: displayName,
      nickname: profile.nickname || '',
      gender: profile.gender || '',
      onboarded: isRegister ? false : profile.onboarded === true,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/auth/google', async (req, res) => {
  try {
    const googleIdToken = String(req.body?.idToken || '').trim();
    if (!googleIdToken) return res.status(400).json({ error: 'Missing Google ID token' });
    const key = process.env.FIREBASE_WEB_API_KEY;
    if (!key) throw Error('Missing FIREBASE_WEB_API_KEY');
    const r = await fetch(
      'https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=' +
        encodeURIComponent(key),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          postBody:
            'id_token=' + encodeURIComponent(googleIdToken) +
            '&providerId=google.com',
          requestUri: 'http://localhost',
          returnSecureToken: true,
        }),
        signal: AbortSignal.timeout(12000),
      }
    );
    const data = await r.json();
    if (!r.ok) {
      return res.status(401).json({
        error: data.error?.message || 'Google authentication failed',
      });
    }
    const decoded = await admin.auth().verifyIdToken(data.idToken);
    const profile = await readUserProfile(decoded.uid);
    res.json({
      token: data.idToken,
      refreshToken: data.refreshToken || null,
      role: decoded.admin ? 'admin' : 'user',
      email: data.email || decoded.email || null,
      name: profile.name || decoded.name || '',
      onboarded: profile.onboarded === true,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/auth/refresh', async (req, res) => {
  try {
    const refreshToken = String(req.body?.refreshToken || '').trim();
    if (!refreshToken) {
      return res.status(400).json({ error: 'Missing refreshToken' });
    }
    const key = process.env.FIREBASE_WEB_API_KEY;
    if (!key) throw Error('Missing FIREBASE_WEB_API_KEY');
    const r = await fetch(
      'https://securetoken.googleapis.com/v1/token?key=' + encodeURIComponent(key),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }).toString(),
        signal: AbortSignal.timeout(12000),
      }
    );
    const j = await r.json();
    if (!r.ok) {
      return res.status(401).json({ error: j.error?.message || 'REFRESH_FAILED' });
    }
    const idToken = j.id_token;
    const decoded = await admin.auth().verifyIdToken(idToken);
    res.json({
      token: idToken,
      refreshToken: j.refresh_token || refreshToken,
      role: decoded.admin ? 'admin' : 'user',
      email: decoded.email || null,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message });
  }
});

app.post('/auth/logout', (_req, res) => res.json({ ok: true }));

app.post('/auth/forgot-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email.includes('@')) {
      return res.status(400).json({ error: 'Valid email required' });
    }
    const key = process.env.FIREBASE_WEB_API_KEY;
    if (!key) return res.status(500).json({ error: 'Missing FIREBASE_WEB_API_KEY' });
    const payload = { requestType: 'PASSWORD_RESET', email };
    const continueUrl = String(process.env.PASSWORD_RESET_CONTINUE_URL || '').trim();
    if (continueUrl.startsWith('https://')) {
      payload.continueUrl = continueUrl;
    }
    let r;
    let body = {};
    try {
      r = await fetch(
        'https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=' +
          encodeURIComponent(key),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(12000),
        }
      );
      body = await r.json().catch(() => ({}));
    } catch {
      return res.status(503).json({ error: 'Cannot reach email service. Try again.' });
    }
    if (!r.ok) {
      const code = String(body?.error?.message || 'SEND_RESET_FAILED');
      console.error('[forgot-password] Firebase sendOobCode error:', code);
      // Do not reveal whether an email exists.
      if (code === 'EMAIL_NOT_FOUND') {
        return res.json({ ok: true, sent: true });
      }
      if (code.includes('TOO_MANY_ATTEMPTS') || code.includes('EXCEED_LIMIT')) {
        return res.status(429).json({
          ok: false,
          sent: false,
          error: 'Too many reset requests. Please wait and try again.',
        });
      }
      if (code.includes('INVALID_EMAIL')) {
        return res.status(400).json({
          ok: false,
          sent: false,
          error: 'Please enter a valid email address.',
        });
      }
      if (
        code.includes('API_KEY') ||
        code.includes('OPERATION_NOT_ALLOWED') ||
        code.includes('UNAUTHORIZED_DOMAIN') ||
        code.includes('INVALID_CONTINUE_URI')
      ) {
        return res.status(500).json({
          ok: false,
          sent: false,
          error: 'Password reset service is misconfigured on server.',
        });
      }
      return res.status(502).json({
        ok: false,
        sent: false,
        error: 'Could not send reset email right now. Please try again.',
      });
    }
    res.json({ ok: true, sent: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/profile', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const profile = await readUserProfile(u.uid);
    res.json({ profile, onboarded: profile.onboarded === true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/profile', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const body = req.body || {};
    const updates = {};
    if (typeof body.name === 'string' && body.name.trim()) {
      updates.name = body.name.trim().slice(0, 80);
    }
    if (typeof body.nickname === 'string') {
      updates.nickname = body.nickname.trim().slice(0, 80);
    }
    if (typeof body.gender === 'string' && body.gender.trim()) {
      updates.gender = body.gender.trim().slice(0, 32);
    }
    if (typeof body.photo === 'string') {
      const photo = body.photo.trim();
      if (!photo) updates.photo = '';
      else if (photo.length <= 400000) updates.photo = photo;
    }
    if (body.onboarded === true) updates.onboarded = true;
    if (Object.keys(updates).length > 0) {
      updates.updatedAt = Date.now();
      await (await rtdb()).ref(`users/${u.uid}/profile`).update(updates);
    }
    const profile = await readUserProfile(u.uid);
    res.json({ profile, onboarded: profile.onboarded === true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

function formatCatalogRows(rawMap, c, isAdminUser) {
  const items = Object.values(rawMap || {}).filter(
    (x) =>
      x &&
      (x.tmdbId ||
        x.anilistId ||
        c.sources.some((s) => host(s) === x.source) ||
        x.source === 'Admin')
  );
  const compact = items
    .filter((x) => !c.hidden.includes(x.id) || isAdminUser)
    .map((x) => {
      const row = {
        id: x.id,
        title: x.title,
        kind: c.kinds?.[x.id] || x.kind,
        category: x.category || inferCategory(x),
        poster: x.poster || '',
        source: x.source || '',
        page: x.page || '',
      };
      // Stored rows can carry an old kind/category. TMDB ids know their type.
      if (String(x.id || '').startsWith('tmdb:movie:')) {
        row.kind = 'movie';
        row.category = 'movie';
      } else if (String(x.id || '').startsWith('tmdb:tv:')) {
        const cat = String(row.category || '').toLowerCase();
        if (row.kind !== 'cartoon' && cat !== 'anime' && cat !== 'kdrama') {
          row.kind = 'series';
          row.category = 'tv';
        }
      }
      for (const key of [
        'genres',
        'region',
        'language',
        'year',
        'releaseDate',
        'popularity',
        'rating',
        'overview',
        'tmdbId',
        'anilistId',
        'mediaType',
      ]) {
        if (x[key] !== undefined && x[key] !== null && x[key] !== '') {
          row[key] = x[key];
        }
      }
      if (Array.isArray(x.streams) && x.streams.length > 0) {
        row.streams = x.streams;
      }
      return row;
    });
  const kindRank = (kind) => {
    const index = c.order.indexOf(kind);
    return index < 0 ? c.order.length : index;
  };
  compact.sort(
    (a, b) =>
      kindRank(a.kind) - kindRank(b.kind) ||
      (c.priority.indexOf(a.id) < 0 ? 99999 : c.priority.indexOf(a.id)) -
        (c.priority.indexOf(b.id) < 0 ? 99999 : c.priority.indexOf(b.id))
  );
  return compact;
}

function inferCategory(item) {
  const kind = String(item.kind || '').toLowerCase();
  try {
    const type = new URL(item.page || '').searchParams.get('type')?.toLowerCase();
    if (type === 'drama') return 'kdrama';
    if (type === 'series') return 'tv';
    if (type === 'movie') return 'movie';
  } catch {}
  if (kind === 'series' && String(item.language || '').toLowerCase() === 'ko') {
    return 'kdrama';
  }
  if (kind === 'cartoon') return 'anime';
  if (kind === 'series') return 'tv';
  return kind === 'movie' ? 'movie' : '';
}

function normalizeInterests(raw) {
  const values = Array.isArray(raw)
    ? raw
    : String(raw || '').split(',');
  return [...new Set(values.map((x) => String(x || '').trim()).filter(Boolean))]
    .slice(0, 24);
}

function interestScore(row, interests) {
  const kind = String(row.kind || '').toLowerCase();
  const category = String(row.category || '').toLowerCase();
  const genres = (Array.isArray(row.genres) ? row.genres : [])
    .map((x) => String(x).toLowerCase());
  const title = String(row.title || '').toLowerCase();
  let score = 0;

  for (const raw of interests) {
    const interest = raw.toLowerCase();
    const hasGenre = genres.includes(interest) ||
      (interest === 'science' && genres.includes('sci-fi')) ||
      (interest === 'fiction' && (genres.includes('sci-fi') || genres.includes('fantasy')));
    if (hasGenre) score += 10;

    if (interest === 'anime' && (kind === 'cartoon' || category === 'anime')) score += 15;
    if (interest === 'k-drama' && category === 'kdrama') score += 15;
    if (interest === 'television' && (kind === 'series' || category === 'tv')) score += 12;
    if (interest === 'animation' && (kind === 'cartoon' || category === 'anime')) score += 12;
    if (interest === 'superheroes' &&
        (genres.includes('action') || genres.includes('sci-fi') ||
          /avengers|batman|spider|superman|marvel|x-men|justice league/.test(title))) {
      score += 8;
    }
  }
  return score;
}

app.get('/catalog/sync', async (req, res) => {
  try {
    const u = await currentUser(req);
    const batch = Number(req.query.batch) || 20;
    const reset = req.query.reset === '1' && !!u?.admin;
    const result = await syncCatalogBatch(batch, reset);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/catalog', async (req, res) => {
  try {
    const c = await cfg();
    const u = await currentUser(req);
    const titlesMap = await getTitlesMap();
    let rows = formatCatalogRows(titlesMap, c, !!u?.admin);
    const toonixRows = await toonixCatalogRows(c, !!u?.admin);
    if (toonixRows.length > 0) {
      rows = rows.filter(
        (r) =>
          !isLegacyAnimeRow(r) &&
          String(r.category || '').toLowerCase() !== 'anime' &&
          String(r.source || '').toLowerCase() !== 'toonix.bond'
      );
      rows = [...rows, ...toonixRows];
    }
    if (!u?.admin) {
      res.set('Cache-Control', 'public, max-age=60, s-maxage=180, stale-while-revalidate=300');
    }
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/preferences', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const d = await rtdb();
    const snap = await d.ref(`preferences/${u.uid}/interests`).get();
    res.json({ interests: snap.exists() ? normalizeInterests(snap.val()) : [] });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/preferences', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const interests = normalizeInterests(req.body?.interests);
    const d = await rtdb();
    await d.ref(`preferences/${u.uid}/interests`).set(interests);
    res.json({ interests });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const notificationKeys = [
  'general',
  'newArrival',
  'newServices',
  'newReleases',
  'appUpdates',
  'subscription',
];

function normalizeNotificationSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const defaults = {
    general: true,
    newArrival: false,
    newServices: false,
    newReleases: true,
    appUpdates: true,
    subscription: false,
  };
  return Object.fromEntries(
    notificationKeys.map((key) => [
      key,
      source[key] === undefined ? defaults[key] : source[key] === true,
    ])
  );
}

app.get('/notification-settings', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const d = await rtdb();
    const snap = await d.ref(`preferences/${u.uid}/notifications`).get();
    res.json({
      settings: snap.exists()
        ? normalizeNotificationSettings(snap.val())
        : normalizeNotificationSettings({}),
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/notification-settings', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const settings = normalizeNotificationSettings(req.body?.settings);
    const d = await rtdb();
    await d.ref(`preferences/${u.uid}/notifications`).set(settings);
    res.json({ settings });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/recommendations', async (req, res) => {
  try {
    const d = await rtdb();
    const c = await cfg();
    const u = await currentUser(req);
    let interests = normalizeInterests(req.query.interests);
    if (interests.length === 0 && u) {
      const snap = await d.ref(`preferences/${u.uid}/interests`).get();
      interests = snap.exists() ? normalizeInterests(snap.val()) : [];
    }
    if (interests.length === 0) return res.json([]);

    const titlesMap = await getTitlesMap();
    let rows = formatCatalogRows(titlesMap, c, !!u?.admin);
    const animeRows = await toonixCatalogRows(c, !!u?.admin);
    if (animeRows.length > 0) {
      rows = rows.filter(
        (r) =>
          !isLegacyAnimeRow(r) &&
          String(r.category || '').toLowerCase() !== 'anime' &&
          String(r.source || '').toLowerCase() !== 'toonix.bond'
      );
    }
    const ranked = rows
      .map((row) => ({ row, score: interestScore(row, interests) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || b.row.popularity - a.row.popularity)
      .slice(0, 60)
      .map((x) => x.row);
    if (animeRows.length > 0) {
      const extra = animeRows
        .map((row) => ({ row, score: interestScore(row, interests) || 0 }))
        .sort(
          (a, b) =>
            b.score - a.score ||
            (Number(b.row.rating) || 0) - (Number(a.row.rating) || 0)
        )
        .slice(0, 60)
        .map((x) => x.row);
      for (const row of extra) {
        if (!ranked.some((r) => r.id === row.id)) ranked.push(row);
      }
    }
    if (!u?.admin && req.query.interests) {
      res.set('Cache-Control', 'public, max-age=30, s-maxage=120, stale-while-revalidate=300');
    }
    res.json(ranked);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

function normSearchText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function searchScore(row, query) {
  const q = normSearchText(query);
  const title = normSearchText(row?.title);
  if (!q || !title) return 0;
  if (title === q) return 100;
  if (title.startsWith(q)) return 70;
  const words = title.split(' ');
  if (words.some((word) => word === q)) return 62;
  if (words.some((word) => word.startsWith(q))) return 55;
  if (title.includes(q)) return 40;
  const tokens = q.split(' ').filter(Boolean);
  if (tokens.length > 1 && tokens.every((token) => title.includes(token))) {
    return 30;
  }
  return 0;
}

const searchCache = new Map();

app.get('/search', async (req, res) => {
  try {
    const q = String(req.query.q || '').trim();
    const d = await rtdb();
    const c = await cfg();
    const u = await currentUser(req);
    if (q.length < 2) return res.json([]);
    const cacheKey = `${q.toLowerCase()}|${u?.admin ? 'a' : 'u'}`;
    const hit = searchCache.get(cacheKey);
    if (hit && hit.expires > Date.now()) return res.json(hit.value);

    const qTokens = normSearchText(q).split(' ').filter(Boolean);
    const storedMap = await getTitlesMap();
    const localMatches = Object.values(storedMap).filter((x) => {
      if (!x) return false;
      const hay = normSearchText(x.title);
      return qTokens.length > 0 && qTokens.every((token) => hay.includes(token));
    });

    const liveMatches = [];
    try {
      const requests = [
        fetchTmdbSearch(q, 'movie', 1),
        fetchTmdbSearch(q, 'tv', 1),
      ];
      // One failed TMDB call must not drop the other results.
      const pages = await Promise.allSettled(requests);
      for (let i = 0; i < pages.length; i++) {
        const result = pages[i];
        if (!result || result.status !== 'fulfilled' || !result.value) continue;
        const mediaType = i % 2 === 0 ? 'movie' : 'tv';
        for (const record of tmdbSearchRows(result.value, mediaType)) {
          if (!record.id || !record.title) continue;
          liveMatches.push({ ...(storedMap[record.id] || {}), ...record });
        }
      }
    } catch {}

    const mergedMap = {};
    // Live TMDB rows win over stored rows when both have the same id.
    for (const item of [...localMatches, ...liveMatches]) {
      if (item && item.id) mergedMap[item.id] = item;
    }
    let rows = formatCatalogRows(mergedMap, c, !!u?.admin);
    rows = rows.filter(
      (r) =>
        !isLegacyAnimeRow(r) &&
        String(r.category || '').toLowerCase() !== 'anime' &&
        String(r.source || '').toLowerCase() !== 'toonix.bond'
    );
    try {
      const toonixRows = await toonixCatalogRows(c, !!u?.admin);
      for (const row of toonixRows) {
        const hay = normSearchText(row.title);
        if (qTokens.length > 0 && qTokens.every((token) => hay.includes(token))) {
          rows.push(row);
        }
      }
    } catch {}
    const scores = new Map();
    for (const row of rows) {
      scores.set(row.id, searchScore(row, q));
    }
    rows.sort(
      (a, b) =>
        (scores.get(b.id) || 0) - (scores.get(a.id) || 0) ||
        (Number(b.popularity) || 0) - (Number(a.popularity) || 0) ||
        String(a.title || '').localeCompare(String(b.title || ''))
    );
    searchCache.set(cacheKey, { value: rows, expires: Date.now() + 2 * 60 * 1000 });
    if (searchCache.size > 80) {
      const oldest = searchCache.keys().next().value;
      if (oldest !== undefined) searchCache.delete(oldest);
    }
    if (!u?.admin) {
      res.set('Cache-Control', 'public, max-age=60, s-maxage=180, stale-while-revalidate=300');
    }
    res.json(rows);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

async function extractMultiMoviesDirectStreams(pageUrl, sourceList) {
  const streams = [];
  const headersMap = {};
  try {
    const htmlText = await fetchHtml(pageUrl, sourceList, 0, 7000);
    const cfgMatch = htmlText.match(/const\s+watchConfig\s*=\s*(\{[\s\S]*?\});/);
    if (!cfgMatch) return { streams, streamHeaders: headersMap };
    const wCfg = JSON.parse(cfgMatch[1]);
    const servers = Array.isArray(wCfg.initialServers) ? wCfg.initialServers : [];
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

    for (const srv of servers.slice(0, 3)) {
      if (!srv?.url || !/^https:\/\//i.test(srv.url)) continue;
      try {
        const srvOrigin = new URL(srv.url).origin;
        const r2 = await fetch(srv.url, {
          headers: { 'User-Agent': ua, Referer: pageUrl },
          signal: AbortSignal.timeout(5500),
        });
        if (!r2.ok) continue;
        const h2 = await r2.text();
        const pf = h2.match(/<iframe[^>]+id="playerFrame"[^>]+src="([^"]+)"/i);
        let candidateHtml = h2;
        let refererUrl = srv.url;
        if (pf) {
          const proxyUrl = new URL(pf[1].replace(/&amp;/g, '&'), srv.url).href;
          const r3 = await fetch(proxyUrl, {
            headers: { 'User-Agent': ua, Referer: srv.url },
            signal: AbortSignal.timeout(5500),
          });
          if (r3.ok) {
            candidateHtml = await r3.text();
            refererUrl = `${srvOrigin}/`;
          }
        }
        const ds = candidateHtml.match(/var\s+(?:directSrc|src)\s*=\s*"([^"]+)"/);
        if (ds) {
          const streamUrl = ds[1].replace(/\\\//g, '/').trim();
          if (/^https:\/\//i.test(streamUrl) && !streams.includes(streamUrl)) {
            streams.push(streamUrl);
            if (!headersMap.Referer) {
              headersMap.Referer = refererUrl;
              headersMap.Origin = srvOrigin;
              headersMap['User-Agent'] = ua;
            }
          }
        }
      } catch {}
    }
  } catch {}
  return { streams, streamHeaders: headersMap };
}

async function extractAnimoStreamData(pageUrl, requestedSeason = 1, requestedEp = 1) {
  const streams = [];
  const episodes = [];
  const headersMap = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    Referer: 'https://www.animostream.xyz/',
  };

  try {
    const html = await fetchHtml(pageUrl, ['https://www.animostream.xyz/']);
    const m = html.match(/var\s+animeData\s*=\s*(\{[\s\S]*?\});/);
    if (!m) return { streams, episodes, streamHeaders: headersMap };

    const animeData = JSON.parse(m[1]);
    const seasonKeys = Object.keys(animeData);
    if (seasonKeys.length === 0) return { streams, episodes, streamHeaders: headersMap };

    const sKey = `s${requestedSeason}` in animeData ? `s${requestedSeason}` : seasonKeys[0];
    const seasonObj = animeData[sKey] || {};
    const langKey = Object.keys(seasonObj)[0] || 'hindi';
    const langObj = seasonObj[langKey] || {};
    const servers = langObj.servers || langObj;

    let maxEps = 0;
    for (const serverUrls of Object.values(servers)) {
      if (Array.isArray(serverUrls)) {
        maxEps = Math.max(maxEps, serverUrls.length);
      }
    }

    const cleanBaseUrl = pageUrl.split('?')[0];
    for (let ep = 1; ep <= maxEps; ep++) {
      episodes.push(`${cleanBaseUrl}?s=${sKey.replace('s', '')}&e=${ep}`);
    }

    const targetEpIdx = requestedEp - 1;
    for (const [srvName, serverUrls] of Object.entries(servers)) {
      if (Array.isArray(serverUrls) && serverUrls[targetEpIdx]) {
        const url = serverUrls[targetEpIdx];
        if (url && !streams.includes(url)) {
          streams.push(url);
        }
      }
    }
  } catch (e) {}

  return { streams: [...new Set(streams)], episodes, streamHeaders: headersMap };
}

async function extractHelloAnimeDirectStreams(pageUrl, sourceList) {
  const streams = [];
  const headersMap = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    Referer: 'https://helloanime.in/',
  };

  try {
    const u = new URL(pageUrl);
    const id = u.searchParams.get('id');
    const type = u.searchParams.get('type') || 'Series';
    const season = u.searchParams.get('s') || '1';
    const ep = u.searchParams.get('episode') || u.searchParams.get('e') || '1';

    if (!id) return { streams, streamHeaders: headersMap };

    const isMovie = type.toLowerCase() === 'movie';
    const embedUrl = isMovie
      ? `https://blakiteapi.xyz/embed/${encodeURIComponent(id)}`
      : `https://blakiteapi.xyz/embed/${encodeURIComponent(id)}/${season}-${ep}`;

    const r = await fetch(embedUrl, {
      headers: {
        'User-Agent': headersMap['User-Agent'],
        Referer: pageUrl,
      },
      signal: AbortSignal.timeout(6000),
    });

    if (r.ok) {
      const bHtml = await r.text();
      const dataIdMatch = bHtml.match(/"dataId"\s*:\s*"([^"]+)"/);
      if (dataIdMatch) {
        const dataId = dataIdMatch[1];
        const B = 'https://hugh.cdn.rumble.cloud/video/';
        for (const code of ['gaa', 'haa', 'caa', 'baa']) {
          const directMp4 = `${B}${dataId}.${code}.mp4`;
          try {
            const hr = await fetch(directMp4, {
              method: 'HEAD',
              headers: { 'User-Agent': headersMap['User-Agent'] },
              signal: AbortSignal.timeout(3000),
            });
            if (hr.ok) {
              streams.push(directMp4);
              break;
            }
          } catch {}
        }
      }
      streams.push(embedUrl);
    }
  } catch (e) {}

  return { streams: [...new Set(streams)], streamHeaders: headersMap };
}

function extractTitleDetails(html, item) {
  const $ = load(html || '');
  const meta = (key) =>
    $(`meta[property="${key}"]`).attr('content') ||
    $(`meta[name="${key}"]`).attr('content') ||
    '';
  const text = (selector) => $(selector).first().text().replace(/\s+/g, ' ').trim();
  const title = meta('og:title') || text('h1') || item.title || 'Untitled';
  const overview = meta('og:description') ||
    meta('description') ||
    text('.synopsis, .description, .overview, [itemprop="description"]');
  const poster = meta('og:image') || item.poster || '';
  const yearMatch = `${title} ${overview}`.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? yearMatch[0] : String(item.year || '');
  const genres = [];
  const keywordText = meta('keywords') || meta('genre');
  for (const value of keywordText.split(',')) {
    const genre = value.trim();
    if (genre && !genres.includes(genre)) genres.push(genre);
  }

  $('.genres a, .genre a, [itemprop="genre"]').each((_, el) => {
    const genre = $(el).text().replace(/\s+/g, ' ').trim();
    if (genre && !genres.includes(genre)) genres.push(genre);
  });
  const cast = [];
  $('.cast a, .actors a, [itemprop="actor"]').each((_, el) => {
    const name = $(el).text().replace(/\s+/g, ' ').trim();
    if (name && !cast.some((x) => x.name === name)) {
      cast.push({ name, role: 'Cast', photo: '' });
    }
  });
  const trailers = [];
  $('iframe[src*="youtube"], iframe[data-src*="youtube"]').each((_, el) => {
    const src = $(el).attr('src') || $(el).attr('data-src') || '';
    const key = src.match(/(?:embed\/|v=)([^?&/]+)/)?.[1] || '';
    if (key) {
      trailers.push(youtubeTrailer({ name: 'Trailer', key, type: 'Trailer' }));
    }
  });
  const runtimeMatch = html.match(/(?:runtime|duration)[^0-9]{0,30}(\d{1,3})\s*(?:min|minutes)/i);
  const ratingMatch = meta('rating') || meta('og:rating');

  return {
    id: item.id,
    title,
    overview,
    poster,
    backdrop: meta('og:image') || poster,
    rating: Number(ratingMatch) || Number(item.rating) || 0,
    year,
    ageRating: meta('content-rating') || '13+',
    country: item.country || '',
    region: item.region || '',
    genres: genres.length > 0 ? genres : (Array.isArray(item.genres) ? item.genres : []),
    runtime: runtimeMatch ? Number(runtimeMatch[1]) : Number(item.runtime) || 0,
    hasSubtitles: /subtitle|captions/i.test(html),
    cast,
    trailers,
    similar: [],
    embedUrl: vidriftEmbedUrl(item),
  };
}

function youtubeTrailer(video) {
  const key = String(video?.key || '').trim();
  return {
    name: String(video?.name || 'Trailer'),
    key,
    type: String(video?.type || 'Trailer'),
    thumbnail:
      video?.thumbnail ||
      (key ? `https://img.youtube.com/vi/${key}/hqdefault.jpg` : ''),
    url: video?.url || (key ? `https://www.youtube.com/watch?v=${key}` : ''),
    embedUrl: key
      ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&rel=0&modestbranding=1&playsinline=1`
      : '',
  };
}

const DETAILS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const detailsCacheKey = (id) =>
  crypto.createHash('sha256').update('v2|' + String(id)).digest('hex');

async function fetchTmdbDetails(item) {
  const apiKey = process.env.TMDB_API_KEY;
  if (!apiKey || !item.tmdbId) return null;
  const mediaType =
    item.mediaType === 'movie' ||
    String(item.kind || '').toLowerCase() === 'movie'
      ? 'movie'
      : 'tv';
  const url =
    `https://api.themoviedb.org/3/${mediaType}/${encodeURIComponent(item.tmdbId)}` +
    `?api_key=${encodeURIComponent(apiKey)}&append_to_response=credits,videos`;
  const r = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw Error('TMDB details HTTP ' + r.status);
  return r.json();
}

async function fetchYouTubeTrailer(title, year) {
  const query = encodeURIComponent(`${title} ${year || ''} official trailer`);
  const url = `https://www.youtube.com/results?search_query=${query}`;
  const r = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125 Safari/537.36',
      Accept: 'text/html',
    },
    signal: AbortSignal.timeout(5000),
  });
  if (!r.ok) throw Error('YouTube search HTTP ' + r.status);
  const html = await r.text();
  const match =
    html.match(/"videoId":"([A-Za-z0-9_-]{11})"/) ||
    html.match(/youtu\.be\/([A-Za-z0-9_-]{11})/) ||
    html.match(/watch\?v=([A-Za-z0-9_-]{11})/);
  if (!match) return null;
  return youtubeTrailer({
    name: `${title} Official Trailer`,
    key: match[1],
    type: 'Trailer',
  });
}

const toonixTmdbCache = new Map();

// Finds the TMDB entry for a Toonix title by name, year and type.
async function toonixTmdbItem(item, meta) {
  if (!process.env.TMDB_API_KEY) return null;
  const title = String(item?.title || meta?.title || '').trim();
  if (!title) return null;
  const isMovie =
    String(item?.mediaType || '').toLowerCase() === 'movie' ||
    String(item?.kind || '').toLowerCase() === 'movie';
  const mediaType = isMovie ? 'movie' : 'tv';
  const year = String(meta?.year || item?.year || '').trim();
  const key = `${mediaType}|${normSearchText(title)}|${year}`;
  if (toonixTmdbCache.has(key)) return toonixTmdbCache.get(key);
  let out = null;
  try {
    const json = await fetchTmdbSearch(title, mediaType, 1);
    const want = normSearchText(title);
    const wantTokens = want.split(' ').filter(Boolean);
    let best = null;
    let bestScore = -1;
    for (const r of json?.results || []) {
      const name = normSearchText(r.name || r.title || '');
      if (!name) continue;
      let score = 0;
      if (name === want) score += 100;
      else if (name.startsWith(want) || want.startsWith(name)) score += 40;
      else {
        // TMDB names often add words like "the movie" or change spacing.
        const nameTokens = name.split(' ').filter(Boolean);
        const common = nameTokens.filter((t) => wantTokens.includes(t)).length;
        const ratio = common / Math.max(wantTokens.length, nameTokens.length, 1);
        if (common < 3 || ratio < 0.6) continue;
        score += Math.round(ratio * 70);
      }
      const rYear =
        Number(String(r.release_date || r.first_air_date || '').slice(0, 4)) || 0;
      const iYear = Number(year) || 0;
      if (rYear && iYear) score += Math.max(0, 30 - Math.abs(rYear - iYear) * 3);
      else if (!iYear) score += 5;
      if (Array.isArray(r.genre_ids) && r.genre_ids.includes(16)) score += 10;
      score += Math.min(10, (Number(r.popularity) || 0) / 40);
      if (score > bestScore) {
        bestScore = score;
        best = r;
      }
    }
    if (best?.id) {
      out = { ...item, title, tmdbId: String(best.id), mediaType };
    }
  } catch {}
  toonixTmdbCache.set(key, out);
  if (toonixTmdbCache.size > 200) {
    const oldest = toonixTmdbCache.keys().next().value;
    if (oldest !== undefined) toonixTmdbCache.delete(oldest);
  }
  return out;
}

app.get('/details/:id', async (req, res) => {
  try {
    const d = await rtdb();
    const c = await cfg();
    const item = await resolveTitleItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Title not found' });
    if (c.hidden.includes(item.id)) return res.status(404).json({ error: 'Hidden' });
    const toonixItem = itemIsToonix(item);
    const toonixMeta = toonixItem
      ? await Toonix.pageDetails(
          Toonix.parseToonixId(item.id) || Toonix.parseToonixPage(item.page) || {}
        )
      : null;
    const embedUrl =
      toonixItem || itemIsAnime(item)
        ? ''
        : movieDeckUrlForItem(item, req.query.server);
    const cacheRef = d.ref('detailsCache/' + detailsCacheKey(item.id));

    try {
      const cachedSnap = await cacheRef.get();
      if (cachedSnap.exists()) {
        const cached = cachedSnap.val();
        if (
          cached?.details &&
          Date.now() - Number(cached.cachedAt || 0) < DETAILS_CACHE_TTL_MS &&
          ((cached.details.cast?.length || 0) > 0 ||
            (cached.details.trailers?.length || 0) > 0)
        ) {
          return res.json({
            ...cached.details,
            embedUrl,
            frameUrl: toonixItem || itemIsAnime(item) ? '' : frameUrlFor(req, embedUrl),
            serverMeta: {
              tmdbKeyConfigured: !!process.env.TMDB_API_KEY,
              tmdbId: item.tmdbId || '',
              mediaType: item.mediaType || '',
              tmdbError: '',
              cached: true,
            },
          });
        }
      }
    } catch {}

    let html = '';
    if (
      !toonixItem &&
      item.page &&
      !isVidriftEmbedUrl(item.page) &&
      (await allowed(item.page, c.sources))
    ) {
      try {
        html = await fetchHtml(item.page, c.sources, 0, 12000);
      } catch {}
    }
    let details = extractTitleDetails(html, item);
    if (toonixMeta) {
      details = {
        ...details,
        title: toonixMeta.title || details.title || item.title,
        overview: toonixMeta.overview || details.overview,
        poster: item.poster || toonixMeta.poster || details.poster,
        backdrop:
          toonixMeta.backdrop || details.backdrop || item.poster || details.poster,
        year: toonixMeta.year || details.year,
        genres:
          toonixMeta.genres && toonixMeta.genres.length > 0
            ? toonixMeta.genres
            : details.genres,
      };
    }
    let tmdbError = '';
    try {
      const tmdbTarget = item.tmdbId
        ? item
        : toonixItem
        ? await toonixTmdbItem(item, toonixMeta)
        : null;
      const tmdb = tmdbTarget ? await fetchTmdbDetails(tmdbTarget) : null;
      if (tmdb) {
        const cast = (tmdb.credits?.cast || [])
          .slice(0, 12)
          .map((member) => ({
            name: member.name || '',
            role: member.character || 'Cast',
            photo: member.profile_path
              ? `https://image.tmdb.org/t/p/w185${member.profile_path}`
              : '',
          }))
          .filter((member) => member.name);
        const videos = (tmdb.videos?.results || [])
          .filter(
            (video) =>
              video.site === 'YouTube' &&
              ['Trailer', 'Teaser'].includes(video.type) &&
              video.key
          )
          .slice(0, 6)
          .map((video) =>
            youtubeTrailer({
              name: video.name || 'Trailer',
              key: video.key,
              type: video.type || 'Trailer',
            })
          );
        details = {
          ...details,
          overview: tmdb.overview || details.overview,
          poster: tmdb.poster_path
            ? `https://image.tmdb.org/t/p/w500${tmdb.poster_path}`
            : details.poster,
          backdrop: tmdb.backdrop_path
            ? `https://image.tmdb.org/t/p/original${tmdb.backdrop_path}`
            : details.backdrop,
          rating: Number(tmdb.vote_average) || details.rating,
          year:
            (tmdb.release_date || tmdb.first_air_date || '').slice(0, 4) ||
            details.year,
          country: tmdb.origin_country?.[0] || details.country,
          genres:
            (tmdb.genres || []).map((genre) => genre.name).filter(Boolean)
              .length > 0
              ? (tmdb.genres || []).map((genre) => genre.name).filter(Boolean)
              : details.genres,
          runtime:
            tmdb.runtime ||
            tmdb.episode_run_time?.[0] ||
            details.runtime,
          cast: cast.length > 0 ? cast : details.cast,
          trailers: videos.length > 0 ? videos : details.trailers,
        };
      }
    } catch (e) {
      tmdbError = e.message || 'TMDB details failed';
    }

    if (!toonixItem && (!Array.isArray(details.trailers) || details.trailers.length === 0)) {
      try {
        const trailer = await fetchYouTubeTrailer(
          details.title || item.title,
          details.year
        );
        if (trailer) details.trailers = [trailer];
      } catch {}
    }

    const payload = {
      ...details,
      cast: (details.cast || []).filter((m) => m && m.name),
      trailers: (details.trailers || [])
        .filter((t) => t && (t.key || t.url))
        .map((t) => youtubeTrailer(t)),
    };
    if (payload.cast.length > 0 || payload.trailers.length > 0) {
      try {
        await cacheRef.set({ cachedAt: Date.now(), details: payload });
      } catch {}
    }
    res.json({
      ...payload,
      embedUrl,
      frameUrl: toonixItem || itemIsAnime(item) ? '' : frameUrlFor(req, embedUrl),
      serverMeta: {
        tmdbKeyConfigured: !!process.env.TMDB_API_KEY,
        tmdbId: item.tmdbId || '',
        mediaType: item.mediaType || '',
        tmdbError,
      },
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Streaming platforms shown on the Home page. Provider ids are TMDB watch
// providers for India.
const STREAMING_PLATFORMS = [
  { key: 'netflix', name: 'Netflix', provider: 8, color: '#E50914' },
  { key: 'jiohotstar', name: 'JioHotstar', provider: 2336, color: '#1F4FD8' },
  { key: 'crunchyroll', name: 'Crunchyroll', provider: 283, color: '#F47521' },
  { key: 'primevideo', name: 'Prime Video', provider: 119, color: '#00A8E1' },
  { key: 'appletv', name: 'Apple TV+', provider: 350, color: '#2B2B30' },
  { key: 'zee5', name: 'ZEE5', provider: 232, color: '#8230C6' },
  { key: 'sonyliv', name: 'SonyLIV', provider: 237, color: '#E6B800' },
];

const platformCache = new Map();

function platformDiscoverRow(item, mediaType, forceAnime = false) {
  const row = tmdbRowFromItem(item, mediaType);
  const looksAnime =
    forceAnime ||
    row.category === 'anime' ||
    (row.language === 'ja' && (row.genres || []).includes('Animation'));
  if (looksAnime) {
    // Anime rows keep their TMDB id. They are matched to Toonix below; if no
    // Toonix title exists they still play from the MovieDeck servers.
    row.kind = 'cartoon';
    row.category = 'anime';
  }
  return row;
}

// Titles available on a streaming platform: movies, series and anime.
app.get('/platform/:key', async (req, res) => {
  try {
    const platform = STREAMING_PLATFORMS.find((p) => p.key === req.params.key);
    if (!platform) return res.status(404).json({ error: 'Unknown platform' });
    const kind = ['all', 'movie', 'series', 'anime'].includes(String(req.query.kind))
      ? String(req.query.kind)
      : 'all';
    const page = Math.min(Math.max(Number(req.query.page) || 1, 1), 20);
    const cacheKey = `${platform.key}:${kind}:${page}`;
    const cached = platformCache.get(cacheKey);
    if (cached && cached.expires > Date.now()) return res.json(cached.value);

    const baseParams = {
      with_watch_providers: platform.provider,
      watch_region: 'IN',
      with_watch_monetization_types: 'flatrate',
      sort_by: 'popularity.desc',
      page,
      include_adult: false,
    };
    const calls = [];
    const addDiscover = (mediaType, params, anime) => {
      calls.push(
        fetchTmdb(`/discover/${mediaType}`, params).then((j) => ({
          j,
          mediaType,
          anime,
        }))
      );
    };
    if (kind === 'movie') {
      addDiscover('movie', baseParams, false);
    } else if (kind === 'series') {
      addDiscover('tv', baseParams, false);
    } else if (kind === 'anime') {
      const animeParams = {
        ...baseParams,
        with_genres: '16',
        with_original_language: 'ja',
      };
      addDiscover('movie', animeParams, true);
      addDiscover('tv', animeParams, true);
    } else {
      addDiscover('movie', baseParams, false);
      addDiscover('tv', baseParams, false);
    }
    const settled = await Promise.allSettled(calls);
    const rows = [];
    let totalPages = 1;
    for (const result of settled) {
      if (!result || result.status !== 'fulfilled' || !result.value?.j) continue;
      const { j, mediaType, anime } = result.value;
      totalPages = Math.max(totalPages, Number(j.total_pages) || 1);
      for (const item of j.results || []) {
        const row = platformDiscoverRow(item, mediaType, anime);
        if (row?.id && row?.title) rows.push(row);
      }
    }
    const seen = new Set();
    let unique = rows.filter((row) => {
      if (seen.has(row.id)) return false;
      seen.add(row.id);
      return true;
    });
    unique = await Promise.all(
      unique.map(async (row) => {
        if (String(row.category || '').toLowerCase() !== 'anime') return row;
        const match = await toonixMatchForItem(row);
        if (!match) return row;
        return {
          ...match,
          poster: match.poster || row.poster,
          overview: row.overview || match.overview || '',
          popularity: Number(row.popularity) || 0,
          rating: Number(row.rating) || 0,
        };
      })
    );
    unique.sort(
      (a, b) => (Number(b.popularity) || 0) - (Number(a.popularity) || 0)
    );
    const maxPage = Math.min(totalPages, 20);
    const payload = {
      key: platform.key,
      name: platform.name,
      kind,
      page,
      hasMore: page < maxPage,
      totalPages: maxPage,
      items: unique,
    };
    platformCache.set(cacheKey, {
      value: payload,
      expires: Date.now() + 10 * 60 * 1000,
    });
    if (platformCache.size > 120) {
      const oldest = platformCache.keys().next().value;
      if (oldest !== undefined) platformCache.delete(oldest);
    }
    res.set('Cache-Control', 'public, max-age=120, s-maxage=600, stale-while-revalidate=900');
    res.json(payload);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Server list for the in-app Servers tab: stream URLs per MovieDeck server,
// or the HelloAnime stream for anime.
app.get('/servers/:id', async (req, res) => {
  try {
    const c = await cfg();
    const item = await resolveTitleItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Title not found' });
    if (c.hidden.includes(item.id)) return res.status(404).json({ error: 'Hidden' });
    const season = Math.max(1, Number(req.query.season) || 1);
    const episode = Math.max(1, Number(req.query.episode) || 1);
    const toonixTarget = itemIsToonix(item)
      ? item
      : itemIsAnime(item)
      ? await toonixMatchForItem(item)
      : null;
    if (toonixTarget) {
      return res.json(toonixServerPayload(item, toonixTarget, season, episode));
    }
    if (itemIsAnime(item)) {
      // Anime without a Toonix match falls back to the MovieDeck servers.
      const tmdbId = itemTmdbId(item);
      if (!tmdbId) {
        return res.status(404).json({ error: 'No stream servers for this title' });
      }
      const mediaType = itemMediaType(item);
      const servers = MOVIEDECK_SERVERS.map((s) => ({
        key: s.key,
        host: s.host,
        url:
          mediaType === 'movie'
            ? s.movie(tmdbId)
            : s.tv(tmdbId, season, episode),
        downloads: !!s.downloads,
        reportsProgress: !!s.reportsProgress,
      }));
      const requested = String(req.query.server || '').trim().toLowerCase();
      const activeMd = MOVIEDECK_SERVERS.find((s) => s.key === requested);
      return res.json({
        id: item.id,
        title: item.title,
        anime: true,
        defaultServer: DEFAULT_MOVIEDECK_SERVER,
        activeServer: activeMd ? activeMd.key : DEFAULT_MOVIEDECK_SERVER,
        season,
        episode,
        servers,
      });
    }
    const tmdbId = itemTmdbId(item);
    if (!tmdbId) {
      return res.status(404).json({ error: 'No stream servers for this title' });
    }
    const mediaType = itemMediaType(item);
    const servers = MOVIEDECK_SERVERS.map((s) => ({
      key: s.key,
      host: s.host,
      url: mediaType === 'movie' ? s.movie(tmdbId) : s.tv(tmdbId, season, episode),
      downloads: !!s.downloads,
      reportsProgress: !!s.reportsProgress,
    }));
    const active = getMovieDeckServer(String(req.query.server || DEFAULT_MOVIEDECK_SERVER));
    res.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=600');
    res.json({
      id: item.id,
      title: item.title,
      anime: false,
      defaultServer: DEFAULT_MOVIEDECK_SERVER,
      activeServer: active.key,
      season,
      episode,
      servers,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/play/:id', async (req, res) => {
  try {
    const d = await rtdb();
    const c = await cfg();
    const item = await resolveTitleItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Title not found' });
    if (c.hidden.includes(item.id)) return res.status(404).json({ error: 'Hidden' });

    const requestedEpisode = String(req.query.episode || '').trim();
    const seasonQuery = req.query.season;
    const requestedSeason =
      seasonQuery === undefined || seasonQuery === '' ? NaN : Number(seasonQuery);
    const ad = c.ads.length ? c.ads[Math.floor(Math.random() * c.ads.length)] : '';

    const toonixTarget = itemIsToonix(item)
      ? item
      : itemIsAnime(item)
      ? await toonixMatchForItem(item)
      : null;
    if (toonixTarget) {
      const txItem = {
        ...toonixTarget,
        poster: toonixTarget.poster || item.poster || '',
        title: item.title || toonixTarget.title || '',
      };
      const info = await buildToonixPlayInfo(
        req,
        txItem,
        requestedEpisode,
        requestedSeason
      );
      if (!info || (!info.frameUrl && !info.page && info.streams.length === 0)) {
        return res.status(404).json({ error: 'No playable stream found' });
      }
      res.set('Cache-Control', 'public, max-age=15, s-maxage=30, stale-while-revalidate=60');
      return res.json({ ...info, ad, server: 'toonix' });
    }

    // Anime without a Toonix match, movies and series play from the MovieDeck
    // server list. Everything else is gone.
    const movieDeckInfo = await buildMovieDeckPlayInfo(
      req,
      item,
      String(req.query.server || DEFAULT_MOVIEDECK_SERVER),
      requestedEpisode,
      requestedSeason
    );
    if (!movieDeckInfo) {
      return res.status(404).json({ error: 'No playable source found' });
    }
    res.set('Cache-Control', 'public, max-age=30, s-maxage=120, stale-while-revalidate=300');
    return res.json({ ...movieDeckInfo, ad });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Download source for a title: a direct HLS/MP4 URL the app can save
// locally. VidRift embeds carry their main stream URL in the embed page's
// embedMeta object, so download it with a mobile-browser user agent.
const DOWNLOAD_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

async function resolveVidriftDirectUrl(embedUrl) {
  try {
    const response = await fetch(embedUrl, {
      headers: {
        'User-Agent': DOWNLOAD_UA,
        Referer: 'https://embed.vidrift.net/',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) return '';
    const html = await response.text();
    const unescape = (value) =>
      value
        .replace(/\\u0026/gi, '&')
        .replace(/\\\//g, '/')
        .replace(/&amp;/g, '&');
    const pick = (key) => {
      const match = html.match(new RegExp(`"${key}":"([^"]+)"`));
      if (!match) return '';
      return unescape(match[1]);
    };
    // Orion stream entries look like:
    // {"index":0,"url":"/api/orion/<hash>/master.m3u8","name":"Orion · Hindi",...}
    let hindi = '';
    let firstOrion = '';
    const streamRe =
      /\{"index":\d+,"url":"([^"]+)","proxyUrl":"([^"]*)"[^{}]*?"name":"([^"]*)"/g;
    let m;
    while ((m = streamRe.exec(html)) !== null) {
      const raw = unescape(m[1] || m[2] || '');
      if (!raw) continue;
      const abs = raw.startsWith('http')
        ? raw
        : `https://embed.vidrift.net${raw.startsWith('/') ? '' : '/'}${raw}`;
      if (!firstOrion) firstOrion = abs;
      const dub = String(m[3] || '').split(' · ')[1] || '';
      if (!hindi && dub.toLowerCase() === 'hindi') hindi = abs;
    }
    // Prefer a Hindi dub when VidRift has one.
    return (
      hindi ||
      pick('bigbangUrl') ||
      pick('bigbangFallback') ||
      pick('bigbangLast') ||
      firstOrion ||
      ''
    );
  } catch {
    return '';
  }
}

app.get('/download/:id', async (req, res) => {
  try {
    const c = await cfg();
    const item = await resolveTitleItem(req.params.id);
    if (!item) return res.status(404).json({ error: 'Title not found' });
    if (c.hidden.includes(item.id)) return res.status(404).json({ error: 'Hidden' });

    const requestedEpisode = String(req.query.episode || '').trim();
    const seasonQuery = req.query.season;
    const requestedSeason =
      seasonQuery === undefined || seasonQuery === '' ? NaN : Number(seasonQuery);

    const toonixDownloadItem = itemIsToonix(item)
      ? item
      : itemIsAnime(item)
      ? await toonixMatchForItem(item)
      : null;
    if (toonixDownloadItem) {
      const info = await buildToonixPlayInfo(
        req,
        toonixDownloadItem,
        requestedEpisode,
        requestedSeason
      );
      const streams = info?.streams || [];
      const url =
        streams.find((u) => !/\/api\/stream\/s\//i.test(u)) || streams[0] || '';
      if (!url) {
        return res
          .status(404)
          .json({ error: 'No download source found for this title.' });
      }
      return res.json({
        url,
        kind: /\.m3u8(?:$|\?)/i.test(url) ? 'hls' : 'file',
        headers: {
          'User-Agent': Toonix.TOONIX_UA,
          Referer: 'https://toonix.bond/',
        },
        page: info?.sourcePage || item.page || '',
      });
    }

    const embedBase = vidriftPageForItem(item);
    if (embedBase) {
      const info = await buildVidriftPlayInfo(
        item,
        embedBase,
        requestedEpisode,
        requestedSeason
      );
      const url = await resolveVidriftDirectUrl(info.page);
      if (url && /^https:\/\//i.test(url)) {
        return res.json({
          url,
          kind: 'hls',
          headers: {
            Referer: 'https://embed.vidrift.net/',
            'User-Agent': DOWNLOAD_UA,
          },
          page: info.page,
        });
      }
      // Datacenter hosts are often blocked by VidRift. Let the app resolve
      // the stream from the embed page on the device network.
      return res.json({
        url: '',
        kind: 'embed',
        embedUrl: info.page,
        headers: {
          Referer: 'https://embed.vidrift.net/',
          'User-Agent': DOWNLOAD_UA,
        },
        page: info.page,
      });
    }

    const streams = Array.isArray(item.streams)
      ? item.streams.filter((u) => /^https:\/\//i.test(String(u || '')))
      : [];
    if (streams.length === 0) {
      return res.status(404).json({ error: 'No download source found for this title.' });
    }
    const url = streams[0];
    return res.json({
      url,
      kind: /\.m3u8(?:$|\?)/i.test(url) ? 'hls' : 'file',
      headers: {},
      page: item.page || '',
    });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

// Public title comments, ratings and actor lookup. These routes sit before the
// auth gate: guests can read comments, signed-in users can write.
function commentKey(titleId) {
  return String(titleId || '').replace(/[.#$/[\]]/g, '_');
}

app.get('/comments/:titleId', async (req, res) => {
  try {
    const d = await rtdb();
    const u = await currentUser(req);
    const snap = await d
      .ref(`titleComments/${commentKey(req.params.titleId)}`)
      .get();
    const map = snap.exists() ? snap.val() : {};
    const list = Object.entries(map)
      .map(([id, c]) => {
        const likedBy =
          c?.likedBy && typeof c.likedBy === 'object' ? Object.keys(c.likedBy) : [];
        return {
          id,
          name: String(c?.name || 'User'),
          text: String(c?.text || ''),
          photo: String(c?.photo || ''),
          createdAt: Number(c?.createdAt) || 0,
          likes: likedBy.length,
          liked: !!u && likedBy.includes(u.uid),
        };
      })
      .filter((x) => x.text)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100);
    res.json(list);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/comments/:titleId', async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'Comment text required' });
    if (text.length > 500) {
      return res.status(400).json({ error: 'Comment is too long' });
    }
    const u = await currentUser(req);
    let name = String(req.body?.name || '').trim();
    if (!name && u) {
      try {
        name = (await admin.auth().getUser(u.uid)).displayName || '';
      } catch {}
      if (!name) name = String(u.name || u.email || '').split('@')[0];
    }
    if (!name) name = 'Guest';
    const d = await rtdb();
    const ref = d.ref(`titleComments/${commentKey(req.params.titleId)}`).push();
    const rawPhoto = String(req.body?.photo || '').trim();
    const photo = rawPhoto.length <= 400000 ? rawPhoto : '';
    const entry = {
      name: name.slice(0, 60),
      text,
      photo,
      createdAt: Date.now(),
    };
    await ref.set(entry);
    res.json({ id: ref.key, ...entry, likes: 0, liked: false });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/comments/:titleId/:commentId/like', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Sign in required' });
    const enabled = req.body?.enabled === true;
    const base = `titleComments/${commentKey(req.params.titleId)}/${
      req.params.commentId
    }/likedBy/${u.uid}`;
    const d = await rtdb();
    if (enabled) await d.ref(base).set(true);
    else await d.ref(base).remove();
    const snap = await d
      .ref(
        `titleComments/${commentKey(req.params.titleId)}/${
          req.params.commentId
        }/likedBy`
      )
      .get();
    const likes = snap.exists() ? Object.keys(snap.val()).length : 0;
    res.json({ ok: true, likes, liked: enabled });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/rating', async (req, res) => {
  try {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ error: 'Authentication required' });
    const titleId = String(req.body?.title_id || '');
    const stars = Number(req.body?.rating);
    if (!titleId || !Number.isFinite(stars) || stars < 1 || stars > 5) {
      return res.status(400).json({ error: 'Valid title_id and 1-5 rating required' });
    }
    const d = await rtdb();
    await d
      .ref(`users/${u.uid}/ratings/${commentKey(titleId)}`)
      .set({ stars: Math.round(stars), updated: Date.now() });
    res.json({ ok: true, rating: Math.round(stars) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.get('/actor/:name', async (req, res) => {
  try {
    const name = String(req.params.name || '').trim();
    if (!name) return res.json([]);
    const search = await fetchTmdb('/search/person', {
      query: name,
      include_adult: false,
    });
    const person = (search?.results || [])[0];
    if (!person) return res.json([]);
    const credits = await fetchTmdb(`/person/${person.id}/combined_credits`);
    const rows = (credits?.cast || [])
      .filter((c) => c.media_type === 'movie' || c.media_type === 'tv')
      .sort((a, b) => (Number(b.popularity) || 0) - (Number(a.popularity) || 0))
      .slice(0, 40)
      .map((c) => tmdbRowFromItem(c, c.media_type));
    res.set('Cache-Control', 'public, max-age=300, s-maxage=900, stale-while-revalidate=1800');
    res.json(rows);
  } catch {
    res.json([]);
  }
});

installLiveRoutes(app, { rtdb });

// Public app version control stored at settings/version_control in RTDB.
// Example: { "1.1.0": false, "1.2.0": true }.
app.get('/version-control', async (_req, res) => {
  try {
    const snap = await (await rtdb()).ref('settings/version_control').get();
    const value = snap.exists() && snap.val() && typeof snap.val() === 'object'
      ? snap.val()
      : {};
    const source = value.versions && typeof value.versions === 'object'
      ? value.versions
      : value;
    const versions = {};
    for (const [key, allowed] of Object.entries(source)) {
      if (typeof allowed !== 'boolean') continue;
      const normalized = String(key).trim().replace(/_/g, '.');
      if (normalized) versions[normalized] = allowed;
    }
    res.set('Cache-Control', 'no-store');
    res.json({
      versions,
      message: typeof value.message === 'string' ? value.message : '',
      updateUrl: typeof value.updateUrl === 'string' ? value.updateUrl : '',
    });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Version control unavailable' });
  }
});

app.get('/invite/:code', (req, res) => {
  const code = Room.normalizeRoomCode(req.params.code);
  if (!Room.isValidRoomCode(code)) {
    res.status(404).type('html').send('<!doctype html><title>Invalid invite</title><h2>Invalid invite code.</h2>');
    return;
  }
  res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>NetFix Watch Together</title><style>body{background:#08090e;color:#f8fafc;font-family:sans-serif;display:flex;justify-content:center;padding:32px}main{max-width:420px;background:#171b2a;border:1px solid #ffffff22;border-radius:18px;padding:24px}h1{font-size:22px}.code{font-size:30px;letter-spacing:6px;font-weight:800;color:#ff3b47;margin:18px 0}a{color:#ff3b47}</style></head><body><main><h1>NetFix Watch Together</h1><p>Open the NetFix app and choose <b>Watch Together &rarr; Join Room</b>.</p><p>Room code</p><div class="code">${escapeHtml(code)}</div><p>No login tokens or video links are included in this invite.</p></main></body></html>`);
});

app.use(async (req, res, next) => {
  try {
    req.user = await currentUser(req);
    if (!req.user) return res.status(401).json({ error: 'Sign in required' });
    next();
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/library', async (req, res) => {
  try {
    const d = await rtdb();
    const [pSnap, fSnap, rSnap] = await Promise.all([
      d.ref(`users/${req.user.uid}/progress`).get(),
      d.ref(`users/${req.user.uid}/favorites`).get(),
      d.ref(`users/${req.user.uid}/ratings`).get(),
    ]);
    const progress = Object.values(pSnap.exists() ? pSnap.val() : {}).sort(
      (a, b) => (b.updated || 0) - (a.updated || 0)
    );
    const favorites = Object.keys(fSnap.exists() ? fSnap.val() : {});
    const ratings = {};
    const ratingsRaw = rSnap.exists() ? rSnap.val() : {};
    for (const [key, value] of Object.entries(ratingsRaw)) {
      const stars = Number(value?.stars ?? value);
      if (Number.isFinite(stars) && stars >= 1 && stars <= 5) {
        ratings[key] = Math.round(stars);
      }
    }
    res.json({ progress, favorites, ratings });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const progressDocId = (titleId) => crypto.createHash('sha256').update(String(titleId)).digest('hex');

app.post('/progress', async (req, res) => {
  try {
    const b = req.body;
    const rawId = String(b.title_id || '');
    if (!rawId) return res.status(400).json({ error: 'title_id required' });
    const d = await rtdb();
    await d.ref(`users/${req.user.uid}/progress/${progressDocId(rawId)}`).set({
      title_id: rawId,
      position: Math.max(0, Number(b.position) || 0),
      duration: Math.max(0, Number(b.duration) || 0),
      updated: Math.floor(Date.now() / 1000),
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/progress/delete', async (req, res) => {
  try {
    const rawId = String(req.body?.title_id || '');
    if (!rawId) return res.status(400).json({ error: 'title_id required' });
    const d = await rtdb();
    await d.ref(`users/${req.user.uid}/progress/${progressDocId(rawId)}`).remove();
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/progress', async (req, res) => {
  try {
    const d = await rtdb();
    await d.ref(`users/${req.user.uid}/progress`).remove();
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/favorite', async (req, res) => {
  try {
    const d = await rtdb();
    const tid = String(req.body?.title_id || '').replace(/[.#$/[\]]/g, '_');
    if (!tid) return res.status(400).json({ error: 'title_id required' });
    const ref = d.ref(`users/${req.user.uid}/favorites/${tid}`);
    if (req.body?.enabled) await ref.set({ created: Date.now() });
    else await ref.remove();
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------------------------------------------------------------------------
// Watch Together rooms (all routes below require a verified Firebase user)
// ---------------------------------------------------------------------------

app.post('/rooms', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'room_create', 20, 60 * 60 * 1000))) {
      return res.status(429).json({ error: 'Too many rooms created. Try again later.', code: 'RATE_LIMIT' });
    }
    const b = req.body || {};
    const mediaId = Room.sanitizeMediaId(b.mediaId);
    if (!mediaId) return res.status(400).json({ error: 'Valid mediaId is required.', code: 'BAD_MEDIA' });
    const episodeUrl = typeof b.episodeUrl === 'string' ? b.episodeUrl.trim().slice(0, 800) : '';
    const access = await resolveRoomMedia(mediaId, episodeUrl);
    if (access.error) return res.status(access.status || 403).json({ error: access.error, code: 'MEDIA_ACCESS' });
    const item = access.item;
    const displayName = Room.sanitizeDisplayName(
      b.displayName,
      String(req.user.email || 'Viewer').split('@')[0]
    );

    let roomObj = null;
    let code = '';
    const d = await rtdb();
    for (let attempt = 0; attempt < 6 && !roomObj; attempt++) {
      code = Room.generateRoomCode();
      const now = Date.now();
      const candidate = Room.createRoomObject({
        code,
        mediaId,
        mediaTitle: item.title || 'Untitled',
        poster: b.poster || item.poster || '',
        kind: b.kind || item.kind || 'movie',
        source: item.source || '',
        episodeUrl,
        episodeLabel: b.episodeLabel || '',
        durationSeconds: b.durationSeconds || 0,
        host: { uid, email: req.user.email || '' },
        displayName,
        now,
        config: ROOM_CONFIG,
      });
      const tx = await d.ref('rooms/' + code).transaction((cur) => (cur === null ? candidate : undefined));
      if (tx.committed && tx.snapshot.exists()) {
        roomObj = tx.snapshot.val();
      }
    }
    if (!roomObj) return res.status(500).json({ error: 'Could not create a room. Try again.', code: 'CREATE_FAILED' });
    cleanupOldRooms().catch(() => {});
    res.json(roomSnapshotPayload(roomObj, uid, Date.now(), { eventSince: 0, chatSince: 0, activitySince: 0 }));
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/join', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'room_join', 12, 60 * 1000))) {
      return res.status(429).json({ error: 'Too many join attempts. Wait a minute and try again.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.body?.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(400).json({ error: 'Enter a valid 8-character room code.', code: 'BAD_CODE' });
    }
    const existing = await readRoom(code);
    if (!existing) return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    // Movie access is validated separately for every joining user.
    const access = await resolveRoomMedia(existing.mediaId, existing.episodeUrl);
    if (access.error) return res.status(access.status || 403).json({ error: access.error, code: 'MEDIA_ACCESS' });
    const result = await withRoom(code, (room, now) =>
      Room.joinRoom(room, req.user, { displayName: req.body?.displayName, now, config: ROOM_CONFIG })
    );
    if (result.error) {
      const out = { error: result.error, code: result.code };
      if (result.room && result.code === 'ROOM_ENDED') {
        out.snapshot = roomSnapshotPayload(result.room, uid, Date.now(), {});
        out.serverNow = out.snapshot.serverNow;
      }
      return res.status(result.status || 400).json(out);
    }
    res.json(roomSnapshotPayload(result.room, uid, Date.now(), { eventSince: 0, chatSince: 0, activitySince: 0 }));
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.get('/rooms/:code/state', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const cursors = parseRoomCursors(req.query);
    const result = await withRoom(code, (room, now) => {
      const membership = Room.ensureMember(room, uid);
      if (membership.error) return membership;
      Room.touchPresence(room, uid, null, now);
      return { room };
    });
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error, code: result.code });
    }
    res.json(roomSnapshotPayload(result.room, uid, Date.now(), cursors));
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/command', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'room_cmd', 60, 10 * 1000))) {
      return res.status(429).json({ error: 'Too many playback commands. Slow down.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const body = req.body || {};
    const result = await withRoom(code, (room, now) =>
      Room.applyPlaybackCommand(room, body, { uid, name: '' }, now)
    );
    if (result.error) {
      const out = { error: result.error, code: result.code };
      if (
        result.room &&
        ['STALE_STATE', 'HOST_ONLY', 'ROOM_ENDED'].includes(result.code)
      ) {
        out.snapshot = slimSnapshot(result.room, uid, Date.now());
        out.serverNow = out.snapshot.serverNow;
      }
      return res.status(result.status || 400).json(out);
    }
    res.json({
      ok: true,
      duplicate: !!result.duplicate,
      applied: result.applied !== false,
      event: result.event || null,
      snapshot: slimSnapshot(result.room, uid, Date.now()),
    });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/status', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'room_status', 80, 10 * 1000))) {
      return res.status(429).json({ error: 'Too many status updates.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.touchPresence(room, uid, req.body || {}, now)
    );
    if (result.error) return res.status(result.status || 400).json({ error: result.error, code: result.code });
    res.json({ ok: true, mediaMismatch: !!result.member?.mediaMismatch });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/leave', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) => Room.leaveRoom(room, req.user, { now, config: ROOM_CONFIG }));
    if (result.error) return res.status(result.status || 400).json({ error: result.error, code: result.code });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/end', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) => Room.endRoomByHost(room, { uid }, now));
    if (result.error) {
      const out = { error: result.error, code: result.code };
      if (result.room && result.code === 'HOST_ONLY') out.snapshot = slimSnapshot(result.room, uid, Date.now());
      return res.status(result.status || 400).json(out);
    }
    res.json({ ok: true, snapshot: slimSnapshot(result.room, uid, Date.now()) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/lock', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.hostUpdate(room, { uid }, { locked: !!req.body?.locked }, now, ROOM_CONFIG)
    );
    if (result.error) {
      const out = { error: result.error, code: result.code };
      if (result.room && result.code === 'HOST_ONLY') out.snapshot = slimSnapshot(result.room, uid, Date.now());
      return res.status(result.status || 400).json(out);
    }
    res.json({ ok: true, snapshot: slimSnapshot(result.room, uid, Date.now()) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/settings', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const body = req.body || {};
    const patch = {};
    if (body.pauseOnBuffer != null) patch.pauseOnBuffer = !!body.pauseOnBuffer;
    if (body.bufferTimeoutSec != null) patch.bufferTimeoutSec = body.bufferTimeoutSec;
    if (body.locked != null) patch.locked = !!body.locked;
    const result = await withRoom(code, (room, now) => Room.hostUpdate(room, { uid }, patch, now, ROOM_CONFIG));
    if (result.error) {
      const out = { error: result.error, code: result.code };
      if (result.room && result.code === 'HOST_ONLY') out.snapshot = slimSnapshot(result.room, uid, Date.now());
      return res.status(result.status || 400).json(out);
    }
    res.json({ ok: true, snapshot: slimSnapshot(result.room, uid, Date.now()) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/kick', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const targetUid = String(req.body?.uid || '').slice(0, 160);
    const result = await withRoom(code, (room, now) => Room.kickMember(room, { uid }, targetUid, now));
    if (result.error) return res.status(result.status || 400).json({ error: result.error, code: result.code });
    res.json({ ok: true, snapshot: slimSnapshot(result.room, uid, Date.now()) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/transfer', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const targetUid = String(req.body?.uid || '').slice(0, 160);
    const result = await withRoom(code, (room, now) => Room.transferHost(room, { uid }, targetUid, now));
    if (result.error) {
      const out = { error: result.error, code: result.code };
      if (result.room && result.code === 'HOST_ONLY') out.snapshot = slimSnapshot(result.room, uid, Date.now());
      return res.status(result.status || 400).json(out);
    }
    res.json({ ok: true, snapshot: slimSnapshot(result.room, uid, Date.now()) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/chat', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (
      !(await rateLimit(uid, 'chat_burst', 5, 5 * 1000)) ||
      !(await rateLimit(uid, 'chat_slow', 25, 60 * 1000))
    ) {
      return res.status(429).json({ error: 'You are sending messages too fast.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.addChatMessage(room, { uid }, req.body?.text, now, ROOM_CONFIG)
    );
    if (result.error) return res.status(result.status || 400).json({ error: result.error, code: result.code });
    res.json({ ok: true, message: Room.publicChatMessage(result.message, uid) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/react', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'chat_react', 40, 10 * 1000))) {
      return res.status(429).json({ error: 'Too many reactions.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.reactToMessage(room, { uid }, req.body?.seq, req.body?.emoji, now)
    );
    if (result.error) return res.status(result.status || 400).json({ error: result.error, code: result.code });
    res.json({ ok: true, message: Room.publicChatMessage(result.message, uid) });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Watch Together voice chat signaling
//
// The app uses a mesh of WebRTC peer connections. Signaling messages (SDP and
// ICE only, never audio) are stored briefly in the room and polled by the
// intended participant. TURN credentials are short-lived HMAC credentials
// derived from TURN_SECRET on the server; no static TURN password is shipped
// in the app.
// ---------------------------------------------------------------------------

function iceServersFor(uid) {
  const stunUrls = String(process.env.STUN_URLS || 'stun:stun.l.google.com:19302,stun:global.stun.twilio.com:3478')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const turnUrls = String(process.env.TURN_URLS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const secret = String(process.env.TURN_SECRET || '');
  const iceServers = stunUrls.length > 0 ? [{ urls: stunUrls }] : [];
  let turnConfigured = false;
  let ttl = 600;
  if (turnUrls.length > 0 && secret) {
    ttl = Math.max(60, Math.min(3600, Number(process.env.TURN_TTL_SECONDS) || 600));
    const expiry = Math.floor(Date.now() / 1000) + ttl;
    const username = `${expiry}:${uid}`;
    const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
    iceServers.push({ urls: turnUrls, username, credential });
    turnConfigured = true;
  }
  return { iceServers, turnConfigured, ttl };
}

app.post('/rooms/:code/voice/join', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'voice_join', 30, 60 * 1000))) {
      return res.status(429).json({ error: 'Too many voice join attempts.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.voiceJoin(room, { uid }, req.body || {}, now, ROOM_CONFIG)
    );
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error, code: result.code, maxMesh: result.maxMesh });
    }
    const ice = iceServersFor(uid);
    res.json({ ok: true, voice: result.voice, ...ice });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/voice/state', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'voice_state', 160, 10 * 1000))) {
      return res.status(429).json({ error: 'Too many voice updates.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.voiceUpdate(room, { uid }, req.body || {}, now, ROOM_CONFIG)
    );
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error, code: result.code });
    }
    res.json({ ok: true, voice: result.voice });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/voice/leave', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) => Room.voiceLeave(room, { uid }, now));
    if (result.error && result.code !== 'NOT_MEMBER' && result.code !== 'REMOVED') {
      return res.status(result.status || 400).json({ error: result.error, code: result.code });
    }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/voice/signal', async (req, res) => {
  try {
    const uid = req.user.uid;
    if (!(await rateLimit(uid, 'voice_signal', 180, 10 * 1000))) {
      return res.status(429).json({ error: 'Too many voice signaling messages.', code: 'RATE_LIMIT' });
    }
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const result = await withRoom(code, (room, now) =>
      Room.addVoiceSignal(room, { uid }, req.body || {}, now, ROOM_CONFIG)
    );
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error, code: result.code });
    }
    res.json({ ok: true, seq: result.signal.seq });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.post('/rooms/:code/voice/mute', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const targetUid = String(req.body?.uid || '').slice(0, 160);
    const result = await withRoom(code, (room, now) =>
      Room.voiceForceMute(room, { uid }, targetUid, now)
    );
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error, code: result.code });
    }
    res.json({ ok: true, voice: result.voice });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.get('/rooms/:code/voice', async (req, res) => {
  try {
    const uid = req.user.uid;
    const code = Room.normalizeRoomCode(req.params.code);
    if (!Room.isValidRoomCode(code)) {
      return res.status(404).json({ error: 'Room not found or expired.', code: 'ROOM_NOT_FOUND' });
    }
    const since = Number(req.query.since) || 0;
    const result = await withRoom(code, (room, now) =>
      Room.voicePoll(room, { uid }, since, now, ROOM_CONFIG)
    );
    if (result.error) {
      return res.status(result.status || 400).json({ error: result.error, code: result.code });
    }
    const ice = iceServersFor(uid);
    res.json({ ...result.payload, ...ice });
  } catch (e) {
    res.status(500).json({ error: e.message || 'Server error' });
  }
});

app.use('/admin', async (req, res, next) => (req.user.admin ? next() : res.status(403).json({ error: 'Admin only' })));

app.get('/admin/settings', async (_, res) => res.json(await cfg()));

app.post('/admin/settings', async (req, res) => {
  try {
    const b = req.body;
    if (
      Array.isArray(b.order) &&
      [...b.order].sort().join(',') !== 'cartoon,movie,series'
    ) {
      return res.status(400).json({ error: 'Invalid categories' });
    }
    const cleanSources = dedupeSources(b.sources);
    for (const u of [...cleanSources, ...(b.ads || [])]) {
      if (!(await publicHttps(u))) return res.status(400).json({ error: 'Public HTTPS URLs required: ' + u });
    }
    await (await rtdb()).ref('settings/main').update({
      sources: cleanSources,
      ads: Array.isArray(b.ads) ? b.ads : [],
      order: Array.isArray(b.order) ? b.order : DEFAULT.order,
      priority: Array.isArray(b.priority) ? b.priority : [],
      hidden: Array.isArray(b.hidden) ? b.hidden : [],
      kinds: b.kinds && typeof b.kinds === 'object' ? b.kinds : {},
    });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.post('/admin/refresh', async (_, res) => res.json(await refresh()));

app.post('/admin/title', async (req, res) => {
  try {
    const b = req.body;
    if (!DEFAULT.order.includes(b.kind || 'movie') || !b.title) {
      return res.status(400).json({ error: 'Title required' });
    }
    const streams = b.streams || [];
    if (
      !streams.every((x) => {
        try {
          return new URL(x).protocol === 'https:';
        } catch {
          return false;
        }
      })
    ) {
      return res.status(400).json({ error: 'HTTPS streams required' });
    }
    const item = {
      id: b.id || crypto.randomBytes(12).toString('hex'),
      title: b.title,
      kind: b.kind || 'movie',
      poster: b.poster || '',
      streams,
      source: 'Admin',
    };
    await (await rtdb()).ref('titles/' + item.id).set(item);
    res.json(item);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

app.delete('/admin/title/:id', async (req, res) => {
  await (await rtdb()).ref('titles/' + req.params.id).remove();
  res.json({ ok: true });
});

app.post('/admin/rooms/cleanup', async (_, res) => {
  try {
    res.json({ ok: true, removed: await cleanupOldRooms() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.use((e, _req, res, _next) => res.status(500).json({ error: e.message || 'Server error' }));

export { app, refresh };

if (process.env.VERCEL !== '1' && process.env.NODE_ENV !== 'test') {
  await rtdb();
  app.listen(Number(process.env.PORT || 8080), '0.0.0.0', () => console.log('Netfix RTDB API listening'));
  if (process.env.IMPORT_ON_START !== '0') refresh().then(console.log).catch(console.error);
}
