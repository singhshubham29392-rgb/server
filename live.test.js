import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { installLiveRoutes } from "./live.js";

test("live routes validate fixed upstream data and report failures", async () => {
  const realFetch = global.fetch;
  let broken = false;
  global.fetch = async (url) => ({
    ok: !broken,
    json: async () => url.includes("famelack") ? [{ name: "Channel", sources: { streams: ["https://example.org/live.m3u8"] } }] : { streams: [{ streams: [{ name: "Match", iframe: "https://example.org/embed" }] }] },
  });
  const app = express();
  installLiveRoutes(app, { channelsTtlMs: 0, matchesTtlMs: 0 });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    const channels = await realFetch(base + "/live/channels");
    assert.equal(channels.status, 200);
    assert.equal((await channels.json())[0].name, "Channel");
    const matches = await realFetch(base + "/live/matches");
    assert.equal((await matches.json()).streams[0].streams[0].name, "Match");
    broken = true;
    assert.equal((await realFetch(base + "/live/channels")).status, 502);
  } finally {
    global.fetch = realFetch;
    await new Promise((resolve) => server.close(resolve));
  }
});
test("main app serves live routes and protects library", async () => {
  const oldEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  const { app } = await import("./server.js");
  const realFetch = global.fetch;
  global.fetch = async (url) => ({ ok: true, json: async () => url.includes("famelack") ? [] : { streams: [] } });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    for (const path of ["/live/channels", "/live/matches"]) assert.equal((await realFetch(base + path)).status, 200);
    assert.equal((await realFetch(base + "/library")).status, 401);
  } finally {
    global.fetch = realFetch;
    if (oldEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldEnv;
    await new Promise((resolve) => server.close(resolve));
  }
});