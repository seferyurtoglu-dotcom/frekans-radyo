// Records a broadcast to this device, for listening later without internet. Nothing leaves the phone.
// The sound is stored in small parts while it comes in, so a closed app loses half a minute at most.
const STORE = "frekans-data";   // the service worker never clears this one
const PART_BYTES = 480e3, PART_TIME = 30000, MAX_TIME = 4 * 3600000, TRIES = 12;
const keyOf = (id, n) => `recording-${id}-${n}`;
const wait = (ms, signal) => new Promise(ok => { const t = setTimeout(ok, ms); signal.addEventListener("abort", () => { clearTimeout(t); ok(); }, { once: true }); });
const join = list => { const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0)); let at = 0; for (const x of list) { out.set(x, at); at += x.length; } return out; };

/** Takes the sound out of an MPEG-TS segment; phones cannot play loose TS pieces. */
export function soundOfTs(d) {
  const out = []; let pid = -1;
  for (let p = 0; p + 188 <= d.length; p += 188) {
    if (d[p] !== 0x47) return new Uint8Array(0);
    const id = (d[p + 1] & 0x1f) << 8 | d[p + 2], first = d[p + 1] & 0x40, kind = d[p + 3] >> 4 & 3;
    if (!(kind & 1)) continue;
    let at = p + 4 + (kind & 2 ? d[p + 4] + 1 : 0);
    if (first && d[at] === 0 && d[at + 1] === 0 && d[at + 2] === 1 && (d[at + 3] & 0xe0) === 0xc0) { if (pid < 0) pid = id; if (id === pid) at += 9 + d[at + 8]; }
    if (id === pid && at < p + 188) out.push(d.subarray(at, p + 188));
  }
  return join(out);
}
/** Segments often start with a time stamp tag, which would be noise in the middle of a file. */
export function withoutTag(d) {
  while (d[0] === 0x49 && d[1] === 0x44 && d[2] === 0x33) d = d.subarray(10 + (d[6] << 21 | d[7] << 14 | d[8] << 7 | d[9]));
  return d;
}
export const soundType = d => {
  if (d[0] === 0x4f && d[1] === 0x67) return "audio/ogg";
  for (let i = 0; i + 1 < Math.min(d.length, 4000); i++) if (d[i] === 0xff && (d[i + 1] & 0xe0) === 0xe0) return (d[i + 1] & 0xf6) === 0xf0 ? "audio/aac" : "audio/mpeg";
  return "audio/mpeg";
};

async function readPlain(url, signal, onData) {
  const r = await fetch(url, { signal, cache: "no-store" });
  if (!r.ok || !r.body) throw new Error("HTTP " + r.status);
  const reader = r.body.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) return; await onData(value); }
}
async function readPlaylist(url, signal, onData) {
  const get = async u => { const r = await fetch(u, { signal, cache: "no-store" }); if (!r.ok) throw new Error("HTTP " + r.status); return r; };
  const lines = t => t.split("\n").map(l => l.trim());
  let r = await get(url), text = await r.text(), base = r.url;
  if (text.includes("#EXT-X-STREAM-INF")) { base = new URL(lines(text).find(l => l && l[0] !== "#"), base).href; text = ""; }
  const seen = new Set(); let first = true;
  for (;;) {
    if (!text) { r = await get(base); text = await r.text(); }
    if (/#EXT-X-KEY:(?!METHOD=NONE)|#EXT-X-MAP/.test(text)) throw new Error("unsupported");
    let names = lines(text).filter(l => l && l[0] !== "#"); if (first) names = names.slice(-1); first = false;
    for (const n of names) {
      const u = new URL(n, base).href, key = u.split("?")[0]; if (seen.has(key)) continue;
      const d = new Uint8Array(await (await get(u)).arrayBuffer()); seen.add(key);
      await onData(d[0] === 0x47 ? soundOfTs(d) : withoutTag(d));
    }
    if (text.includes("#EXT-X-ENDLIST")) return;
    const secs = +/#EXT-X-TARGETDURATION:(\d+)/.exec(text)?.[1] || 6; text = "";
    await wait(Math.max(1500, secs * 500), signal); if (signal.aborted) return;
  }
}

/** Tries the station's streams in order. `onPart({ parts, ms, bytes, type })` is called each time a part is safely stored. */
export function record(id, streams, onPart) {
  const ctl = new AbortController(), { signal } = ctl;
  let chunks = [], size = 0, parts = 0, bytes = 0, type = "", began = 0, flushed = 0;
  async function flush() {
    if (!size) return;
    const data = join(chunks); chunks = []; size = 0; flushed = Date.now();
    await (await caches.open(STORE)).put(keyOf(id, parts), new Response(data));
    parts++; onPart({ parts, ms: Date.now() - began, bytes, type });
  }
  const done = (async () => {
    const timer = setTimeout(() => ctl.abort(), MAX_TIME); let i = 0, failures = 0, problem = null;
    while (!signal.aborted && failures < (bytes ? TRIES : streams.length)) {
      const s = streams[i % streams.length], url = location.protocol === "https:" ? s.url.replace(/^http:/i, "https:") : s.url;
      try {
        await (s.hls ? readPlaylist : readPlain)(url, signal, async d => {
          if (!d.length) return;
          if (!began) { began = flushed = Date.now(); type = soundType(d); navigator.storage?.persist?.().catch(() => {}); }
          failures = 0; chunks.push(d); size += d.length; bytes += d.length;
          if (size > PART_BYTES || Date.now() - flushed > PART_TIME) await flush();
        });
      } catch (e) { if (e.name === "QuotaExceededError") { problem = e; break; } }
      if (signal.aborted) break;
      failures++; if (!bytes) i++; else await wait(Math.min(failures, 5) * 2000, signal);   // another quality cannot be glued on, so stay with this one
    }
    clearTimeout(timer); ctl.abort();
    await flush().catch(e => { problem = e; });
    if (!bytes || (problem && !parts)) throw problem || new Error("unreadable");
    return { complete: !problem };
  })();
  return { stop: () => ctl.abort(), done, get started() { return began; } };
}
export async function recording({ id, parts, type }) {
  const c = await caches.open(STORE), all = [];
  for (let n = 0; n < parts; n++) { const r = await c.match(keyOf(id, n)); if (r) all.push(await r.blob()); }
  return all.length ? new Blob(all, { type }) : null;
}
export async function removeRecording({ id, parts }) { const c = await caches.open(STORE); for (let n = 0; n <= parts; n++) await c.delete(keyOf(id, n)); }
