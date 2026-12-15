import { buildStations, filterStations, countChoices, fold, streamLabel, COUNTRIES } from "./data.js";
import { SOURCES, QUALITIES, CORRECTIONS, MISSING } from "./sources.js";
import { record, recording, removeRecording } from "./recorder.js";
import { createPlayer, SOUNDS } from "./player.js";
import { createNowPlaying, findCover, findClip } from "./nowplaying.js";

const $ = id => document.getElementById(id);
const PAGE = 30;
const DAY = 864e5;
const store = {
  get(k, d) { try { const v = localStorage.getItem("frekans:" + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("frekans:" + k, JSON.stringify(v)); } catch {} },
};
const collate = new Intl.Collator("tr").compare;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const press = (root, on) => root.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", on(b)));

let all = [], byId = new Map(), ready = false;
let view = "all", country = store.get("country", "ALL"), genre = "", shown = PAGE, current = [];
let favs = store.get("favs", []), recent = store.get("recent", []);
// Copies of saved stations, so a favourite survives when the directory drops or renames its record.
let saved = store.get("saved", {});
let failed = Object.fromEntries(Object.entries(store.get("failed", {})).filter(([, t]) => Date.now() - t < 3 * DAY));
const isDead = s => s.id in failed;
const isFav = s => s.ids.some(id => favs.includes(id));
const lookup = ids => [...new Set(ids.map(id => byId.get(id) || saved[id]).filter(Boolean))];
function keepSaved() {
  const want = [...favs, ...recent];
  saved = Object.fromEntries(want.map(id => [id, byId.get(id) || saved[id]]).filter(([, s]) => s));
  store.set("saved", saved);
}

/* ---------- Station directory ---------- */
const SERVERS = ["de1", "de2", "fi1", "all"].map(h => `https://${h}.api.radio-browser.info`);
async function api(path, timeout = 25000) {
  let last;
  for (const host of SERVERS) {
    try { const r = await fetch(host + path, { signal: AbortSignal.timeout(timeout) }); if (r.ok) return await r.json(); last = new Error("HTTP " + r.status); }
    catch (e) { last = e; }
  }
  throw last;
}
// The raw lists are over 3 MB, so the cleaned result is kept and refreshed in the background twice a day.
const DATA_KEY = "stations-v7.json";
async function readCache() { try { const r = await (await caches.open("frekans-data")).match(DATA_KEY); return r && await r.json(); } catch { return null; } }
async function writeCache(v) { try { await (await caches.open("frekans-data")).put(DATA_KEY, new Response(JSON.stringify(v))); } catch {} }

let checkedAt = 0;
/** Returns true when the list on screen is up to date. `force` skips the saved copy's age check. */
async function load(force = false) {
  $("banner").hidden = true; checkedAt = Date.now();
  const cached = await readCache();
  if (cached) { if (!ready) use(cached.list); if (force !== true && Date.now() - cached.at < DAY / 2) return true; }
  else if (!all.length) { $("count").textContent = "İstasyonlar yükleniyor…"; }
  const q = "?hidebroken=true&limit=5000&order=clickcount&reverse=true";
  const codes = Object.keys(COUNTRIES), got = await Promise.allSettled(codes.map(cc => api(`/json/stations/bycountrycodeexact/${cc}${q}`)));
  const ok = got.filter(r => r.status === "fulfilled").length;
  if (ok === codes.length || (ok && !cached)) {
    const list = buildStations(Object.fromEntries(codes.map((cc, i) => [cc, (got[i].value || []).concat(MISSING[cc] || [])])), SOURCES, QUALITIES, CORRECTIONS);
    if (ok === codes.length) writeCache({ at: Date.now(), list });
    use(list);
  }
  if (ok < codes.length && !cached) {
    $("banner").firstElementChild.textContent = ok ? `${codes.filter((cc, i) => !got[i].value).map(cc => COUNTRIES[cc].name).join(" ve ")} istasyonları yüklenemedi.` : navigator.onLine ? "Radyo listesine şu an ulaşılamıyor." : "İnternet bağlantısı yok.";
    $("banner").hidden = false;
    if (!ok) $("count").textContent = "İstasyonlar yüklenemedi";
  }
  return ok === codes.length;
}
function use(list) {
  const firstTime = !ready;
  all = list; ready = true; byId = new Map(all.flatMap(s => s.ids.map(id => [id, s])));
  keepSaved(); dropForeignChoices();
  // A background refresh must not pull the list from under the listener's finger.
  if (firstTime || scrollY < 200) render();
  if (firstTime) openInitial();
}
function openInitial() {
  const id = new URLSearchParams(location.hash.slice(1)).get("i");
  const s = lookup([id || recent[0]])[0];
  if (s && !player.station) player.cue(s);
}

/* ---------- Filters ---------- */
const chosen = () => ({ country, genre, q: $("q").value, region: $("region").value, lang: $("lang").value });
const setHtml = (el, html) => { if (el.source !== html) el.innerHTML = el.source = html; };   // rebuilding menus is slow on phones
/** The menus show only choices that lead somewhere, with the number of stations they will really give. */
function buildFilters() {
  const now = chosen(), count = countChoices(all, now);
  const fill = (sel, m, value, label) => {
    if (value && !m.has(value)) m.set(value, 0);
    const opts = [...m].sort((a, b) => collate(a[0], b[0]));
    setHtml(sel, `<option value="">${label}</option>` + opts.map(([v, n]) => `<option value="${esc(v)}">${esc(v)} (${n})</option>`).join(""));
    sel.value = value; sel.classList.toggle("on", !!value);
  };
  fill($("region"), count.region, now.region, "Tüm bölgeler");
  fill($("lang"), count.lang, now.lang, "Tüm diller");
  if (genre && !count.genre.has(genre)) count.genre.set(genre, 0);
  const least = now.q || now.region || now.lang ? 1 : 3;
  const genres = [...count.genre].filter(([g, n]) => n >= least || g === genre).sort((a, b) => b[1] - a[1] || collate(a[0], b[0]));
  setHtml($("tags"), [["", 0], ...genres].map(([g, n]) => `<button class="chip" data-t="${esc(g)}">${g ? `${esc(g)}<span class="n">${n}</span>` : "Tüm türler"}</button>`).join(""));
  press($("tags"), b => b.dataset.t === genre);
}
/** Choices made for one country may not exist in the next one; those are dropped. */
function dropForeignChoices() {
  const here = countChoices(all, { country });
  for (const id of ["region", "lang"]) if (!here[id].has($(id).value)) $(id).value = "";
  if (!here.genre.has(genre)) genre = "";
}
function visible() {
  if (view === "all") return filterStations(all, { ...chosen(), sort: $("sort").value, dead: isDead });
  // Saved lists are short and keep their own order, so only the search box applies to them.
  const tokens = fold($("q").value).split(/\s+/).filter(Boolean);
  return lookup(view === "fav" ? favs : recent).filter(s => tokens.every(t => s.hay.includes(t)));
}

/* ---------- List ---------- */
const STAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z"/></svg>`;
const logo = s => `<span class="logo" aria-hidden="true"><span></span>${s.logos.length ? `<img alt="" loading="lazy" referrerpolicy="no-referrer" data-id="${esc(s.id)}" data-i="0" src="${esc(s.logos[0])}">` : ""}</span>`;
const favLabel = s => isFav(s) ? `${s.name}: favorilerden çıkar` : `${s.name}: favorilere ekle`;
function subtitle(s) {
  if (isDead(s)) return "Son denemede açılmadı";
  return [s.region, s.genres.slice(0, 2).join(", "), streamLabel(s.streams[0]).replace(" kbps", "k")].filter(Boolean).join(" · ") || "Genel";
}
const card = s => `<div class="st${player.station?.id === s.id ? " playing" : ""}${isDead(s) ? " dead" : ""}" data-id="${esc(s.id)}">
  <button class="go">${logo(s)}<span class="info"><span class="name">${esc(s.name)}</span><span class="sub"><span class="flag ${s.cc}">${COUNTRIES[s.cc].code}</span><span class="txt">${esc(subtitle(s))}</span></span></span></button>
  <button class="icon fav" aria-pressed="${isFav(s)}" aria-label="${esc(favLabel(s))}">${STAR}</button></div>`;

function render() {
  if (!ready) return;
  if (view === "songs") return renderSongs();   // `current` stays a station list: next and previous use it
  $("shareSongs").hidden = $("shelves").hidden = true;
  current = visible(); renderRail(); if (view === "all") buildFilters();
  const empty = { fav: "Henüz favori yok. Bir istasyonun yanındaki yıldıza dokunun.", recent: "Henüz bir şey dinlemediniz.", all: "Bu filtrelere uyan istasyon yok." };
  $("count").textContent = `${current.length.toLocaleString("tr")} istasyon`;
  $("list").innerHTML = current.length ? current.slice(0, shown).map(card).join("")
    : `<div class="empty">${view !== "all" && $("q").value ? "Aramaya uyan istasyon yok." : empty[view]}</div>`;
  $("more").hidden = current.length <= shown;
  $("filters").hidden = $("tags").hidden = view !== "all";
  $("clear").hidden = !($("q").value || (view === "all" && (genre || $("region").value || $("lang").value)));
}
const reset = () => { shown = PAGE; render(); const top = document.querySelector("main").offsetTop - document.querySelector(".finder").offsetHeight; if (scrollY > top) scrollTo(0, top); };
/** Big tiles above the list: what you listened to lately, or the most popular stations for a newcomer. */
function renderRail() {
  const filtering = view !== "all" || $("q").value || genre || $("region").value || $("lang").value;
  $("railBox").hidden = !!filtering || !ready; if (filtering || !ready) return;
  const mine = lookup([...recent, ...favs]).slice(0, 12);
  $("railHead").textContent = mine.length > 2 ? "Dinlemeye devam et" : "Öne çıkanlar";
  $("rail").innerHTML = (mine.length > 2 ? mine : $("sort").value === "pop" ? current.slice(0, 12) : filterStations(all, { country, dead: isDead }).slice(0, 12)).map(s =>
    `<button class="tile${player.station?.id === s.id ? " playing" : ""}" data-id="${esc(s.id)}">${logo(s)}<span class="name">${esc(s.name)}</span><span class="sub">${esc(s.genres[0] || s.region || COUNTRIES[s.cc].name)}</span></button>`).join("");
}
/** Updates cards in place; rebuilding the list would make logos flash and lose keyboard focus. */
function refreshCards() {
  for (const el of $("rail").children) el.classList.toggle("playing", player.station?.id === el.dataset.id);
  for (const el of $("list").children) {
    const s = find(el.dataset.id); if (!s) continue;
    el.classList.toggle("playing", player.station?.id === s.id); el.classList.toggle("dead", isDead(s));
    el.querySelector(".txt").textContent = subtitle(s);
    const f = el.querySelector(".fav"); f.setAttribute("aria-pressed", isFav(s)); f.setAttribute("aria-label", favLabel(s));
  }
}
const find = id => byId.get(id) || saved[id] || (player.station?.id === id ? player.station : undefined);

function toggleFav(s) {
  favs = isFav(s) ? favs.filter(id => !s.ids.includes(id)) : [s.id, ...favs];
  store.set("favs", favs); keepSaved();
  view === "fav" ? render() : refreshCards();
  showNowFav();
}

// Image events do not bubble, so listen in the capture phase. Skip to the next logo when one fails or is a tiny placeholder.
function nextLogo(img) {
  const list = find(img.dataset.id)?.logos || [], i = +img.dataset.i + 1;
  if (i < list.length) { img.dataset.i = i; img.src = list[i]; } else img.remove();
}
document.addEventListener("error", e => { if (e.target.matches?.(".logo img")) nextLogo(e.target); }, true);
document.addEventListener("load", e => { const t = e.target; if (t.matches?.(".logo img")) t.naturalWidth && t.naturalWidth < 24 ? nextLogo(t) : (t.classList.add("ok"), t.closest("#artLogo") && showLockScreen()); }, true);

/* ---------- Saved songs: only names and links, kept on this device ---------- */
let mySongs = store.get("songs", []);
const songKey = t => fold(`${t.artist}|${t.title}`);
const onYoutube = t => "https://www.youtube.com/results?search_query=" + encodeURIComponent(`${t.artist} ${t.title}`);
const savedSong = t => t && mySongs.find(x => x.keys.includes(songKey(t)));
function keepSongs() { store.set("songs", mySongs); showSave(); if (view === "songs") render(); }
function showSave() { const on = !!savedSong(track); $("saveSong").textContent = on ? "✓ Şarkılarımda" : "♥ Şarkılarıma ekle"; $("saveSong").setAttribute("aria-pressed", on); }
/** The station's spelling and Apple's may differ; both are remembered, so the same song is not saved twice. */
function songNow() {
  const t = { artist: art?.artist || track.artist, title: art?.title || track.title };
  return { ...t, keys: [...new Set([songKey(track), songKey(t)])], cover: art?.cover?.replace("600x600bb", "200x200bb") || "", link: art?.link || "", station: onScreen.name, at: Date.now() };
}
const visibleSongs = () => { const tokens = fold($("q").value).split(/\s+/).filter(Boolean); return mySongs.filter(t => tokens.every(w => fold(`${t.artist} ${t.title} ${t.station}`).includes(w))); };
const songCard = t => `<div class="st" data-song="${esc(t.keys[0])}">
  <a class="go" href="${esc(t.link || onYoutube(t))}" target="_blank" rel="noopener noreferrer"><span class="logo" aria-hidden="true"><span></span>${t.cover ? `<img class="cover ok" alt="" loading="lazy" src="${esc(t.cover)}">` : ""}</span><span class="info"><span class="name">${esc(t.title)}</span><span class="sub"><span class="txt">${esc([t.artist, t.station].filter(Boolean).join(" · "))}</span></span></span></a>
  <a class="icon" href="${esc(onYoutube(t))}" target="_blank" rel="noopener noreferrer" aria-label="${esc(t.title)}: YouTube'da izle"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="3.5"/><path d="m10.5 9.5 4 2.5-4 2.5z"/></svg></a>
  <button class="icon drop" aria-label="${esc(t.title)}: listeden çıkar"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button></div>`;
let shelf = store.get("shelf", "tapes");
const openShelf = k => { shelf = k; store.set("shelf", k); };
$("shelves").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { openShelf(b.dataset.k); render(); } });
function renderSongs() {
  const list = visibleSongs(), tokens = fold($("q").value).split(/\s+/).filter(Boolean), tapes = recs.filter(r => tokens.every(w => fold(r.name).includes(w)));
  const showTapes = shelf === "tapes";
  $("shelves").innerHTML = [["tapes", "Yayınlar", tapes.length], ["songs", "Şarkılarım", list.length]].map(([k, name, n]) => `<button class="chip" data-k="${k}" aria-pressed="${k === shelf}">${name}<span class="n">${n}</span></button>`).join("");
  $("count").textContent = showTapes ? `${tapes.length} kayıt` : `${list.length.toLocaleString("tr")} şarkı`;
  const none = $("q").value ? "Aramaya uyan bir şey yok." : showTapes ? "Henüz yayın kaydı yok. Radyo çalarken alttaki çubuğa dokunup “Yayını kaydet”i seçin." : "Henüz şarkı yok. Şarkı çalarken alttaki çubuğa dokunup “Şarkılarıma ekle”yi seçin.";
  $("list").innerHTML = (showTapes ? tapes.map(recCard) : list.map(songCard)).join("") || `<div class="empty">${none}</div>`;
  $("railBox").hidden = $("filters").hidden = $("tags").hidden = $("more").hidden = true;
  $("clear").hidden = !$("q").value; $("shareSongs").hidden = showTapes || !list.length; $("shelves").hidden = false;
}

