# My Kick — geliştirme devri

Tarih: 1 Aralık 2026

## Proje ve mevcut durum

- Depo: https://github.com/eldrova/my-kick
- Yerel çalışma klasörü: `D:\Projects\Chrome Extensions\My Kick`
- Dal: `main`. Bu çalışmanın başlangıç commit'i: `e64a13b`.
- Manifest sürümü hâlâ `1.2.0`; sürüm numarası artırılmadı ve yeni release/paket yayımlanmadı.
- Eklenti Chrome'a bu klasörden unpacked olarak yüklenmiş durumda. Son kod Chrome'da yeniden yüklenerek kontrol edildi.

## Kullanıcının istediği son davranış

`https://kick.com/browse/categories` üzerindeki her kategori kartının sağ üstünde sürekli görünen bir × bulunmalı. Düğme canlı izleyici sayacıyla aynı üst hizaya ve yüksekliğe sahip olmalı. Tıklanınca kategori `blockedCategories` listesine eklenmeli ve kart gizlenmeli.

Hover ile gizleme/gösterme, hover animasyonunu bekleme ve buna ait gecikme hesapları kullanıcı isteğiyle tamamen kaldırıldı. Bunları geri eklemeyin. Kick'in kendi kart hover animasyonu devam ediyor; düğme sayaçla aynı katmanda olduğundan onunla birlikte hareket ediyor.

## Yapılan değişiklikler

Ana dosya: `src/content/blocking.js`.

1. **Güncel kart yapısına uyum:** Kick kartın başına `aria-hidden="true"` ve negatif z-index taşıyan bir kategori bağlantısı eklemiş. Önceki kod × düğmesini bu görünmez bağlantının içine koyuyordu. Artık gerçek görseldeki izleyici sayacının paneli kullanılıyor; sayaç yoksa kart kökü yedek konak.
2. **Daha dayanıklı seçim:** Kart kökü test kimliği, HTML etiketinden bağımsız aranıyor. Kimlik kaldırılırsa aynı origin'deki `/category/<slug>` görsel bağlantısı ve en yakın başlık/kart kapsayıcısı kullanılıyor. Farklı kategorileri içeren üst kapsayıcıya çıkılmıyor. Kick'in CSS sınıflarına bağımlılık yok; etiket filtreleri ve gezinme bağlantıları kategori kartı sayılmıyor.
3. **Kategori adı:** Başlık, kategori test kimliği, görselin alt metni, bağlantı etiketi ve son olarak URL slug'ı kullanılabiliyor. Göreli ve mutlak kategori URL'leri destekleniyor.
4. **Doğru ilk konum:** Düğme DOM'a eklenmeden önce sayaçtan hesaplanmış CSS `top`, `left` ve `height` değerleri alınarak hazırlanıyor. Sıfır dönebilen `offsetTop`/`offsetHeight` ölçümleri kullanılmıyor. Sayaç stili hazır değilse yeni düğme henüz eklenmiyor. Stil yüklenmesi, sayaç boyut değişimi ve pencere yeniden boyutlandırması yerleşimi güncelliyor. Kaldırılan sayaçlar ResizeObserver'dan çıkarılıyor.
5. **Gizleme sırasında flash düzeltmesi:** Bir kategori tıklandığında engelleme anahtarı eşzamanlı olarak bellekte de etkinleşiyor. Bekleyen kayıtlar, ayar/DOM yenilemelerinde kayıtlı listeyle birleştiriliyor. Böylece storage yazımı bitmeden kartın yeniden görünmesi ve kataloğu ikinci kez kaydırması önleniyor. Yazım başarısız olursa kayıtlı durum yeniden okunuyor.
6. **Dinamik kartlar:** Sonradan eklenen/yeniden kullanılan kartlar, değişen bağlantılar ve adlar takip ediliyor. Düğme çoğalması temizleniyor; başlık ve erişilebilir etiket güncel kategori adını izliyor. Streamer düğmeleri mevcut görsel bağlantısı konağını kullanmaya devam ediyor.

