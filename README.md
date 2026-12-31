# Librarium

Resmi olmayan bir hayran projesidir; Games Workshop ile bağlantısı yoktur.

Bilgisayarındaki EPUB kitaplar için yerel okuma paneli. Kurulacak paket yoktur; yalnızca Python 3 gerekir.

**Canlı sürüm:** https://maliuzumcu31.github.io/okuma-paneli/ — kendi EPUB dosyalarını ekleyip okuyabilirsin; dosyalar tarayıcından çıkmaz.

Canlı siteyi güncellemek için: `python web/yayinla.py`

## Özellikler

- Klasör yapısına göre düzenlenen kapaklı kütüphane, arama, favoriler ve okunanlar
- Kaydırmasız, ekrana sığan sayfalar; geniş ekranda iki sayfa
- Açılıp kapatılabilen sayfa çevirme efekti
- Gece, sepya ve gündüz temaları; yazı boyutu, yazı tipi ve satır aralığı ayarı
- Kaldığın yeri hatırlama
- Warhammer havasında gotik tema (Cinzel yazı tipi, SIL Open Font License: `panel/static/OFL.txt`)
- Telefon uyumlu arayüz; aynı Wi-Fi'dan anahtarlı bağlantıyla erişim

## Kurulum

1. Depoyu indir.
2. EPUB klasörünü deponun içine koy. Beklenen düzen:

   ```
   Kitaplarım/
     01 - Koleksiyon Adı/
       01 - Seri Adı/
         01 - Kitap Adı - Yazar.epub
   panel/
   Okuma Paneli.bat
   ```

3. Windows'ta `Okuma Paneli.bat` dosyasına çift tıkla. Diğer sistemlerde `python3 panel/server.py` çalıştır.

Panel `http://127.0.0.1:8830` adresinde açılır. Kitaplar depoya dahil değildir.

## Telefondan erişim

`--telefon` seçeneğiyle (bat dosyasında açıktır) panel ev ağına açılır; bağlantı konsolda ve kenar çubuğunda görünür. Bağlantı HTTP'dir, yalnızca güvendiğin ağlarda kullan. `panel/veri/anahtar.txt` dosyasını silmek eski bağlantıları geçersiz kılar.