/* Recorded broadcasts: kept on this phone, play without internet */
let recs = store.get("recs", []), taking = null, playingRec = null, recBlob = null;
const clock = ms => { const n = Math.floor(ms / 1000), h = Math.floor(n / 3600), two = x => String(x).padStart(2, "0"); return (h ? h + ":" + two(Math.floor(n / 60) % 60) : Math.floor(n / 60)) + ":" + two(n % 60); };
const keepRecs = () => { store.set("recs", recs); if (view === "songs") render(); };
const when = t => new Date(t).toLocaleString("tr", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const recCard = r => `<div class="st${playingRec === r ? " playing" : ""}" data-rec="${esc(r.id)}">
  <button class="go" data-play="${esc(r.id)}"><span class="logo" aria-hidden="true"><span></span>${r.logo ? `<img class="ok" alt="" src="${esc(r.logo)}">` : ""}</span><span class="info"><span class="name">${esc(r.name)}</span><span class="sub"><span class="txt">${taking?.rec === r ? "Kaydediliyor" : [when(r.at), clock(r.ms), Math.max(1, Math.round(r.bytes / 1e6)) + " MB"].join(" · ")}</span></span></span></button>
  <button class="icon drop" aria-label="${esc(r.name)}: kaydı sil"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></button></div>`;
function showRec() {
  const b = $("recSong"), other = taking && taking.rec.station !== onScreen?.id;
  b.hidden = !onScreen; b.classList.toggle("busy", !!taking);
  b.textContent = taking ? `■ Kaydı bitir ${taking.job.started ? clock(Date.now() - taking.job.started) : "…"}${other ? ` (${taking.rec.name})` : ""}` : "● Yayını kaydet";
  $("views").querySelector("[data-v=songs]").classList.toggle("rec", !!taking);
}
async function takeRec() {
  if (taking) return taking.job.stop();
  const s = onScreen, now = player.stream, rec = { id: crypto.randomUUID?.() || String(Date.now()), station: s.id, name: s.name, logo: $("artLogo").querySelector("img.ok")?.src || "", at: Date.now(), parts: 0, ms: 0, bytes: 0, type: "" };
  const job = record(rec.id, [now, ...s.streams.filter(x => x !== now)].filter(Boolean), p => { if (!rec.parts) recs = [rec, ...recs]; Object.assign(rec, p); keepRecs(); });
  taking = { rec, job, timer: setInterval(showRec, 1000) }; showRec();
  openShelf("tapes"); let said;
  try { said = (await job.done).complete ? "Kayıtlarım → Yayınlar’a eklendi, internetsiz çalar" : "Telefonda yer kalmadı, kayıt buraya kadar"; }
  catch (e) { said = e.name === "QuotaExceededError" ? "Telefonda yer yok" : "Bu radyo kayda izin vermiyor"; }
  clearInterval(taking.timer); taking = null; showRec(); keepRecs(); toast(said);
}
$("recSong").addEventListener("click", takeRec);
async function playRec(r) {
  if (!r) return;
  const a = $("recAudio");
  if (playingRec === r && a.src) return a.paused ? a.play().catch(() => {}) : a.pause();
  recBlob = await recording(r).catch(() => null);
  if (!recBlob) return toast("Bu kayıt telefonda bulunamadı");
  closeRec(); playingRec = r; a.src = URL.createObjectURL(recBlob);
  $("recName").textContent = `${r.name} · ${when(r.at)}`; $("recBox").hidden = false; if (view === "songs") render();
  scrollTo(0, 0); a.play().catch(() => {});   // if the phone wants another tap, the player's own button is right there
}
function closeRec() { const a = $("recAudio"); a.pause(); if (a.src) URL.revokeObjectURL(a.src); a.removeAttribute("src"); $("recBox").hidden = true; playingRec = null; if (view === "songs") render(); }
$("recAudio").addEventListener("play", () => {
  player.pause();
  if ("mediaSession" in navigator) navigator.mediaSession.metadata = new MediaMetadata({ title: playingRec.name, artist: when(playingRec.at), album: "Freequence · Kayıtlarım", artwork: [{ src: new URL("icon-512.png?v=2", location.href).href, sizes: "512x512", type: "image/png" }] });
});
$("recAudio").volume = 1;
$("recClose").addEventListener("click", () => { closeRec(); if (onScreen) showLockScreen(); });
$("recExport").addEventListener("click", () => {
  const ext = { "audio/aac": "aac", "audio/ogg": "ogg" }[recBlob.type] || "mp3", name = `${playingRec.name} ${when(playingRec.at)}`.replace(/[\\/:*?"<>|]/g, "-") + "." + ext;
  const file = new File([recBlob], name, { type: recBlob.type });
  if (navigator.canShare?.({ files: [file] })) return void navigator.share({ files: [file] }).catch(() => {});
  const a = Object.assign(document.createElement("a"), { href: $("recAudio").src, download: name }); a.click();
});
function dropRec(r) {
  if (!r) return;
  if (taking?.rec === r) return toast("Önce kaydı bitirin");
  if (!confirm(`“${r.name}” kaydı silinsin mi?`)) return;
  if (playingRec === r) closeRec();
  recs = recs.filter(x => x !== r); keepRecs(); removeRecording(r).catch(() => {});
}
$("saveSong").addEventListener("click", () => {
  if (!track) return;
  const old = savedSong(track);
  mySongs = old ? mySongs.filter(t => t !== old) : [songNow(), ...mySongs]; if (!old) openShelf("songs"); keepSongs();
  toast(old ? "Şarkılarım’dan çıkarıldı" : "Kayıtlarım → Şarkılarım’a eklendi");
});
$("shareSongs").addEventListener("click", async () => {
  const text = visibleSongs().map(t => `${[t.artist, t.title].filter(Boolean).join(" – ")}${t.link ? "\n" + t.link : ""}`).join("\n");
  if (navigator.share) return void navigator.share({ title: "Freequence şarkılarım", text }).catch(() => {});
  try { await navigator.clipboard.writeText(text); toast("Liste kopyalandı"); } catch { prompt("Şarkılar:", text); }
});

/* ---------- Player ---------- */
let state = "idle";
const TEXT = { idle: "Dinlemek için ▶", connecting: "Bağlanıyor…", buffering: "Ara belleğe alınıyor…", reconnecting: "Yeniden bağlanıyor…", paused: "Durduruldu", blocked: "Başlatmak için ▶ düğmesine dokunun" };
const player = createPlayer({
  onState(st, info) {
    const s = info.station, changed = s !== onScreen; state = st;
    if (changed) showStation(s);
    if (player.active) $("recAudio").pause();
    let text = TEXT[st];
    if (st === "live") {
      if (info.first) lockScreenButtons();
      text = [info.lowered ? "Canlı, bağlantı zayıf" : "Canlı", streamLabel({ ...info.stream, kbps: info.kbps || info.stream.kbps })].filter(Boolean).join(" · ");
      if (info.first) { listened(s, info.stream); songs.start(s, info.stream); }
    }
    if (st === "reconnecting" && info.offline) text = "İnternet yok, bağlantı bekleniyor…";
    if (st === "error") {
      text = info.offline ? "İnternet bağlantısı yok" : "Bu yayın şu an açılmıyor";
      if (!info.offline) { failed[s.id] = Date.now(); store.set("failed", failed); refreshCards(); }
    }
    // An http-only stream is refused inside an https page but plays fine in a tab of its own.
    const open = st === "error" && !info.offline && s.streams.find(x => x.url.startsWith("http:"));
    $("external").hidden = !open; if (open) $("external").href = open.url;
    // A drop in the middle of a song keeps the song on screen.
    if (!["live", "buffering", "reconnecting"].includes(st)) songs.stop();
    $("nowStatus").textContent = $("stageStatus").textContent = text;
    $("nowStatus").className = $("stageStatus").className = "status" + (st === "live" ? " live" : st === "error" ? " err" : "");
    const on = player.active;
    for (const b of [$("pp"), $("stagePp")]) { b.classList.toggle("on", on); b.setAttribute("aria-label", on ? "Durdur" : "Çal"); }
    $("bars").classList.toggle("on", st === "live");
    showSound(info); showStreams(); if (st === "live") drawBars();
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = on ? "playing" : st === "idle" ? "none" : "paused";
  },
});
/** iPhone decides which buttons to show when the sound starts, so this runs again then. */
function lockScreenButtons() {
  if (!("mediaSession" in navigator)) return;
  const on = (a, fn) => { try { navigator.mediaSession.setActionHandler(a, fn); } catch {} };
  const rec = $("recAudio"), recOn = () => playingRec && !player.active;
  on("play", () => recOn() ? rec.play() : player.resume()); on("pause", () => recOn() ? rec.pause() : player.pause()); on("stop", () => recOn() ? rec.pause() : player.pause());
  on("seekforward", null); on("seekbackward", null);   // live radio cannot skip ten seconds
  on("nexttrack", () => recOn() ? rec.currentTime += 30 : step(1)); on("previoustrack", () => recOn() ? rec.currentTime -= 30 : step(-1));
}
let onScreen = null;
function showStation(s) {
  onScreen = s;
  $("nowName").textContent = $("stageStation").textContent = s.name; $("artLogo").innerHTML = logo(s); showTrack(null);
  $("pp").disabled = $("tune").disabled = $("nowOpen").disabled = false; $("home").hidden = !s.home; if (s.home) $("home").href = s.home;
  document.title = `${s.name} · Freequence FM`;
  showNowFav(); refreshCards();
}

/* Song on air: text first, cover when found, clip only while the big screen is open */
let track = null, art = null;
const songs = createNowPlaying(async t => {
  showTrack(t);
  if (!t) return;
  const found = await findCover(t, onScreen.cc);
  if (found && t === track) showTrack(t, found);
});
function showTrack(t, found = null) {
  const s = onScreen; track = t; art = found;
  const title = found?.title || t?.title || "", artist = found?.artist || t?.artist || "";
  $("nowSong").hidden = !t; $("nowSong").textContent = [artist, title].filter(Boolean).join(" – ");
  $("nowLogo").innerHTML = found?.cover ? `<span class="logo"><img class="cover ok" alt="" src="${esc(found.cover.replace("600x600bb", "200x200bb"))}"></span>` : logo(s);
  $("stageTitle").textContent = title || s.name;
  $("stageArtist").textContent = t ? artist : [s.region, s.genres.slice(0, 2).join(", ")].filter(Boolean).join(" · ");
  $("cover").hidden = !found?.cover; if (found?.cover) $("cover").src = found.cover; else $("cover").removeAttribute("src");
  $("glow").style.backgroundImage = found?.cover || s.logos[0] ? `url("${encodeURI(found?.cover || s.logos[0]).replace(/%25/g, "%")}")` : "";
  // The cover may be found after the song was saved.
  const mine = found && savedSong(t); if (mine && !mine.cover) { Object.assign(mine, songNow(), { at: mine.at }); store.set("songs", mySongs); }
  showSave(); showRec(); $("saveSong").hidden = $("youtube").hidden = !t; $("apple").hidden = !found?.link; if (found?.link) $("apple").href = found.link;
  if (t) $("youtube").href = onYoutube({ artist, title });
  showClip();
  showLockScreen();
}
/**
 * What the phone shows outside the app. Phones take one picture and use it everywhere, so it is chosen here:
 * the cover, else the station's logo when it is large and square enough, else our own.
 */
function showLockScreen() {
  if (!("mediaSession" in navigator)) return;
  const s = onScreen, t = track, img = $("artLogo").querySelector("img.ok");
  const w = img?.naturalWidth, h = img?.naturalHeight;
  const usable = Math.min(w, h) >= 96 && Math.max(w, h) / Math.min(w, h) < 1.3 && !/\.svg(\?|$)/i.test(img.src);
  const picture = art?.cover ? { src: art.cover, sizes: "600x600" } : usable ? { src: img.src, sizes: `${w}x${h}` }
    : { src: new URL("icon-512.png?v=2", location.href).href, sizes: "512x512", type: "image/png" };
  navigator.mediaSession.metadata = new MediaMetadata({ title: art?.title || t?.title || s.name, artist: t ? art?.artist || t.artist || s.name : s.region || COUNTRIES[s.cc].name, album: t ? s.name : "Freequence FM", artwork: [picture] });
}
async function showClip() {
  const v = $("clip"), t = track;
  v.hidden = true; v.removeAttribute("src"); v.load();
  if (!t || !art || !$("stage").open || calm.matches || navigator.connection?.saveData) return;
  const url = await findClip(t, onScreen.cc);
  if (!url || t !== track || !$("stage").open) return;
  v.src = url; v.play().then(() => { v.hidden = false; }, () => {});   // always silent: the sound is the radio's
}
$("nowOpen").addEventListener("click", () => { openPanel(false); $("stage").showModal(); $("stage").focus(); showClip(); });
$("stageClose").addEventListener("click", () => $("stage").close());
$("stage").addEventListener("close", showClip);
$("stagePp").addEventListener("click", () => $("pp").click());
$("stageFav").addEventListener("click", () => toggleFav(onScreen));
$("prev").addEventListener("click", () => step(-1)); $("next").addEventListener("click", () => step(1));
function showNowFav() {
  const s = onScreen; if (!s) return;
  for (const b of [$("nowFav"), $("stageFav")]) { b.hidden = false; b.className = "icon fav"; b.innerHTML = STAR; b.setAttribute("aria-pressed", isFav(s)); b.setAttribute("aria-label", favLabel(s)); }
}
function listened(s, stream) {
  recent = [s.id, ...recent.filter(id => !s.ids.includes(id))].slice(0, 30); store.set("recent", recent); keepSaved();
  if (isDead(s)) { delete failed[s.id]; store.set("failed", failed); refreshCards(); }
  if (!stream.id.startsWith("freequence-")) fetch(`${SERVERS[0]}/json/url/${stream.id}`).catch(() => {});   // counts the listen on Radio Browser, as their API asks
}
function play(s) { endSleepFade(); history.replaceState(null, "", "#i=" + s.id); player.play(s); }
/** Next/previous in the list on screen: lets headset, car and lock screen buttons browse stations. */
function step(d) {
  if (!current.length) return;
  const i = current.findIndex(s => s.id === player.station?.id);
  play(current[i < 0 ? 0 : (i + d + current.length) % current.length]);
}

// The bars show the real spectrum when the sound is processed here; otherwise they only mean "on air".
let drawing = false;
const calm = matchMedia("(prefers-reduced-motion:reduce)");
function drawBars() {
  if (drawing) return;
  drawing = true;
  const bars = [...$("bars").children];
  (function frame() {
    const v = state === "live" && !calm.matches ? player.bands(bars.length) : null;
    $("bars").classList.toggle("real", !!v);
    bars.forEach((b, i) => { b.style.transform = v ? `scaleY(${Math.max(.12, v[i]).toFixed(2)})` : ""; });
    if (v) requestAnimationFrame(frame); else drawing = false;
  })();
}

/* Sound */
let sound = SOUNDS[store.get("sound", "off")] ? store.get("sound", "off") : "off";
$("sounds").innerHTML = Object.entries(SOUNDS).map(([k, v]) => `<button class="chip" data-s="${k}">${v.label}</button>`).join("");
function showSound(info = {}) {
  press($("sounds"), b => b.dataset.s === sound);
  $("tune").classList.toggle("on", sound !== "off" || !!sleepAt);
  $("soundHint").textContent = sound === "off" ? "Açarsanız istasyonlar arasındaki ses farkı eşitlenir." :
    state === "live" && !info.processed ? "Bu yayın ses işlemeye izin vermiyor, olduğu gibi çalınıyor." : "İstasyonlar arası ses eşitleme açık. Ekran kilitliyken ses kesilirse Kapalı'yı seçin.";
}
$("sounds").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; sound = b.dataset.s; store.set("sound", sound); player.setSound(sound); showSound({ processed: true }); });
// Hearing is logarithmic: a squared slider makes the lower half usable. The stored value stays a plain gain.
let vol = Math.min(1, Math.max(0, +store.get("vol", 0.8) || 0));
$("vol").value = Math.sqrt(vol);
$("vol").addEventListener("input", e => { vol = e.target.value ** 2; player.setVolume(vol); store.set("vol", vol); });

/* Quality */
const QUALITY = { auto: ["Otomatik", "En yüksek kaliteyle başlar, bağlantı zayıflarsa düşürür."], max: ["En yüksek", "Hep en yüksek kalite. Zayıf bağlantıda ses kesilebilir."], low: ["Veri tasarrufu", "En az internet harcayan yayını seçer."] };
let qualityMode = QUALITY[store.get("quality", "auto")] ? store.get("quality", "auto") : "auto";
$("quality").innerHTML = Object.entries(QUALITY).map(([k, [label]]) => `<button class="chip" data-q="${k}">${label}</button>`).join("");
function showQuality() { press($("quality"), b => b.dataset.q === qualityMode); $("qualityHint").textContent = QUALITY[qualityMode][1]; }
$("quality").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; qualityMode = b.dataset.q; store.set("quality", qualityMode); showQuality(); player.setQuality(qualityMode); });

