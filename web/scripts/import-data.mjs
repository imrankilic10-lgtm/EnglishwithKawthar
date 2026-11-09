// Dışa aktarımı Supabase'e yükler. Eski modeldeki (claude.ai) dosyayı önce yeni modele taşır (src/migrate.js).
//
//   npm run import-data -- --dry-run                       # sadece taşı ve kontrol et, veritabanına dokunma
//   npm run import-data                                    # en yeni dosyayı yükle (var olanları günceller)
//   npm run import-data -- ../data/dosya.json              # belirli bir dosya
//   npm run import-data -- ../data/dosya.json --replace    # önce tüm tabloları boşalt, sonra yükle (son geçişte)
//
// Güvenlik:
//  - Yazmadan önce bağlanılan adres ve veritabanındaki kayıt sayıları gösterilir, onay istenir.
//  - Her yazmadan önce veritabanının tam yedeği alınır: data/yedek-YYYY-MM-DD-SSDDss.v2.json
//    (uygulamadaki "Verileri indir" ile aynı biçim; gerekirse bu dosya geri yüklenebilir).
//  - --replace: dosya açıkça yazılmalı, proje kodu elle yazılarak onaylanmalı; dosyadaki ödeme sayısı
//    veritabanındakinden azsa (eski dosya!) çalışmaz.
// .env.local içinde VITE_SUPABASE_URL ve SUPABASE_SECRET_KEY gerekir (gizli anahtar sadece burada kullanılır).
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { createClient } from "@supabase/supabase-js";
import { COLLECTIONS, mappers } from "../src/data/mappers.js";
import { toV2 } from "../src/migrate.js";
import { loadMigrateOptions } from "./migrate-options.mjs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run"), replace = args.includes("--replace");
const here = dirname(fileURLToPath(import.meta.url));
const dataDir = resolve(here, "../../data");
const explicit = args.find(a => !a.startsWith("--"));
// Varsayılan: en yeni dışa aktarım (v1 ya da v2; aynı günün .v2 dosyası tercih edilir).
const file = explicit
  ?? join(dataDir, readdirSync(dataDir).filter(f => /^kawthar-veriler-[\d-]+(\.v2)?\.json$/.test(f)).sort().pop() ?? "");
const fail = m => { console.error("\n✗ " + m); process.exit(1); };

if (replace && !explicit) fail("--replace ile dosyayı açıkça yazmalısın (ör. npm run import-data -- ../data/kawthar-veriler-2026-11-09.v2.json --replace).");

console.log(`Dosya: ${file}`);
const { data: dump, report, errors, summary } = toV2(JSON.parse(readFileSync(file, "utf8")), loadMigrateOptions(dataDir));
if (summary) { console.log("Eski model -> yeni model taşındı:"); console.table(summary); }
report.forEach(r => console.log("  · " + r));

// ---- satırlara çevir + tutarlılık kontrolü ----
const rows = {};
for (const col of COLLECTIONS) rows[col] = Object.entries(dump[col] || {}).map(([id, d]) => mappers[col].toRow(id, d));

const problems = errors.map(e => "HATA: " + e);
const ids = col => new Set(rows[col].map(r => r.id));
const classIds = ids("classes"), studentIds = ids("students"), enrIds = ids("enrollments"), productIds = ids("products");
for (const r of rows.enrollments){
  if (!studentIds.has(r.student_id)) problems.push(`HATA: ders kaydı ${r.id} olmayan kişiye bağlı (${r.student_id}).`);
  if (r.class_id && !classIds.has(r.class_id)) { problems.push(`Ders kaydı ${r.id}: ders ${r.class_id} yok, dersi boş bırakılacak.`); r.class_id = null; }
}
for (const r of rows.payments){
  if (!enrIds.has(r.enrollment_id)) problems.push(`HATA: ödeme ${r.id} olmayan ders kaydına bağlı (${r.enrollment_id}).`);
  if (!studentIds.has(r.student_id)) problems.push(`HATA: ödeme ${r.id} olmayan kişiye bağlı (${r.student_id}).`);
  if (!r.date) problems.push(`HATA: ödeme ${r.id} tarihsiz.`);
}
for (const col of ["events", "extras"]) for (const r of rows[col])
  if (!classIds.has(r.class_id)) problems.push(`HATA: ${col} ${r.id} olmayan derse bağlı (${r.class_id}).`);
