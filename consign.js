/* =========================================================
 * 로컬푸드 위탁재고 — 매장별 · 기준상품 · 소비기한 (단위 = 포)
 *   창고 박스 → (이관, 박스입수로 포 환산) → 매장 로트 → (정산서 판매, FEFO 차감)
 *   소비기한을 모르는 재고는 9999-12-31 '미확인' 로트
 *   app.js 가 window.Consign.install(bridge) 로 연결
 * ========================================================= */
(() => {
"use strict";
const UNKNOWN = "9999-12-31";
const KIND = { transfer: "이관", sales: "정산서", count: "실사" };
let A;                                   // app.js bridge
const C = { store: null, d: null, sub: "stock", sales: null, xfer: null, selBatch: null, mv: [] };
const $ = (s) => document.querySelector(s);

/* ---------------- 기준정보 기본값 (supabase/consign.sql 과 동일) ---------------- */
const DEF = {
  bases: [
    { base_code: "BAEDORAJI", name: "배도라지 80ML", unit_price: 800, sort: 1 },
    { base_code: "APPLE", name: "달콤사과 100ML", unit_price: 800, sort: 2 },
    { base_code: "BORI", name: "유기농 보리보리 100ML", unit_price: 700, sort: 3 },
    { base_code: "STICK", name: "배도라지진액스틱 10g", unit_price: 442, sort: 4 },
  ],
  stores: [
    { store_code: "BITGARAM", name: "빛가람점", sort: 1 },
    { store_code: "NAMPYEONG", name: "남평농협", sort: 2 },
    { store_code: "SANPO", name: "산포농협", sort: 3 },
  ],
  products: [
    ["AG00265", "배도라지 1", "헬로아이 배도라지_80ML*1EA(제품)_좋은영농(1EA)", 1],
    ["AG00214", "배도라지 10", "헬로아이 배도라지_80ML*10EA*1(IB)(제품)_좋은영농(10EA)", 10],
    ["AG00266", "달콤사과 1", "헬로아이 달콤사과_100ML*1EA(제품)_좋은영농(1EA)", 1],
    ["AG00269", "달콤사과 10", "헬로아이 달콤사과_100ML*10EA*1(IB)(제품)_좋은영농(10EA)", 10],
    ["AG00351", "보리보리 1", "헬로아이 유기농 보리보리_100ML*1EA(제품)_좋은영농(1EA)", 1],
    ["AG00346", "보리보리 10", "헬로아이 유기농 보리보리_100ML*10EA*1(IB)(제품)_좋은영농(10EA)", 10],
    ["AG00280", "진액스틱 15", "나주이가 배도라지진액스틱_10g*15EA*1(IB)(제품)_좋은영농(15EA)", 15],
    ["AG00278", "진액스틱 45", "나주이가 배도라지진액스틱_10g*15EA*3(IB)*1CB_좋은영농(45EA)", 45],
  ],
  baseOf: {
    BAEDORAJI: ["AG00265", "AG00214", "AG00207", "AG00208", "AG00356"],
    APPLE: ["AG00266", "AG00269", "AG00229", "AG00230", "AG00358"],
    BORI: ["AG00351", "AG00346", "AG00336", "AG00337", "AG00359"],
    STICK: ["AG00280", "AG00278"],
  },
  salesMap: [
    ["헬로아이 배도라지", "1박스", "BAEDORAJI", 10, "로컬푸드 1박스 = 10포 팩 (8,000원)"],
    ["헬로아이 배도라지", "1팩", "BAEDORAJI", 1, null],
    ["헬로아이 달콤사과", "1박스", "APPLE", 10, "로컬푸드 1박스 = 10포 팩"],
    ["헬로아이 달콤사과", "1pack", "APPLE", 1, null],
    ["헬로아이 유기농 보리보리", "1박스", "BORI", 10, "로컬푸드 1박스 = 10포 팩"],
    ["헬로아이 유기농 보리보리", "1팩", "BORI", 1, null],
    ["배도라지 진액스틱", "45포", "STICK", 45, null],
    ["[진도판매]헬로아이배도라지", "1속", "BAEDORAJI", 10, "확인 필요: 1속=10포 가정, 포당 712원·수수료 0%"],
  ],
  oct: [
    ["헬로아이 배도라지", "1박스", 8000, 44, 11, 352000, 38720, 313280],
    ["헬로아이 배도라지", "1팩", 800, 222, 11, 177600, 19536, 158064],
    ["헬로아이 달콤사과", "1pack", 800, 268, 11, 214400, 23584, 190816],
    ["헬로아이 달콤사과", "1박스", 8000, 24, 11, 192000, 21120, 170880],
    ["배도라지 진액스틱", "45포", 19900, 165, 11, 3283500, 361185, 2922315],
    ["헬로아이 유기농 보리보리", "1박스", 7000, 13, 11, 91000, 10010, 80990],
    ["헬로아이 유기농 보리보리", "1팩", 700, 71, 11, 49700, 5467, 44233],
    ["[진도판매]헬로아이배도라지", "1속", 7120, 3, 0, 21360, 0, 21360],
  ].map(([item_name, unit, price, qty, rate, amount, fee, pay]) => ({ item_name, unit, price, qty, rate, amount, fee, pay })),
};

/* =========================================================
 * 로컬 데모 엔진 — consign.sql 함수와 같은 규칙
 * ========================================================= */
const E = {
  ensure(api) {
    const db = api.db;
    if (db.c) return db;
    const c = { seq: { lot: 0, mv: 0, b: 0, line: 0, map: 0 }, bases: structuredClone(DEF.bases), stores: structuredClone(DEF.stores),
      sales_map: [], lots: [], batches: [], movements: [], lines: [] };
    DEF.salesMap.forEach(([item_name, unit, base_code, per_ea, note]) => c.sales_map.push({ id: ++c.seq.map, item_name, unit, base_code, per_ea, note }));
    DEF.products.forEach(([product_code, name, full_name, box_qty]) => {
      if (!db.products.some((p) => p.product_code === product_code)) db.products.push({ product_code, name, full_name, box_qty, active: true });
    });
    Object.entries(DEF.baseOf).forEach(([b, codes]) => codes.forEach((code) => {
      const p = db.products.find((x) => x.product_code === code); if (p && !p.base_code) p.base_code = b;
    }));
    db.c = c;
    E.sales(db, "BITGARAM", "2026-10", "20261001~20261031", "공급자별 영업집계_빛가람점_10월.xlsx", null, false, DEF.oct);
    E.transfer(db, "BITGARAM", "2026-11-06", "11/6 빛가람점 입고 (기존 기록)", [{ product_code: "AG00356", boxes: 3, deduct: false }]);
    api._write();
    return db;
  },
  lot(c, store, base, exp) {
    let l = c.lots.find((x) => x.store_code === store && x.base_code === base && x.expiry_date === exp);
    if (!l) { l = { id: ++c.seq.lot, store_code: store, base_code: base, expiry_date: exp, qty: 0 }; c.lots.push(l); }
    return l;
  },
  add(c, b, lot, qty, memo) {
    if (!qty) return;
    lot.qty += qty;
    c.movements.push({ id: ++c.seq.mv, batch_id: b.id, c_lot_id: lot.id, qty, is_revert: false, memo, created_at: new Date().toISOString() });
  },
  batch(c, o) {
    const b = { id: ++c.seq.b, total_ea: 0, deduct: true, amount: 0, fee: 0, pay: 0, status: "applied", created_at: new Date().toISOString(), ...o };
    c.batches.push(b); return b;
  },
  storeName(c, code) { const s = c.stores.find((x) => x.store_code === code); if (!s) throw new Error(`없는 매장입니다: ${code}`); return s.name; },

  transfer(db, store, date, memo, rows) {
    const c = db.c, sname = E.storeName(c, store), today = A.todayStr();
    const b = E.batch(c, { store_code: store, kind: "transfer", title: memo || `창고 → ${sname} 이관`, biz_date: date || today });
    let total = 0, n = 0;
    for (const r of rows) {
      n++; const row = r.row ?? n;
      const p = db.products.find((x) => x.product_code === r.product_code);
      if (!p) throw new Error(`${row}행: 등록되지 않은 상품코드 ${r.product_code}`);
      if (!p.base_code || !p.box_qty) throw new Error(`${row}행: ${p.product_code} 의 기준상품 또는 박스입수가 비어 있습니다 (환산 기준)`);
      const box = Number(r.boxes);
      if (!Number.isInteger(box) || box <= 0) throw new Error(`${row}행: 박스 수 오류 (${r.boxes})`);
      const deduct = r.deduct !== false;
      const whMv = (lot, q, memo2) => db.movements.push({ id: ++db.seq.mv, lot_id: lot.id, kind: "out", qty: -q, upload_id: null, ref: sname, memo: memo2, c_batch_id: b.id, created_at: new Date().toISOString() });
      if (!deduct) {
        E.add(c, b, E.lot(c, store, p.base_code, r.expiry_date || UNKNOWN), box * p.box_qty, `${p.product_code} ${box}박스 (창고 차감 없음)`);
      } else if (r.expiry_date) {
        const lot = db.lots.find((l) => l.product_code === p.product_code && l.expiry_date === r.expiry_date);
        if (!lot) throw new Error(`${row}행: 창고에 없는 자식코드 ${p.product_code}-${r.expiry_date.replaceAll("-", "")}`);
        if (lot.qty < box) throw new Error(`${row}행: 창고 재고 부족 ${lot.lot_code} (현재 ${lot.qty}, 요청 ${box})`);
        lot.qty -= box; whMv(lot, box, `위탁 이관 #${b.id}`);
        E.add(c, b, E.lot(c, store, p.base_code, r.expiry_date), box * p.box_qty, `${p.product_code} ${box}박스`);
      } else {
        let remain = box;
        for (const lot of db.lots.filter((l) => l.product_code === p.product_code && l.qty > 0 && l.expiry_date >= today).sort((a, z) => a.expiry_date.localeCompare(z.expiry_date))) {
          const take = Math.min(lot.qty, remain);
          lot.qty -= take; whMv(lot, take, `위탁 이관 #${b.id} (FEFO)`);
          E.add(c, b, E.lot(c, store, p.base_code, lot.expiry_date), take * p.box_qty, `${p.product_code} ${take}박스 (FEFO)`);
          remain -= take; if (!remain) break;
        }
        if (remain) throw new Error(`${row}행: ${p.product_code} 창고 재고 부족 (부족 ${remain}박스)`);
      }
      total += box * p.box_qty;
    }
    b.total_ea = total;
    return { batch_id: b.id, total_ea: total };
  },

  sales(db, store, month, period, fileName, hash, deduct, lines) {
    const c = db.c, sname = E.storeName(c, store);
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(`정산월 형식 오류: ${month}`);
    if (c.batches.some((b) => b.store_code === store && b.kind === "sales" && b.month === month && b.status === "applied"))
      throw new Error(`${sname} ${month}월 정산서가 이미 반영되어 있습니다. 이력에서 되돌린 뒤 다시 올리세요`);
    const [y, m] = month.split("-").map(Number);
    const b = E.batch(c, { store_code: store, kind: "sales", title: `정산서 ${month}${period ? ` (${period})` : ""}`, month, file_name: fileName, file_hash: hash, deduct: deduct !== false,
      biz_date: `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}` });
    const perBase = new Map();
    for (const r of lines) {
      const mp = c.sales_map.find((x) => x.item_name === r.item_name && x.unit === r.unit);
      if (!mp) throw new Error(`포 환산 규칙이 없습니다: ${r.item_name} / ${r.unit}`);
      const ea = Math.round((Number(r.qty) || 0) * mp.per_ea);
      c.lines.push({ id: ++c.seq.line, batch_id: b.id, ...r, base_code: mp.base_code, per_ea: mp.per_ea, ea });
      b.total_ea += ea; b.amount += Number(r.amount) || 0; b.fee += Number(r.fee) || 0; b.pay += Number(r.pay) || 0;
      perBase.set(mp.base_code, (perBase.get(mp.base_code) || 0) + ea);
    }
    if (b.deduct) {
      for (const [base, ea] of perBase) {
        if (ea < 0) { E.add(c, b, E.lot(c, store, base, UNKNOWN), -ea, `정산 ${month} 반품`); continue; }
        let remain = ea;
        for (const l of c.lots.filter((x) => x.store_code === store && x.base_code === base && x.qty > 0).sort((a, z) => a.expiry_date.localeCompare(z.expiry_date))) {
          if (!remain) break;
          const take = Math.min(l.qty, remain); E.add(c, b, l, -take, `판매 ${month}`); remain -= take;
        }
        if (remain > 0) E.add(c, b, E.lot(c, store, base, UNKNOWN), -remain, `판매 ${month} — 장부 재고 부족분`);
      }
    }
    return { batch_id: b.id, total_ea: b.total_ea };
  },

  count(db, store, date, memo, rows) {
    const c = db.c; E.storeName(c, store);
    const b = E.batch(c, { store_code: store, kind: "count", title: memo || "매장 실사", biz_date: date || A.todayStr() });
    for (const r of rows) {
      if (!c.bases.some((x) => x.base_code === r.base_code)) throw new Error(`없는 기준상품: ${r.base_code}`);
      const q = Number(r.qty);
      if (!Number.isInteger(q) || q < 0) throw new Error(`${r.base_code} 실사 수량 오류 (${r.qty})`);
      let delta, lot;
      if (!r.expiry_date) {
        const cur = c.lots.filter((l) => l.store_code === store && l.base_code === r.base_code).reduce((a, l) => a + l.qty, 0);
        delta = q - cur; lot = E.lot(c, store, r.base_code, UNKNOWN); E.add(c, b, lot, delta, `실사 총량 ${q}포`);
      } else {
        lot = E.lot(c, store, r.base_code, r.expiry_date); delta = q - lot.qty; E.add(c, b, lot, delta, `실사 ${q}포`);
      }
      b.total_ea += delta;
    }
    return { batch_id: b.id, total_ea: b.total_ea };
  },

  revert(db, id) {
    const c = db.c, b = c.batches.find((x) => x.id === id && x.status === "applied");
    if (!b) throw new Error(`되돌릴 수 없는 처리입니다 (#${id})`);
    for (const m of c.movements.filter((x) => x.batch_id === id && !x.is_revert)) {
      const lot = c.lots.find((l) => l.id === m.c_lot_id); lot.qty -= m.qty;
      if (m.qty > 0 && lot.qty < 0) throw new Error("되돌리면 매장 재고가 마이너스가 됩니다 (이미 판매된 물량). 실사로 조정하세요");
      c.movements.push({ id: ++c.seq.mv, batch_id: id, c_lot_id: lot.id, qty: -m.qty, is_revert: true, memo: `#${id} 되돌리기`, created_at: new Date().toISOString() });
    }
    for (const m of db.movements.filter((x) => x.c_batch_id === id && x.kind !== "revert")) {
      const lot = db.lots.find((l) => l.id === m.lot_id); lot.qty -= m.qty;
      db.movements.push({ id: ++db.seq.mv, lot_id: lot.id, kind: "revert", qty: -m.qty, upload_id: null, ref: null, memo: `위탁 이관 #${id} 취소`, c_batch_id: id, created_at: new Date().toISOString() });
    }
    b.status = "reverted";
  },
};

/** LocalApi 에 위탁 메서드 추가 — 실패하면 아무것도 바뀌지 않도록 복제본에서 처리 후 교체 */
function installLocal(LocalApi) {
  const tx = (api, fn) => { E.ensure(api); const snap = structuredClone(api.db); try { const r = fn(api.db); api._write(); return r; } catch (e) { api.db = snap; throw e; } };
  Object.assign(LocalApi.prototype, {
    async cLoad(store) {
      const db = E.ensure(this), c = db.c;
      const batches = c.batches.filter((b) => b.store_code === store).sort((a, b) => b.id - a.id);
      const ids = new Set(batches.map((b) => b.id));
      return structuredClone({ bases: c.bases, stores: c.stores, salesMap: c.sales_map, products: db.products,
        lots: c.lots.filter((l) => l.store_code === store), batches, lines: c.lines.filter((l) => ids.has(l.batch_id)) });
    },
    async cTransfer(store, date, memo, rows) { return tx(this, (db) => E.transfer(db, store, date, memo, rows)); },
    async cSales(store, month, period, fileName, hash, deduct, lines) { return tx(this, (db) => E.sales(db, store, month, period, fileName, hash, deduct, lines)); },
    async cCount(store, date, memo, rows) { return tx(this, (db) => E.count(db, store, date, memo, rows)); },
    async cRevert(id) { return tx(this, (db) => E.revert(db, id)); },
    async cMovements(id) {
      const c = E.ensure(this).c, lots = new Map(c.lots.map((l) => [l.id, l]));
      return c.movements.filter((m) => m.batch_id === id).map((m) => ({ ...m, base_code: lots.get(m.c_lot_id)?.base_code, expiry_date: lots.get(m.c_lot_id)?.expiry_date }));
    },
    async cSaveMap(row) {
      return tx(this, (db) => {
        const c = db.c, i = c.sales_map.findIndex((x) => x.item_name === row.item_name && x.unit === row.unit);
        if (i >= 0) Object.assign(c.sales_map[i], row); else c.sales_map.push({ id: ++c.seq.map, ...row });
      });
    },
    async cDeleteMap(id) { return tx(this, (db) => { db.c.sales_map = db.c.sales_map.filter((x) => x.id !== id); }); },
    async cAddBase(b) {
      return tx(this, (db) => { if (db.c.bases.some((x) => x.base_code === b.base_code)) throw new Error("이미 있는 기준상품 코드입니다"); db.c.bases.push(b); });
    },
    async cSetProductBase(code, base) { return tx(this, (db) => { const p = db.products.find((x) => x.product_code === code); if (p) p.base_code = base || null; }); },
  });
  const load0 = LocalApi.prototype.load;   // 기존 데모 데이터에도 기준상품 · 매장용 코드를 채움
  LocalApi.prototype.load = async function () { E.ensure(this); return load0.call(this); };
  const reset = LocalApi.prototype.reset;
  LocalApi.prototype.reset = async function () { await reset.call(this); E.ensure(this); };
}

function installSupa(SupaApi) {
  Object.assign(SupaApi.prototype, {
    async cLoad(store) {
      const sb = this.sb;
      const [bases, stores, salesMap, products, lots, batches] = await Promise.all([
        sb.from("bases").select("*").order("sort"), sb.from("stores").select("*").order("sort"),
        sb.from("sales_map").select("*").order("item_name"), sb.from("products").select("*").order("product_code"),
        sb.from("c_lots").select("*").eq("store_code", store).limit(5000),
        sb.from("c_batches").select("*").eq("store_code", store).order("id", { ascending: false }).limit(300),
      ]);
      const B = this._ok(batches), ids = B.filter((b) => b.kind === "sales").map((b) => b.id);
      const lines = ids.length ? this._ok(await sb.from("c_sales_lines").select("*").in("batch_id", ids).limit(5000)) : [];
      return { bases: this._ok(bases), stores: this._ok(stores), salesMap: this._ok(salesMap), products: this._ok(products), lots: this._ok(lots), batches: B, lines };
    },
    async cTransfer(store, date, memo, rows) { return this._ok(await this.sb.rpc("consign_transfer", { p_store: store, p_date: date, p_memo: memo, p_rows: rows })); },
    async cSales(store, month, period, fileName, hash, deduct, lines) {
      return this._ok(await this.sb.rpc("consign_sales", { p_store: store, p_month: month, p_period: period, p_file_name: fileName, p_file_hash: hash, p_deduct: deduct, p_lines: lines }));
    },
    async cCount(store, date, memo, rows) { return this._ok(await this.sb.rpc("consign_count", { p_store: store, p_date: date, p_memo: memo, p_rows: rows })); },
    async cRevert(id) { return this._ok(await this.sb.rpc("consign_revert", { p_batch: id })); },
    async cMovements(id) {
      return this._ok(await this.sb.from("c_movements").select("*, c_lots(base_code, expiry_date)").eq("batch_id", id).order("id"))
        .map((m) => ({ ...m, base_code: m.c_lots?.base_code, expiry_date: m.c_lots?.expiry_date }));
    },
    async cSaveMap(row) { this._ok(await this.sb.from("sales_map").upsert(row, { onConflict: "item_name,unit" })); },
    async cDeleteMap(id) { this._ok(await this.sb.from("sales_map").delete().eq("id", id)); },
    async cAddBase(b) { this._ok(await this.sb.from("bases").insert(b)); },
    async cSetProductBase(code, base) { this._ok(await this.sb.from("products").update({ base_code: base || null }).eq("product_code", code)); },
  });
}

/* =========================================================
 * 계산 도우미
 * ========================================================= */
const daysInMonth = (m) => { const [y, mo] = m.split("-").map(Number); return new Date(y, mo, 0).getDate(); };
const baseName = (code) => C.d?.bases.find((b) => b.base_code === code)?.name || code || "";
const mapOf = (name, unit) => C.d?.salesMap.find((x) => x.item_name === name && x.unit === unit);
const appliedSales = () => C.d.batches.filter((b) => b.kind === "sales" && b.status === "applied").sort((a, b) => a.month.localeCompare(b.month));
const linesOf = (id) => C.d.lines.filter((l) => l.batch_id === id);
function salesRate(base) {
  const S = appliedSales();
  for (let i = S.length - 1; i >= 0; i--) {
    const ea = linesOf(S[i].id).filter((l) => l.base_code === base).reduce((a, l) => a + (l.ea || 0), 0);
    if (ea > 0) return { rate: ea / daysInMonth(S[i].month), month: S[i].month, ea };
  }
  return null;
}
function lastDeductedEnd() {
  const S = appliedSales().filter((b) => b.deduct);
  const m = S.length ? S[S.length - 1].month : null;
  return m ? `${m}-${String(daysInMonth(m)).padStart(2, "0")}` : null;
}
const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
const expHtml = (exp) => exp === UNKNOWN ? `<span class="faint">미확인</span>` : exp.replaceAll("-", ".");
const expChip = (exp) => exp === UNKNOWN ? `<span class="chip expired">소비기한 미확인</span>` : A.statusChip(A.status(exp));

/* =========================================================
 * 화면
 * ========================================================= */
async function load() {
  const api = A.getApi();
  if (!api?.cLoad) return;
  try {
    if (!C.store) {
      const d0 = await api.cLoad("BITGARAM");
      C.store = d0.stores.find((s) => s.store_code === "BITGARAM")?.store_code || d0.stores[0]?.store_code;
      C.d = C.store === "BITGARAM" ? d0 : await api.cLoad(C.store);
    } else C.d = await api.cLoad(C.store);
    render();
  } catch (e) {
    $("#consignRoot").innerHTML = `<div class="card empty">위탁재고를 불러오지 못했습니다: ${A.esc(e.message)}<br><span class="small">Supabase 에 <b>supabase/consign.sql</b> 을 실행했는지 확인하세요.</span></div>`;
  }
}

function render() {
  if (!C.d) return;
  const subs = [["stock", "재고현황"], ["transfer", "창고 → 매장 이관"], ["sales", "정산서 업로드"], ["count", "매장 실사"], ["history", "이력 · 월 정산"], ["map", "환산 기준"]];
  $("#consignRoot").innerHTML = `
    <div class="card c-head">
      <div class="row between wrap gap">
        <div class="seg" id="cStoreSeg">${C.d.stores.filter((s) => s.active !== false).map((s) => `<button data-store="${A.esc(s.store_code)}" class="${s.store_code === C.store ? "active" : ""}">${A.esc(s.name)}</button>`).join("")}</div>
        <div class="seg sub" id="cSubSeg">${subs.map(([k, l]) => `<button data-sub="${k}" class="${k === C.sub ? "active" : ""}">${l}</button>`).join("")}</div>
      </div>
    </div>
    <div id="cBody"></div>`;
  ({ stock: renderStock, transfer: renderTransfer, sales: renderSales, count: renderCount, history: renderHistory, map: renderMap })[C.sub]();
}

/* ---------- 재고현황 ---------- */
function renderStock() {
  const lots = C.d.lots, sum = (a) => a.reduce((s, l) => s + l.qty, 0);
  const dated = lots.filter((l) => l.expiry_date !== UNKNOWN && l.qty > 0);
  const alert = dated.filter((l) => ["alert", "expired"].includes(A.status(l.expiry_date).key));
  const unknown = lots.filter((l) => l.expiry_date === UNKNOWN);
  const S = appliedSales(), last = S[S.length - 1];
  const endDed = lastDeductedEnd(), today = A.todayStr(), gap = endDed ? Math.max(0, daysBetween(endDed, today)) : null;
  const neg = C.d.bases.filter((b) => sum(lots.filter((l) => l.base_code === b.base_code)) < 0);

  let html = `<div class="kpis">
    <div class="kpi main"><div class="label">위탁 재고</div><div class="value">${A.fmt(sum(lots))}<small>포</small></div><div class="foot">${C.d.bases.length}개 기준상품</div></div>
    <div class="kpi red"><div class="label">임박 · 경과</div><div class="value">${A.fmt(sum(alert))}<small>포</small></div><div class="foot">D-${A.cfg.ALERT_DAYS} 이내 · ${alert.length}개 로트</div></div>
    <div class="kpi gray"><div class="label">소비기한 미확인</div><div class="value">${A.fmt(sum(unknown))}<small>포</small></div><div class="foot">실사에서 소비기한을 확인하세요</div></div>
    <div class="kpi"><div class="label">최근 정산</div><div class="value">${last ? A.fmt(last.pay) : "–"}<small>원</small></div><div class="foot">${last ? `${last.month} 지급액 · 판매 ${A.fmt(last.total_ea)}포` : "정산서 없음"}</div></div>
  </div>`;
  if (!endDed) html += `<div class="banner c-note">재고 차감에 반영된 정산서가 아직 없습니다. 장부재고는 이관 · 실사까지만 반영된 값입니다. <b>매장 실사</b>로 기초재고를 먼저 맞추세요.</div>`;
  else if (gap > 0) html += `<div class="banner c-note">장부재고는 <b>${endDed}</b>까지 판매만 반영돼 있습니다. 그 뒤 ${gap}일치 판매는 직전 일평균으로 빼서 <b>추정 현재고</b>로 보여줍니다.</div>`;
  if (neg.length) html += `<div class="banner c-bad">${neg.map((b) => A.esc(b.name)).join(", ")} 장부재고가 마이너스입니다. 이관 누락이나 기초재고 미입력일 가능성이 큽니다. 실사로 맞추세요.</div>`;

  html += `<div class="groups">`;
  for (const b of C.d.bases) {
    const bl = lots.filter((l) => l.base_code === b.base_code && l.qty !== 0).sort((a, z) => a.expiry_date.localeCompare(z.expiry_date));
    const total = sum(bl), r = salesRate(b.base_code);
    const est = r && gap ? total - r.rate * gap : total;
    const cover = r && r.rate > 0 ? est / r.rate : null;
    let chip = `<span class="chip ok">정상</span>`;
    if (!bl.length && !r) chip = `<span class="chip expired">거래 없음</span>`;
    else if (est < 0) chip = `<span class="chip alert">재고 확인</span>`;
    else if (cover != null && cover < 7) chip = `<span class="chip alert">발주 필요</span>`;
    else if (cover != null && cover < 14) chip = `<span class="chip warn">주의</span>`;
    const max = Math.max(1, ...bl.map((l) => Math.abs(l.qty)));
    html += `<section class="group">
      <div class="g-head c-g-head">
        <div class="g-title"><div class="g-name">${A.esc(b.name)} <span class="g-code">${A.esc(b.base_code)}</span></div>
          <div class="g-full">${r ? `일평균 ${(Math.round(r.rate * 10) / 10).toLocaleString("ko-KR")}포 (${r.month} 기준)` : "판매 기록 없음"}${cover != null ? ` · 소진까지 약 ${Math.max(0, Math.round(cover))}일` : ""}</div></div>
        <div class="g-flags">${chip}</div>
        <div class="g-total"><b class="${total < 0 ? "minus" : ""}">${A.fmt(total)}<small>포</small></b><div>${r && gap ? `추정 현재고 ${A.fmt(Math.round(est))}포` : `로트 ${bl.length}개`}</div></div>
      </div>
      ${bl.length ? `<table class="lots"><thead><tr><th>소비기한</th><th>상태</th><th class="col-share" style="width:30%">비중</th><th class="num">재고</th></tr></thead><tbody>
        ${bl.map((l) => { const st = l.expiry_date === UNKNOWN ? "unknown" : A.status(l.expiry_date).key; return `<tr class="st-${st}">
          <td class="exp">${expHtml(l.expiry_date)}</td><td>${expChip(l.expiry_date)}</td>
          <td class="col-share"><div class="share"><i style="width:${Math.round((Math.abs(l.qty) / max) * 100)}%"></i></div></td>
          <td class="qty ${l.qty < 0 ? "minus" : ""}">${A.fmt(l.qty)}<small>포</small></td></tr>`; }).join("")}
      </tbody></table>` : ""}
    </section>`;
  }
  $("#cBody").innerHTML = html + `</div>`;
}

/* ---------- 이관 ---------- */
function renderTransfer() {
  if (!C.xfer) C.xfer = { date: A.todayStr(), memo: "", deduct: true, rows: [{ code: "", exp: "", boxes: 1 }] };
  const X = C.xfer, sname = C.d.stores.find((s) => s.store_code === C.store)?.name;
  const prods = C.d.products.filter((p) => p.base_code && p.box_qty).sort((a, b) => (a.name || "").localeCompare(b.name || "", "ko", { numeric: true }));
  const wh = A.state.lots;
  let total = 0;
  const rowsHtml = X.rows.map((r, i) => {
    const p = prods.find((x) => x.product_code === r.code);
    const lots = wh.filter((l) => l.product_code === r.code && l.qty > 0).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
    const ea = p ? (Number(r.boxes) || 0) * p.box_qty : 0; total += ea;
    const expOpts = `<option value="">${X.deduct ? "자동 (빠른 소비기한부터)" : "소비기한 미확인"}</option>` +
      lots.map((l) => { const st = A.status(l.expiry_date); return `<option value="${l.expiry_date}" ${r.exp === l.expiry_date ? "selected" : ""}>${l.expiry_date} · 창고 ${A.fmt(l.qty)}박스 · ${A.dday(st.d)}</option>`; }).join("");
    return `<tr data-i="${i}">
      <td><select data-f="code"><option value="">— 품목코드 —</option>${prods.map((x) => `<option value="${x.product_code}" ${x.product_code === r.code ? "selected" : ""}>${x.product_code} · ${A.esc(x.name)} (${x.box_qty}포)</option>`).join("")}</select></td>
      <td><select data-f="exp" ${p ? "" : "disabled"}>${expOpts}</select>${X.deduct && p && !lots.length ? `<div class="small minus">창고 재고 없음</div>` : ""}</td>
      <td class="num"><input type="number" min="1" step="1" data-f="boxes" value="${A.esc(r.boxes)}" style="width:80px"></td>
      <td class="num strong">${p ? `${A.fmt(ea)}포` : ""}</td>
      <td>${p ? A.esc(baseName(p.base_code)) : ""}</td>
      <td class="num">${X.rows.length > 1 ? `<button class="btn sm ghost" data-del="${i}">삭제</button>` : ""}</td></tr>`;
  }).join("");
  $("#cBody").innerHTML = `<div class="card">
    <h3>창고 → ${A.esc(sname)} 이관</h3>
    <p class="muted small">박스 그대로 입력하면 박스입수만큼 포로 환산돼 매장 재고에 들어갑니다. 소비기한을 고르면 그 자식코드에서, 비우면 빠른 소비기한부터 창고 재고를 차감합니다.</p>
    <div class="row gap wrap c-form">
      <label class="small">일자 <input type="date" id="xDate" value="${X.date}"></label>
      <label class="small">메모 <input id="xMemo" value="${A.esc(X.memo)}" placeholder="예: 12/7 정기 입고"></label>
      <label class="check"><input type="checkbox" id="xDeduct" ${X.deduct ? "checked" : ""}> 창고(A완제품창고) 재고에서 차감</label>
    </div>
    <div class="scroll"><table class="grid"><thead><tr><th>품목코드</th><th>소비기한 (창고 로트)</th><th class="num">박스</th><th class="num">매장 입고</th><th>기준상품</th><th></th></tr></thead><tbody>${rowsHtml}</tbody></table></div>
    <div class="row between wrap actions">
      <button class="btn ghost" id="xAdd">+ 행 추가</button>
      <div class="row gap"><span class="strong">합계 ${A.fmt(total)}포</span><button class="btn primary" id="xApply">이관 반영</button></div>
    </div>
    ${X.deduct ? "" : `<p class="small muted">창고 차감 없이 매장 재고만 늘립니다. 다른 창고에서 직접 보낸 물량이나 기존 매장 재고를 등록할 때 쓰세요.</p>`}
  </div>`;
  const body = $("#cBody");
  body.querySelector("tbody").addEventListener("change", (e) => {
    const tr = e.target.closest("tr"), i = +tr.dataset.i, f = e.target.dataset.f; if (!f) return;
    X.rows[i][f] = e.target.value; if (f === "code") X.rows[i].exp = ""; setTimeout(renderTransfer); // 포커스 이동 중 다시 그리지 않도록
  });
  body.querySelector("tbody").addEventListener("click", (e) => { const d = e.target.closest("[data-del]")?.dataset.del; if (d != null) { X.rows.splice(+d, 1); renderTransfer(); } });
  $("#xAdd").addEventListener("click", () => { X.rows.push({ code: "", exp: "", boxes: 1 }); renderTransfer(); });
  $("#xDate").addEventListener("change", (e) => (X.date = e.target.value));
  $("#xMemo").addEventListener("input", (e) => (X.memo = e.target.value));
  $("#xDeduct").addEventListener("change", (e) => { X.deduct = e.target.checked; renderTransfer(); });
  $("#xApply").addEventListener("click", async () => {
    const rows = X.rows.filter((r) => r.code).map((r, i) => ({ row: i + 1, product_code: r.code, expiry_date: r.exp || null, boxes: parseInt(r.boxes, 10), deduct: X.deduct }));
    if (!rows.length) return A.toast("품목코드를 고르세요", true);
    if (!confirm(`${sname}에 ${rows.length}행 · ${A.fmt(total)}포 이관합니다.${X.deduct ? "\n창고 재고에서 박스가 차감됩니다." : ""}`)) return;
    try {
      const r = await A.getApi().cTransfer(C.store, X.date, X.memo, rows);
      A.toast(`이관 완료 · #${r.batch_id} · ${A.fmt(r.total_ea)}포`); C.xfer = null; C.sub = "stock";
      await A.refresh(); await load();
    } catch (e) { A.toast(e.message, true); }
  });
}

/* ---------- 정산서 ---------- */
function parseSettlement(buf) {
  const wb = XLSX.read(buf, { type: "array" }), ws = wb.Sheets[wb.SheetNames[0]];
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: "" });
  let period = "", store = "", hi = -1;
  aoa.forEach((r, i) => {
    r.forEach((v, j) => { if (String(v).trim() === "기간") period = String(r[j + 1] || ""); if (String(v).trim() === "판매지점") store = String(r[j + 1] || ""); });
    if (hi < 0 && r.some((v) => String(v).trim() === "품목명") && r.some((v) => String(v).trim() === "수량")) hi = i;
  });
  if (hi < 0) throw new Error("정산서 형식이 아닙니다 (품목명 · 수량 열을 찾지 못함)");
  const H = aoa[hi].map((h) => String(h).replace(/\s/g, "")), col = (n) => H.findIndex((h) => h.startsWith(n));
  const c = { name: col("품목명"), unit: col("단위"), price: col("판매단가"), qty: col("수량"), rate: col("수수료율"), amount: col("매출액"), fee: col("판매수수료"), pay: col("지급액") };
  const num = (v) => Number(String(v ?? "").replace(/,/g, "")) || 0, lines = [];
  for (let i = hi + 1; i < aoa.length; i++) {
    const r = aoa[i], name = String(r[c.name] ?? "").trim();
    if (!name || /공급자계|합계/.test(name)) continue;
    lines.push({ item_name: name, unit: String(r[c.unit] ?? "").trim(), price: num(r[c.price]), qty: num(r[c.qty]), rate: num(r[c.rate]), amount: num(r[c.amount]), fee: num(r[c.fee]), pay: num(r[c.pay]) });
  }
  const m = period.match(/(\d{4})(\d{2})\d{2}/);
  return { period, store, month: m ? `${m[1]}-${m[2]}` : A.todayStr().slice(0, 7), lines };
}

