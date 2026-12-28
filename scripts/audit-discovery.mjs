import {execFileSync} from "node:child_process";
import {appendFileSync} from "node:fs";
import {key} from "./discovery.mjs";
const files = ["bleep-weekly","boomkat-weekly","bandcamp-electronic","label-watchlist","stereogum-aotw","twgeema-monthly"].map(f=>"data/"+f+".json");
const git = (...args)=>execFileSync("git",args,{encoding:"utf8"}).trim();
const history = git("log","--first-parent","--since=90 days ago","--format=%H %ct","--",...files).split("\n").reverse();
const ids = new Set(), names = new Set(), additions = new Map();
const cutoff = Date.now()-48*3600000;
let baseline = false;
for (const line of history) {
  const [hash,seconds] = line.split(" ");
  if (!hash) continue;
  const when = Number(seconds)*1000;
  if (when <= cutoff) baseline = true;
  const paths = git("ls-tree","--name-only",hash,"--",...files).split("\n").filter(Boolean);
  for (const file of paths) {
    const {releases} = JSON.parse(git("show",hash+":"+file));
    for (const r of releases) {
      if (!r.spotifyId || !r.artist || !r.title) continue;
      if (when > cutoff && !ids.has(r.spotifyId) && !names.has(key(r)))
        additions.set(r.spotifyId,file);
      ids.add(r.spotifyId); names.add(key(r));
    }
  }
}
if (!baseline) throw new Error("Insufficient feed history for 48-hour comparison");
let total = 0;
for (const file of files) {
  const {releases} = JSON.parse(git("show","HEAD:"+file));
  const count = releases.filter(r=>additions.get(r.spotifyId)===file).length;
  total += count;
  const msg = file + ": " + count + " new, latest publication " + releases.map(r=>r.publishedAt).filter(Boolean).sort().at(-1);
  console.log(msg);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,"- "+msg+"\n");
}
if (!total) console.warn("::warning title=CURATED quiet for 48 hours::No new album across the six feeds. Check source availability and Spotify matches.");
else console.log("::notice::CURATED added "+total+" distinct albums in the last 48 hours");
