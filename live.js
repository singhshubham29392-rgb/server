const FAMELACK_BASE = "https://raw.githubusercontent.com/famelack/famelack-data/main/tv";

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

const liveCommentsStore = {};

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

async function loadChannels() {
  const results = await Promise.allSettled(
    CHANNEL_SOURCES.map(async (source) => {
      const response = await fetchJson(`${FAMELACK_BASE}/${source.file}`);
      if (!response || !response.ok) {
        throw new Error(`Channel source unavailable: ${source.file}`);
      }
      const data = await response.json();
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
  const allNames = `${title} ${meta.league} ${meta.sport}`.toLowerCase();
  return {
    id: String(event.id || `${meta.league}-${startsAt}`),
    name: title,
    category_name: `${meta.sport} • ${meta.league}`,
    sport: meta.sport,
    league: meta.league,
    is_india: allNames.includes("india"),
    is_live: state === "in",
    status_detail: cleanName(status.shortDetail || status.detail || status.description || ""),
    score: hasScore ? `${homeScore} - ${awayScore}` : "",
    starts_at: startsAt,
    home_logo: home?.team?.logo || "",
    away_logo: away?.team?.logo || "",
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
  let fallbackChannels = [];
  try {
    const sportsResponse = await fetchJson(`${FAMELACK_BASE}/categories/sports.json`, 8000);
    if (sportsResponse && sportsResponse.ok) {
      const sportsData = await sportsResponse.json();
      if (Array.isArray(sportsData)) {
        fallbackChannels = sportsData
          .map((item, index) => normalizeChannel(item, "Sports", index))
          .filter(Boolean);
        const seen = new Set();
        for (const channel of fallbackChannels) {
          for (const url of channel.sources.streams || []) {
            if (seen.has(url)) continue;
            seen.add(url);
            sportsStreams.push(url);
          }
        }
        sportsStreams = sportsStreams.slice(0, 36);
      }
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

  const liveFirst = matches
    .sort((a, b) => {
      const liveDiff = Number(b.is_live) - Number(a.is_live);
      if (liveDiff !== 0) return liveDiff;
      return a.starts_at - b.starts_at;
    })
    .slice(0, 40);

  if (liveFirst.length) {
    return { matches: liveFirst };
  }

  // No scheduled/live events found today: surface playable live sports
  // channels so the Matches tab is still useful.
  const fallbackMatches = fallbackChannels.slice(0, 30).map((channel) => ({
    id: `sports-${channel.id}`,
    name: channel.name,
    category_name: "Live Sports",
    sport: "Sports",
    league: "Live TV",
    is_india: channel.is_india,
    is_live: true,
    status_detail: "LIVE NOW",
    score: "",
    starts_at: Date.now(),
    home_logo: "",
    away_logo: "",
    iframe: channel.iframe || "",
    sources: channel.sources,
  }));
  if (!fallbackMatches.length) {
    throw new Error("Matches unavailable");
  }
  return { matches: fallbackMatches };
}

export function installLiveRoutes(app) {
  // Live TV Channels (Famelack public dataset, direct HLS streams)
  app.get("/live/channels", async (_req, res) => {
    try {
      const channels = await loadChannels();
      res.set("Cache-Control", "public, max-age=60");
      return res.json(channels);
    } catch (_) {
      return res.status(502).json({ error: "Channels unavailable" });
    }
  });

  // Live Matches (ESPN live scoreboards + playable sports streams)
  app.get("/live/matches", async (_req, res) => {
    try {
      const result = await loadMatches();
      res.set("Cache-Control", "public, max-age=30");
      if (result.passthrough) return res.json(result.passthrough);
      return res.json(result.matches);
    } catch (_) {
      return res.status(502).json({ error: "Matches unavailable" });
    }
  });

  // Realtime Live Comments endpoints
  app.get("/live/comments", (req, res) => {
    const title = String(req.query.title || "general");
    const stored = liveCommentsStore[title];
    const comments = Array.isArray(stored) && stored.length
      ? stored
      : [
          { name: "Rohan Sharma 🇮🇳", text: "Come on India! Bring home the trophy! 🏆🔥", time: "Just now", badge: "TOP FAN", photo: "" },
          { name: "Priya Patel", text: "What a magnificent 66m shot by King Kohli! 👑💥", time: "1m ago", badge: null, photo: "" },
          { name: "Amit Verma", text: "Hitman Sharma on fire today! 100 loading... ⚡", time: "2m ago", badge: "SUBSCRIBER", photo: "" },
        ];
    return res.json(comments.slice(-80));
  });

  app.post("/live/comments", (req, res) => {
    const { title, text, name, photo } = req.body || {};
    const trimmed = String(text || "").trim();
    if (!trimmed) {
      return res.status(400).json({ error: "Text required" });
    }
    if (trimmed.length > 300) {
      return res.status(400).json({ error: "Comment is too long" });
    }
    const key = String(title || "general");
    if (!Array.isArray(liveCommentsStore[key])) {
      liveCommentsStore[key] = [];
    }
    const rawPhoto = String(photo || "").trim();
    const newEntry = {
      name: String(name || "You").trim().slice(0, 60) || "You",
      text: trimmed,
      photo: rawPhoto.length <= 400000 ? rawPhoto : "",
      time: "Just now",
      isUser: false,
      badge: "FAN",
      createdAt: Date.now(),
    };
    liveCommentsStore[key].push(newEntry);
    if (liveCommentsStore[key].length > 80) {
      liveCommentsStore[key] = liveCommentsStore[key].slice(-80);
    }
    return res.json({ success: true, comment: newEntry });
  });
}