/* Stream choice */
function showStreams() {
  const s = player.station; $("streamRow").hidden = !s || s.streams.length < 2; if (!s) return;
  $("stream").innerHTML = s.streams.map((x, i) => `<option value="${i}">${i + 1}. ${esc(streamLabel(x) || "Bilinmeyen kalite")}</option>`).join("");
  $("stream").value = Math.max(0, s.streams.indexOf(player.stream));
}
$("stream").addEventListener("change", e => player.play(player.station, player.station.streams[+e.target.value]));

/* Sleep timer: counts against the clock, because background tabs slow timers down */
const FADE = 20000;
let sleepAt = 0, sleepTimer = 0;
$("sleep").innerHTML = [0, 15, 30, 45, 60, 90].map(m => `<button class="chip" data-m="${m}">${m ? m + " dk" : "Kapalı"}</button>`).join("");
let sleepMin = 0;
function endSleepFade() { if (sleepAt && sleepAt - Date.now() < FADE) setSleep(0); player.setFade(1); }
function setSleep(min) {
  sleepMin = min; sleepAt = min ? Date.now() + min * 6e4 : 0; clearInterval(sleepTimer); player.setFade(1);
  if (min) sleepTimer = setInterval(() => {
    const left = sleepAt - Date.now();
    if (left <= 0) { player.pause(); setSleep(0); } else { if (left < FADE) player.setFade((left / FADE) ** 2); showSleep(); }
  }, 250);
  showSleep();
}
function showSleep() {
  press($("sleep"), b => +b.dataset.m === sleepMin);
  if (sleepMin) { const s = Math.ceil((sleepAt - Date.now()) / 1000); $("l-sleep").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }
  else $("l-sleep").textContent = "Uyku";
  $("tune").classList.toggle("on", sound !== "off" || !!sleepAt);
}
$("sleep").addEventListener("click", e => { const b = e.target.closest("button"); if (b) setSleep(+b.dataset.m); });

