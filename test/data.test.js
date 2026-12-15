import test from "node:test";
import assert from "node:assert/strict";
import { fold, cleanName, quality, regionOf, genreOf, repairUrl, orderStreams, lighterStream, buildStations, filterStations, countChoices } from "../js/data.js";
import { soundOfTs, withoutTag, soundType } from "../js/recorder.js";

let n = 0;
const raw = o => ({ stationuuid: "id" + ++n, name: "X", url: "https://a.example/" + n, codec: "MP3", bitrate: 128, tags: "", state: "", language: "", votes: 0, clickcount: 1, ...o });

test("arama Türkçe ve İngilizce büyük/küçük harfte çalışır", () => {
  const l = buildStations({ TR: [raw({ name: "Radyo IŞIK" }), raw({ name: "İstanbul FM" })], GB: [raw({ name: "KISS UK" })] });
  for (const [q, name] of [["kiss", "KISS UK"], ["ışık", "Radyo IŞIK"], ["isik", "Radyo IŞIK"], ["ISTANBUL", "İstanbul FM"], ["uk kiss", "KISS UK"]])
    assert.deepEqual(filterStations(l, { q }).map(s => s.name), [name], q);
});
test("isimdeki teknik ekler ve süsler temizlenir", () => {
  assert.equal(cleanName(" BBC Radio 2 (128k)"), "BBC Radio 2");
  assert.equal(cleanName("Heart London 106.2 [AAC]"), "Heart London 106.2");
  assert.equal(cleanName("Classic FM HD"), "Classic FM");
  assert.equal(cleanName("|■ Radyo 7"), "Radyo 7");
  assert.equal(cleanName("HD"), "HD");
});
test("aynı istasyonun kayıtları tek kartta birleşir, güvenli yayın öne geçer", () => {
  const l = buildStations({ GB: [], TR: [raw({ name: "Süper FM", url: "http://x/1", clickcount: 90 }), raw({ name: "SUPER FM", url: "https://x/2", clickcount: 5 })] });
  assert.equal(l.length, 1); assert.equal(l[0].ids.length, 2); assert.equal(l[0].streams[0].url, "https://x/2");
});
test("farklı şehirlerdeki aynı isimler birleşmez", () => {
  assert.equal(buildStations({ GB: [], TR: [raw({ name: "Can Radyo", state: "Adana" }), raw({ name: "Can Radyo", state: "Van" })] }).length, 2);
});
test("bölge, tür ve dil eşlemesi", () => {
  assert.equal(regionOf("istanbul", "TR"), "İstanbul"); assert.equal(regionOf("Wales [Cymru GB-CYM]", "GB"), "Wales");
  assert.equal(regionOf("London, City of", "GB"), "London"); assert.equal(regionOf("Newcastle upon Tyne", "GB"), "Newcastle upon Tyne"); assert.equal(regionOf("Turkey", "TR"), "");
  assert.equal(genreOf("80's"), "80'ler"); assert.equal(genreOf("Hip-Hop"), "Hip-hop & R&B"); assert.equal(genreOf("rest-europe"), "");
  const [s] = buildStations({ GB: [], TR: [raw({ name: "Ankara Caz", language: "türkisch,english" })] });
  assert.deepEqual([s.region, s.genres, s.langs], ["Ankara", ["Jazz"], ["Türkçe", "İngilizce"]]);
});
test("kalite codec'e göre hesaplanır", () => {
  assert.ok(quality("AAC+", 64) > quality("MP3", 96)); assert.ok(quality("MP3", 320) > quality("AAC", 128)); assert.equal(quality("MP3", 0), 0);
});
test("TV kanalları, oynatma listeleri ve http(s) olmayan adresler elenir", () => {
  assert.equal(buildStations({ TR: [], GB: [raw({ codec: "AAC,H.264" }), raw({ url: "https://x/listen.pls" }), raw({ url: "javascript:alert(1)" })] }).length, 0);
});
test("son denemede açılmayanlar sona iner", () => {
  const l = buildStations({ TR: [], GB: [raw({ name: "A", clickcount: 99 }), raw({ name: "B" })] });
  assert.deepEqual(filterStations(l, { dead: s => s.name === "A" }).map(s => s.name), ["B", "A"]);
});
test("bilinen bozuk adresler onarılır", () => {
  for (const [a, b] of [
    ["http://29103.live.streamtheworld.com:3690/VIRGIN_RADIO_SC", "https://playerservices.streamtheworld.com/api/livestream-redirect/VIRGIN_RADIO_SC"],
    ["https://x.example:8000/", "https://x.example:8000/;"], ["https://radio.truckers.fm/", "https://radio.truckers.fm/"],
    ["http://yayin1.yayindakiler.com:3124/", "https://radyo.yayindakiler.com:3124/;"],
    ["http://a.files.bbci.co.uk/ms6/live/3441A116/ak/x.m3u8", "https://a.files.bbci.co.uk/ms6/live/3441A116/aks/x.m3u8"],
    ["http://media-ice.musicradio.com/Gold", "https://media-ice.musicradio.com/Gold"]]) assert.equal(repairUrl(a), b);
});
test("doğrulanmış yedek kaynak öne geçer", () => {
  const [s] = buildStations({ GB: [], TR: [raw({ name: "Örnek FM" })] }, [{ cc: "TR", name: "Örnek FM", url: "https://yeni/x", codec: "AAC", kbps: 64 }]);
  assert.equal(s.streams[0].url, "https://yeni/x"); assert.equal(s.streams[0].id, s.id); assert.equal(s.streams.length, 2);
});
test("en yüksek kalite öne geçer, sınır varsa altına iner", () => {
  const st = (url, codec, kbps) => ({ url, codec, kbps, clicks: 0 });
  const l = [st("https://a", "MP3", 64), st("https://b", "AAC", 128), st("https://c", "AAC", 48), st("http://d", "MP3", 320)];
  const order = x => orderStreams(l, x).map(s => s.url.slice(-1)).join("");
  assert.equal(order(), "bacd"); assert.equal(order(70), "acbd"); assert.equal(order(10), "cabd");
  assert.equal(lighterStream(l, l[1]).url, "https://a"); assert.equal(lighterStream(l, l[2]), undefined);
});
test("başka istasyonun yayınını taşıyan kayıt birleşmez", () => {
  const l = buildStations({ GB: [], TR: [raw({ name: "Kafa Radyo", url: "https://x/kafaradyo/a.m3u8" }), raw({ name: "Kafa Radyo", url: "https://radyofitrat.x.net/", homepage: "https://kafaradyo.com/" }),
    raw({ name: "Radyo Fıtrat", url: "https://radyofitrat.x.net/", tags: "islamic" })] }, [], [], [{ cc: "TR", name: "Kafa Radyo", genres: ["Pop"] }]);
  const kafa = l.find(s => s.name === "Kafa Radyo");
  assert.deepEqual([l.length, kafa.streams.length, kafa.genres, kafa.home], [2, 1, ["Pop"], "https://kafaradyo.com/"]);
  assert.match(kafa.logos[0], /kafaradyo\.com/);
});
test("ele geçirilmiş sitelere bağlantı ve logo verilmez", () => {
  const [s] = buildStations({ GB: [], TR: [raw({ name: "DamarTurk FM", homepage: "https://www.damarturkfm.com/", favicon: "https://www.damarturkfm.com/logo.png" })] });
  assert.deepEqual([s.home, s.logos], ["", []]);
});

