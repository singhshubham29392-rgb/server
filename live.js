const sources = {
  crichdBase: "https://crichd.mobile",
  channelsFallback: "https://data.famelack.com/tv/countries/in.json",
  matchesFallback: "https://api.ppv.st/api/streams",
};

export function installLiveRoutes(app) {
  app.get("/live/channels", async (_req, res) => {
    try {
      let response = await fetch(`${sources.crichdBase}/channels.json`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (!response || !response.ok) {
        response = await fetch(sources.channelsFallback, { signal: AbortSignal.timeout(10000) });
      }
      if (!response.ok) throw new Error("Upstream unavailable");
      const data = await response.json();
      res.set("Cache-Control", "public, max-age=60");
      res.json(data);
    } catch (_) {
      res.status(502).json({ error: "Live data unavailable" });
    }
  });

  app.get("/live/matches", async (_req, res) => {
    try {
      let response = await fetch(`${sources.crichdBase}/matches.json`, { signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (!response || !response.ok) {
        response = await fetch(sources.matchesFallback, { signal: AbortSignal.timeout(10000) });
      }
      if (!response.ok) throw new Error("Upstream unavailable");
      const data = await response.json();
      res.set("Cache-Control", "public, max-age=60");
      res.json(data);
    } catch (_) {
      res.status(502).json({ error: "Live data unavailable" });
    }
  });
}