function renderSales() {
  const P = C.sales, sname = C.d.stores.find((s) => s.store_code === C.store)?.name;
  let html = `<div class="card">
    <h3>${A.esc(sname)} 정산서 업로드</h3>
    <p class="muted small">로컬푸드 '공급자별 영업집계' 엑셀을 그대로 올리세요. 품목별 판매수량을 포로 바꿔 소비기한 빠른 로트부터 차감합니다. 같은 매장 · 같은 달은 한 번만 반영됩니다.</p>
    <label class="drop" id="cDrop"><input type="file" id="cFile" accept=".xlsx,.xls" hidden><strong>정산서 엑셀을 끌어다 놓거나 클릭해서 선택</strong><span class="muted small">공급자별 영업집계 (.xlsx)</span></label>
  </div>`;
  if (P) {
    const lines = P.lines.map((l) => { const mp = mapOf(l.item_name, l.unit); const ea = mp ? Math.round(l.qty * mp.per_ea) : null; return { ...l, mp, ea, unitPrice: mp ? l.price / mp.per_ea : null }; });
    const unmapped = lines.filter((l) => !l.mp).length;
    const dup = C.d.batches.some((b) => b.kind === "sales" && b.status === "applied" && b.month === P.month);
    const storeMismatch = P.store && !P.store.includes(sname) && !sname.includes(P.store);
    const tot = lines.reduce((a, l) => ({ ea: a.ea + (l.ea || 0), amount: a.amount + l.amount, fee: a.fee + l.fee, pay: a.pay + l.pay }), { ea: 0, amount: 0, fee: 0, pay: 0 });
    const perBase = new Map(); lines.forEach((l) => l.mp && perBase.set(l.mp.base_code, (perBase.get(l.mp.base_code) || 0) + l.ea));
    const baseOpts = (sel) => `<option value="">— 기준상품 —</option>` + C.d.bases.map((b) => `<option value="${b.base_code}" ${b.base_code === sel ? "selected" : ""}>${A.esc(b.name)}</option>`).join("");
    html += `<div class="card flush">
      <div class="card-head row between wrap gap">
        <h3>${A.esc(P.fileName)} <span class="muted small">${A.esc(P.store)} · ${A.esc(P.period)}</span></h3>
        <div class="pills"><span class="badge info">${lines.length}개 품목</span><span class="badge ${unmapped ? "err" : "ok"}">환산 필요 ${unmapped}</span><span class="badge info">판매 ${A.fmt(tot.ea)}포</span></div>
      </div>
      ${storeMismatch ? `<div class="banner c-bad">정산서의 판매지점(${A.esc(P.store)})이 선택한 매장(${A.esc(sname)})과 다릅니다. 위에서 매장을 바꾸세요.</div>` : ""}
      ${dup ? `<div class="banner c-bad">${P.month}월 정산서가 이미 반영돼 있습니다. 다시 올리려면 <b>이력 · 월 정산</b>에서 먼저 되돌리세요.</div>` : ""}
      <div class="scroll"><table class="grid"><thead><tr><th>품목명</th><th>단위</th><th class="num">판매단가</th><th class="num">수량</th><th>기준상품</th><th class="num">포/단위</th><th class="num">판매 포</th><th class="num">포당 단가</th><th class="num">매출액</th><th class="num">수수료</th><th class="num">지급액</th><th></th></tr></thead><tbody>
      ${lines.map((l, i) => { const bp = C.d.bases.find((b) => b.base_code === l.mp?.base_code)?.unit_price; const off = bp && l.unitPrice && Math.abs(l.unitPrice - bp) / bp > 0.05;
        return `<tr class="${l.mp ? (off || l.mp.note?.startsWith("확인") ? "row-warn" : "") : "row-error"}" data-i="${i}">
        <td class="strong">${A.esc(l.item_name)}</td><td>${A.esc(l.unit)}</td><td class="num">${A.fmt(l.price)}</td><td class="num">${A.fmt(l.qty)}</td>
        <td><select data-f="base">${baseOpts(l.mp?.base_code)}</select></td>
        <td class="num"><input type="number" min="1" step="1" data-f="per" value="${l.mp?.per_ea ?? ""}" style="width:70px"></td>
        <td class="num big">${l.ea == null ? "" : A.fmt(l.ea)}</td><td class="num ${off ? "minus" : ""}">${l.unitPrice ? A.fmt(Math.round(l.unitPrice)) : ""}</td>
        <td class="num">${A.fmt(l.amount)}</td><td class="num">${A.fmt(l.fee)}</td><td class="num">${A.fmt(l.pay)}</td>
        <td class="small muted">${l.mp ? A.esc(l.mp.note || "") : '<span class="badge err">기준상품 · 포수 지정</span>'}</td></tr>`; }).join("")}
      <tr class="c-total"><td colspan="6">합계</td><td class="num">${A.fmt(tot.ea)}</td><td></td><td class="num">${A.fmt(tot.amount)}</td><td class="num">${A.fmt(tot.fee)}</td><td class="num">${A.fmt(tot.pay)}</td><td></td></tr>
      </tbody></table></div>
      <div class="c-pad">
        <p class="small muted">기준상품별 차감: ${[...perBase].map(([b, ea]) => `<b>${A.esc(baseName(b))}</b> ${A.fmt(ea)}포`).join(" · ") || "–"}. 포당 단가가 기준 판매가와 5% 넘게 다르면 빨갛게 표시됩니다. 환산을 고치면 다음 달부터 자동 적용됩니다.</p>
        <div class="row between wrap actions">
          <div class="row gap wrap">
            <label class="small">정산월 <input type="month" id="sMonth" value="${P.month}"></label>
            <label class="check"><input type="checkbox" id="sDeduct" ${P.deduct ? "checked" : ""}> 매장 재고에서 차감</label>
            <span class="small muted">${P.deduct ? "" : "실적만 기록합니다 (시스템 시작 전 과거 월)."}</span>
          </div>
          <div class="row gap"><button class="btn ghost" id="sCancel">취소</button><button class="btn primary" id="sApply" ${unmapped || dup ? "disabled" : ""}>정산서 반영</button></div>
        </div>
      </div>
    </div>`;
    $("#cBody").innerHTML = html;
    $("#cBody").querySelector("tbody").addEventListener("change", async (e) => {
      const tr = e.target.closest("tr[data-i]"); if (!tr) return;
      const l = lines[+tr.dataset.i], base = tr.querySelector('[data-f="base"]').value, per = parseInt(tr.querySelector('[data-f="per"]').value, 10);
      if (!base || !per) return;
      try { await A.getApi().cSaveMap({ item_name: l.item_name, unit: l.unit, base_code: base, per_ea: per, note: l.mp?.note ?? null }); C.d = await A.getApi().cLoad(C.store); renderSales(); A.toast(`${l.item_name} ${l.unit} = ${per}포 저장`); }
      catch (err) { A.toast(err.message, true); }
    });
    $("#sMonth").addEventListener("change", (e) => { P.month = e.target.value; renderSales(); });
    $("#sDeduct").addEventListener("change", (e) => { P.deduct = e.target.checked; renderSales(); });
    $("#sCancel").addEventListener("click", () => { C.sales = null; renderSales(); });
    $("#sApply").addEventListener("click", async () => {
      if (!confirm(`${sname} ${P.month}월 정산서를 반영합니다.\n판매 ${A.fmt(tot.ea)}포${P.deduct ? " 를 매장 재고에서 차감합니다." : " (재고 차감 없음)"}`)) return;
      try {
        const r = await A.getApi().cSales(C.store, P.month, P.period, P.fileName, P.hash, P.deduct, P.lines);
        A.toast(`정산서 반영 · #${r.batch_id} · ${A.fmt(r.total_ea)}포`); C.sales = null; C.sub = "stock"; await load();
      } catch (err) { A.toast(err.message, true); }
    });
  } else $("#cBody").innerHTML = html;
  const dz = $("#cDrop"), onFile = async (f) => {
    if (!f) return;
    try { const buf = await f.arrayBuffer(); C.sales = { ...parseSettlement(buf), fileName: f.name, hash: await A.sha256(buf), deduct: true }; renderSales(); }
    catch (err) { A.toast("정산서를 읽을 수 없습니다: " + err.message, true); }
  };
  $("#cFile").addEventListener("change", (e) => onFile(e.target.files[0]));
  dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
  dz.addEventListener("dragleave", () => dz.classList.remove("over"));
  dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); onFile(e.dataTransfer.files[0]); });
}

