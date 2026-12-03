// Hızlı işlemler:
//   quick  — tek "+" menüsü: ödeme al, not yaz, telafi / ekstra, yeni öğrenci, yeni grup, hatırlatma hazırla.
//   remind — ödemesi geciken velilere hazır WhatsApp mesajı (kopyala ya da telefon kayıtlıysa WhatsApp'ta aç).
//   tpay   — bir hocanın gönderilmemiş paylarını tek seferde "gönderildi" işaretle.
import { S, D, UI, save, strip, toast, openSheet, closeSheet, drawSheet } from "../app.js";
import { esc, TL } from "../lib/format.js";
import { fmtDate, daysBetween, monthLabel } from "../lib/dates.js";
import { shHead, empty, avatar } from "../ui.js";

const $ = s => document.querySelector(s);

// ---------- hatırlatma mesajı ----------
// Geciken ödemeler kişi kişi (bir kişinin birden çok dersi / dönemi tek mesajda).
export function lateByStudent(){
  const map = new Map();
  for (const x of D.pendingDues(0)){
    if (x.d.level !== "late") continue;
    if (!map.has(x.st.id)) map.set(x.st.id, { st: x.st, items: [] });
    map.get(x.st.id).items.push(x);
  }
  return [...map.values()].sort((a, b) => a.items[0].d.dueDate.localeCompare(b.items[0].d.dueDate));
}
// Türkçe ilgi eki: Asya'nın, Eslem'in, Oğuz'un, Ömer Salih'in, Hale'nin.
export function genitive(name){
  const n = String(name || "").trim(); if (!n) return n;
  const vowels = [...n.toLocaleLowerCase("tr")].filter(c => "aeıioöuü".includes(c));
  const v = vowels[vowels.length - 1] || "e";
  const suf = { a: "ın", ı: "ın", e: "in", i: "in", o: "un", u: "un", ö: "ün", ü: "ün" }[v];
  const endsVowel = "aeıioöuü".includes(n.slice(-1).toLocaleLowerCase("tr"));
  return `${n}'${endsVowel ? "n" : ""}${suf}`;
}
const monthOnly = label => label.replace(/ \d{4}$/, "");
export function reminderText({ st, items }){
  // "Aralık ayında 8 saat ders planlanmış olup, Aralık ayı ders ücreti 5.200 TL'dir."
  const multiCls = new Set(items.map(x => x.e.classId)).size > 1;
  const parts = items.map(({ e, d }) => {
    const cls = multiCls ? ` (${D.clsName(e.classId)})` : "";
    const rest = d.paid ? "nin kalanı" : "";
    if (d.mode === "paket") return `${d.periodLabel} ücreti${cls} ${TL(d.amount)}`;
    if (d.period?.length === 10) return `${monthOnly(d.periodLabel)} ders ücreti${rest}${cls} ${TL(d.amount)}`;
    return `${monthOnly(d.periodLabel)} ayı ders ücreti${rest}${cls} ${TL(d.amount)}`;
  });
  const total = items.reduce((a, x) => a + x.d.amount, 0);
  // Tek aylık kalemde o ayın ders saatini de yaz (otomatik hesaplananlarda tutarın nereden geldiği belli olsun).
  let plan = "";
  if (items.length === 1 && items[0].d.period?.length === 7 && !items[0].d.paid){
    const { e, d } = items[0]; const mp = D.monthPlan(e, d.period);
    if (mp.hours > 0) plan = `${monthOnly(d.periodLabel)} ayında ${String(mp.hours).replace(".", ",")} saat ders planlanmış olup, `;
  }
  const line = items.length === 1 ? `${plan}${parts[0]}'dir.`
    : `${parts.slice(0, -1).join(", ")} ve ${parts[parts.length - 1]} olmak üzere toplam ${TL(total)}'dir.`;
  const hello = st.parentName ? `Merhaba ${st.parentName}, nasılsınız? 🌸` : "Merhaba, nasılsınız? 🌸";
  return `${hello}\n${genitive(st.name)} derslerine ilişkin küçük bir bilgilendirme yapmak istedim.\n${line}\n`
    + `Bilginize sunmak isterim. Şimdiden teşekkür ederim, güzel günler dilerim. 🌷`;
}
// ---------- kime ne zaman yazıldı ----------
// settings/reminders: { late: { öğrenciId: tarih }, info: { "YYYY-MM": { öğrenciId: tarih } } }
const remStore = () => S.settings?.reminders || {};
export function remindedOn(kind, sid, key){
  const r = remStore();
  return kind === "info" ? r.info?.[key]?.[sid] || "" : r.late?.[sid] || "";
}
async function markReminded(kind, sid, key){
  const r = remStore(), t = D.today();
  const late = { ...(r.late || {}) }, info = { ...(r.info || {}) };
  if (kind === "info") info[key] = { ...(info[key] || {}), [sid]: t }; else late[sid] = t;
  // Eski ayların kayıtlarını tut ama şişmesin: son 6 ay.
  for (const k of Object.keys(info).sort().slice(0, -6)) delete info[k];
  await save("settings", "reminders", { late, info });
}
const agoText = d => { if (!d) return ""; const n = daysBetween(d, D.today()); return n <= 0 ? "bugün" : n === 1 ? "dün" : `${n} gün önce`; };

