import test from "node:test";
import assert from "node:assert/strict";
import { weekly } from "./weekly.mjs";
import { parseBleepMarkdown, parseBoomkatMarkdown } from "./curated-utils.mjs";

const sample = "Featured Albums\nArtist\nTitle\nLabel\n· Download";
const opts = {
  url: (_, i) => "https://example.org/" + i,
  previous: "https://example.org/1",
  parse: parseBleepMarkdown,
  pause: async () => {},
  page: { goto: async () => { throw new Error("timeout"); } }
};
test("empty reader and browser timeout recover on retry", async () => {
  const calls = [];
  const result = await weekly({...opts, fetcher: async url => {
    calls.push(url);
    return new Response(calls.length === 1 ? "" : sample);
  }});
  assert.deepEqual(calls, Array(2).fill("https://r.jina.ai/https://example.org/0"));
  assert.equal(result.releases[0].artist, "Artist");
});
test("use browser title attributes without needing reader", async () => {
  const result = await weekly({...opts, parse: parseBoomkatMarkdown,
    fetcher: async () => new Response("", {status:503}),
    page: { goto: async () => ({ status: () => 200, ok: () => true }),
      evaluate: async () => JSON.stringify('View "Album" by Artist') }});
  assert.equal(result.releases[0].title, "Album");
});
test("never replace saved edition with an older one", async () => {
  const calls = [];
  assert.equal(await weekly({...opts, fetcher: async url => {
    calls.push(url);
    throw new Error("connection reset");
  }}), null);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(u => u.endsWith("/0")));
});
test("advance past unavailable issue to a newer unsaved edition", async () => {
  const result = await weekly({...opts, previous: opts.url(null, 2),
    fetcher: async u => new Response(u.endsWith("/0") ? "404 Not found" : sample)});
  assert.equal(result.week, 1);
});