Teknik açıklama `docs/how-it-works.md` içinde güncellendi.

## Doğrulama

### Tekrarlanabilir DOM testleri

Testler `tests/` içinde; eklenti çalışma zamanı bağımlılığı değiller. Node.js 24 ile:

```powershell
npm ci --prefix tests --ignore-scripts --no-audit --no-fund
npm test --prefix tests
node --check src/content/blocking.js
git diff --check
```

10 test şu davranışları kapsıyor:

- Görünmez arka plan bağlantısı yerine doğru düğme konağı ve tıklamanın gezinmeyi engellemesi.
- Test kimlikleri/CSS sınıfları değişen kartlar, mutlak URL'ler, farklı başlık etiketleri ve tüm kartı saran bağlantı.
- Görsel alt metni ve eski span yapısıyla ad çözümleme.
- Sonradan gelen ve yeniden kullanılan kartlar; ayar değişikliklerinin sayfaya uygulanması.
- Hızlı iki tıklamanın iki kaydı da koruması ve streamer engellemenin doğru listeyi kullanması.
- Gecikmiş sayaç CSS'i: düğmenin ilk eklenişte doğru konum/boyutta olması.
- Geciken storage yazımı sırasında eski ayar/DOM yenilemesinin gizlenen kartı geri getirmemesi.

Son sonuç: **10/10 geçti**. Gerçek render geometrisi jsdom tarafından doğrulanmaz; aşağıdaki Chrome kontrolleri bunu tamamlıyor.

### Gerçek Chrome kontrolü

- İlk kart düzeltmesinde sonradan yüklenenler dahil 96 kartta tek düğme bulundu; görünmez bağlantı içinde düğme kalmadı.
- Düğme sürekli görünür. Sayaçla üst hizası arasındaki ölçülen fark 0 piksel; hover sırasında aynı panelde hareket ediyorlar.
- Tıklama kategoriyi listede saklıyor ve sayfa yenilendiğinde engel korunuyor.
- Son düzeltmeden sonra görünür kartlarda hizasız düğme bulunmadı; engelleme ve geri açma denendi.
- Test için eklenen engeller kaldırıldı; kullanıcının mevcut engel listesi korundu. Gecikmiş kayıt yarışının deterministik kontrolü DOM testinde yapıldı.

## Tarayıcı araçları

- Resmî OpenAI ChatGPT Chrome eklentisi kuruldu ve bu sohbetten canlı Chrome DOM erişimi doğrulandı.
- Masaüstü uygulamasında Browser → Developer mode → Enable full CDP access açık.
- Ağ trafiği veya performans kaydı bu iş kapsamında doğrulanmadı. Ayarın açık olmasıyla bütün CDP araçlarının her yeni sohbette bulunmasını eş tutmayın; mevcut araçları kontrol edin.
- Yeni sohbette tarayıcı/sekme kimliklerini yeniden keşfedin; önceki sohbetin geçici kimliklerini kullanmayın.
- Alternatif `eldrova/ai-site-bridge` deposu incelendi; bu çalışma için kurulmadı veya Codex'e MCP sunucusu olarak kaydedilmedi. Kendi 8 testi geçmişti. Resmî Chrome bağlantısı şu an tercih edilen yol.

## Devam ederken

1. Bu dosyayı, `docs/how-it-works.md` dosyasını ve `git status` çıktısını okuyun.
2. Son kullanıcı tercihini koruyun: sürekli görünen, sayaçla hizalı ×; hover görünürlük/gecikme özelliği yok.
3. Kod değişirse Chrome'da `chrome://extensions` → My Kick → Reload, ardından ilgili Kick sekmesini yenileyin. Yeni site izni gerekmedikçe mevcut izinleri değiştirmeyin.
4. Başka eksikler kullanıcı tarafından henüz tanımlanmadı. Yeni sürüm yayımlanacaksa sürüm numarası ve release kapsamı ayrıca belirlenmeli.

Bu handoff kaynak kodla birlikte kaydedilmiştir; sohbet geçmişine ihtiyaç duymadan devam edilebilir.