/* ---------- Events ---------- */
$("list").addEventListener("click", e => {
  if (e.target.closest(".drop")) { const k = e.target.closest(".st").dataset.song; if (!k) return dropRec(recs.find(x => x.id === e.target.closest(".st").dataset.rec)); mySongs = mySongs.filter(t => t.keys[0] !== k); return keepSongs(); }
  const rec = e.target.closest("[data-play]"); if (rec) return playRec(recs.find(x => x.id === rec.dataset.play));
  const s = find(e.target.closest(".st")?.dataset.id); if (!s) return;
  if (e.target.closest(".fav")) toggleFav(s);
  else if (e.target.closest(".go")) player.station?.id === s.id && player.active ? player.pause() : play(s);
});
$("rail").addEventListener("click", e => { const s = find(e.target.closest(".tile")?.dataset.id); if (s) player.station?.id === s.id && player.active ? player.pause() : play(s); });
$("pp").addEventListener("click", () => { endSleepFade(); player.toggle(); });
$("nowFav").addEventListener("click", () => toggleFav(onScreen));
const openPanel = on => { $("panel").hidden = !on; $("tune").setAttribute("aria-expanded", on); };
$("tune").addEventListener("click", () => openPanel($("panel").hidden));
document.addEventListener("pointerdown", e => { if (!e.target.closest(".player")) openPanel(false); });
$("share").addEventListener("click", async () => {
  const url = `${location.origin}${location.pathname}#i=${onScreen.id}`;
  if (navigator.share) return void navigator.share({ title: onScreen.name, url }).catch(() => {});
  try { await navigator.clipboard.writeText(url); $("share").textContent = "Kopyalandı ✓"; } catch { prompt("Bağlantı:", url); }
  setTimeout(() => { $("share").textContent = "Bağlantıyı paylaş"; }, 2000);
});
const setCountry = c => { country = c; store.set("country", c); press($("countries"), b => b.dataset.c === c); };
const setView = v => { view = v; press($("views"), b => b.dataset.v === v); };
$("countries").addEventListener("click", e => { const b = e.target.closest("button"); if (!b) return; setCountry(b.dataset.c); setView("all"); dropForeignChoices(); reset(); });
$("views").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { setView(b.dataset.v); reset(); } });
$("tags").addEventListener("click", e => { const b = e.target.closest(".chip"); if (!b) return; genre = b.dataset.t; reset(); });
for (const id of ["region", "lang", "sort"]) $(id).addEventListener("change", reset);
let typing = 0;
$("q").addEventListener("input", () => { clearTimeout(typing); typing = setTimeout(reset, 120); });
$("clear").addEventListener("click", () => { $("q").value = $("region").value = $("lang").value = ""; genre = ""; reset(); });
$("more").addEventListener("click", () => { $("list").insertAdjacentHTML("beforeend", current.slice(shown, shown + PAGE).map(card).join("")); shown += PAGE; $("more").hidden = current.length <= shown; });
// The next page is drawn before the listener reaches the end of the list.
if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => { if (e.isIntersecting && !$("more").hidden) $("more").click(); }, { rootMargin: "0px 0px 900px" }).observe($("more"));
$("retry").addEventListener("click", () => load());