/* ---------- 실사 ---------- */
function renderCount() {
  const sname = C.d.stores.find((s) => s.store_code === C.store)?.name;
  const html = C.d.bases.map((b) => {
    const bl = C.d.lots.filter((l) => l.base_code === b.base_code && l.qty !== 0).sort((a, z) => a.expiry_date.localeCompare(z.expiry_date));
    const total = bl.reduce((a, l) => a + l.qty, 0);
    return `<section class="group" data-base="${b.base_code}">
      <div class="g-head c-g-head"><div class="g-title"><div class="g-name">${A.esc(b.name)}</div><div class="g-full">장부 ${A.fmt(total)}포 · 로트 ${bl.length}개</div></div>
        <div class="g-total"><label class="small">총량만 알 때 <input type="number" min="0" step="1" data-total placeholder="${A.fmt(total).replace(/,/g, "")}" style="width:100px"> 포</label></div></div>
      <table class="lots"><thead><tr><th>소비기한</th><th>상태</th><th class="num">장부</th><th class="num">실사 (포)</th></tr></thead><tbody>
        ${bl.map((l) => `<tr><td class="exp">${expHtml(l.expiry_date)}</td><td>${expChip(l.expiry_date)}</td><td class="qty">${A.fmt(l.qty)}<small>포</small></td>
          <td class="num"><input type="number" min="0" step="1" data-exp="${l.expiry_date}" data-cur="${l.qty}" placeholder="${l.qty}" style="width:100px"></td></tr>`).join("")}
        <tr><td colspan="2"><input type="date" data-newexp title="새 소비기한"> <span class="small muted">새 소비기한</span></td><td></td>
          <td class="num"><input type="number" min="0" step="1" data-newqty style="width:100px"></td></tr>
      </tbody></table></section>`;
  }).join("");
  $("#cBody").innerHTML = `<div class="card"><h3>${A.esc(sname)} 매장 실사</h3>
    <p class="muted small">센 수량만 입력하세요. 비운 칸은 그대로 둡니다. 소비기한별로 세면 로트별로 맞추고, <b>총량만 알 때</b>에 넣으면 상품 합계를 그 수량으로 맞추고 차이는 '소비기한 미확인'에 반영합니다. 첫 실사가 곧 <b>기초재고</b>입니다.</p>
    <div class="row gap wrap c-form"><label class="small">실사일 <input type="date" id="kDate" value="${A.todayStr()}"></label><label class="small">메모 <input id="kMemo" placeholder="예: 12월 기초재고"></label></div></div>
    <div class="groups">${html}</div>
    <div class="row between actions"><span></span><button class="btn primary" id="kApply">실사 반영</button></div>`;
  $("#kApply").addEventListener("click", async () => {
    const rows = [], totals = [];
    document.querySelectorAll("#cBody [data-base]").forEach((sec) => {
      const base = sec.dataset.base;
      sec.querySelectorAll("[data-exp]").forEach((i) => { if (i.value !== "" && +i.value !== +i.dataset.cur) rows.push({ base_code: base, expiry_date: i.dataset.exp, qty: +i.value }); });
      const ne = sec.querySelector("[data-newexp]").value, nq = sec.querySelector("[data-newqty]").value;
      if (ne && nq !== "") rows.push({ base_code: base, expiry_date: ne, qty: +nq });
      const t = sec.querySelector("[data-total]").value; if (t !== "") totals.push({ base_code: base, expiry_date: null, qty: +t });
    });
    const all = rows.concat(totals);
    if (!all.length) return A.toast("바뀐 수량이 없습니다", true);
    if (!confirm(`${sname} 실사 ${all.length}건을 반영합니다.`)) return;
    try { const r = await A.getApi().cCount(C.store, $("#kDate").value, $("#kMemo").value, all); A.toast(`실사 반영 · #${r.batch_id} · 증감 ${r.total_ea > 0 ? "+" : ""}${A.fmt(r.total_ea)}포`); C.sub = "stock"; await load(); }
    catch (e) { A.toast(e.message, true); }
  });
}

