// Pure data layer: turns raw Radio Browser records into clean, de-duplicated stations.
// No DOM access here, so it can be tested with `node --test`.
import { HTTPS_HOSTS } from "./sources.js";

/** The countries on offer. `code` is what listeners see; the key is what the directory and Apple use. */
export const COUNTRIES = {
  TR: { name: "Türkiye", code: "TR", lang: "Türkçe" },
  DE: { name: "Almanya", code: "DE", lang: "Almanca" },
  GB: { name: "Birleşik Krallık", code: "UK", lang: "İngilizce" },
};

/** Accent- and case-insensitive key that works for Turkish and English alike ("KISS" = "kiss", "Işık" = "isik"). */
export const fold = s => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/ı/g, "i").replace(/ß/g, "ss").trim();
const words = s => fold(s).replace(/['’`]/g, "").split(/[^\p{L}\p{N}&+]+/u).filter(Boolean);
const titleCase = (s, locale) => s.toLocaleLowerCase(locale).replace(/(^|[\s\-/(])(\p{L})/gu, (m, a, b) => a + b.toLocaleUpperCase(locale));

/* ---------- Genres: tags are free text, so fold synonyms into one label ---------- */
const GENRES = {
  "Türk pop": "türkçe pop,turkish pop,turk pop,turkpop,pop turkish",
  "Türk halk müziği": "türk halk müziği,halk müziği,halk,türkü,türküler,türkülerle,thm,folk turkish,turkish folk,turkish folk music",
  "Türk sanat müziği": "türk sanat müziği,sanat müziği,sanat,tsm,fasıl",
  "Arabesk": "arabesk,arabesque,damar",
  "Pop": "pop,pop music,pop rock,adult contemporary,hot adult contemporary,commercial,deutschpop,deutsch pop",
  "Rock": "rock,classic rock,indie rock,alternative rock,punk,hard rock,soft rock,deutschrock,punk rock,progressive rock,grunge",
  "Metal": "metal,heavy metal",
  "Gothic & industrial": "gothic,industrial,ebm,dark wave,darkwave",
  "Schlager": "schlager,schlagermusik,discofox,volksmusik,volkstümliche musik,blasmusik",
  "Hits": "hits,top 40,top40,chart,charts,hit,hit music",
  "Nostalji": "nostalji,oldies,retro,classic hits,60s,1960s,60er,golden oldies,goldies",
  "70'ler": "70s,1970s,70er,70ler,70lar",
  "80'ler": "80s,1980s,80er,80ler,80lar",
  "90'lar": "90s,1990s,90er,90lar,90ler",
  "2000'ler": "00s,2000s,2000er,2000ler",
  "Haber": "haber,haberler,news,news talk,local news,current affairs,nachrichten,information",
  "Kültür": "culture,kultur,kültür,cultural news",
  "Sohbet": "talk,talk radio,sohbet,speech,political talk",
  "Spor": "spor,sports,sport,football,futbol,fussball,bundesliga",
  "Jazz": "jazz,caz,smooth jazz",
  "Blues": "blues",
  "Klasik": "klasik,klasik müzik,classical,classical music,opera,klassik,klassische musik",
  "Dance": "dance,edm,eurodance,dans",
  "House": "house,deep house,tech house,progressive house",
  "Techno & trance": "techno,trance,minimal techno,hardstyle",
  "Elektronik": "electronic,electronica,elektronik,electro",
  "Drum & bass": "drum and bass,drum & bass,dnb,d&b,jungle,hardcore,garage,uk garage,dubstep",
  "Hip-hop & R&B": "hip hop,hiphop,hip-hop,rap,r&b,rnb,urban,türkçe rap,deutschrap,deutsch rap",
  "Soul & funk": "soul,funk,disco,motown,northern soul",
  "Reggae": "reggae,dub,dancehall,ska",
  "Chill": "chill,chillout,chill out,lounge,ambient,downtempo,easy listening,smooth,relax",
  "Slow": "slow,love songs,romantic,romantik",
  "Alternatif": "alternative,alternatif,indie,eclectic",
  "Country": "country,americana",
  "Folk": "folk,celtic",
  "Dini": "dini,religious,religion,islamic,islam,christian,gospel,christlich,kirche,kuran,quran,ilahi,tasavvuf",
  "Dünya müziği": "world music,bollywood,asian,latin,african,afrobeats",
  "Drama & komedi": "drama,comedy,british comedy,old time radio,otr,radio drama",
  "Yerel": "yerel,local,local radio,community,community radio,hospital radio,student radio,regional,regional radio,lokalradio,bürgerfunk",
  "Çocuk": "çocuk,children,kids,kinder,kinderlieder,kinderradio",
  "Yılbaşı": "christmas,christmas music,christmas hits,xmas,weihnachten,weihnachtsmusik,weihnachtslieder",
};
const GENRE_OF = new Map(Object.entries(GENRES).flatMap(([label, list]) => list.split(",").map(t => [words(t).join(" "), label])));
export const genreOf = tag => GENRE_OF.get(words(tag).join(" ")) || "";

/** Nearly half of the stations have no tags; read obvious genre words from the name instead. */
function genresInName(name) {
  const w = words(name), out = new Set();
  for (let i = 0; i < w.length; i++)
    for (let n = Math.min(3, w.length - i); n > 0; n--) {
      const g = GENRE_OF.get(w.slice(i, i + n).join(" "));
      if (g) { out.add(g); i += n - 1; break; }
    }
  return [...out];
}

/* ---------- Languages ---------- */
const LANGS = {
  "Türkçe": "tr,turkish,turkce,turkisch,turk", "İngilizce": "en,english,british english,american english,ingilizce,englisch",
  "Kürtçe": "kurdish,kurdi,kurmanji,kurtce,sorani", "Arapça": "arabic,arapca", "Farsça": "persian,farsi", "Azerice": "azerbaijani,azeri",
  "Zazaca": "zaza,zazaki", "Galce": "welsh,cymraeg", "İskoç Galcesi": "gaelic,scottish gaelic", "Lehçe": "polish,polski", "Yunanca": "greek",
  "Hintçe": "hindi", "Pencapça": "punjabi,panjabi", "Urduca": "urdu", "Bengalce": "bengali,bangla", "Fransızca": "french", "Almanca": "german,deutsch,deutch,gernan,ger,swiss german,low german,norddeutsch,deutsch frankisch,bavarian,bayrisch", "Sorbca": "sorbian",
  "İspanyolca": "spanish", "İtalyanca": "italian", "Portekizce": "portuguese", "Rusça": "russian", "Romence": "romanian", "Tamilce": "tamil",
  "Gucaratça": "gujarati", "Felemenkçe": "dutch", "Ermenice": "armenian", "Türkmence": "turkmen", "Bulgarca": "bulgarian",
};
const LANG_OF = new Map(Object.entries(LANGS).flatMap(([label, list]) => list.split(",").map(t => [t, label])));
// Words that give away a Turkish station abroad; its record often says nothing, or just the country's language.
const TURKISH = /^(radyo\p{L}*|turk|turku\p{L}*|turkiye\p{L}*|turkce|turkish|turkey|turkisch\p{L}*|arabesk|ilahi|anadolu|gurbet\p{L}*)$/u;
function languages(raw, cc, own) {
  const out = [...new Set(String(raw || "").split(/[,;/،]/).map(l => LANG_OF.get(words(l).join(" "))).filter(Boolean))];
  if (cc !== "TR" && own.some(w => TURKISH.test(w)) && !out.includes("Türkçe")) return ["Türkçe", ...out];
  // Half of the records leave this blank; the country's own language is the right guess for almost all of them.
  return out.length ? out : [COUNTRIES[cc].lang];
}

/* ---------- Regions ---------- */
const PROVINCES = ("Adana,Adıyaman,Afyonkarahisar,Ağrı,Aksaray,Amasya,Ankara,Antalya,Ardahan,Artvin,Aydın,Balıkesir,Bartın,Batman,Bayburt,Bilecik,Bingöl,Bitlis,Bolu,Burdur,Bursa," +
  "Çanakkale,Çankırı,Çorum,Denizli,Diyarbakır,Düzce,Edirne,Elazığ,Erzincan,Erzurum,Eskişehir,Gaziantep,Giresun,Gümüşhane,Hakkari,Hatay,Iğdır,Isparta,İstanbul,İzmir,Kahramanmaraş," +
  "Karabük,Karaman,Kars,Kastamonu,Kayseri,Kilis,Kırıkkale,Kırklareli,Kırşehir,Kocaeli,Konya,Kütahya,Malatya,Manisa,Mardin,Mersin,Muğla,Muş,Nevşehir,Niğde,Ordu,Osmaniye,Rize," +
  "Sakarya,Samsun,Şanlıurfa,Siirt,Sinop,Şırnak,Sivas,Tekirdağ,Tokat,Trabzon,Tunceli,Uşak,Van,Yalova,Yozgat,Zonguldak").split(",");
const PROVINCE_OF = new Map(PROVINCES.map(p => [fold(p), p]));
for (const [k, v] of Object.entries({ izmit: "Kocaeli", urfa: "Şanlıurfa", maras: "Kahramanmaraş", antep: "Gaziantep", afyon: "Afyonkarahisar", antakya: "Hatay", adapazari: "Sakarya", bodrum: "Muğla", alanya: "Antalya" })) PROVINCE_OF.set(k, v);
// Province names that are also everyday words, so a station name alone proves nothing.
const AMBIGUOUS = new Set(["ordu", "van", "batman", "mus", "agri", "aydin", "usak", "karaman", "bartin"]);
const WHOLE_COUNTRY = /^(turkey|turkiye|tr|england|united kingdom|uk|gb|great britain|national|germany|deutschland)$/;

const STATES = { "Baden-Württemberg": "stuttgart,karlsruhe,mannheim,freiburg,heidelberg,ulm", "Bayern": "bavaria,münchen,munich,nürnberg,augsburg,regensburg,würzburg,oberbayern,allgäu",
  "Berlin": "", "Brandenburg": "potsdam,cottbus", "Bremen": "bremerhaven", "Hamburg": "", "Hessen": "hesse,frankfurt,kassel,wiesbaden,darmstadt", "Mecklenburg-Vorpommern": "rostock,schwerin",
  "Niedersachsen": "lower saxony,hannover,braunschweig,oldenburg,osnabrück,göttingen", "Nordrhein-Westfalen": "nrw,north rhine westphalia,köln,cologne,düsseldorf,dortmund,bochum,duisburg,wuppertal,bielefeld,bonn,münster,aachen",
  "Rheinland-Pfalz": "rhineland palatinate,mainz,koblenz,trier", "Saarland": "saarbrücken", "Sachsen": "saxony,leipzig,dresden,chemnitz", "Sachsen-Anhalt": "saxony anhalt,magdeburg",
  "Schleswig-Holstein": "kiel,lübeck,flensburg", "Thüringen": "thuringia,erfurt,jena,weimar" };
const STATE_OF = new Map(Object.entries(STATES).flatMap(([label, list]) => [label, ...list.split(",")].filter(Boolean).map(t => [words(t).join(" "), label])));

/** Reads the province or state from the station's own words when the record leaves the field empty. */
function regionInWords(list, cc) {
  if (cc === "TR") return list.filter(w => !AMBIGUOUS.has(w)).map(w => PROVINCE_OF.get(w)).find(Boolean) || "";
  if (cc === "DE") return list.map((w, i) => STATE_OF.get(`${w} ${list[i + 1]}`) || STATE_OF.get(w)).find(Boolean) || "";
  return "";
}
export function regionOf(state, cc) {
  const raw = String(state || "").replace(/\s*\[.*?\]/g, "").trim(), key = fold(raw);
  if (!key || WHOLE_COUNTRY.test(key)) return "";
  if (cc === "TR") return PROVINCE_OF.get(key) || words(raw).map(w => PROVINCE_OF.get(w)).find(Boolean) || titleCase(raw, "tr");
  if (cc === "DE") return STATE_OF.get(words(raw).join(" ")) || regionInWords(words(raw), cc) || titleCase(raw, "de");
  const gb = raw.replace(/,?\s*city of$/i, "").replace(/^(city of|greater)\s+/i, "").replace(/\s+city$/i, "").trim();
  return titleCase(gb, "en").replace(/\b(And|Of|Upon|On)\b/g, w => w.toLowerCase());
}

/* ---------- Names, streams, quality ---------- */
const TECH = String.raw`(?:\d{2,3}\s*(?:k|kb|kbps|kbit\/s)|hd|hq|aac\+?|he-?aac|mp3|ogg|opus|hls|m3u8|flac|stereo)`;
/** Drops decoration and stream details that people type into the name field: " Heart [AAC]" → "Heart". */
export function cleanName(name) {
  const base = String(name || "").replace(/[\u0000-\u001f​-‏﻿]/g, "").replace(/\s+/g, " ").replace(/^(?:[^\p{L}\p{N}(#]|#(?![\p{L}\p{N}]))+/u, "").trim();
  const out = base.replace(new RegExp(String.raw`\s*[\[(]\s*${TECH}(?:[\s,/|-]+${TECH})*\s*[\])]`, "giu"), "")
    .replace(new RegExp(String.raw`(?:[\s,|-]+${TECH})+$`, "iu"), "").replace(/[\s|\-–,.]+$/, "").trim();
  return out || base;
}

/** MP3-equivalent kbps. Newer codecs sound better at the same bitrate, so raw kbps is a poor quality ranking. */
export function quality(codec, kbps) {
  const c = String(codec || "").toUpperCase();
  if (c.includes("FLAC")) return 400;
  if (!kbps) return 0;
  const factor = c.includes("AAC+") ? (kbps <= 64 ? 1.8 : 1.3) : c.includes("AAC") ? 1.3 : /OPUS|OGG/.test(c) ? 1.35 : 1;
  return Math.min(320, Math.round(kbps * factor));
}
export const streamLabel = s => [s.codec, s.kbps ? `${s.kbps} kbps` : ""].filter(Boolean).join(" ");

const hostOf = u => { try { return new URL(u).hostname; } catch { return ""; } };
const webUrl = u => /^https?:\/\//i.test(String(u || "").trim()) ? u.trim() : "";
const secure = u => /^https:/i.test(u);
// Referral codes in an address do not make it another stream.
const urlKey = u => u.replace(/^https?:\/\//i, "").replace(/([?&])(?:(?:ref|aggregator|source|utm_\w+|aw_\w+[\w.]*)=[^&]*&?)+/gi, "$1").replace(/[/;?&]+$/, "").toLowerCase();

/* Addresses in the directory are often stale in the same few ways. These rules were checked against the live servers. */
const HTTPS_READY = /(^|\.)(musicradio\.com|akamaized\.net|dinamo\.fm|streamtheworld\.com|ntslive\.co\.uk|bbci\.co\.uk)$/;
// Hosting companies whose certificate is only valid for another name of the same server.
const CERT_NAME = [[/^yayin\d*\.yayindakiler\.com$/, "radyo.yayindakiler.com"], [/^yayin1?\.canliyayin\.org$/, "yayin2.canliyayin.org"],
  [/^((yayin|mega)\.netradyom|yayin\.asymedya)\.com$/, "stream.netradyom.com"]];
const UNRELIABLE = /^https?:\/\/([\w-]+\.)*radyotvonline\.com[:/]|\/media\/live\/manifesto\//;   // expired certificate; retired BBC addresses
export function repairUrl(url) {
  let u; try { u = new URL(url); } catch { return ""; }
  // Numbered StreamTheWorld servers come and go; the redirector always knows a live one.
  const mount = /^\d+\.live\.streamtheworld\.com$/.test(u.hostname) && u.pathname.match(/^\/([\w-]+)/);
  if (mount) return `https://playerservices.streamtheworld.com/api/livestream-redirect/${mount[1]}`;
  const cert = CERT_NAME.find(([re]) => re.test(u.hostname)); if (cert) { u.hostname = cert[1]; u.protocol = "https:"; }
  if ((HTTPS_READY.test(u.hostname) && !u.port) || HTTPS_HOSTS.has(u.hostname.split(".").slice(-2).join(".") + (u.port && ":" + u.port))) u.protocol = "https:";
  // These BBC playlists point to http segments, their "s" twins to https ones.
  if (u.hostname === "a.files.bbci.co.uk") u.pathname = u.pathname.replace(/\/(ak|cf)\//, "/$1s/");
  // The root of a SHOUTcast server shows browsers a status page; "/;" asks for the sound.
  if (u.port && u.pathname === "/" && !u.search) u.pathname = "/;";
  return u.href;
}

// Station websites whose address was taken over by gambling or domain sellers (checked December 2026): no link, no logo.
const HIJACKED = /(^|\.)(damarturkfm\.com|heckingtonliving\.co\.uk|kfm-radio\.co\.uk|eastdevon\.radio|funkysx\.com|glossfm\.co\.uk)$/;
const hijacked = u => HIJACKED.test(hostOf(u));

function parse(s, cc) {
  const url = repairUrl(webUrl(s.url_resolved) || webUrl(s.url)), name = cleanName(s.name), codec = String(s.codec || "").toUpperCase();
  // TV channels are listed too, and playlist files cannot be played by an <audio> element.
  if (!url || !name || codec.includes("H.264") || /\b(720|1080)p\b/i.test(s.name) || /\.(pls|asx|xspf|m3u)(\?|$)/i.test(url)) return null;
  const rawTags = String(s.tags || "").split(/[,;،]/).map(t => t.trim()).filter(t => t && t.length < 28);
  const genres = [...new Set(rawTags.map(genreOf).filter(Boolean))];
  let kbps = +s.bitrate || 0; if (kbps > 2000) kbps = Math.round(kbps / 1000);
  // Some records give the stream itself as the "website"; that has no logo and nothing to visit.
  const site = /\.(m3u8|mp3|aac|pls)(\?|$)/i.test(s.homepage || "") || hostOf(s.homepage) === hostOf(url) || hijacked(s.homepage) ? "" : webUrl(s.homepage);
  const icon = hijacked(s.favicon) || hijacked(s.homepage) ? "" : webUrl(s.favicon).replace(/^http:/i, "https:"), host = hostOf(site);
  const region = regionOf(s.state, cc) || regionInWords(words(name).concat(rawTags.map(fold)), cc);
  return {
    id: s.stationuuid, name, cc, region, langs: languages(s.language, cc, words(name).concat(rawTags.flatMap(words))), silent: !s.language, genres: genres.length ? genres : genresInName(name), rawTags,
    // Names padded with signs or keywords to climb the directory's lists do not deserve the place they get there.
    pop: ((+s.clickcount || 0) + (+s.votes || 0) / 20) / (/^\s*[#*_~=>|-]/.test(s.name) || name.length > 60 ? 4 : 1), home: site,
    logos: [icon, host && `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=128`].filter(Boolean),
    stream: { id: s.stationuuid, url, codec: codec === "UNKNOWN" ? "" : codec.split(",")[0], kbps, hls: !!+s.hls || /\.m3u8(\?|$)/i.test(url), clicks: +s.clickcount || 0 },
  };
}

/** Estimated quality for ranking; streams that do not tell their bitrate are assumed to be ordinary. */
const guess = s => quality(s.codec, s.kbps) || (s.hls ? 128 : 96);
const trust = s => s.checked ? 2 : secure(s.url) && !UNRELIABLE.test(s.url) ? 1 : 0;
/**
 * Best quality first. With a `limit` (MP3-equivalent kbps, for a weak connection) the best stream below it leads,
 * and if none is that small, the smallest one does. Streams that probably will not open always come last.
 */
export function orderStreams(streams, limit = Infinity) {
  const fits = s => guess(s) <= limit;
  return [...streams].sort((a, b) => trust(b) - trust(a) || fits(b) - fits(a) || (fits(a) ? guess(b) - guess(a) : guess(a) - guess(b)) || b.clicks - a.clicks);
}
/** The next smaller stream to move to when `stream` keeps stuttering, if the station has one. */
export const lighterStream = (streams, stream) => orderStreams(streams.filter(s => trust(s) && guess(s) < guess(stream) * 0.8))[0];
export const streamQuality = guess;
const uniq = a => [...new Set(a)];

const squash = s => words(s).join("").replace(/[^\p{L}\p{N}]/gu, "");
/**
 * Some records carry another station's address (a "Kafa Radyo" that plays Radyo Fıtrat). When the same address is also
 * listed under a name that occurs in the address itself, that name is the owner. The others lose the stream but keep
 * their website and logo, which do belong to the station they name.
 */
export function dropWrongStreams(list) {
  const named = p => { const n = squash(p.name); return n.length >= 6 && squash(p.stream.url).includes(n); };
  const sharesWord = (a, b) => { const w = new Set(words(b.name).filter(x => x.length > 2 && !/^(radyo|radio|the|live|canli)$/.test(x))); return words(a.name).some(x => w.has(x)); };
  const owners = new Map(list.filter(named).map(p => [urlKey(p.stream.url), p]));
  return list.map(p => { const o = owners.get(urlKey(p.stream.url)); return !o || o === p || named(p) || sharesWord(p, o) ? p : { ...p, stream: null }; });
}

/** Merges records of one station into a single card whose `streams` are tried in order. */
export function buildStations(rawByCountry, replacements = [], qualities = [], corrections = []) {
  const groups = new Map(), byUrl = new Map();
  const parsed = dropWrongStreams(Object.entries(rawByCountry).flatMap(([cc, list]) => list.map(s => parse(s, cc))).filter(Boolean)).sort((a, b) => !a.stream - !b.stream || b.pop - a.pop);
  for (const p of parsed) {
    const key = p.cc + words(p.name).join("");
    const same = groups.get(key) || [];
    if (!p.stream) {
      const g = same[0]; if (!g) continue;
      g.ids.push(p.id); g.home = g.home || p.home; g.logos = uniq(g.logos.concat(p.logos)); continue;
    }
    // Same name in two different cities means two different stations.
    const g = byUrl.get(urlKey(p.stream.url)) || same.find(x => !x.region || !p.region || x.region === p.region);
    if (g) {
      if (!g.streams.some(s => urlKey(s.url) === urlKey(p.stream.url) && secure(s.url) >= secure(p.stream.url))) g.streams.push(p.stream);
      g.ids.push(p.id); if (same.includes(g)) g.pop += p.pop;   // one stream under many names must not add up to a hit
      g.region ||= p.region; g.home ||= p.home;
      for (const k of ["langs", "genres", "rawTags", "logos"]) g[k] = uniq(g[k].concat(p[k]));
      byUrl.set(urlKey(p.stream.url), g);
    } else {
      const { stream, ...rest } = p, st = { ...rest, ids: [p.id], streams: [stream] };
      groups.set(key, same.concat(st)); byUrl.set(urlKey(stream.url), st);
    }
  }
  // Checked replacements for stations whose own records are all broken; they go first.
  const add = checked => ({ cc, name, ...stream }) => {
    const st = (groups.get(cc + words(name).join("")) || [])[0];
    if (st) st.streams.push({ clicks: 0, hls: false, ...stream, id: st.id, ...(checked && { checked }) });
  };
  replacements.forEach(add(true)); qualities.forEach(add(false));
  for (const { cc, name, genres, logo } of corrections) for (const st of groups.get(cc + words(name).join("")) || []) {
    if (genres) st.genres = genres;
    if (logo) st.logos = uniq([logo, ...st.logos]);
  }
  const out = [...groups.values()].flat(), total = {};
  shareLanguages(out); out.forEach(finish);
  // The directory counts clicks worldwide. Measure each station against its own country, or the largest country fills the list.
  for (const s of out) total[s.cc] = (total[s.cc] || 0) + s.pop;
  for (const s of out) s.pop = Math.round(s.pop / (total[s.cc] || 1) * 1e6);
  return out;
}
/** A station that does not tell its language speaks what the others on the same website speak, if those agree. */
function shareLanguages(list) {
  const sites = new Map();
  for (const s of list) if (!s.silent && s.home) sites.set(hostOf(s.home), [...(sites.get(hostOf(s.home)) || []), s]);
  for (const s of list) {
    const others = s.silent && s.home && sites.get(hostOf(s.home)) || [];
    const common = others.length > 1 ? others[0].langs.filter(l => others.every(o => o.langs.includes(l))) : [];
    if (common.length) s.langs = common;
    delete s.silent;
  }
}
function finish(s) {
  s.streams = orderStreams(s.streams);
  s.q = Math.max(...s.streams.map(x => quality(x.codec, x.kbps)));
  // An http-only stream has roughly a one in two chance on an https page, so do not let it lead the list.
  if (!s.streams.some(x => secure(x.url))) s.pop /= 2;
  s.logos = s.logos.slice(0, 4);
  s.hay = fold([s.name, s.region, ...s.genres, ...s.rawTags].join(" ")); delete s.rawTags;
  return s;
}

/* ---------- Filtering ---------- */
const collator = new Intl.Collator("tr");   // many times faster than localeCompare
export const byName = (a, b) => collator.compare(a.name, b.name);
const tokensOf = q => fold(q).split(/\s+/).filter(Boolean);

const ORDER = { pop: (a, b) => b.pop - a.pop || byName(a, b), name: byName, quality: (a, b) => b.q - a.q || b.pop - a.pop || byName(a, b) };
const sorted = new WeakMap();
/** Sorting thousands of stations is the slow part, so each order is made once per list and then only filtered. */
function inOrder(list, sort) {
  const made = sorted.get(list) || {}; sorted.set(list, made);
  return made[sort] ||= [...list].sort(ORDER[sort]);
}
export function filterStations(list, { country = "ALL", q = "", region = "", lang = "", genre = "", sort = "pop", dead = () => false } = {}) {
  const tokens = tokensOf(q), phrase = tokens.join(" ");
  const out = inOrder(list, sort).filter(s => (country === "ALL" || s.cc === country) && (!region || s.region === region) && (!lang || s.langs.includes(lang)) &&
    (!genre || s.genres.includes(genre)) && tokens.every(t => s.hay.includes(t)));
  if (sort === "name") return out;
  // When searching, a match in the name beats a match in a tag. Stations that just failed go last.
  const groups = [[], [], [], []];
  for (const s of out) {
    const n = phrase && fold(s.name);
    groups[dead(s) ? 3 : !phrase || n.startsWith(phrase) ? 0 : tokens.every(t => n.includes(t)) ? 1 : 2].push(s);
  }
  return groups.flat();
}
/**
 * How many stations each choice would leave, given everything else that is chosen. A station counts for a menu
 * when nothing but that menu's own choice rules it out, so the number shown is the number you get.
 */
export function countChoices(list, { country = "ALL", q = "", region = "", lang = "", genre = "" } = {}) {
  const tokens = tokensOf(q), out = { region: new Map(), lang: new Map(), genre: new Map() };
  const add = (m, v) => v && m.set(v, (m.get(v) || 0) + 1);
  for (const s of list) {
    if ((country !== "ALL" && s.cc !== country) || !tokens.every(t => s.hay.includes(t))) continue;
    const r = !region || s.region === region, l = !lang || s.langs.includes(lang), g = !genre || s.genres.includes(genre);
    if (l && g) add(out.region, s.region);
    if (r && g) for (const v of s.langs) add(out.lang, v);
    if (r && l) for (const v of s.genres) add(out.genre, v);
  }
  return out;
}