test("German stations: language, state, genre and https address are understood", () => {
  const [s] = buildStations({ DE: [raw({ name: "Radio Köln", tags: "nachrichten,schlager", url: "http://wdr-x.icecast.wdr.de/live.mp3" })] });
  assert.deepEqual([s.langs, s.region, s.genres, s.streams[0].url], [["Almanca"], "Nordrhein-Westfalen", ["Haber", "Schlager"], "https://wdr-x.icecast.wdr.de/live.mp3"]);
  assert.equal(regionOf("Bavaria", "DE"), "Bayern"); assert.equal(regionOf("Germany", "DE"), "");
});
test("one stream listed under many advertising names is one station and does not climb", () => {
  const l = buildStations({ DE: [raw({ name: "# TOP 100 CHARTS", url: "https://x/a?ref=1", clickcount: 90 }), raw({ name: "-- # CLUB HITS", url: "https://x/a?ref=2", clickcount: 80 }), raw({ name: "SWR3", url: "https://x/b", clickcount: 50 })] });
  assert.deepEqual(filterStations(l).map(s => s.name), ["SWR3", "TOP 100 CHARTS"]);
});
test("a large country does not push a small one down the shared list", () => {
  const l = buildStations({ DE: [1, 2, 3, 4].map(i => raw({ name: "D" + i, url: "https://x/d" + i, clickcount: 100 })), TR: [raw({ name: "T", url: "https://x/t", clickcount: 60 })] });
  assert.equal(filterStations(l)[0].name, "T");
});
test("the number next to a choice is the number of stations it gives, whatever else is chosen", () => {
  const l = buildStations({ TR: [raw({ name: "A", language: "english", tags: "pop", url: "https://x/1" }), raw({ name: "B", language: "english", tags: "rock", url: "https://x/2" }), raw({ name: "C", language: "turkish", tags: "pop", url: "https://x/3" })] });
  for (const other of [{}, { genre: "Pop" }, { q: "b" }]) {
    const n = countChoices(l, { country: "TR", ...other });
    for (const [key, m] of Object.entries(n)) for (const [v, c] of m) assert.equal(c, filterStations(l, { country: "TR", ...other, [key]: v }).length, key + v);
  }
});
test("Turkish stations abroad are found under Turkish even when the directory does not say so", () => {
  const home = "https://www.metropol.example/";
  const l = buildStations({ DE: [raw({ name: "Türkiyem FM", language: "german" }), raw({ name: "M Berlin", language: "turkish", homepage: home }), raw({ name: "M Bremen", language: "turkish", homepage: home }), raw({ name: "M Hessen", homepage: home }), raw({ name: "Bayern 3" })] });
  assert.deepEqual(filterStations(l, { lang: "Türkçe", sort: "name" }).map(s => s.name), ["M Berlin", "M Bremen", "M Hessen", "Türkiyem FM"]);
});
test("sound is taken out of TS segments and tags are skipped", () => {
  const ts = new Uint8Array(376).fill(0xff), adts = [0xff, 0xf1, 1, 2, 3];
  ts.set([0x47, 0x41, 0x00, 0x10, 0, 0, 1, 0xc0, 0, 0, 0x80, 0x80, 5, 0, 0, 0, 0, 0, ...adts]); ts.set([0x47, 0x01, 0x01, 0x10], 188);   // the second packet belongs to something else
  const out = soundOfTs(ts);
  assert.deepEqual([...out.slice(0, 5)], adts); assert.equal(out.length, 188 - 18);
  assert.equal(soundType(out), "audio/aac"); assert.equal(soundType(new Uint8Array([0xff, 0xfb, 0x90])), "audio/mpeg");
  assert.deepEqual([...withoutTag(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 2, 9, 9, ...adts]))], adts);
});
