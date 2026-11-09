// Supabase arka ucu: giriş + tablolar + canlı güncelleme.
// Sağlamlık kuralları:
//  - İlk okuma başarısız olursa koleksiyon "boş" sayılmaz: hata bildirilir, ekran "Tekrar dene" gösterir (main.js).
//  - Aynı anda tek tam okuma çalışır (telefon uyanınca + kanal yeniden bağlanınca iki kez okumasın).
//  - Okuma sürerken gelen canlı değişiklikler kaybolmaz: okuma bitince üstüne uygulanır.
//  - Okuma 20 sn'de bitmezse hata sayılır (sonsuz "yükleniyor" olmasın).
import { createClient } from "@supabase/supabase-js";
import { COLLECTIONS, mappers } from "./mappers.js";

const PAGE = 1000, TIMEOUT_MS = 20000;
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error("timeout"), { code: "timeout" })), ms))]);

export function createSupabaseBackend(url, key){
  const sb = createClient(url, key);
  const stores = {}, listeners = {}, errListeners = {}, pending = {};
  COLLECTIONS.forEach(c => { listeners[c] = new Set(); errListeners[c] = new Set(); });
  const emit = col => { const snap = { ...stores[col] }; listeners[col].forEach(fn => fn(snap)); };
  const applyChange = (col, payload) => {
    if (payload.eventType === "DELETE") delete stores[col][payload.old.id];
    else stores[col][payload.new.id] = mappers[col].fromRow(payload.new);
  };

  async function load(col){
    pending[col] = [];                       // okuma sürerken gelen canlı değişiklikler
    const rows = [];
    for (let from = 0; ; from += PAGE){
      const { data, error } = await withTimeout(sb.from(col).select("*").order("id").range(from, from + PAGE - 1), TIMEOUT_MS);
      if (error) throw error;
      rows.push(...data);
      if (data.length < PAGE) break;
    }
    stores[col] = Object.fromEntries(rows.map(r => [r.id, mappers[col].fromRow(r)]));
    (pending[col] || []).forEach(p => applyChange(col, p));
    pending[col] = null;
    emit(col);
  }
  let inflight = null;
  function loadAll(){
    if (inflight) return inflight;
    inflight = Promise.all(COLLECTIONS.map(col => load(col).catch(err => {
      pending[col] = null;
      stores[col] ||= {};                    // sonraki kayıtlar ve canlı değişiklikler yine işlensin
      errListeners[col].forEach(fn => fn(err));
    }))).finally(() => { inflight = null; });
    return inflight;
  }

  let channel = null;
  function start(){
    if (channel) return;
    loadAll();
    let first = true;
    channel = sb.channel("kawthar-db");
    COLLECTIONS.forEach(col => channel.on("postgres_changes", { event: "*", schema: "public", table: col }, payload => {
      if (pending[col]){ pending[col].push(payload); return; }
      if (!stores[col]) return;
      applyChange(col, payload);
      emit(col);
    }));
    // Bağlantı koptuktan sonra yeniden kurulunca aradaki değişiklikleri kaçırmamak için baştan oku.
    channel.subscribe(status => { if (status === "SUBSCRIBED"){ if (!first) loadAll(); first = false; } });
    // Telefon uykudan uyanınca da tazele (aynı anda tek okuma).
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") loadAll(); });
  }

  const normalize = e => {
    const err = new Error(e?.message || "db error");
    err.code = e?.code === "42501" || e?.status === 401 || e?.status === 403 ? "forbidden"
      : e?.code === "23503" ? "in-use"           // başka kayıt bu kayda bağlı (ör. ödemesi olan öğrenci)
      : (e?.code || "unknown");
    return err;
  };

  return {
    kind: "supabase",
    retry: () => loadAll(),
    auth: {
      async session(){ const { data } = await sb.auth.getSession(); return data.session; },
      async signIn(email, password){ const { error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw error; },
      async signOut(){ await sb.auth.signOut(); },
      async updatePassword(password){ const { error } = await sb.auth.updateUser({ password }); if (error) throw error; },
      // Şifre değiştirmeden önce mevcut şifreyi doğrula (açık kalmış bir oturumla şifre değiştirilip sahibi dışarıda bırakılamasın).
      async verifyPassword(password){
        const { data: { user } } = await sb.auth.getUser();
        if (!user?.email) throw new Error("no user");
        const { error } = await sb.auth.signInWithPassword({ email: user.email, password });
        if (error) throw error;
      },
      onSignedOut(fn){ sb.auth.onAuthStateChange(ev => { if (ev === "SIGNED_OUT") fn(); }); },
      // Rol, veritabanındaki my_role() ile alınır: izinli listeden çıkarılan kişi uygulamaya da giremez.
      // Bağlantı hatası "yetki yok" sanılmasın diye fırlatılır.
      async profile(){
        const { data: { user }, error: uerr } = await sb.auth.getUser();
        if (uerr && uerr.status !== 401) throw Object.assign(new Error(uerr.message), { code: "network" });
        if (!user) return null;
        const { data: role, error } = await sb.rpc("my_role");
        if (error) throw Object.assign(new Error(error.message), { code: "network" });
        return { email: user.email, role: role || null };
      },
    },
    subscribe(col, onData, onError){
      listeners[col].add(onData); if (onError) errListeners[col].add(onError);
      start();
      if (stores[col] && !pending[col]) onData({ ...stores[col] });
      return () => { listeners[col].delete(onData); errListeners[col].delete(onError); };
    },
    async save(col, id, data){
      const row = mappers[col].toRow(id, data);
      const { data: saved, error } = await sb.from(col).upsert(row).select().single();
      if (error) throw normalize(error);
      stores[col] ||= {};
      stores[col][id] = mappers[col].fromRow(saved); emit(col);
    },
    async remove(col, id){
      const { error } = await sb.from(col).delete().eq("id", id);
      if (error) throw normalize(error);
      if (stores[col]){ delete stores[col][id]; emit(col); }
    },
  };
}
