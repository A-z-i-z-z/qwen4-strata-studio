# Qwen4 Strata Studio (Türkçe Rehber)

**8 GB VRAM (RTX 4060) + 32 GB RAM bir Windows bilgisayarda Qwen4-35B-A3B modelini 262K bağlam (context), Q8_0 Engram, Vision ve 7 Aralık MTP hızlandırmasıyla ~96–105 tok/s hızında çalıştıran yerel yapay zekâ çalışma ortamı.**

> **English documentation:** [README.md](README.md)

![Qwen4 Strata Studio v3.0 Arayüzü](docs/assets/05-studio-webui-showcase.png)

---

## Mimari & Bellek Akışı

![Sistem Mimarisi ve Bellek Hiyerarşisi](docs/assets/01-architecture-diagram.png)

### Neden Bu Kadar Hızlı?
- **Tamamı RAM'e Sığan Uzmanlar (`GSQ-RCO IQ3_XXS`):** Modelin `11,28 GiB` MoE uzman ağırlıklarının tamamı 32 GB sistem RAM'ine sığar (üretim sırasında sıfır SSD bekleyişi). `UD-Q4_K_M` (`18,77 GiB`) RAM'i aşıp SSD'den aktığı için 32 GB RAM'de ~8–10 kat daha yavaştır.
- **Doğrudan NVMe Q8_0 Engram (`--ple-io direct`):** `20,27 GB` Q8_0 Engram tablosu RAM'i şişirmeden doğrudan NVMe SSD'den (~34.655 satır/sn) okunur.
- **7 Aralık 2026 Güncel MTP (`--mtp-q4 all --spec 3`):** Spekülatif üretimde **%75–84** kabul oranıyla **+%35 ile +%44** gerçek hız artışı sağlar.
- **0 VRAM CPU Vision (`strata-vision.exe`):** Görselleri 6 CPU iş parçacığında **1,26 sn** içinde işler, 8 GB VRAM'den hiç yer çalmaz.

---

## Ölçülen Benchmark Sonuçları (RTX 4060 8 GB · Ryzen 5 5600X · 32 GB RAM)

Tüm rakamlar gerçek çalıştırma ile **ölçülmüştür** (tahmin değildir). Ham JSON verileri [`benchmarks/data/`](benchmarks/data/) klasöründedir.

### Context Ölçekleme (`32K` → `262K`)
![Context Penceresi Ölçekleme Grafiği](docs/assets/03-context-tiers-chart.png)

> **Ölçüm Metodolojisi ve Dolu Context Notu (Şeffaflık)**
> - **Ayrılmış (Allocated) vs. Dolu (Filled) Context:** `32K / 65K / 131K / 262K` profillerindeki **95,8–105,4 tok/s** decode hızları, tam context penceresi bellekte ayrılmışken **kısa kodlama istemleriyle (`42–49` token giriş, `240` token üretim)** ölçülmüştür. Bu, 262K pencere açmanın günlük hızı düşürmediğini kanıtlar.
> - **Dolu Context'te Hız Davranışı:** Aktif context doldukça — özellikle `--kv-resident 20480` VRAM KV penceresi aşıldığında ve KV önbelleği sistem RAM'inden PCIe üzerinden (**bu PC'de ölçülen `13,1 GB/s`**) akmaya başladığında — decode hızı düşer. Ham loglarımızdaki ölçülen dolu-context noktaları:
>   - **`4.902` token dolu context** (`262K` Q8_0 + 7 Aralık MTP, 12 token needle yanıtı): **`71,5 tok/s`** decode (`1.584,5 tok/s` prefill).
>   - **`18.933` token dolu context** (`262K` Q8_0, MTP kapalı test, 22 token needle yanıtı): **`26,1 tok/s`** decode (`1.870,6 tok/s` prefill).
>   - **Ölçülmedi:** `100K–262K` arası tam dolu decode hızı test edilmemiştir.
> - **Neden Hem `32K` Hem `262K` Var?** `32K (%100 VRAM)` tamamen dolduğunda bile PCIe KV akışı olmadığı için en hızlı kalır; `262K` profili ise Studio WebUI v3.0 içindeki **Pi Auto-Compact** ve **12K Smart Guard** ile birlikte çalışarak günlük turları hızlı VRAM bölgesinde tutarken büyük dosya/kod tabanlarında taşma hatası almadan çalışmanı sağlar.

### 7 Aralık MTP Hız Artışı
![MTP Hız Artışı Grafiği](docs/assets/02-mtp-speedup-chart.png)

### Quantization & 262K KV Hassasiyet Karşılaştırması
![Quantization ve KV Cache Karşılaştırması](docs/assets/04-quant-and-kv-comparison.png)

---

## Hızlı Kurulum

1. **Strata'yı derle:** Upstream [`niko1221/strata`](https://github.com/niko1221/strata) deposunu `strata-src/` klasörüne klonlayıp `scripts\build-strata-windows.bat` betiğini çalıştır (`bin\strata.exe` ve `bin\strata-vision.exe` oluşur).
2. **Model dosyalarını yerleştir:** `models\gsq-rco-iq3_xxs\` (`trunk40.gguf` + `pack-trunk40`) ve `models\shared\` (`Qwen4-35B-A3B-ngram-Q8_0.gguf`, `mmproj-Qwen4-35B-A3B-BF16.gguf`, `mtp-rt-1207/`) dosyalarını ekle.
3. **Yerel ayarları üret:**
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\generate-configs.ps1
   ```
4. **Pi / OpenCode bağlantısı:** [`configs/harness/pi-models.example.json`](configs/harness/pi-models.example.json) ve [`configs/harness/opencode.example.json`](configs/harness/opencode.example.json) örneklerini kendi yapılandırmana ekle.
5. **Başlat:** **`START-STUDIO.bat`** dosyasına çift tıkla (`http://127.0.0.1:8787` açılır). Kapatmak için **`STOP-STUDIO.bat`** çalıştır.

---

## Lisans & Güvenlik

- **Lisans:** [MIT](LICENSE)
- **Güvenlik:** Sunucular yalnızca yerel `127.0.0.1` üzerinde dinler; HTML/SVG önizlemeleri izole `sandbox` iframe içinde çalışır. Detaylar için [SECURITY.md](SECURITY.md).
