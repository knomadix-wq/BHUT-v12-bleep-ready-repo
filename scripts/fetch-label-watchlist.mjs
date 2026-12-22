import { chromium } from "playwright";
import { mkdir, readFile, writeFile } from "node:fs/promises";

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
const knownUrls = new Set(existingReleases.map((release) => release.url).filter(Boolean));

async function spotifyArtwork(spotifyId, expectedTitle) {
  const response = await fetch(
    `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/album/${spotifyId}`)}`,
  );
  if (!response.ok) throw new Error(`Spotify artwork HTTP ${response.status}`);
  const metadata = await response.json();
  const actual = normalise(metadata.title || "");
  const expected = normalise(expectedTitle);
  if (!actual || (actual !== expected && !actual.includes(expected) && !expected.includes(actual))) {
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
  for (const label of labels) {
    try {
    const response = await cataloguePage.goto(label.url, { waitUntil: "domcontentloaded", timeout: 18_000 });
    if (!response?.ok()) throw new Error("HTTP " + response?.status());
    const releases = await cataloguePage.locator(".music-grid-item").evaluateAll((items) =>
      items.slice(0, 8).map((item) => ({
        title: item.querySelector(".title")?.textContent?.trim() || "",
        artist: item.querySelector(".artist-override")?.textContent?.replace(/^by\s+/i, "").trim() || "",
        url: item.querySelector('a[href*="/album/"]')?.href || "",
      })).filter((item) => item.title && item.artist && item.url),
    );
    if (!releases.length) throw new Error("No album cards with artist and title");
    const unseen = releases.filter(release => !knownUrls.has(release.url));
    candidates.push(...unseen.slice(0, 3)
      .map((release) => ({ ...release, source: label.name })));
    } catch (error) {
      console.warn("::warning title=Label catalogue unavailable::" + label.name + ": " + error.message.split("\n")[0]);
    }
  }

  const unique = [...new Map(candidates.map((release) => [
    `${normalise(release.artist)}|${normalise(release.title)}|${release.source}`, release,
  ])).values()];
  const spotifyPage = await context.newPage();
  const resolved = [];
  // Give every label one attempt before spending time on second/third choices.
  const bySource = new Map(labels.map(({name}) => [name, unique.filter(r => r.source === name)]));
  const queue = [0, 1, 2].flatMap(i => [...bySource.values()].map(rows => rows[i]).filter(Boolean));
  const deadline = Date.now() + 7 * 60_000;
  for (const release of queue) {
    if (Date.now() >= deadline) {
      console.warn("::warning::Label lookup budget reached; preserving verified matches");
      break;
    }
    if (resolved.some((item) => item.source === release.source)) continue;
    try {
      const query = encodeURIComponent(`${release.artist} ${release.title}`);
      await spotifyPage.goto(`https://open.spotify.com/search/${query}/albums`, {
        waitUntil: "domcontentloaded", timeout: 30_000,
      });
      const albumLinks = spotifyPage.locator('a[href*="/album/"]');
      await albumLinks.first().waitFor({ state: "attached", timeout: 15_000 });
      const spotifyIds = [...new Set((await albumLinks.evaluateAll((links) =>
        links.map((link) => link.getAttribute("href")?.match(/\/album\/([^/?]+)/)?.[1]).filter(Boolean),
      )).slice(0, 8))];
      let spotifyId;
      let cover;
      for (const candidateId of spotifyIds) {
        try {
          cover = await spotifyArtwork(candidateId, release.title);
          spotifyId = candidateId;
          break;
        } catch {
          // Spotify commonly ranks an artist's similarly named release first; try the next result.
        }
      }
      if (!spotifyId || !cover) throw new Error("Spotify returned no verified album match");
      // Timestamp discovery rather than rewriting the working catalogue scraper around unreliable
      // Bandcamp release-date markup. Existing entries retain their original timestamp.
      resolved.push({ ...release, spotifyId, cover, publishedAt: new Date().toISOString() });
    } catch (error) {
      console.warn(`Skipped ${release.source}: ${release.artist} — ${release.title}: ${error.message}`);
    }
  }
  const legacyDate = existing.updatedAt || existing.activatedAt || "";
  const timestampedExisting = existingReleases.map((release) => ({
    ...release, publishedAt: release.publishedAt || legacyDate,
  }));
  const merged = [...new Map([...timestampedExisting, ...resolved].map((release) => [
    `${release.spotifyId}|${release.source}`, release,
  ])).values()];
  const editorial = r => ["IGLOO", "THE QUIETUS"].includes(r.source);
  const combined = [...merged.filter(r => !editorial(r)).slice(-60), ...merged.filter(editorial).slice(-40)];
  if (queue.length && !resolved.length) console.warn("::warning::No new label candidates matched Spotify");
  if (!combined.length) throw new Error("Spotify produced no verified label-watchlist matches");
  await mkdir("data", { recursive: true });
  await writeFile(
    "data/label-watchlist.json",
    `${JSON.stringify({
      updatedAt: resolved.length ? new Date().toISOString() : existing.updatedAt,
      activatedAt: existing.activatedAt || new Date().toISOString(),
      sources: labels,
      releases: combined,
    }, null, 2)}\n`,
  );
  console.log(`Saved ${combined.length} verified releases (${resolved.length} new) from ${labels.length} labels`);
} finally {
  await browser.close();
}
