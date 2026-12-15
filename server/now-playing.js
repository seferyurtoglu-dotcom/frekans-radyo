// Optional helper: reads the current song title of a station for browsers that are not allowed to do it themselves.
// GET ?id=<Radio Browser station id>  →  {"title": "Artist - Song"}
// Written with web standards only, so it runs on Cloudflare Workers, Deno and Supabase Edge Functions.
// It accepts station ids instead of addresses, so it cannot be used to reach arbitrary servers.
import { findStreamTitle } from "../js/nowplaying.js";
import { repairUrl } from "../js/data.js";

const SITE = "https://seferyurtoglu-dotcom.github.io";   // the only site whose pages may use this service
const CORS = { "access-control-allow-origin": SITE, "x-content-type-options": "nosniff", "content-type": "application/json", "cache-control": "public, max-age=20" };
const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: CORS });
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PRIVATE = /^(localhost|.*\.(local|internal)|\[.*\]|0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i;
const allowed = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !PRIVATE.test(x.hostname) ? x.href : ""; } catch { return ""; } };
const urls = new Map(), titles = new Map();

async function streamUrl(id) {
  if (!urls.has(id)) {
    const r = await fetch(`https://de1.api.radio-browser.info/json/stations/byuuid/${id}`, { signal: AbortSignal.timeout(6000) });
    const [s] = r.ok ? await r.json() : [];
    if (urls.size > 5000) urls.clear();
    urls.set(id, allowed(repairUrl(s?.url_resolved || "")) || allowed(repairUrl(s?.url || "")));
  }
  return urls.get(id);
}
async function readTitle(url) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    // Redirects are followed by hand so that each hop is checked.
    let r;
    for (let hop = 0; hop < 4; hop++) {
      r = await fetch(url, { headers: { "Icy-MetaData": "1" }, redirect: "manual", signal: ctl.signal });
      if (r.status < 300 || r.status > 399) break;
      url = allowed(new URL(r.headers.get("location") || "", url)); if (!url) return "";
    }
    if (!r.ok || !r.body) return "";
    const reader = r.body.getReader(); let got = new Uint8Array(0);
    while (got.length < 70000) {
      const { done, value } = await reader.read(); if (done) break;
      const n = new Uint8Array(got.length + value.length); n.set(got); n.set(value, got.length); got = n;
      const t = findStreamTitle(got); if (t !== null) return t;
    }
    return "";
  } catch { return ""; } finally { clearTimeout(timer); ctl.abort(); }
}
export async function handle(request, env = {}) {
  if (request.method === "OPTIONS") return new Response(null, { headers: { ...CORS, "access-control-allow-methods": "GET" } });
  const id = new URL(request.url).searchParams.get("id") || "";
  if (request.method !== "GET" || !UUID.test(id)) return reply({ error: "bad id" }, 400);
  // Keeps one visitor from using up the daily quota. The address is only counted, never stored.
  const who = request.headers.get("cf-connecting-ip") || "local";
  if (env.LIMIT && !(await env.LIMIT.limit({ key: who })).success) return reply({ error: "slow down" }, 429);
  const hit = titles.get(id);
  if (hit && Date.now() - hit.at < 20000) return reply({ title: hit.title });
  try {
    const url = await streamUrl(id), title = url ? await readTitle(url) : "";
    if (titles.size > 5000) titles.clear();
    titles.set(id, { title, at: Date.now() });
    return reply({ title });
  } catch { return reply({ title: "" }, 502); }
}
export default { fetch: (request, env) => handle(request, env) };
