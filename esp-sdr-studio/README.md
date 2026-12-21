# ESP-SDR Studio

**ESP32-C5** (ve diğer [ESPARGOS/esp-sdr](https://github.com/ESPARGOS/esp-sdr) destekli ESP32 çipleri) için sıfırdan geliştirilmiş, tarayıcı tabanlı gerçek zamanlı **RF Spektrum Analizörü, Şelale (Waterfall), DPX Spektral Akış Diyagramı, Dar Bant Wireless Tarayıcı ve Kanal Kirlilik Analizi** uygulaması.

![ESP-SDR Studio 2.4 GHz Kanal Kirlilik Grafikleri](sample-captures/kirlilik-grafikleri-koyu.png)

![ESP-SDR Studio 5 GHz Kanal Kirlilik Grafikleri](sample-captures/5ghz/kirlilik-grafikleri-5ghz-koyu.png)

## Öne Çıkan Özellikler

- **Doğrudan WebSerial Bağlantısı (Sunucu/Kurulum Gerektirmez):**
  - Espressif **Native USB (`VID 0x303A / PID 0x1001`)** tam hız desteği (~20–40 fps)
  - Windows **CH343 (`VID 0x1A86`)** için yerleşik `RTS → DTR` sinyal sırası düzeltmesi
  - CRC-32 paket doğrulama, otomatik senkronizasyon ve 1 / 2 MBaud UART geçişi
- **Harici Anten & RF Anahtarı (GPIO) Desteği:**
  - Harici anten kazancı (`dBi`) ve kablo kaybı (`dB`) telafisi
  - `GPIO?` / `GPIO <pin> <Z|0|1>` ile kart üstü RF anten anahtarı kontrolü
  - Yüksek kazançlı harici antenler için **ADC Doyumu (Clipping) uyarısı** ve hızlı manuel kazanç kademeleri (`20 / 35 / 50 / 65`)
- **Çoklu Tepe Etiketleme & Bant Genişliği Filtresi:**
  - Her sinyal tepesinin **−6 dB bant genişliği** OFDM iç dalgalanmalarını atlayan zarf ölçümüyle hesaplanır
  - Varsayılan **`≤ 2 MHz`** (veya seçilebilir `≤ 0.5 / 1 / 2 / 5 / 10 / 20 MHz / Özel / Tümü`) filtresi ile dar bant sinyaller geniş bant 20 MHz Wi-Fi yayınlarından ayrıştırılır
  - Spektrum üzerinde çakışmasız çoklu etiketler (`P1–P6`: Kanal · Bant Genişliği · Tepe Frekansı · Sinyal Gücü)
- **Şelale (Waterfall) & DPX Spektral Akış Diyagramı:**
  - **`Bölünmüş`**, **`Şelale`** ve **`Spektral Akış`** (fosfor yoğunluk / persistence ısı haritası) görünümleri
  - 4 bilimsel renk paleti (`Turbo`, `Viridis`, `Inferno`, `Emerald Radar`), zaman damgaları ve tıklayarak frekans ayarı
- **Wireless Kanal Tarayıcı (Otomatik & Tek Tek):**
  - `2.4 GHz (Ch 1–13)`, `5 GHz (Ch 36–165)` ve `Tümü` bantlarında otomatik veya **`◀ / ▶` (`←` / `→`)** ile tek tek kanal tarama
- **1 Saniyelik Kanal Kirlilik İndeksi (`0–100`), Karar & Raporlama:**
  - Her kanalı 1 sn (veya `0.5 / 2 / 3 sn`) dinleyerek **Kirlilik İndeksi** hesaplar:
    $$\text{Kirlilik İndeksi} = 0.50 \times \text{Doluluk(\%)} + 0.30 \times \text{Ort. Enerji} + 0.20 \times \text{Tepe Şiddeti}$$
  - Otomatik karar sınıfları: **TEMİZ (`0–25`)**, **ORTA (`26–50`)**, **KİRLİ (`51–75`)**, **ÇOK KİRLİ (`76–100`)**
  - **Sıfır bağımlılıklı dışa aktarma:**
    - Çok sayfalı gerçek **Excel (`.xlsx`)** raporu (`Kanal_Kirlilik_Raporu`, `Dar_Bant_Sinyaller`, `IQ_Veri_Ozeti`)
    - Tüm kanalların ham **`.cf32` (`complex64` float32 I/Q)** dosyalarını + `kirlilik_ozet.json` + koyu/açık rapor grafiklerini içeren **`.zip`** arşivi
    - **1600 × 1040 PNG** 4 panelli rapor grafiği (**Koyu Tema** ve **Açık Rapor Teması**)

## Proje Yapısı

```text
esp-sdr-studio/
├── index.html                  # Ana uygulama arayüzü
├── style.css                   # Koyu mühendislik teması ve yerleşim
├── sdr-engine.js               # WebSerial sürücüsü, CRC-32, Radix-2 FFT, GPIO ve SPEC çözücü
├── renderer.js                 # Spektrum, çoklu tepe etiketleme, şelale, DPX akış ve I/Q çizimleri
├── pollution-charts.js         # 4 panelli yüksek çözünürlüklü kirlilik raporu grafiği üreticisi
├── export-utils.js             # Sıfır bağımlılıklı .xlsx ve .zip oluşturucu
├── app.js                      # Wireless kanal tarayıcı, 1 sn kirlilik analizi ve karar motoru
├── ESP-SDR-Studio_Baslat.bat   # Windows tek tıkla yerel sunucu başlatıcı
└── sample-captures/            # Örnek ESP32-C5 2.4 GHz (Ch 1–13) 1 sn ölçüm çıktıları
    ├── esp-sdr-kirlilik-raporu-2026-12-21.xlsx
    ├── esp-sdr-iq-ve-grafikler-2026-12-21.zip
    ├── kirlilik-grafikleri-koyu.png
    ├── kirlilik-grafikleri-rapor.png
    ├── Ch4_2427MHz_40MSps.cf32
    └── kirlilik_ozet.json
```

## Kurulum ve Çalıştırma

### 1. ESP32 Cihazına Firmware Yükleme
Kartınızda [ESPARGOS/esp-sdr](https://github.com/ESPARGOS/esp-sdr) firmware'i yüklü olmalıdır (resmi tarayıcı yükleyicisi: https://espargos.net/espsdr/app/flash.html).

> **Windows İpucu (ESP32-C5):** En yüksek hız ve kararlılık için kartınızın **Native USB** portunu kullanın (Windows'un yerleşik `usbser.sys` sürücüsüyle çalışır).

### 2. ESP-SDR Studio'yu Başlatma
- **Windows:** `ESP-SDR-Studio_Baslat.bat` dosyasına çift tıklayın.
- **Terminal (Windows / Linux / macOS):**
  ```bash
  python -m http.server 8766 --bind 127.0.0.1
  ```
- Google Chrome veya Microsoft Edge tarayıcısında `http://localhost:8766/` adresini açıp **`ESP-SDR Bağlan`** düğmesine tıklayın.

## Örnek Ölçüm Verileri (`sample-captures/`)

`sample-captures/` klasöründe **ESP32-C5** + **5 dBi harici anten** ile hem **2.4 GHz (`Ch 1–13`)** hem **5 GHz (`Ch 36–165`)** bantlarında her kanal **1 saniye** dinlenerek alınmış gerçek ölçüm çıktıları yer almaktadır:

### 2.4 GHz Bandı (`Ch 1–13`, 2412–2472 MHz)
| Dosya | Açıklama |
| --- | --- |
| `sample-captures/esp-sdr-kirlilik-raporu-2026-12-21.xlsx` | 3 sayfalı Excel kirlilik, dar bant ve I/Q özet raporu |
| `sample-captures/esp-sdr-iq-ve-grafikler-2026-12-21.zip` | Tüm 13 kanalın `.cf32` I/Q kayıtları + JSON + Koyu/Açık grafikler |
| `sample-captures/kirlilik-grafikleri-koyu.png` | 4 panelli koyu tema 2.4 GHz kirlilik grafiği |
| `sample-captures/kirlilik-grafikleri-rapor.png` | Word / makale / sunum için beyaz arka planlı 2.4 GHz rapor grafiği |
| `sample-captures/Ch4_2427MHz_40MSps.cf32` | Tekil örnek ham `complex64` I/Q kaydı (GNU Radio / Inspectrum uyumlu) |

### 5 GHz Bandı (`Ch 36–165`, 5180–5825 MHz — 24 Kanal)
| Dosya | Açıklama |
| --- | --- |
| `sample-captures/5ghz/esp-sdr-5ghz-kirlilik-raporu.xlsx` | 3 sayfalı 5 GHz Excel kirlilik, dar bant ve I/Q özet raporu |
| `sample-captures/5ghz/esp-sdr-5ghz-iq-ve-grafikler.zip` | Tüm 24 kanalın `.cf32` I/Q kayıtları + JSON + Koyu/Açık grafikler |
| `sample-captures/5ghz/kirlilik-grafikleri-5ghz-koyu.png` | 4 panelli koyu tema 5 GHz kirlilik grafiği |
| `sample-captures/5ghz/kirlilik-grafikleri-5ghz-rapor.png` | Word / makale / sunum için beyaz arka planlı 5 GHz rapor grafiği |
| `sample-captures/5ghz/kirlilik_ozet_5ghz.json` | 24 kanalın makine okunabilir JSON kirlilik özeti |

## Klavye Kısayolları
- **`Boşluk (Space)`:** Alımı Duraklat / Devam Et
- **`←` / `→`:** Wireless kanalları arasında tek tek geçiş ve tarama
- **`Esc`:** Grafik önizleme penceresini kapat

## Lisans
Bu proje [MIT Lisansı](LICENSE) altında sunulmaktadır. Firmware protokolü [ESPARGOS/esp-sdr](https://github.com/ESPARGOS/esp-sdr) ile uyumludur.