for (const r of rows.sales){
  if (!productIds.has(r.product_id)) problems.push(`HATA: satış ${r.id} olmayan ürüne bağlı (${r.product_id}).`);
  if (r.student_id ? !studentIds.has(r.student_id) : !r.buyer_name) problems.push(`HATA: satış ${r.id} alıcısız ya da olmayan öğrenciye bağlı.`);
}

console.log("\nDosyadaki kayıtlar:");
for (const col of COLLECTIONS) console.log(`  ${col.padEnd(12)} ${rows[col].length}`);
problems.forEach(p => console.log("  ! " + p));
if (problems.some(p => p.startsWith("HATA"))) fail("Hatalar düzeltilmeden yükleme yapılmaz.");
if (dryRun) { console.log("\nDeneme modu: veritabanına dokunulmadı."); process.exit(0); }

// ---- bağlan, mevcut durumu göster, yedekle, onay al ----
const url = process.env.VITE_SUPABASE_URL, key = process.env.SUPABASE_SECRET_KEY;
if (!url || !key) fail(".env.local içinde VITE_SUPABASE_URL ve SUPABASE_SECRET_KEY olmalı.");
const ref = new URL(url).hostname.split(".")[0];
const sb = createClient(url, key, { auth: { persistSession: false } });

async function readAll(col){
  const out = [];
  for (let from = 0; ; from += 1000){
    const { data, error } = await sb.from(col).select("*").order("id").range(from, from + 999);
    if (error) fail(`${col} okunamadı: ${error.message}`);
    out.push(...data); if (data.length < 1000) break;
  }
  return out;
}
console.log(`\nVeritabanı: ${url}  (proje kodu: ${ref})`);
const current = {};
for (const col of COLLECTIONS) current[col] = await readAll(col);
console.log("Veritabanındaki kayıtlar:");
for (const col of COLLECTIONS) console.log(`  ${col.padEnd(12)} ${current[col].length}`);

const stamp = new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
const backup = join(dataDir, `yedek-${stamp}.v2.json`);
writeFileSync(backup, JSON.stringify({ version: 2, ...Object.fromEntries(COLLECTIONS.map(c =>
  [c, Object.fromEntries(current[c].map(r => { const { id, ...d } = mappers[c].fromRow(r); return [id, d]; }))])) }, null, 2) + "\n", "utf8");
console.log(`\nYedek alındı: ${backup}`);

if (replace && current.payments.length > rows.payments.length)
  fail(`Veritabanında ${current.payments.length} ödeme var, dosyada ${rows.payments.length}. Dosya eski görünüyor; --replace yapılmadı. (Yedek: ${backup})`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = (await rl.question(replace
  ? `\nDİKKAT: "${ref}" projesindeki TÜM tablolar boşaltılıp dosyadan yüklenecek. Onaylamak için proje kodunu yaz (${ref}): `
  : `\nDosyadaki kayıtlar veritabanına yazılacak; aynı kimlikteki kayıtların üzerine yazılır. Devam etmek için "evet" yaz: `)).trim();
rl.close();
if (answer !== (replace ? ref : "evet")) fail("Onay verilmedi; hiçbir şey yazılmadı.");

// ---- yaz ----
if (replace) {
  for (const col of [...COLLECTIONS].reverse()) {          // önce bağımlı tablolar
    const { error } = await sb.from(col).delete().neq("id", "");
    if (error) fail(`${col} boşaltılamadı: ${error.message}. Gerekirse yedekten geri yükle: npm run import-data -- "${backup}" --replace`);
  }
  console.log("Tablolar boşaltıldı.");
}
for (const col of COLLECTIONS) {                            // önce bağımsız tablolar
  for (let i = 0; i < rows[col].length; i += 500) {
    const { error } = await sb.from(col).upsert(rows[col].slice(i, i + 500));
    if (error) fail(`${col} yüklenemedi: ${error.message}. Gerekirse yedekten geri yükle: npm run import-data -- "${backup}" --replace`);
  }
  const { count, error } = await sb.from(col).select("id", { count: "exact", head: true });
  if (error) fail(error.message);
  console.log(`  ✓ ${col.padEnd(12)} veritabanında ${count} kayıt`);
}
console.log("Tamam.");
