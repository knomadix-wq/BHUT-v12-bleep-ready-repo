import { chromium } from "playwright";
import { readFile } from "node:fs/promises";
import { articleType, key, unique as dedup, save, verifyArtist } from "./discovery.mjs";
const file = "data/bandcamp-electronic.json";
const previous = JSON.parse(await readFile(file, "utf8"));

const indexUrl = "https://daily.bandcamp.com/genres/electronic";
const normalise = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const verifiedSpotifyAlbums = new Map([
  ["the bug dis fig|ladybug 1", "0U171DRtrbqXZONDIPd14F"],
  ["hvl|formation", "70S5dpPzjDZJ6WzftyGjL4"],
  ["rekab|subtle beginnings", "6Pc0xUcMdQHcITAGRWYyRy"],
]);

async function spotifyArtwork(spotifyId, expectedTitle) {
  const response = await fetch(
    `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/album/${spotifyId}`)}`,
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
    timezoneId: "Europe/London",
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
  });
  const page = await context.newPage();
  await page.goto(indexUrl, { waitUntil: "domcontentloaded", timeout: 90_000 });
  const links = await page.locator('a[href]').evaluateAll(nodes => nodes.map(n => n.href));
  const articles = new Map();
  for (const href of links) {
    const url = new URL(href, indexUrl);
    const type = articleType(url.pathname);
    if (!type || url.origin !== new URL(indexUrl).origin) continue;
    const list = articles.get(type) || new Set();
    if (list.size < (type === 'daily' ? 4 : 1)) list.add(url.origin + url.pathname);
    articles.set(type, list);
  }
  const all = [];
  for (const source of [...articles.values()].flatMap(list => [...list])) {
    try {
      const res = await page.goto(source, {waitUntil:'domcontentloaded',timeout:15000});
      if (!res.ok()) throw new Error('HTTP '+res.status());
      const date = Date.parse(await page.locator('meta[property="article:published_time"]').first().getAttribute('content',{timeout:3000}));
      if (!Number.isFinite(date) || date > Date.now() || Date.now()-date > 45*86400000) continue;
      const publishedAt = new Date(date).toISOString();
      if (articleType(new URL(source).pathname) === 'daily') {
        const headline = await page.locator('meta[property="og:title"]').first().getAttribute('content',{timeout:3000});
        const match = headline?.match(/^(.+?),\s*[“"](.+)[”"]$/);
        if (match) all.push({artist:match[1],title:match[2],publishedAt,url:source});
        continue;
      }

  const picks = await page.locator("h3").evaluateAll((headings) => headings.map((heading) => {
    const link = heading.querySelector('a[href*="bandcamp.com"]');
    if (!link) return null;
    const artistParts = [];
    for (const node of heading.childNodes) {
      if (node.nodeName === "BR") break;
      artistParts.push(node.textContent || "");
    }
    const artist = artistParts.join("").trim();
    const title = link.textContent?.trim() || "";
    return artist && title ? { artist, title } : null;
  }).filter(Boolean));

      all.push(...picks.map(p => ({...p,publishedAt,url:source})));
    } catch (error) { console.warn(source, error.message.split('\n')[0]); }
  }
  if (!all.length) throw new Error("No dated Bandcamp electronic picks within 45 days");
  const known = new Set(previous.releases.map(key));
  const unseen = [...new Map(all.sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt))
    .map(r=>[key(r),r])).values()].filter(r=>!known.has(key(r)));
  const offset = Math.floor(Date.now()/86400000)*4 % (unseen.length || 1);
  const unique = [...unseen.slice(0,4), ...unseen.slice(4+offset), ...unseen.slice(4,4+offset)].slice(0,12);
  console.log('Bandcamp articles:',articles.size,'formats;',all.length,'picks;',unique.length,'to verify');

  const spotifyPage = await context.newPage();
  const resolved = [];
  const deadline = Date.now()+5*60000;
  for (const pick of unique) {
    if (Date.now() >= deadline) { console.warn("::warning::Bandcamp lookup budget reached"); break; }
    try {
      const key = `${normalise(pick.artist)}|${normalise(pick.title)}`;
      let spotifyId = verifiedSpotifyAlbums.get(key);
      if (!spotifyId) {
        const query = encodeURIComponent(`${pick.artist} ${pick.title}`);
        await spotifyPage.goto(`https://open.spotify.com/search/${query}/albums`, {
          waitUntil: "domcontentloaded", timeout: 30_000,
        });
        const albumLinks = spotifyPage.locator('a[href*="/album/"]');
        await albumLinks.first().waitFor({ state: "attached", timeout: 15_000 });
        const spotifyIds = [...new Set((await albumLinks.evaluateAll((items) =>
          items.map((item) => item.getAttribute("href")?.match(/\/album\/([^/?]+)/)?.[1]).filter(Boolean),
        )).slice(0, 8))];
        for (const candidateId of spotifyIds) {
          try {
            const cover = await spotifyArtwork(candidateId, pick.title);
            await verifyArtist(candidateId, pick.artist);
            resolved.push({ ...pick, spotifyId: candidateId, cover });
            spotifyId = candidateId;
            break;
          } catch {
            // Spotify often ranks a popular but unrelated album first; try the next candidate.
          }
        }
        if (spotifyId) continue;
      }
      if (!spotifyId) throw new Error("Spotify returned no album ID");
      const cover = await spotifyArtwork(spotifyId, pick.title);
      resolved.push({ ...pick, spotifyId, cover });
    } catch (error) {
      console.warn(`Skipped ${pick.artist} — ${pick.title}: ${error.message}`);
    }
  }
  if (unique.length && !resolved.length) console.warn("::warning::No new Bandcamp matches");
  const releases = dedup([...previous.releases,...resolved])
    .sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,30);
  if (!releases.length) throw new Error("No verified Bandcamp albums");
  await save(file, { source: releases[0].url || previous.source, releases });
} finally {
  await browser.close();
}
