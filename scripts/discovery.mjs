import { readFile, rename, writeFile } from "node:fs/promises";

export const norm = s => s.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').trim();
export const key = r => JSON.stringify([norm(r.artist), norm(r.title)]);
export function unique(rows) {
  const ids = new Set(), names = new Set();
  return rows.filter(r => {
    const fresh = !ids.has(r.spotifyId) && !names.has(key(r));
    ids.add(r.spotifyId); names.add(key(r));
    return fresh;
  });
}
export async function save(file, data) {
  const prior = JSON.parse(await readFile(file, 'utf8').catch(e => {
    if (e.code === 'ENOENT') return '{}';
    throw e;
  }));
  if (JSON.stringify(prior.releases) === JSON.stringify(data.releases)) {
    console.log(file, 'unchanged');
    return;
  }
  await writeFile(file+'.tmp', JSON.stringify({...data, updatedAt:new Date().toISOString()},null,2)+'\n');
  await rename(file+'.tmp', file);
}

export function albumMetadata(html) {
  for (const [,json] of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let row;
    try { row = JSON.parse(json); } catch { continue; }
    const date = Date.parse(row.datePublished);
    if (row.byArtist?.name && row.name && Number.isFinite(date))
      return {artist:row.byArtist.name, title:row.name, publishedAt:new Date(date).toISOString()};
  }
}

export function farOutAlbum({categories, headline}) {
  const genre = /^(?:electronic(?: music)?|electronica|experimental(?: music| jazz)?|ambient(?: music)?|drone|techno|idm|avant[- ]garde|minimalism|sound art|underground dance(?: music)?)$/i;
  if (!categories.includes("Album Reviews") || !categories.some(tag => genre.test(tag.trim()))) return null;
  // Preserve apostrophes inside titles, but ignore review subtitles.
  return headline.match(/^(.+?)\s+[–—-]\s+[‘“'"](.+?)[’”'"]\s+album review\b/i);
}

export function articleType(path) {
  if (/^\/best-electronic\//.test(path)) return 'monthly';
  if (/^\/best-of-\d{4}\/the-best-electronic-music-of-\d{4}\/?$/.test(path)) return 'annual';
  if (/^\/album-of-the-day\//.test(path)) return 'daily';
}

export function matchesArtist(heading, artist) {
  const credit = norm(heading).replace(/ \| spotify$/, '').split(' - ').at(-1);
  return credit === norm(artist) || credit.split(/,\s*/).includes(norm(artist));
}
export async function verifyArtist(id, artist) {
  const res = await fetch('https://open.spotify.com/embed/album/'+id, {signal:AbortSignal.timeout(7000)});
  if (!res.ok) throw new Error('Spotify artist HTTP '+res.status);
  const heading = (await res.text()).match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || '';
  if (!matchesArtist(heading.replaceAll('&amp;', '&').replace(/&#x27;|&#39;/g,"'"), artist))
    throw new Error('Artist mismatch');
}
