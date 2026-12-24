const CRICHD_BASE = "https://crichd.mobile";

// Realtime live comments store
const liveCommentsStore = {};

export function installLiveRoutes(app) {
  // Live TV Channels Route (CricHD Streams)
  app.get("/live/channels", async (_req, res) => {
    try {
      const response = await fetch(`${CRICHD_BASE}/channels.json`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (response && response.ok) {
        const data = await response.json();
        res.set("Cache-Control", "public, max-age=60");
        return res.json(data);
      }

      // CricHD Live TV Channels
      const cricHDChannels = [
        {
          id: "star-sports-1-hindi",
          name: "Star Sports 1 Hindi 🇮🇳",
          category_name: "Sports • Hindi",
          language: "Hindi",
          flag: "🇮🇳",
          iframe: "https://crichd.mobile/star-sports-1-hindi",
          sources: { streams: ["https://crichd.mobile/star-sports-1-hindi"] }
        },
        {
          id: "star-sports-1-hd",
          name: "Star Sports 1 HD 🇬🇧",
          category_name: "Sports • English",
          language: "English",
          flag: "🇬🇧",
          iframe: "https://crichd.mobile/star-sports-1-hd",
          sources: { streams: ["https://crichd.mobile/star-sports-1-hd"] }
        },
        {
          id: "sony-ten-1-hd",
          name: "Sony Sports Ten 1 HD",
          category_name: "Sports",
          language: "English",
          flag: "🇮🇳",
          iframe: "https://crichd.mobile/sony-ten-1-hd",
          sources: { streams: ["https://crichd.mobile/sony-ten-1-hd"] }
        },
        {
          id: "sports-18-1-hd",
          name: "Sports18 1 HD",
          category_name: "Sports • India",
          language: "Hindi & English",
          flag: "🇮🇳",
          iframe: "https://crichd.mobile/sports-18-1-hd",
          sources: { streams: ["https://crichd.mobile/sports-18-1-hd"] }
        },
        {
          id: "ptv-sports",
          name: "PTV Sports Live",
          category_name: "Cricket",
          language: "Urdu & English",
          flag: "🇵🇰",
          iframe: "https://crichd.mobile/ptv-sports",
          sources: { streams: ["https://crichd.mobile/ptv-sports"] }
        },
        {
          id: "willow-cricket-hd",
          name: "Willow Cricket HD",
          category_name: "Cricket • T20",
          language: "English",
          flag: "🏆",
          iframe: "https://crichd.mobile/willow-cricket-hd",
          sources: { streams: ["https://crichd.mobile/willow-cricket-hd"] }
        },
        {
          id: "astro-cricket-hd",
          name: "Astro Cricket HD",
          category_name: "Cricket • World Cup",
          language: "English",
          flag: "🌟",
          iframe: "https://crichd.mobile/astro-cricket-hd",
          sources: { streams: ["https://crichd.mobile/astro-cricket-hd"] }
        }
      ];

      res.set("Cache-Control", "public, max-age=60");
      res.json(cricHDChannels);
    } catch (_) {
      res.status(500).json({ error: "Channels unavailable" });
    }
  });

  // Live Matches Route (CricHD Matches - Team India Top Priority)
  app.get("/live/matches", async (_req, res) => {
    try {
      const response = await fetch(`${CRICHD_BASE}/matches.json`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (response && response.ok) {
        const data = await response.json();
        res.set("Cache-Control", "public, max-age=60");
        return res.json(data);
      }

      // CricHD Live Matches (India Top Priority)
      const cricHDMatches = [
        {
          id: "ind-vs-aus-t20",
          name: "India vs Australia - T20 World Cup Super 8 🇮🇳",
          category_name: "Cricket • Team India",
          is_india: true,
          starts_at: Date.now(),
          iframe: "https://crichd.mobile/india-vs-australia",
          sources: { streams: ["https://crichd.mobile/india-vs-australia"] }
        },
        {
          id: "ind-vs-pak-icc",
          name: "India vs Pakistan - Champions Trophy Final 🇮🇳",
          category_name: "Cricket • Team India",
          is_india: true,
          starts_at: Date.now() + 3600000,
          iframe: "https://crichd.mobile/india-vs-pakistan",
          sources: { streams: ["https://crichd.mobile/india-vs-pakistan"] }
        },
        {
          id: "eng-vs-sa-t20",
          name: "England vs South Africa - 2nd T20I",
          category_name: "Cricket",
          is_india: false,
          starts_at: Date.now() + 7200000,
          iframe: "https://crichd.mobile/england-vs-south-africa",
          sources: { streams: ["https://crichd.mobile/england-vs-south-africa"] }
        }
      ];

      res.set("Cache-Control", "public, max-age=60");
      res.json(cricHDMatches);
    } catch (_) {
      res.status(500).json({ error: "Matches unavailable" });
    }
  });

  // Realtime Live Comments endpoints
  app.get("/live/comments", (req, res) => {
    const title = req.query.title || "general";
    const comments = liveCommentsStore[title] || [
      { name: "Rohan Sharma 🇮🇳", text: "Come on India! Bring home the trophy! 🏆🔥", time: "Just now", badge: "TOP FAN" },
      { name: "Priya Patel", text: "What a magnificent 66m shot by King Kohli! 👑💥", time: "1m ago", badge: null },
      { name: "Amit Verma", text: "Hitman Sharma on fire today! 100 loading... ⚡", time: "2m ago", badge: "SUBSCRIBER" },
    ];
    res.json(comments);
  });

  app.post("/live/comments", (req, res) => {
    const { title, text, name } = req.body || {};
    if (!text || !text.trim()) {
      return res.status(400).json({ error: "Text required" });
    }
    const key = title || "general";
    if (!liveCommentsStore[key]) {
      liveCommentsStore[key] = [
        { name: "Rohan Sharma 🇮🇳", text: "Come on India! Bring home the trophy! 🏆🔥", time: "Just now", badge: "TOP FAN" },
        { name: "Priya Patel", text: "What a magnificent 66m shot by King Kohli! 👑💥", time: "1m ago", badge: null },
      ];
    }
    const newEntry = {
      name: name || "You",
      text: text.trim(),
      time: "Just now",
      isUser: true,
      badge: "YOU",
    };
    liveCommentsStore[key].push(newEntry);
    res.json({ success: true, comment: newEntry });
  });
}