// ---------- ay bilgilendirmesi ----------
// Ayın 20'sinden sonra gelecek ay, öncesinde bu ay.
export function infoMonth(){
  const t = D.today(); const [y, m] = t.split("-").map(Number);
  if (t.slice(8) < "20") return t.slice(0, 7);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
// Aylık ödeyen aktif kayıtlar, kişi kişi; o ayın tutarı ve ders saatiyle.
export function infoList(key){
  const map = new Map();
  for (const e of D.activeEnrollments()){
    if ((e.pay?.mode || "aylik") !== "aylik") continue;
    if (e.startDate && e.startDate.slice(0, 7) > key) continue;
    const mp = D.monthPlan(e, key); if (!(mp.amount > 0)) continue;
    const st = S.students[e.studentId];
    if (!map.has(st.id)) map.set(st.id, { st, items: [] });
    map.get(st.id).items.push({ e, mp });
  }
  return [...map.values()].sort((a, b) => a.st.name.localeCompare(b.st.name, "tr"));
}
export function infoText({ st, items }, key){
  const ay = monthLabel(key).split(" ")[0];
  const total = items.reduce((a, x) => a + x.mp.amount, 0);
  let line;
  if (items.length === 1){
    const { mp } = items[0];
    line = `${mp.hours > 0 ? `${ay} ayında ${String(mp.hours).replace(".", ",")} saat ders planlanmış olup, ` : ""}${ay} ayı ders ücreti ${TL(mp.amount)}'dir.`;
  } else {
    const what = cid => { const c = S.classes[cid] || {}; return { ozel: "özel ders", online: "online ders", matematik: "matematik dersi" }[c.kind] || `${c.name || "ders"} grubu`; };
    const parts = items.map(({ e, mp }) => `${what(e.classId)} için ${TL(mp.amount)}`);
    line = `${ay} ayı ders ücreti ${parts.slice(0, -1).join(", ")} ve ${parts[parts.length - 1]} olmak üzere toplam ${TL(total)}'dir.`;
  }
  const hello = st.parentName ? `Merhaba ${st.parentName}, nasılsınız? 🌸` : "Merhaba, nasılsınız? 🌸";
  return `${hello}\n${genitive(st.name)} derslerine ilişkin küçük bir bilgilendirme yapmak istedim.\n${line}\n`
    + `Bilginize sunmak isterim. Şimdiden teşekkür ederim, güzel günler dilerim. 🌷`;
}

// Türkiye numarası -> WhatsApp biçimi (90…); anlaşılamazsa boş.
function waNumber(phone){
  let d = String(phone || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0")) d = "90" + d.slice(1);
  if (d.length === 10 && d.startsWith("5")) d = "90" + d;
  return /^90\d{10}$/.test(d) ? d : "";
}

function msgCard(i, st, classId, title, amount, text, mark, info = false){
  const wa = waNumber(st.phone);
  return `<section class="panel remind ${mark ? "rm-done" : ""} ${info ? "rm-info" : ""}">
    <div class="rm-h">${avatar(st.name, classId)}
      <span class="rm-n"><b>${esc(st.name)}</b><small>${title}${st.parentName ? ` · Veli: ${esc(st.parentName)}` : ""}</small></span>
      <b class="num">${TL(amount)}</b></div>
    ${mark ? `<div class="hint" style="margin:0">✓ Mesaj ${agoText(mark)} gönderildi</div>` : ""}
    <textarea id="msg_${i}" rows="5" aria-label="${esc(st.name)} için mesaj">${esc(text)}</textarea>
    <div class="toolbar">
      <button class="btn sm pri" data-act="copyMsg" data-i="${i}" data-sid="${st.id}"><svg class="ico"><use href="#i-copy"/></svg>Kopyala</button>
      ${wa ? `<button class="btn sm" data-act="waOpen" data-i="${i}" data-sid="${st.id}" data-wa="${wa}"><svg class="ico"><use href="#i-msg"/></svg>WhatsApp'ta aç</button>`
        : `<span class="hint">Telefon kayıtlı değil</span>`}
    </div></section>`;
}
function shRemind(){
  const tab = UI.sheet.tab || "late";
  const tabs = `<div class="ptabs" role="tablist">
    <button role="tab" aria-selected="${tab === "late"}" data-act="remindTab" data-t="late">Gecikenler</button>
    <button role="tab" aria-selected="${tab === "info"}" data-act="remindTab" data-t="info">Ay bilgilendirmesi</button></div>`;
  if (tab === "info"){
    const key = UI.sheet.month || infoMonth(), list = infoList(key);
    // Henüz yazılmayanlar üstte.
    list.sort((a, b) => !!remindedOn("info", a.st.id, key) - !!remindedOn("info", b.st.id, key));
    const done = list.filter(g => remindedOn("info", g.st.id, key)).length;
    return `${shHead("Velilere mesaj")}${tabs}
      <p class="hint" style="margin:0">${monthLabel(key)} ücretini aylık ödeyen ${list.length} veliye önceden bildir. ${done ? `${done} kişiye yazıldı. ` : ""}Kopyala ya da WhatsApp'ta aç'a basınca “gönderildi” işaretlenir.</p>
      ${list.length ? list.map((g, i) => msgCard(i, g.st, g.items[0].e.classId,
          g.items.map(x => `${x.mp.lessons} ders · ${String(x.mp.hours).replace(".", ",")} saat`).join(" + "),
          g.items.reduce((a, x) => a + x.mp.amount, 0), infoText(g, key), remindedOn("info", g.st.id, key), true)).join("")
        : `<div class="panel">${empty("Bu ay için bildirilecek aylık ödeme yok.")}</div>`}`;
  }
  const list = lateByStudent();
  return `${shHead("Velilere mesaj")}${tabs}
    <p class="hint" style="margin:0">Ödemesi ${D.graceDays()} günden fazla geciken ${list.length} kişi. Kopyala ya da WhatsApp'ta aç'a basınca “gönderildi” işaretlenir; böylece kime ne zaman yazdığın görünür.</p>
    ${list.length ? list.map((g, i) => msgCard(i, g.st, g.items[0].e.classId,
        `${daysBetween(g.items[0].d.dueDate, D.today())} gün gecikti`, g.items.reduce((a, x) => a + x.d.amount, 0),
        reminderText(g), remindedOn("late", g.st.id))).join("")
      : `<div class="panel">${empty("Geciken ödeme yok. Hatırlatılacak kimse kalmadı.")}</div>`}`;
}

// ---------- hızlı ekle ----------
// Renk kuralı: en sık iş (ödeme al) mor, diğerleri sade beyaz kart.
const QUICK = [
  { act: `data-act="payPick"`, icon: "i-wallet", tone: "t-violet", label: "Ödeme al", note: "Veliden gelen ödeme" },
  { act: `data-act="quickNote"`, icon: "i-note", tone: "t-plain", label: "Not yaz", note: "Arama, hatırlatma, fikir" },
  { act: `data-act="newExtra"`, icon: "i-cal", tone: "t-plain", label: "Telafi / ekstra", note: "Tek seferlik ders" },
  { act: `data-act="newStudent"`, icon: "i-userplus", tone: "t-plain", label: "Yeni öğrenci", note: "Kayıt ve ders" },
  { act: `data-act="remind"`, icon: "i-msg", tone: "t-plain", label: "Hatırlatma", note: "Ay bilgisi, gecikenler" },
  { act: `data-act="saleNew"`, icon: "i-book", tone: "t-plain", label: "Defter satışı", note: "Kim aldı, ödedi mi" },
  { act: `data-act="newClass"`, icon: "i-book", tone: "t-plain", label: "Yeni grup / ders", note: "Haftalık programa" },
];
function shQuick(){
  return `${shHead("Ne eklemek istiyorsun?")}
    <div class="qgrid">${QUICK.map(q => `<button class="qtile ${q.tone}" ${q.act}>
      <span class="q-ic" aria-hidden="true"><svg class="ico"><use href="#${q.icon}"/></svg></span>
      <b>${q.label}</b><small>${q.note}</small></button>`).join("")}</div>`;
}

// ---------- hocaya ödeme ----------
export const unpaidCuts = name => Object.values(S.payments)
  .filter(p => p.teacher === name && Number(p.teacherCut) > 0 && !p.teacherPaid)
  .sort((a, b) => (a.date || "").localeCompare(b.date || ""));
function shTpay(){
  const name = UI.sheet.teacher, ps = unpaidCuts(name);
  const total = ps.reduce((a, p) => a + Number(p.teacherCut), 0);
  return `${shHead(esc(name))}
    ${ps.length ? `<section class="panel stack" style="gap:10px">
      <div class="sumrow total" style="padding-top:0"><span>Gönderilecek toplam</span><b class="num">${TL(total)}</b></div>
      <div class="list">${ps.map(p => `<div class="row static">${avatar(S.students[p.studentId]?.name, S.enrollments[p.enrollmentId]?.classId, "sm")}
        <span class="main"><span class="name">${esc(S.students[p.studentId]?.name || "–")}</span><span class="sub">${esc(p.label || "")} · veliden ${TL(p.amount)} · ${fmtDate(p.date)}</span></span>
        <span class="side"><b class="num">${TL(p.teacherCut)}</b></span></div>`).join("")}</div>
      <p class="hint" style="margin:0">Parayı gönderdiysen hepsini tek seferde işaretle. Tek tek işaretlemek için Ödemeler ya da Hocalar sayfasını kullan.</p>
      <div class="toolbar"><button class="btn pri" data-act="tpayDone"><svg class="ico"><use href="#i-check"/></svg>Hepsini gönderildi işaretle</button>
        <button class="btn" data-act="close">Vazgeç</button></div>
    </section>` : `<div class="panel">${empty("Bu hocaya gönderilmemiş pay yok.")}</div>`}`;
}

export const sheets = { quick: shQuick, remind: shRemind, tpay: shTpay };

async function copyText(text){
  try { await navigator.clipboard.writeText(text); return true; }
  catch { return false; }
}
export const actions = {
  quick: () => openSheet({ type: "quick" }),
  remind: () => openSheet({ type: "remind", form: true, tab: "late" }),   // form: yazılan mesaj veri değişince silinmesin
  remindInfo: () => openSheet({ type: "remind", form: true, tab: "info" }),
  remindTab(t){ UI.sheet.tab = t.dataset.t; drawSheet(); },
  tpay: t => openSheet({ type: "tpay", teacher: t.dataset.t }),
  quickNote(){
    closeSheet(); S.tab = "notlar";
    try { localStorage.setItem("kw_tab", S.tab); } catch {}
    setTimeout(() => $("#n_text")?.focus(), 50);
  },
  async copyMsg(t){
    const ta = $(`#msg_${t.dataset.i}`); if (!ta) return;
    if (!(await copyText(ta.value))){ ta.focus(); ta.select(); try { document.execCommand("copy"); } catch {} }
    t.innerHTML = `<svg class="ico"><use href="#i-check"/></svg>Kopyalandı`;
    toast("Mesaj kopyalandı. WhatsApp'ta veliye yapıştırabilirsin.");
    if (t.dataset.sid) markReminded(UI.sheet?.tab === "info" ? "info" : "late", t.dataset.sid, UI.sheet?.month || infoMonth());
  },
  waOpen(t){
    const ta = $(`#msg_${t.dataset.i}`); if (!ta) return;
    window.open(`https://wa.me/${t.dataset.wa}?text=${encodeURIComponent(ta.value)}`, "_blank", "noopener");
    if (t.dataset.sid) markReminded(UI.sheet?.tab === "info" ? "info" : "late", t.dataset.sid, UI.sheet?.month || infoMonth());
  },
  async tpayDone(){
    const name = UI.sheet.teacher, ps = unpaidCuts(name), today = D.today();
    let n = 0;
    for (const p of ps) if (await save("payments", p.id, { ...strip(p), teacherPaid: true, teacherPaidDate: today })) n++;
    if (n){ toast(`${name}: ${n} ödemenin payı gönderildi olarak işaretlendi.`); closeSheet(); }
  },
};
