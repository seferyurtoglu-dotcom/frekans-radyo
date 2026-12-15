// Finds out which song a station is playing, then looks up its cover and video clip.
import { fold } from "./data.js";

/** Address of the helper in server/now-playing.js. Empty = only read streams that let browsers see their song titles. */
export const HELPER = "https://freequence-now-playing.seferyurtoglu.workers.dev/";

/* ---------- Song titles ---------- */
/** Stations send UTF-8, Windows-1254 (Turkish) or UTF-8 encoded twice. */
export function decodeTitle(bytes) {
  let s;
  try { s = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1254").decode(bytes); }
  return fixDouble(s);
}
export function fixDouble(s) {
  if (!/[ÃÄÅ][\u0080-¿]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(s, c => c.charCodeAt(0))); } catch { return s; }
}
/** Pulls StreamTitle='…'; out of raw stream bytes, or null when it is not in there (yet). */
export function findStreamTitle(bytes) {
  const tag = "StreamTitle='";
  outer: for (let i = bytes.indexOf(83); i >= 0 && i < bytes.length - tag.length; i = bytes.indexOf(83, i + 1)) {
    for (let k = 1; k < tag.length; k++) if (bytes[i + k] !== tag.charCodeAt(k)) continue outer;
    const from = i + tag.length;
    for (let e = from; e < bytes.length - 1 && e < from + 1000; e++) if (bytes[e] === 39 && bytes[e + 1] === 59) return decodeTitle(bytes.subarray(from, e));
    return null;
  }
  return null;
}
const tokens = s => fold(s).replace(/['’`]/g, "").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const tidy = s => s.replace(/\.(mp3|wav|flac|m4a)$/i, "").replace(/[\[(][^\])]*\b(official|video|lyrics?|klip|audio|hd|hq|4k)\b[^\])]*[\])]/gi, "").replace(/\s+/g, " ").trim();
const JUNK = /\b(reklam|reklamlar|advert|adbreak|commercial|jingle|spot block|unknown|untitled|www|https?)\b|\.(com|net|org|fm|co\.uk)\b|@|\d{3}\s?\d{3}\s?\d{2}/i;

/** "Artist - Song" → {artist, title}; null for slogans, adverts and the station's own name. */
export function parseTitle(raw, station = "") {
  const s = tidy(String(raw || "").replace(/[\u0000-\u001f]/g, " "));
  let parts = s.split(/\s+[-–—]\s+/).map(tidy).filter(Boolean);
  if (parts.length === 4 && fold(parts[0] + parts[1]) === fold(parts[2] + parts[3])) parts = parts.slice(0, 2);
  if (parts.length > 2 && fold(parts[0]) === fold(parts[1])) parts.shift();
  if (parts.length < 2 || s.length > 160 || JUNK.test(s)) return null;
  const own = tokens(station).join(" "), hasOwn = p => { const t = tokens(p).join(" "); return t.length > 2 && (own.includes(t) || (own.length > 3 && t.includes(own))); };
  if (own && parts.some(hasOwn)) return null;
  const [artist, ...rest] = parts, title = rest.join(" - ");
  return fold(artist) === fold(title) ? { artist: "", title } : { artist, title };
}

/* ---------- Reading the stream ---------- */
const blocked = new Set();   // hosts that do not let browsers ask for titles
async function viaStream(url, signal) {
  const host = new URL(url).host;
  if (blocked.has(host)) return undefined;
  const ctl = new AbortController(), stop = () => ctl.abort(); signal.addEventListener("abort", stop);
  const timer = setTimeout(stop, 10000);
  let opened = false;
  try {
    const r = await fetch(url, { headers: { "Icy-MetaData": "1" }, signal: ctl.signal, cache: "no-store", referrerPolicy: "no-referrer" });
    opened = r.ok;
    if (!r.ok) return undefined;
    const reader = r.body.getReader(); let got = new Uint8Array(0);
    // Titles sit between blocks of sound, usually every 16 KB; two blocks are enough.
    while (got.length < 70000) {
      const { done, value } = await reader.read(); if (done) break;
      const n = new Uint8Array(got.length + value.length); n.set(got); n.set(value, got.length); got = n;
      const t = findStreamTitle(got); if (t !== null) return t;
    }
  } catch {} finally {
    clearTimeout(timer); signal.removeEventListener("abort", stop); ctl.abort();   // hang up at once: this is a second connection to the station
    if (!opened && !signal.aborted && navigator.onLine) blocked.add(host);
  }
  return undefined;
}
/** HLS stations may write the title next to each segment in the playlist. */
export function playlistTitle(text) {
  const info = [...text.matchAll(/#EXTINF:[\d.]+,(.*)/g)].map(m => m[1].trim()).slice(-3)[0] || "";
  const t = info.match(/title="([^"]*)"/)?.[1], a = info.match(/artist="([^"]*)"/)?.[1];
  return fixDouble(t !== undefined ? [a, t].filter(Boolean).join(" - ") : info);
}
async function viaPlaylist(url, signal) {
  try {
    const get = async u => { const r = await fetch(u, { signal, cache: "no-store" }); return [await r.text(), r.url]; };
    let [text, at] = await get(url);
    const variant = text.includes("#EXT-X-STREAM-INF") && text.split("\n").map(l => l.trim()).find(l => l && l[0] !== "#");
    if (variant) [text] = await get(new URL(variant, at));
    return playlistTitle(text) || undefined;
  } catch { return undefined; }
}
async function viaHelper(id, signal) {
  if (!HELPER) return undefined;
  try { const r = await fetch(`${HELPER}?id=${encodeURIComponent(id)}`, { signal }); return r.ok ? (await r.json()).title || undefined : undefined; } catch { return undefined; }
}

/** Follows one station and calls onTrack(track | null) whenever the song changes. */
export function createNowPlaying(onTrack) {
  let timer = 0, ctl = null, last = "", misses = 0;
  const stop = () => { clearTimeout(timer); ctl?.abort(); ctl = null; if (last) { last = ""; onTrack(null); } };
  return {
    stop,
    start(station, stream) {
      stop(); misses = 0;
      const { signal } = ctl = new AbortController();
      const url = location.protocol === "https:" ? stream.url.replace(/^http:/i, "https:") : stream.url;
      (async function poll() {
        const raw = stream.hls ? await viaPlaylist(url, signal) : await viaStream(url, signal) ?? await viaHelper(stream.id, signal);
        if (signal.aborted) return;
        misses = raw === undefined ? misses + 1 : 0;
        const track = raw === undefined ? undefined : parseTitle(raw, station.name);
        const key = track ? fold(track.artist + "|" + track.title) : "";
        // One failed read does not mean the song is over; three do.
        if ((track !== undefined || misses >= 3) && key !== last) { last = key; onTrack(track || null); }
        if (misses >= 3 && !last) return;   // this station does not tell
        timer = setTimeout(poll, document.hidden ? 60000 : 30000);
      })();
    },
  };
}

/* ---------- Cover and clip (Apple's public search) ---------- */
/** The search always returns something, so accept it only when both the song and the artist appear in what the station sent. */
export function isMatch(track, hit) {
  const said = new Set(tokens(track.artist + " " + track.title));
  const song = tokens(String(hit.trackName || "").replace(/[\[(].*?[\])]/g, "").replace(/\s(feat|ft)\.? .*$/i, "").split(" - ")[0]);
  const artist = tokens(hit.artistName).filter(w => w.length > 1 && w !== "the");
  return song.length > 0 && song.every(w => said.has(w)) && (!track.artist || artist.some(w => said.has(w)));
}
const cache = new Map();
// Apple answers an iPhone's browser with a jump to the Music app instead of results, unless the app gives its own name.
const APPLE = /iPhone|iPad|iPod/.test(globalThis.navigator?.userAgent || "") ? { "User-Agent": "FreequenceFM/1.0" } : {};
async function search(track, entity, cc) {
  const key = [entity, cc, fold(track.artist), fold(track.title)].join("|");
  if (cache.has(key)) return cache.get(key);
  const term = `${track.artist} ${track.title}`.replace(/[\[(].*?[\])]/g, " ").replace(/[&,;/]|\b(feat|ft)\b\.?/gi, " ").replace(/\s+/g, " ").trim();
  try {
    const r = await fetch(`https://itunes.apple.com/search?media=music&entity=${entity}&limit=8&country=${cc.toLowerCase()}&term=${encodeURIComponent(term)}`, { headers: APPLE, signal: AbortSignal.timeout(8000), referrerPolicy: "no-referrer" });
    if (!r.ok) return null;
    const hit = (await r.json()).results.find(h => isMatch(track, h)) || null;
    cache.set(key, hit); return hit;
  } catch { return null; }
}
export async function findCover(track, cc) {
  const h = await search(track, "song", cc);
  return h && { artist: h.artistName, title: h.trackName, album: h.collectionName || "", link: h.trackViewUrl, cover: String(h.artworkUrl100 || "").replace(/\/100x100bb\./, "/600x600bb.") };
}
export const findClip = async (track, cc) => (await search(track, "musicVideo", cc))?.previewUrl || "";