/* ---------- 이력 · 월 정산 ---------- */
async function renderHistory() {
  const B = C.d.batches;
  const S = appliedSales();
  const bases = C.d.bases;
  const monthRows = S.slice().reverse().map((b) => {
    const L = linesOf(b.id), by = (code) => L.filter((l) => l.base_code === code).reduce((a, l) => a + (l.ea || 0), 0);
    return `<tr><td class="strong">${b.month}</td>${bases.map((x) => `<td class="num">${A.fmt(by(x.base_code))}</td>`).join("")}<td class="num big">${A.fmt(b.total_ea)}</td>
      <td class="num">${A.fmt(b.amount)}</td><td class="num">${A.fmt(b.fee)}</td><td class="num strong">${A.fmt(b.pay)}</td><td>${b.deduct ? '<span class="badge ok">차감</span>' : '<span class="badge expired">실적만</span>'}</td></tr>`;
  }).join("");
  $("#cBody").innerHTML = `<div class="card flush"><div class="card-head row between"><h3>월 정산 요약 (포)</h3><button class="btn" id="hExport">엑셀 다운로드</button></div>
      <div class="scroll"><table class="grid"><thead><tr><th>정산월</th>${bases.map((b) => `<th class="num">${A.esc(b.name)}</th>`).join("")}<th class="num">판매 합계</th><th class="num">매출액</th><th class="num">수수료</th><th class="num">지급액</th><th>재고</th></tr></thead>
      <tbody>${monthRows || `<tr><td colspan="${bases.length + 6}" class="empty">반영된 정산서가 없습니다</td></tr>`}</tbody></table></div></div>
    <div class="card flush"><div class="card-head"><h3>처리 이력</h3></div>
      <div class="scroll short"><table class="grid" id="cBatchTable"><thead><tr><th>#</th><th>일자</th><th>구분</th><th>내용</th><th class="num">포</th><th>상태</th><th></th></tr></thead><tbody>
      ${B.map((b) => `<tr class="clickable ${C.selBatch === b.id ? "selected" : ""}" data-b="${b.id}"><td>${b.id}</td><td>${A.esc(b.biz_date || "")}</td>
        <td><span class="badge ${b.kind === "sales" ? "alert" : b.kind === "transfer" ? "ok" : "info"}">${KIND[b.kind]}</span></td><td>${A.esc(b.title || "")}${b.file_name ? ` <span class="small muted">${A.esc(b.file_name)}</span>` : ""}</td>
        <td class="num">${A.fmt(b.total_ea)}</td><td>${b.status === "reverted" ? '<span class="badge expired">취소됨</span>' : '<span class="badge ok">반영</span>'}</td>
        <td class="num">${b.status === "applied" ? `<button class="btn sm danger" data-revert="${b.id}">되돌리기</button>` : ""}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">처리 이력이 없습니다</td></tr>`}
      </tbody></table></div></div>
    <div class="card flush ${C.selBatch ? "" : "hidden"}"><div class="card-head"><h3>#${C.selBatch ?? ""} 상세</h3></div>
      <div class="scroll"><table class="grid"><thead><tr><th>기준상품</th><th>소비기한</th><th class="num">증감 (포)</th><th>메모</th></tr></thead><tbody>
      ${C.mv.map((m) => `<tr><td class="strong">${A.esc(baseName(m.base_code))}</td><td>${expHtml(m.expiry_date || "")}</td><td class="num big ${m.qty > 0 ? "plus" : "minus"}">${m.qty > 0 ? "+" : ""}${A.fmt(m.qty)}</td><td class="small muted">${A.esc(m.memo)}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">재고 변동 없음 (실적만 기록)</td></tr>`}
      </tbody></table></div></div>`;
  $("#cBatchTable").addEventListener("click", async (e) => {
    const rv = e.target.closest("[data-revert]")?.dataset.revert;
    if (rv) {
      if (!confirm(`#${rv} 처리를 되돌립니다. 이관이면 창고 박스도 원래대로 돌아갑니다.`)) return;
      try { await A.getApi().cRevert(+rv); A.toast(`#${rv} 되돌림 완료`); await A.refresh(); await load(); } catch (err) { A.toast(err.message, true); }
      return;
    }
    const id = +e.target.closest("[data-b]")?.dataset.b; if (!id) return;
    C.selBatch = C.selBatch === id ? null : id; C.mv = C.selBatch ? await A.getApi().cMovements(id) : []; renderHistory();
  });
  $("#hExport").addEventListener("click", () => {
    const sname = C.d.stores.find((s) => s.store_code === C.store)?.name;
    const sum = S.map((b) => { const L = linesOf(b.id), o = { 정산월: b.month }; bases.forEach((x) => (o[`${x.name}(포)`] = L.filter((l) => l.base_code === x.base_code).reduce((a, l) => a + (l.ea || 0), 0))); return Object.assign(o, { "판매 합계(포)": b.total_ea, 매출액: b.amount, 수수료: b.fee, 지급액: b.pay, 재고차감: b.deduct ? "Y" : "N" }); });
    const det = S.flatMap((b) => linesOf(b.id).map((l) => ({ 정산월: b.month, 품목명: l.item_name, 단위: l.unit, 판매단가: l.price, 수량: l.qty, 기준상품: baseName(l.base_code), "포/단위": l.per_ea, "판매(포)": l.ea, 매출액: l.amount, 수수료: l.fee, 지급액: l.pay })));
    const stock = C.d.lots.filter((l) => l.qty).map((l) => ({ 기준상품: baseName(l.base_code), 소비기한: l.expiry_date === UNKNOWN ? "미확인" : l.expiry_date, "재고(포)": l.qty }));
    A.downloadXlsx([["월정산", sum], ["정산상세", det], ["현재고", stock]], `로컬푸드_${sname}_위탁재고_${A.todayStr()}.xlsx`);
  });
}