/* Refreshing: an installed app has no reload button, and on iPhone no pull-to-refresh either */
let toastTimer = 0;
function toast(text) { ($("stage").open ? $("stage") : document.body).append($("toast"));   // an open dialog covers everything outside it
  $("toast").textContent = text; $("toast").classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => $("toast").classList.remove("on"), 3000); }
let refreshing = false;
async function refresh() {
  if (refreshing) return;
  if (!navigator.onLine) return toast("İnternet bağlantısı yok");
  // Reloading the page would stop the radio, and phones do not let it start again by itself.
  if (!player.active && !taking && !playingRec) return location.reload();
  refreshing = true; $("pull").classList.add("busy"); pullTo(70);
  const ok = await load(true);
  refreshing = false; $("pull").classList.remove("busy"); pullTo(0);
  toast(ok ? "İstasyon listesi yenilendi" : "Liste şu an yenilenemedi");
}
$("refresh").addEventListener("click", () => { scrollTo(0, 0); refresh(); });
const PULL = 80;
function pullTo(d) { const p = $("pull"); p.style.opacity = Math.min(1, d / 50); p.style.transform = `translateY(${Math.min(d, 110) - 50}px) rotate(${refreshing ? 0 : d * 3}deg)`; p.classList.toggle("ready", d >= PULL); }
if (navigator.standalone) {
  let from = null, d = 0;
  addEventListener("touchstart", e => { from = e.touches.length === 1 && scrollY <= 0 && !refreshing && !e.target.closest(".player,dialog,.tags,select,input") ? e.touches[0] : null; d = 0; }, { passive: true });
  addEventListener("touchmove", e => {
    if (!from) return;
    const t = e.touches[0], dy = t.clientY - from.clientY, dx = Math.abs(t.clientX - from.clientX);
    if (dy < 0 || (d === 0 && dx > dy)) { from = null; return pullTo(0); }   // scrolling or swiping sideways
    d = dy / 2; pullTo(d);
  }, { passive: true });
  const end = run => { if (!from) return; from = null; pullTo(0); if (run && d >= PULL) refresh(); };
  addEventListener("touchend", () => end(true)); addEventListener("touchcancel", () => end(false));
}
// An installed app can stay open for days: look for a newer list when it comes back to the front.
document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - checkedAt > DAY / 24) load(); });
addEventListener("online", () => { if (!$("banner").hidden) load(); });
addEventListener("hashchange", () => { const s = lookup([new URLSearchParams(location.hash.slice(1)).get("i")])[0]; if (s && s.id !== player.station?.id) play(s); });
addEventListener("keydown", e => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "Escape" && !$("panel").hidden) { openPanel(false); $("tune").focus(); }
  if (e.target.closest("input,select,button,a")) return;
  if (e.key === "/") { e.preventDefault(); $("q").focus(); }
  if (e.key === " " && player.station) { e.preventDefault(); $("pp").click(); }
});
lockScreenButtons();

const showTheme = () => { const t = applyTheme(); press($("themes"), b => b.dataset.th === t); };
$("themes").addEventListener("click", e => { const b = e.target.closest("button"); if (b) { store.set("theme", b.dataset.th); showTheme(); } });
showTheme();
setCountry(country in COUNTRIES ? country : "ALL"); setView("all");
player.setQuality(qualityMode); showQuality(); player.setVolume(vol); player.setSound(sound); showSound(); showSleep();
load();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
