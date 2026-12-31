import { AsyncCache } from "./async_cache.js";

const FAMELACK_BASE = "https://raw.githubusercontent.com/famelack/famelack-data/main/tv";
const FAMELACK_BASES = [
  FAMELACK_BASE,
  "https://cdn.jsdelivr.net/gh/famelack/famelack-data@main/tv",
];

const CHANNEL_SOURCES = [
  { file: "categories/sports.json", category: "Sports" },
  { file: "countries/in.json", category: "India" },
  { file: "categories/news.json", category: "News" },
  { file: "categories/entertainment.json", category: "Entertainment" },
  { file: "categories/movies.json", category: "Movies" },
];

const ESPN_SCOREBOARDS = [
  { url: "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard", sport: "Basketball", league: "NBA" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/scoreboard", sport: "Football", league: "Premier League" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/esp.1/scoreboard", sport: "Football", league: "La Liga" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/ita.1/scoreboard", sport: "Football", league: "Serie A" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/ger.1/scoreboard", sport: "Football", league: "Bundesliga" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/fra.1/scoreboard", sport: "Football", league: "Ligue 1" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/scoreboard", sport: "Football", league: "Champions League" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/soccer/ind.1/scoreboard", sport: "Football", league: "Indian Super League" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard", sport: "Football", league: "NFL" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/baseball/mlb/scoreboard", sport: "Baseball", league: "MLB" },
  { url: "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl/scoreboard", sport: "Hockey", league: "NHL" },
];

const FEATURED_CHANNEL_NAMES = [
  "dd sports",
  "willow",
  "star sports",
  "sports18",
  "sony sports",
  "sony ten",
  "ten 1",
  "ptv sports",
  "sky sports",
  "espn",
  "fox sports",
  "aaj tak",
  "ndtv",
  "india today",
  "zeenews",
  "zee news",
];

const CRICKET_SCOREPANEL_URL =
  "https://site.web.api.espn.com/apis/site/v2/sports/cricket/scorepanel";

const liveCommentsStore = {};
const liveViewersStore = {};

function liveKey(title) {
  return String(title || "general").replace(/[.#$\[\]/]/g, "_");
}

function normalizeComment(id, raw, fallbackTime) {
  if (!raw || typeof raw !== "object") return null;
  const text = String(raw.text || raw.comment || "").trim();
  if (!text) return null;
  return {
    id: String(raw.id || id || ""),
    name: String(raw.name || raw.user || "User").slice(0, 60),
    text,
    photo: String(raw.photo || ""),
    time: String(raw.time || fallbackTime || "Just now"),
    badge: raw.badge || null,
    createdAt: Number(raw.createdAt) || 0,
  };
}

function isHttpUrl(value) {
  if (typeof value !== "string") return false;
  const url = value.trim();
  return /^https?:\/\//i.test(url);
}

function uniqueUrls(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list || []) {
    if (!isHttpUrl(raw)) continue;
    const url = raw.trim();
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function extractStreams(item) {
  const sources = item && typeof item.sources === "object" && item.sources
    ? item.sources
    : {};
  const raw = [];
  if (Array.isArray(sources.streams)) raw.push(...sources.streams);
  if (Array.isArray(item && item.streams)) raw.push(...item.streams);
  if (isHttpUrl(item && item.stream_url)) raw.push(item.stream_url);
  if (isHttpUrl(item && item.url)) raw.push(item.url);
  const urls = uniqueUrls(raw).filter((url) => !/youtube\.com|youtu\.be/i.test(url));
  // HLS is the most reliable format for the mobile player. Keep it first.
  return urls.sort((a, b) => Number(!/\.m3u8(\?|$)/i.test(a)) - Number(!/\.m3u8(\?|$)/i.test(b)));
}

function extractYoutube(item) {
  const sources = item && typeof item.sources === "object" && item.sources
    ? item.sources
    : {};
  const list = [];
  if (Array.isArray(sources.youtube)) list.push(...sources.youtube);
  if (Array.isArray(sources.embeds)) list.push(...sources.embeds);
  if (isHttpUrl(item && item.iframe)) list.push(item.iframe);
  return uniqueUrls(list).filter((url) => /youtube\.com|youtu\.be/i.test(url));
}

function countryFlag(country) {
  const code = String(country || "").trim().toLowerCase();
  if (!/^[a-z]{2}$/.test(code)) return "";
  return String.fromCodePoint(
    ...code.split("").map((c) => 0x1f1e6 + c.charCodeAt(0) - 97)
  );
}

function cleanName(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function makeId(item, fallback) {
  return String(
    (item && (item.nanoid || item.id)) || fallback
  )
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizeChannel(item, category, index) {
  if (!item || typeof item !== "object") return null;
  const name = cleanName(item.name || item.title);
  if (!name) return null;
  const streams = extractStreams(item);
  const youtube = extractYoutube(item);
  if (!streams.length && !youtube.length) return null;
  const languages = Array.isArray(item.languages)
    ? item.languages.filter((x) => typeof x === "string" && x.trim()).slice(0, 3)
    : [];
  const country = String(item.country || "").trim().toLowerCase();
  const flag = item.flag || countryFlag(country);
  return {
    id: makeId(item, `${category}-${index}`),
    nanoid: item.nanoid || "",
    name,
    category_name: category,
    language: languages.length ? languages.join(", ").toUpperCase() : "Live",
    flag,
    country,
    is_india: country === "in" || category === "India",
    sources: {
      streams,
      ...(youtube.length ? { youtube } : {}),
    },
    iframe: youtube[0] || "",
  };
}

function rankChannel(channel, originalIndex) {
  const lower = channel.name.toLowerCase();
  const featuredIndex = FEATURED_CHANNEL_NAMES.findIndex((key) => lower.includes(key));
  const priority = channel.is_india ? 0 : 1;
  const featured = featuredIndex === -1 ? 99 : featuredIndex;
  return priority * 1000 + featured * 10 + originalIndex * 0.001;
}

async function fetchJson(url, timeoutMs = 8000) {
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "User-Agent": "NetFixApp/1.0",
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  return response;
}

async function fetchFamelackJson(file, timeoutMs = 8000) {
  for (const base of FAMELACK_BASES) {
    try {
      const response = await fetchJson(`${base}/${file}`, timeoutMs);
      if (response && response.ok) return await response.json();
    } catch (_) {
      // Try the next mirror.
    }
  }
  throw new Error(`Famelack source unavailable: ${file}`);
}

async function loadChannels() {
  const results = await Promise.allSettled(
    CHANNEL_SOURCES.map(async (source) => {
      const data = await fetchFamelackJson(source.file, 9000);
      return { category: source.category, data };
    })
  );

  const successful = results
    .filter((r) => r.status === "fulfilled" && Array.isArray(r.value.data))
    .map((r) => r.value);
  if (!successful.length) {
    throw new Error("Channels unavailable");
  }

  const byName = new Map();
  let order = 0;
  for (const { category, data } of successful) {
    for (const raw of data) {
      const channel = normalizeChannel(raw, category, order++);
      if (!channel) continue;
      const key = channel.name.toLowerCase();
      const existing = byName.get(key);
      if (existing) {
        // Same channel in another category: merge streams so failover is wider.
        const merged = uniqueUrls([
          ...(existing.sources.streams || []),
          ...(channel.sources.streams || []),
        ]);
        existing.sources.streams = merged;
        const yt = uniqueUrls([
          ...(existing.sources.youtube || []),
          ...(channel.sources.youtube || []),
        ]);
        if (yt.length) {
          existing.sources.youtube = yt;
          if (!existing.iframe) existing.iframe = yt[0];
        }
        if (!existing.flag && channel.flag) existing.flag = channel.flag;
        continue;
      }
      byName.set(key, { ...channel, _order: order });
    }
  }

  return Array.from(byName.values())
    .sort((a, b) => rankChannel(a, a._order) - rankChannel(b, b._order))
    .slice(0, 140)
    .map(({ _order, ...channel }) => channel);
}

function formatMatch(event, meta, streams) {
  const competition = Array.isArray(event.competitions) ? event.competitions[0] : null;
  const status = event.status?.type || competition?.status?.type || {};
  const state = String(status.state || "");
  const competitors = Array.isArray(competition?.competitors)
    ? competition.competitors
    : [];
  const home = competitors.find((c) => c.homeAway === "home") || competitors[0];
  const away = competitors.find((c) => c.homeAway === "away") || competitors[1];
  const homeName = cleanName(home?.team?.displayName || home?.team?.name || home?.name);
  const awayName = cleanName(away?.team?.displayName || away?.team?.name || away?.name);
  const title = homeName && awayName
    ? `${homeName} vs ${awayName}`
    : cleanName(event.name || event.shortName) || "Live Match";
  const homeScore = home?.score != null ? String(home.score) : "";
  const awayScore = away?.score != null ? String(away.score) : "";
  const hasScore = homeScore !== "" && awayScore !== "";
  const startsAt = Date.parse(event.date || "") || Date.now();
  const allNames = `${title} ${homeName} ${awayName} ${meta.league} ${meta.sport}`;
  const homeLogo = home?.team?.logo || home?.logo || "";
  const awayLogo = away?.team?.logo || away?.logo || "";
  return {
    id: String(event.id || `${meta.league}-${startsAt}`),
    name: title,
    category_name: `${meta.sport} • ${meta.league}`,
    sport: meta.sport,
    league: meta.league,
    is_india: /\bindia\b/i.test(allNames),
    is_live: state === "in",
    status_detail: cleanName(status.shortDetail || status.detail || status.description || ""),
    score: hasScore ? `${homeScore} - ${awayScore}` : "",
    starts_at: startsAt,
    home: homeName,
    away: awayName,
    home_logo: homeLogo,
    away_logo: awayLogo,
    poster: homeLogo || awayLogo,
    iframe: "",
    sources: { streams },
  };
}

async function loadMatches() {
  const scoreboardResults = await Promise.all(
    ESPN_SCOREBOARDS.map(async (meta) => {
      try {
        const response = await fetchJson(meta.url, 7000);
        if (!response || !response.ok) return null;
        const data = await response.json();
        return data && typeof data === "object" ? { meta, data } : null;
      } catch (_) {
        return null;
      }
    })
  );

  const loaded = scoreboardResults.filter(Boolean);
  // Backwards compatibility with upstream responses that already use the
  // app's { streams: [{ streams: [...] }] } shape.
  for (const entry of loaded) {
    if (Array.isArray(entry.data.streams)) {
      return { passthrough: entry.data };
    }
  }
  if (!loaded.length) {
    throw new Error("Matches unavailable");
  }

  let sportsStreams = [];
  try {
    const sportsData = await fetchFamelackJson("categories/sports.json", 8000);
    if (Array.isArray(sportsData)) {
      const channels = sportsData
        .map((item, index) => normalizeChannel(item, "Sports", index))
        .filter(Boolean);
      const seen = new Set();
      for (const channel of channels) {
        for (const url of channel.sources.streams || []) {
          if (seen.has(url)) continue;
          seen.add(url);
          sportsStreams.push(url);
        }
      }
      sportsStreams = sportsStreams.slice(0, 36);
    }
  } catch (_) {
    // Matches can still show schedule without streams.
  }

  const matches = [];
  for (const { meta, data } of loaded) {
    const events = Array.isArray(data.events) ? data.events : [];
    for (const event of events) {
      const state = String(event.status?.type?.state || "").toLowerCase();
      if (state === "post") continue;
      matches.push(formatMatch(event, meta, sportsStreams));
    }
  }

  // Cricket series are not in fixed ESPN scoreboards. Discover active series
  // from the ESPN cricket score panel and add their live/upcoming matches.
  try {
    const cricketResponse = await fetchJson(CRICKET_SCOREPANEL_URL, 8000);
    if (cricketResponse && cricketResponse.ok) {
      const cricketData = await cricketResponse.json();
      const groups = Array.isArray(cricketData?.scores) ? cricketData.scores : [];
      for (const group of groups) {
        const league = cleanName(group?.leagues?.[0]?.name) || "Cricket";
        const events = Array.isArray(group?.events) ? group.events : [];
        for (const event of events) {
          const state = String(event.status?.type?.state || "").toLowerCase();
          if (state === "post") continue;
          matches.push(formatMatch(event, { sport: "Cricket", league }, sportsStreams));
        }
      }
    }
  } catch (_) {
    // Football/basketball matches are still returned if cricket fails.
  }

  // India matches always stay on top. Within each group, live matches first.
  const sorted = matches.sort((a, b) => {
    const indiaDiff = Number(b.is_india) - Number(a.is_india);
    if (indiaDiff !== 0) return indiaDiff;
    const liveDiff = Number(b.is_live) - Number(a.is_live);
    if (liveDiff !== 0) return liveDiff;
    return a.starts_at - b.starts_at;
  });

  return { matches: sorted.slice(0, 50) };
}

export function installLiveRoutes(app, options = {}) {
  const getRtdb = typeof options.rtdb === "function" ? options.rtdb : null;
  const channelsTtlMs = typeof options.channelsTtlMs === "number" ? options.channelsTtlMs : 2 * 60 * 1000;
  const matchesTtlMs = typeof options.matchesTtlMs === "number" ? options.matchesTtlMs : 30 * 1000;
  const channelsCache = new AsyncCache(1, channelsTtlMs);
  const matchesCache = new AsyncCache(1, matchesTtlMs);
  // Live TV Channels (Famelack public dataset, direct HLS streams)
  app.get("/live/channels", async (_req, res) => {
    try {
      const channels = channelsTtlMs > 0
        ? await channelsCache.get("all", () => loadChannels())
        : await loadChannels();
      res.set("Cache-Control", "public, max-age=60, s-maxage=120, stale-while-revalidate=300");
      return res.json(channels);
    } catch (_) {
      return res.status(502).json({ error: "Channels unavailable" });
    }
  });

  // Live Matches (ESPN live scoreboards + playable sports streams)
  app.get("/live/matches", async (_req, res) => {
    try {
      const result = matchesTtlMs > 0
        ? await matchesCache.get("all", () => loadMatches())
        : await loadMatches();
      res.set("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=120");
      if (result.passthrough) return res.json(result.passthrough);
      return res.json(result.matches);
    } catch (_) {
      return res.status(502).json({ error: "Matches unavailable" });
    }
  });

  // Realtime Live Comments (stored in RTDB; memory fallback for tests)
  app.get("/live/comments", async (req, res) => {
    const title = String(req.query.title || "general");
    let rawList = [];
    if (getRtdb) {
      try {
        const d = await getRtdb();
        const snap = await d.ref(`liveComments/${liveKey(title)}`).get();
        const map = snap.exists() && snap.val() && typeof snap.val() === "object"
          ? snap.val()
          : {};
        rawList = Object.entries(map).map(([id, value]) => ({ id, ...value }));
      } catch (_) {
        rawList = liveCommentsStore[title] || [];
      }
    } else {
      rawList = liveCommentsStore[title] || [];
    }
    const comments = rawList
      .map((c) => normalizeComment(c.id, c))
      .filter(Boolean)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .slice(-80);
    return res.json(comments);
  });

  app.post("/live/comments", async (req, res) => {
    const { title, text, name, photo } = req.body || {};
    const trimmed = String(text || "").trim();
    if (!trimmed) {
      return res.status(400).json({ error: "Text required" });
    }
    if (trimmed.length > 300) {
      return res.status(400).json({ error: "Comment is too long" });
    }
    const key = String(title || "general");
    const rawPhoto = String(photo || "").trim();
    const newEntry = {
      name: String(name || "You").trim().slice(0, 60) || "You",
      text: trimmed,
      photo: rawPhoto.length <= 400000 ? rawPhoto : "",
      time: "Just now",
      badge: null,
      createdAt: Date.now(),
    };
    if (getRtdb) {
      try {
        const d = await getRtdb();
        const ref = d.ref(`liveComments/${liveKey(key)}`).push();
        await ref.set(newEntry);
        return res.json({ success: true, comment: { id: ref.key, ...newEntry } });
      } catch (_) {
        // Fall back to process memory below.
      }
    }
    if (!Array.isArray(liveCommentsStore[key])) liveCommentsStore[key] = [];
    liveCommentsStore[key].push(newEntry);
    if (liveCommentsStore[key].length > 80) {
      liveCommentsStore[key] = liveCommentsStore[key].slice(-80);
    }
    return res.json({ success: true, comment: newEntry });
  });

  // Live viewer count: active viewers in the last 30 seconds.
  app.get("/live/viewers", (req, res) => {
    const title = String(req.query.title || "general");
    const viewerId = String(req.query.id || "").trim().slice(0, 80);
    const now = Date.now();
    if (!liveViewersStore[title]) liveViewersStore[title] = {};
    const viewers = liveViewersStore[title];
    for (const [id, seen] of Object.entries(viewers)) {
      if (now - Number(seen || 0) > 30000) delete viewers[id];
    }
    if (viewerId) viewers[viewerId] = now;
    res.set("Cache-Control", "no-store");
    return res.json({ viewers: Object.keys(viewers).length });
  });
}
