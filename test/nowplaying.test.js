import test from "node:test";
import assert from "node:assert/strict";
import { parseTitle, findStreamTitle, playlistTitle, fixDouble, isMatch } from "../js/nowplaying.js";
const enc = s => new TextEncoder().encode(s);

test("şarkı adı ayrıştırılır, slogan ve reklam elenir", () => {
  assert.deepEqual(parseTitle("Yaşar - Kumralım", "Süper FM"), { artist: "Yaşar", title: "Kumralım" });
  assert.deepEqual(parseTitle("Irmak Arici - Gece Gibi - Irmak Arici - Gece Gibi"), { artist: "Irmak Arici", title: "Gece Gibi" });
  assert.deepEqual(parseTitle("Gelmez Yola - Gelmez Yola"), { artist: "", title: "Gelmez Yola" });
  assert.deepEqual(parseTitle("Lorelle - What's holding you? (Official Video)"), { artist: "Lorelle", title: "What's holding you?" });
  for (const [t, s] of [["18:00 Reklam - CAGLAR", "X"], ["Turkiye'nin Nostalji Radyosu - Radyo 45'lik", "Radyo 45'lik"], ["Kurdish Radio - Govend", "Govend radyo"], ["www.HAYATMiX.com", "X"], ["İnstagram/@AzadiFmTv - AzadiFm.Com", "Azadi Fm"], ["", "X"], ["Radyo Karadeniz", "Radyo Karadeniz"]])
    assert.equal(parseTitle(t, s), null, t);
});
test("başlık ham yayından okunur", () => {
  const junk = Uint8Array.from([83, 83, 116, 255, 0]);
  assert.equal(findStreamTitle(Uint8Array.from([...junk, ...enc("StreamTitle='Ajda Pekkan - Şıkıdım';StreamUrl='';")])), "Ajda Pekkan - Şıkıdım");
  assert.equal(findStreamTitle(enc("StreamTitle='Man! I Don't - X';")), "Man! I Don't - X");
  assert.equal(findStreamTitle(enc("xxStreamTitle='yarım")), null);
  assert.equal(findStreamTitle(Uint8Array.from([...enc("StreamTitle='"), 0xde, 0xfe, 39, 59])), "Şş");
});
test("HLS listesi ve bozuk harfler", () => {
  assert.equal(playlistTitle("#EXTM3U\n#EXTINF:3.0,KAROL G - BBY WOW\na.ts"), "KAROL G - BBY WOW");
  assert.equal(playlistTitle('#EXTINF:9,title="Nefes",artist="Derya"\na.ts'), "Derya - Nefes");
  assert.equal(playlistTitle("#EXTINF:3.0,\na.ts"), "");
  assert.equal(fixDouble("Ä°ntizar"), "İntizar"); assert.equal(fixDouble("Ähnlich"), "Ähnlich");
});
test("kapak yalnızca doğru şarkıysa kabul edilir", () => {
  const t = { artist: "Dua Lipa", title: "Levitating" };
  assert.ok(isMatch(t, { artistName: "Dua Lipa", trackName: "Levitating (feat. DaBaby)" }));
  assert.ok(isMatch({ artist: "Kuzu Kuzu", title: "Tarkan" }, { artistName: "Tarkan", trackName: "Kuzu Kuzu" }));
  assert.ok(!isMatch(t, { artistName: "Karaoke Star", trackName: "Levitating" })); assert.ok(!isMatch(t, { artistName: "Dua Lipa", trackName: "Houdini" }));
});
