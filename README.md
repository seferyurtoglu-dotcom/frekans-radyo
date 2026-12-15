# Freequence FM

Türkiye, Almanya ve Birleşik Krallık radyolarını bölge, tür ve dile göre bulup dinlemek için web uygulaması. Derleme adımı yoktur; dosyalar olduğu gibi yayınlanır.

- **Yayın:** GitHub Pages (`main` dalının kökü): https://seferyurtoglu-dotcom.github.io/frekans-radyo/
- **İstasyon verisi:** [Radio Browser](https://www.radio-browser.info/) (ücretsiz, açık API)
- Telefonda "Ana ekrana ekle" ile uygulama gibi kullanılır
- Favoriler, son dinlenenler ve ayarlar yalnızca tarayıcıda saklanır

## Dosyalar

| Dosya | Görevi |
| --- | --- |
| `js/data.js` | Ham kayıtları temizler, aynı istasyonun kayıtlarını birleştirir, arar ve süzer |
| `js/sources.js` | Rehberdeki kayıtları bozuk istasyonlar için elle doğrulanmış yayın adresleri |
| `js/player.js` | Yayını açar, yedek yayına geçer, kopunca yeniden bağlanır, sesi işler |
| `js/nowplaying.js` | Çalan şarkının adını okur, kapağını ve klip önizlemesini bulur (Apple'ın açık araması) |
| `server/now-playing.js` | İsteğe bağlı yardımcı servis: tarayıcının okuyamadığı şarkı adlarını okur |
| `js/recorder.js` | Yayını kişisel dinleme için telefona kaydeder; ses cihazdan çıkmaz |
| `js/app.js` | Arayüz, favoriler, uyku zamanlayıcısı |
| `sw.js` | Uygulamayı çevrimdışı da açılır tutar |
| `vendor/` | [hls.js](https://github.com/video-dev/hls.js) 1.7.5 (Apache-2.0), yalnızca HLS yayınlarda yüklenir |

## Bilinmesi gerekenler

- Site `https` olduğu için tarayıcı `http` yayınları engeller. Uygulama önce aynı adresin `https` halini, sonra varsa istasyonun diğer yayınlarını dener.
- Kalite "Otomatik" iken en iyi yayınla başlar, bağlantı takılırsa istasyonun daha küçük yayınına geçer, beş dakika sonra yeniden yükseltmeyi dener. Tek yayını olan istasyonda geçiş yapılamaz.
- Ses işleme (eşitleme, ton, gece modu) yayının CORS izni vermesini gerektirir; vermeyen yayın olduğu gibi çalınır.
- Şarkı adını göndermeyen istasyonlarda istasyon logosu görünür. Yardımcı servisin adresi `js/nowplaying.js` içindeki `HELPER` sabitindedir; servis `server/` klasöründen `npx wrangler deploy` ile Cloudflare Workers'a kurulur.
- `sw.js` içindeki dosya listesi değişirse `CACHE` sürümünü artırın.

## Geliştirme

```
python3 -m http.server 8000   # http://localhost:8000
npm test                      # veri katmanı testleri (Node 18+)
```
