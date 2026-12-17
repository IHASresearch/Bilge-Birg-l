# ESC Motor Kontrol Paneli (Arduino Mega + Python)

Bidirectional **80A ESC (5V 5A UBEC, 2S–6S LiPo)** ve **Arduino Mega** kullanarak fırçasız motoru bilgisayar üzerinden yumuşak hızlanma/yavaşlama (ramping) ile kontrol eden arayüz projesi.

## Özellikler
- **Güvenli Başlatma (ARM):** Başlangıçta `1500 µs` nötr sinyali ile güvenli kurulum
- **Yumuşak Hızlanma / Yavaşlama (Ramping):** Motoru ani akım çekmeden kademeli olarak hızlandırır ve yavaşlatır
- **Grafik Arayüz (Tkinter):** COM port seçimi, kaydırıcı (slider), adım adım hızlanma/yavaşlama butonları ve **Acil Durdurma (STOP)** butonu

## Donanım ve Bağlantı Şeması

| ESC Kablosu | Bağlanacağı Yer | Not |
| :--- | :--- | :--- |
| **Kalın Kırmızı / Siyah** | 2S–6S LiPo Batarya (`+` / `-`) | Arduino'ya bağlanmaz |
| **İnce Siyah (veya Kahverengi)** | Arduino Mega `GND` | Ortak toprak |
| **İnce Beyaz / Sarı / Turuncu** | Arduino Mega `D9` | PWM sinyal pini |
| **İnce Kırmızı (`+5V` UBEC)** | **Bağlanmaz (boşta bırakılır)** | Arduino PC'den USB ile beslendiği için izole edin |

> **Güvenlik Uyarısı:** Test sırasında motorda pervane veya yük takılı olmamasına dikkat edin.

## Klasör Yapısı

```text
esc-motor-kontrol/
├── arduino/
│   └── esc_kontrol/
│       └── esc_kontrol.ino   # Arduino Mega kodu
├── python/
│   └── motor_arayuz.py       # Tkinter masaüstü kontrol arayüzü
├── requirements.txt          # Python bağımlılıkları
├── .gitignore
└── README.md
```

## Kurulum ve Çalıştırma

### 1. Arduino Mega Kurulumu
1. `arduino/esc_kontrol/esc_kontrol.ino` dosyasını **Arduino IDE** ile açın.
2. Kart olarak **Arduino Mega or Mega 2560** ve ilgili COM portunu seçip kodu yükleyin.
3. Yükleme bittikten sonra Arduino IDE'deki **Seri Port Ekranı**nın kapalı olduğundan emin olun.

### 2. Python Arayüzünü Çalıştırma
```bash
pip install -r requirements.txt
python python/motor_arayuz.py
```

### 3. Kullanım Sırası
1. LiPo pili ESC'ye bağlayın.
2. Arayüzden Arduino'nun COM portunu seçip **Bağlan** butonuna basın.
3. **MOTORU ARM ET (1500 µs)** butonuna basın.
4. Kaydırıcıyı veya **Hızlan / Yavaşla** butonlarını kullanarak motoru kontrol edin.
5. Anında durdurmak için **ACİL DURDUR** butonunu kullanın.

## Seri Haberleşme Protokolü (`115200 baud`)

| Yön | Komut | Açıklama |
| :--- | :--- | :--- |
| PC → Arduino | `ARM` | ESC'yi `1500 µs` ile aktif (arm) eder |
| PC → Arduino | `SPD:<1500-2000>` | Hedef PWM değerini ayarlar |
| PC → Arduino | `STOP` | Motoru anında `1500 µs` (dur) konumuna alır |
| Arduino → PC | `DURUM:ARM_OK` / `DURUM:STOPPED` | Durum bildirimi |
| Arduino → PC | `PWM:<deger>` | Rampa sırasındaki anlık PWM değeri |