/* ---------- 환산 기준 ---------- */
function renderMap() {
  const baseOpts = (sel, blank = "— 없음 —") => `<option value="">${blank}</option>` + C.d.bases.map((b) => `<option value="${b.base_code}" ${b.base_code === sel ? "selected" : ""}>${A.esc(b.name)}</option>`).join("");
  $("#cBody").innerHTML = `
    <div class="card flush"><div class="card-head"><h3>기준상품 (포 단위로 합산)</h3></div>
      <table class="grid"><thead><tr><th>코드</th><th>기준상품</th><th class="num">기준 판매가 (원/포)</th></tr></thead><tbody>
      ${C.d.bases.map((b) => `<tr><td><span class="g-code">${A.esc(b.base_code)}</span></td><td class="strong">${A.esc(b.name)}</td><td class="num">${A.fmt(b.unit_price)}</td></tr>`).join("")}</tbody></table>
      <form class="inline-form c-pad" id="mBase"><input id="mbCode" placeholder="코드 (예: KUJI)" required><input id="mbName" placeholder="기준상품명 (예: 꾸지뽕 스파우트 80ML)" required><input id="mbPrice" type="number" placeholder="판매가(원/포)"><button class="btn primary">추가</button></form></div>
    <div class="card flush"><div class="card-head"><h3>정산서 품목 → 포 환산</h3></div>
      <p class="small muted c-pad">로컬푸드 정산서의 '1박스'는 <b>10포 팩</b>입니다 (80포 카톤 아님). 정산서 업로드 화면에서도 바로 고칠 수 있습니다.</p>
      <div class="scroll"><table class="grid" id="mMapTable"><thead><tr><th>정산서 품목명</th><th>단위</th><th>기준상품</th><th class="num">포/단위</th><th>메모</th><th></th></tr></thead><tbody>
      ${C.d.salesMap.map((m) => `<tr data-id="${m.id}"><td class="strong">${A.esc(m.item_name)}</td><td>${A.esc(m.unit)}</td><td><select data-f="base">${baseOpts(m.base_code)}</select></td>
        <td class="num"><input type="number" min="1" data-f="per" value="${m.per_ea}" style="width:70px"></td><td><input data-f="note" value="${A.esc(m.note || "")}" style="width:100%"></td>
        <td class="num"><button class="btn sm danger" data-del="${m.id}">삭제</button></td></tr>`).join("")}</tbody></table></div></div>
    <div class="card flush"><div class="card-head"><h3>품목코드 → 기준상품 (이관용)</h3></div>
      <p class="small muted c-pad">이관할 때 박스입수만큼 포로 바뀌어 이 기준상품 재고에 들어갑니다. 박스입수는 상품 마스터 값을 씁니다.</p>
      <div class="scroll"><table class="grid" id="mProdTable"><thead><tr><th>품목코드</th><th>관리명</th><th class="num">박스입수 (포)</th><th>기준상품</th></tr></thead><tbody>
      ${C.d.products.map((p) => `<tr><td><span class="g-code">${A.esc(p.product_code)}</span></td><td class="strong">${A.esc(p.name)}</td><td class="num">${A.fmt(p.box_qty)}</td>
        <td><select data-code="${A.esc(p.product_code)}">${baseOpts(p.base_code, "— 위탁 이관 안 함 —")}</select></td></tr>`).join("")}</tbody></table></div></div>`;
  const api = A.getApi(), reload = async (msg) => { C.d = await api.cLoad(C.store); renderMap(); if (msg) A.toast(msg); };
  $("#mBase").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = { base_code: $("#mbCode").value.trim().toUpperCase(), name: $("#mbName").value.trim(), unit_price: parseInt($("#mbPrice").value, 10) || null, sort: C.d.bases.length + 1 };
    try { await api.cAddBase(b); await reload(`${b.name} 추가됨`); } catch (err) { A.toast(err.message, true); }
  });
  $("#mMapTable").addEventListener("change", async (e) => {
    const tr = e.target.closest("tr[data-id]"), m = C.d.salesMap.find((x) => x.id === +tr.dataset.id);
    const row = { item_name: m.item_name, unit: m.unit, base_code: tr.querySelector('[data-f="base"]').value, per_ea: parseInt(tr.querySelector('[data-f="per"]').value, 10), note: tr.querySelector('[data-f="note"]').value || null };
    if (!row.base_code || !row.per_ea) return A.toast("기준상품과 포수를 모두 지정하세요", true);
    try { await api.cSaveMap(row); await reload("저장됨"); } catch (err) { A.toast(err.message, true); }
  });
  $("#mMapTable").addEventListener("click", async (e) => {
    const id = e.target.closest("[data-del]")?.dataset.del; if (!id) return;
    if (!confirm("이 환산 규칙을 삭제합니다.")) return;
    try { await api.cDeleteMap(+id); await reload("삭제됨"); } catch (err) { A.toast(err.message, true); }
  });
  $("#mProdTable").addEventListener("change", async (e) => {
    const code = e.target.dataset.code; if (!code) return;
    try { await api.cSetProductBase(code, e.target.value); await A.refresh(); await reload(`${code} 저장됨`); } catch (err) { A.toast(err.message, true); }
  });
}

/* ---------------- 연결 ---------------- */
function bind() {
  $("#consignRoot").addEventListener("click", (e) => {
    const s = e.target.closest("[data-store]")?.dataset.store;
    if (s && s !== C.store) { C.store = s; C.sales = null; C.xfer = null; C.selBatch = null; C.mv = []; load(); return; }
    const sub = e.target.closest("[data-sub]")?.dataset.sub;
    if (sub) { C.sub = sub; if (sub !== "history") { C.selBatch = null; C.mv = []; } render(); }
  });
}

window.Consign = {
  install(bridge) {
    A = bridge;
    installLocal(bridge.LocalApi); installSupa(bridge.SupaApi);
    bind();
  },
  show: load,
  engine: E,        // 테스트용
};
})();
