import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import {albumMetadata, key, unique as dedup, save, verifyArtist} from "./discovery.mjs";

const labels = [
  { name: "SHELTER PRESS", url: "https://shelterpress.bandcamp.com/music" },
  { name: "LATENCY", url: "https://latencyrecordings.bandcamp.com/music" },
  { name: "EDITIONS MEGO", url: "https://editionsmego.bandcamp.com/music" },
  { name: "PAN", url: "https://p-a-n.bandcamp.com/music" },
  { name: "SUBTEXT", url: "https://subtextrecordings.bandcamp.com/music" },
  { name: "BLACK TRUFFLE", url: "https://blacktruffle.bandcamp.com/music" },
  { name: "ORANGE MILK", url: "https://orangemilkrecords.bandcamp.com/music" },
  { name: "SAHKO", url: "https://sahkorecordings.bandcamp.com/music" },
  { name: "STROOM.TV", url: "https://stroomtv.bandcamp.com/music" },
  { name: "MUSCUT", url: "https://muscut.bandcamp.com/music" },
  { name: "FAITICHE", url: "https://faitiche.bandcamp.com/music" },
  { name: "KRAAK", url: "https://kraak.bandcamp.com/music" },
  { name: "KNEKELHUIS", url: "https://knekelhuis.bandcamp.com/music" },
  { name: "HAKUNA KULALA", url: "https://hakunakulala.bandcamp.com/music" },
  { name: "EFFICIENT SPACE", url: "https://efficientspace.bandcamp.com/music" },
];
const normalise = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const existing = JSON.parse(await readFile("data/label-watchlist.json", "utf8").catch(() => '{"releases":[]}'));
const existingReleases = Array.isArray(existing.releases) ? existing.releases : [];
const knownUrls = new Set(existingReleases.map(r=>r.url?.split("?")[0]).filter(Boolean));
const knownNames = new Set(existingReleases.map(key));

async function spotifyArtwork(spotifyId, expectedTitle) {
  const response = await fetch(
    `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/album/${spotifyId}`)}`, {signal:AbortSignal.timeout(6000)},
  );
  if (!response.ok) throw new Error(`Spotify artwork HTTP ${response.status}`);
  const metadata = await response.json();
  const actual = normalise(metadata.title || "");
  const expected = normalise(expectedTitle);
  if (!actual || actual !== expected) {
    throw new Error(`Spotify returned the wrong album: ${metadata.title || "unknown"}`);
  }
  if (!metadata.thumbnail_url) throw new Error("Spotify returned no artwork");
  return metadata.thumbnail_url;
}

const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({
    locale: "en-GB",
    timezoneId: "Europe/Paris",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
  });
  const cataloguePage = await context.newPage();
  const candidates = [];
  const catalogueDeadline = Date.now() + 5 * 60000;
  const start = Math.floor(Date.now()/86400000) % labels.length;
  for (const label of [...labels.slice(start), ...labels.slice(0,start)]) {
    if (Date.now() >= catalogueDeadline) { console.warn("::warning::Label catalogue budget reached"); break; }
    try {
    const response = await cataloguePage.goto(label.url, { waitUntil: "domcontentloaded", timeout: 18_000 });
    if (!response?.ok()) throw new Error("HTTP " + response?.status());
    const releases = await cataloguePage.locator(".music-grid-item").evaluateAll((items) =>
      items.slice(0, 12).map(item=>item.querySelector('a[href*="/album/"]')?.href)
        .filter(Boolean).map(url=>url.split("?")[0]));
    if (!releases.length) throw new Error("No album links");
    const unseen = releases.filter(url => !knownUrls.has(url) && /^https:\/\/[\w-]+\.bandcamp\.com\/album\//.test(url));
    for (const url of unseen.slice(0,6)) {
      try {
        const res = await context.request.get(url,{timeout:6000});
        if (!res.ok()) { console.warn(label.name, res.status()); continue; }
        const release = albumMetadata(await res.text());
        if (!release || knownNames.has(key(release))) continue;
        const age = Date.now()-Date.parse(release.publishedAt);
        if (age < 0 || age > 60*86400000) continue;
        candidates.push({...release,url,source:label.name});
      } catch (error) { console.warn(label.name,error.message.split("\n")[0]); }
    }
    } catch (error) {
      console.warn("::warning title=Label catalogue unavailable::" + label.name + ": " + error.message.split("\n")[0]);
    }
  }

  const unique = [...new Map(candidates.map((release) => [
    `${normalise(release.artist)}|${normalise(release.title)}|${release.source}`, release,
  ])).values()];
  const resolved = [];
  // Give every label one attempt before spending time on second/third choices.
  const bySource = new Map(labels.map(({name}) => [name, unique.filter(r => r.source === name)]));
  const offset = start;
  const groups = [...bySource.values()].map(rows=>rows.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)));
  const queue = [...groups.slice(offset),...groups.slice(0,offset)];
  const deadline = Date.now() + 7 * 60_000;
  console.log(unique.length, "eligible label candidates");
  async function worker() {
    const spotifyPage = await context.newPage();
    while (queue.length) {
      const rows = queue.shift();
      for (const release of rows.slice(0,3)) {
        if (Date.now() >= deadline) { console.warn("::warning::Label lookup budget reached"); return; }
    if (resolved.some((item) => item.source === release.source)) continue;
    try {
      const query = encodeURIComponent(`${release.artist} ${release.title}`);
      await spotifyPage.goto(`https://open.spotify.com/search/${query}/albums`, {
        waitUntil: "domcontentloaded", timeout: 15_000,
      });
      const albumLinks = spotifyPage.locator('a[href*="/album/"]');
      await albumLinks.first().waitFor({ state: "attached", timeout: 8_000 });
      const spotifyIds = [...new Set((await albumLinks.evaluateAll((links) =>
        links.map((link) => link.getAttribute("href")?.match(/\/album\/([^/?]+)/)?.[1]).filter(Boolean),
      )).slice(0, 8))];
      let spotifyId;
      let cover;
      for (const candidateId of spotifyIds) {
        try {
          cover = await spotifyArtwork(candidateId, release.title);
          await verifyArtist(candidateId, release.artist);
          spotifyId = candidateId;
          break;
        } catch {
          // Spotify commonly ranks an artist's similarly named release first; try the next result.
        }
      }
      if (!spotifyId || !cover) throw new Error("Spotify returned no verified album match");
      resolved.push({ ...release, spotifyId, cover, discoveredAt: new Date().toISOString() });
      break;
    } catch (error) {
      console.warn("Skipped",release.source,release.title,error.message.split("\n")[0]);
    }
      }
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  const legacyDate = existing.updatedAt || existing.activatedAt || "";
  const timestampedExisting = existingReleases.map((release) => ({
    ...release, publishedAt: release.publishedAt || legacyDate,
  }));
  const merged = dedup([...timestampedExisting,...resolved]);
  const editorial = r => ["IGLOO", "THE QUIETUS", "FAR OUT"].includes(r.source);
  const combined = [...merged.filter(r => !editorial(r)).slice(-60), ...merged.filter(editorial).slice(-40)];
  if (unique.length && !resolved.length) console.warn("::warning::No new label candidates matched Spotify");
  if (!combined.length) throw new Error("No verified label-watchlist matches");
  await save("data/label-watchlist.json",{...existing,sources:labels,releases:combined});
  console.log("Verified",resolved.length,"label releases");
} finally {
  await browser.close();
}
