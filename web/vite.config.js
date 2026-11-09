import { defineConfig, loadEnv } from "vite";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(here, "../data");

// Demo verisi: SADECE en yeni dışa aktarım (+ taşıma ayarları) tek bir sanal modül olarak verilir.
// Eskiden data/ klasöründeki her dosya ayrı parça olarak pakete giriyordu (paylaşım sürümünde eski kopyalar da sızıyordu).
function demoData(){
  const id = "virtual:demo-data", rid = "\0" + id;
  return {
    name: "kawthar-demo-data",
    resolveId(s){ if (s === id) return rid; },
    load(i){
      if (i !== rid) return;
      const files = existsSync(DATA_DIR) ? readdirSync(DATA_DIR).filter(f => /^kawthar-veriler-[\d-]+(\.v2)?\.json$/.test(f)).sort() : [];
      const latest = files.pop(), cfgFile = join(DATA_DIR, "tasima-ayarlari.json");
      if (latest) this.addWatchFile(join(DATA_DIR, latest));
      if (existsSync(cfgFile)) this.addWatchFile(cfgFile);
      const data = latest ? readFileSync(join(DATA_DIR, latest), "utf8") : "{}";
      const cfg = existsSync(cfgFile) ? readFileSync(cfgFile, "utf8") : "{}";
      return `export const source = ${JSON.stringify(latest || "boş")};\nexport const data = ${data};\nexport const cfg = ${cfg};`;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, here, "VITE_");
  // Güvenlik: canlı (production) derlemeye gerçek öğrenci verisi giremez.
  if (mode === "production" && env.VITE_DEMO === "1")
    throw new Error("VITE_DEMO=1 iken üretim derlemesi yapılamaz (gerçek veri pakete girerdi). .env.local dosyasından VITE_DEMO'yu kaldır.");
  return {
    plugins: [demoData()],
    // Demo modu ../data klasöründeki dışa aktarımı okuyabilsin diye (sadece geliştirme sunucusu).
    server: { fs: { allow: [".."] } },
    // PDF araçları (jsPDF + html2canvas) ayrı ve tembel yüklenen bir pakette; büyük olması açılışı etkilemez.
    build: { chunkSizeWarningLimit: 700 },
  };
});
