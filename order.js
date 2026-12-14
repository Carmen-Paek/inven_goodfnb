/* =========================================================
 * 발주 · 생산요청 — 발주 필요 상품 분석 + 생산요청서(발주서) 작성/출력/이력
 *   - 발주 필요: 소비기한 경과분을 뺀 가용재고 ÷ 최근 출고 일평균 → 남은 일수
 *                진행 중인 생산요청(입고 전)은 입고예정으로 더해서 판단
 *   - 품목 드롭다운: data/catalog.js (견적 시스템 제품 마스터에서 가져온 목록)
 *   - 저장: Supabase prod_orders 테이블(supabase/order.sql) → 없으면 이 브라우저(localStorage)
 *   app.js 가 window.Order.install(bridge) 로 연결
 * ========================================================= */
(() => {
"use strict";
let A;
const $ = (s) => document.querySelector(s);
const LS = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem("inv-po:" + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("inv-po:" + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};
const BASE_NAME = { BAEDORAJI: "배도라지", APPLE: "달콤사과", BORI: "보리보리", STICK: "진액스틱" };
const STATUS = { open: "진행중", done: "입고완료", cancel: "취소" };
const O = {
  sub: "need", loaded: false, store: "local", orders: [], out: null,
  prm: Object.assign({ days: 30, lead: 28, safety: 14, hideIdle: true }, LS.get("prm", {})),
  sel: new Set(), draft: null,
};

/* ---------------- 날짜 ---------------- */
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return iso(d); };
function dueDate(orderDate) {            // 발주일 + 4주, 주말이면 다음 월요일
  const d = new Date(addDays(orderDate, 28) + "T00:00:00");
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  return iso(d);
}
const won = (n) => (Math.round(+n || 0)).toLocaleString("ko-KR");
const int = (v) => { const n = Math.floor(+String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) && n > 0 ? n : 0; };

/* ---------------- 품목 목록 (견적 시스템 제품 마스터) ---------------- */
function catalog() {
  const c = LS.get("catalog", null) || window.PO_CATALOG || { items: [] };
  return { updated: c.updated || "", items: (c.items || []).filter((p) => p && p.name) };
}
function eaOf(item) {
  const m = String(item.name + " " + (item.spec || "")).match(/(\d+)\s*입/);
  if (m) return +m[1];
  const p = A.state.products.find((x) => x.product_code === item.code);
  return p?.box_qty || int(item.perBox) || 1;
}
/** 견적 시스템 백업(JSON)에서 제품 배열을 찾아 원가를 빼고 저장 */
function importCatalog(json) {
  let found = null;
  (function walk(v, depth) {
    if (found || depth > 6 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      if (v.length && v.every((x) => x && typeof x === "object" && "name" in x && ("perBox" in x || "barcode" in x || "spec" in x))) { found = v; return; }
      v.forEach((x) => walk(x, depth + 1));
    } else Object.values(v).forEach((x) => walk(x, depth + 1));
  })(json, 0);
  if (!found) throw new Error("파일에서 제품 목록을 찾지 못했습니다. 견적 시스템 → 공급사·기본값 → '백업 파일 내보내기'로 받은 파일인지 확인하세요.");
  const items = found.map((p) => ({ cat: p.cat || "", name: String(p.name || "").trim(), spec: p.spec || "", code: p.barcode || p.code || "", perBox: int(p.perBox) || 1 })).filter((p) => p.name);
  LS.set("catalog", { updated: A.todayStr(), items });
  return items.length;
}

/* ---------------- 저장소: Supabase prod_orders → 없으면 localStorage ---------------- */
async function loadOrders() {
  const api = A.getApi();
  if (api?.sb) {
    const r = await api.sb.from("prod_orders").select("*").order("created_at", { ascending: false }).limit(500);
    if (!r.error) { O.store = "db"; O.orders = r.data.map((x) => ({ ...x.data, id: x.id, status: x.status })); return; }
  }
  O.store = "local"; O.orders = LS.get("orders", []);
}
async function saveOrder(po) {
  const api = A.getApi();
  if (O.store === "db") {
    const row = { id: po.id, po_no: po.no, status: po.status, data: po, updated_at: new Date().toISOString() };
    const r = await api.sb.from("prod_orders").upsert(row);
    if (r.error) throw new Error(r.error.message);
  } else {
    const list = LS.get("orders", []); const i = list.findIndex((x) => x.id === po.id);
    if (i >= 0) list[i] = po; else list.unshift(po);
    LS.set("orders", list);
  }
  await loadOrders();
}
async function deleteOrder(id) {
  const api = A.getApi();
  if (O.store === "db") { const r = await api.sb.from("prod_orders").delete().eq("id", id); if (r.error) throw new Error(r.error.message); }
  else LS.set("orders", LS.get("orders", []).filter((x) => x.id !== id));
  await loadOrders();
}

/* ---------------- 출고 실적 ---------------- */
async function loadOut(days) {
  const since = addDays(A.todayStr(), -days), api = A.getApi(), rows = [];
  const skip = (ref, file) => /박스전환/.test(ref || "") || /박스전환/.test(file || "");
  if (api?.sb) {
    for (let from = 0; ; from += 1000) {
      const r = await api.sb.from("movements").select("qty,ref,created_at,lots!inner(product_code),uploads(status,file_name)")
        .eq("kind", "out").gte("created_at", since + "T00:00:00+09:00").order("id").range(from, from + 999);
      if (r.error) throw new Error(r.error.message);
      r.data.forEach((m) => { if (m.uploads?.status === "applied" && !skip(m.ref, m.uploads?.file_name)) rows.push({ code: m.lots.product_code, qty: -m.qty }); });
      if (r.data.length < 1000) break;
    }
  } else if (api?.db) {
    const lots = new Map(api.db.lots.map((l) => [l.id, l])), ups = new Map(api.db.uploads.map((u) => [u.id, u]));
    api.db.movements.filter((m) => m.kind === "out" && m.created_at.slice(0, 10) >= since).forEach((m) => {
      const u = ups.get(m.upload_id);
      if (u?.status === "applied" && !skip(m.ref, u.file_name)) rows.push({ code: lots.get(m.lot_id)?.product_code, qty: -m.qty });
    });
  }
  const by = {}; rows.forEach((r) => { by[r.code] = (by[r.code] || 0) + r.qty; });
  return by;
}

/* ---------------- 발주 필요 계산 ---------------- */
function incomingByCode() {
  const m = {};
  O.orders.filter((o) => o.status === "open").forEach((o) => (o.lines || []).forEach((l) => { if (l.code) m[l.code] = (m[l.code] || 0) + int(l.boxes); }));
  return m;
}
function analyze() {
  const { days, lead, safety } = O.prm, today = A.todayStr(), inc = incomingByCode();
  const rows = A.state.products.filter((p) => p.active !== false).map((p) => {
    const lots = A.state.lots.filter((l) => l.product_code === p.product_code && l.qty > 0);
    const usable = lots.filter((l) => l.expiry_date >= today).reduce((a, l) => a + l.qty, 0);
    const expired = lots.filter((l) => l.expiry_date < today).reduce((a, l) => a + l.qty, 0);
    const soon = lots.filter((l) => l.expiry_date >= today && A.status(l.expiry_date).key === "alert").reduce((a, l) => a + l.qty, 0);
    const out = O.out?.[p.product_code] || 0, daily = out / days, incoming = inc[p.product_code] || 0;
    const coverNow = daily > 0 ? usable / daily : null, coverAll = daily > 0 ? (usable + incoming) / daily : null;
    let st = "idle", need = 0;
    if (daily > 0) {
      st = coverAll < lead ? "urgent" : coverAll < lead + safety ? "need" : "ok";
      if (st !== "ok") need = Math.max(0, Math.ceil(daily * (lead + safety) - usable - incoming));
    }
    return { p, code: p.product_code, base: p.base_code || "", ea: p.box_qty || 1, usable, expired, soon, out, daily, incoming, coverNow, coverAll, st, need };
  });
  return rows;
}
const ST_CHIP = { urgent: ["alert", "긴급"], need: ["warn", "발주 필요"], ok: ["ok", "여유"], idle: ["expired", "출고 없음"] };
const dayTxt = (v) => (v == null ? "–" : v >= 999 ? "999+" : v.toFixed(v < 10 ? 1 : 0));

/* ---------------- 화면 ---------------- */
async function show() {
  const root = $("#orderRoot");
  if (!O.loaded) {
    root.innerHTML = `<div class="card empty">불러오는 중…</div>`;
    try { await loadOrders(); O.out = await loadOut(O.prm.days); O.loaded = true; }
    catch (e) { root.innerHTML = `<div class="card empty">불러오기 실패: ${A.esc(e.message)}</div>`; return; }
  }
  if (!O.draft) O.draft = LS.get("draft", null) || newDraft();
  render();
}
async function reloadOut() { O.out = await loadOut(O.prm.days); render(); }

function render() {
  const subs = [["need", "발주 필요 상품"], ["po", "생산요청서 작성"], ["list", "요청 이력"]];
  $("#orderRoot").innerHTML = `
    <div class="card c-head"><div class="row between wrap gap">
      <div class="seg sub">${subs.map(([k, l]) => `<button data-osub="${k}" class="${k === O.sub ? "active" : ""}">${l}</button>`).join("")}</div>
      <span class="muted small">${O.store === "db" ? "요청 이력: 운영 DB 저장 (팀 공유)" : "요청 이력: 이 브라우저에만 저장 · supabase/order.sql 실행 시 팀 공유"}</span>
    </div></div>
    <div id="oBody"></div>`;
  ({ need: renderNeed, po: renderPo, list: renderList })[O.sub]();
}

/* ---------- 1) 발주 필요 상품 ---------- */
function renderNeed() {
  const rows = analyze(), { days, lead, safety, hideIdle } = O.prm;
  const urgent = rows.filter((r) => r.st === "urgent"), need = rows.filter((r) => r.st === "need");
  const openPo = O.orders.filter((o) => o.status === "open");
  const expired = rows.reduce((a, r) => a + r.expired, 0);
  const groups = {}; rows.forEach((r) => (groups[r.base || "ZZ"] ||= []).push(r));
  const order = ["BAEDORAJI", "APPLE", "BORI", "STICK"];
  const keys = Object.keys(groups).sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99));

  let html = `<div class="kpis">
    <div class="kpi red"><div class="label">긴급</div><div class="value">${urgent.length}<small>개</small></div><div class="foot">입고예정 포함해도 리드타임(${lead}일) 전에 소진</div></div>
    <div class="kpi amber"><div class="label">발주 필요</div><div class="value">${need.length}<small>개</small></div><div class="foot">목표 ${lead + safety}일치(리드타임+안전재고) 미만</div></div>
    <div class="kpi main"><div class="label">진행 중 생산요청</div><div class="value">${openPo.length}<small>건</small></div><div class="foot">입고완료 전이면 입고예정으로 계산</div></div>
    <div class="kpi gray"><div class="label">소비기한 경과 재고</div><div class="value">${A.fmt(expired)}<small>박스</small></div><div class="foot">가용재고에서 제외</div></div>
  </div>
  <div class="card c-pad"><div class="row wrap gap c-form">
    <label>출고 분석 기간(일)<input type="number" min="7" max="180" data-prm="days" value="${days}" /></label>
    <label>생산 리드타임(일)<input type="number" min="0" max="180" data-prm="lead" value="${lead}" /></label>
    <label>안전재고(일)<input type="number" min="0" max="180" data-prm="safety" value="${safety}" /></label>
    <label class="check"><input type="checkbox" data-prm="hideIdle" ${hideIdle ? "checked" : ""} /> 출고 없는 상품 숨기기</label>
    <span class="spacer"></span>
    <button class="btn" data-oact="export-need">엑셀 다운로드</button>
    <button class="btn primary" data-oact="to-po" ${O.sel.size ? "" : "disabled"}>선택 ${O.sel.size}개로 생산요청서 작성 →</button>
  </div>
  <p class="muted small" style="margin:8px 0 0">일평균 = 최근 ${days}일 출고(박스전환·취소 제외) ÷ ${days}. 남은 일수 = 가용재고 ÷ 일평균. 권장 발주 = 일평균 × ${lead + safety}일 − 가용재고 − 입고예정.</p></div>`;

  html += `<div class="card flush"><div class="scroll"><table class="grid" id="needTable"><thead><tr>
    <th></th><th>상품코드</th><th>상품명</th><th class="num">가용재고</th><th class="num">입고예정</th><th class="num">경과</th>
    <th class="num">${days}일 출고</th><th class="num">일평균</th><th class="num">남은 일수</th><th class="num">입고 포함</th><th>판정</th><th class="num">권장 발주</th></tr></thead><tbody>`;
  for (const k of keys) {
    const g = groups[k], vis = g.filter((r) => !(hideIdle && r.st === "idle" && !r.usable));
    if (!vis.length) continue;
    const ea = (f) => g.reduce((a, r) => a + f(r) * r.ea, 0);
    const uEa = ea((r) => r.usable), iEa = ea((r) => r.incoming), dEa = ea((r) => r.daily);
    html += `<tr class="c-total"><td></td><td colspan="2"><b>${A.esc(BASE_NAME[k] || (k === "ZZ" ? "기타" : k))}</b> <span class="muted small">기준상품 합계 (포)</span></td>
      <td class="num">${A.fmt(uEa)}</td><td class="num">${iEa ? A.fmt(iEa) : ""}</td><td></td><td class="num">${A.fmt(ea((r) => r.out))}</td><td class="num">${A.fmt(Math.round(dEa))}</td>
      <td class="num"><b>${dEa ? dayTxt(uEa / dEa) : "–"}</b></td><td class="num">${dEa ? dayTxt((uEa + iEa) / dEa) : "–"}</td><td></td><td></td></tr>`;
    for (const r of vis.sort((a, b) => a.ea - b.ea || a.code.localeCompare(b.code))) {   // 박스입수 20 → 40 → 80 순
      const [cls, lbl] = ST_CHIP[r.st];
      html += `<tr><td><input type="checkbox" data-osel="${A.esc(r.code)}" ${O.sel.has(r.code) ? "checked" : ""} /></td>
        <td class="small">${A.esc(r.code)}</td><td class="strong">${A.esc(r.p.name)}${r.soon ? ` <span class="chip alert">임박 ${A.fmt(r.soon)}</span>` : ""}</td>
        <td class="num">${A.fmt(r.usable)}</td><td class="num">${r.incoming ? `<span class="plus">+${A.fmt(r.incoming)}</span>` : ""}</td>
        <td class="num ${r.expired ? "minus" : ""}">${r.expired ? A.fmt(r.expired) : ""}</td>
        <td class="num">${A.fmt(r.out)}</td><td class="num">${r.daily ? r.daily.toFixed(1) : "–"}</td>
        <td class="num"><b>${dayTxt(r.coverNow)}</b></td><td class="num">${dayTxt(r.coverAll)}</td>
        <td><span class="chip ${cls}">${lbl}</span></td><td class="num big">${r.need ? A.fmt(r.need) : ""}</td></tr>`;
    }
  }
  html += `</tbody></table></div></div>`;
  $("#oBody").innerHTML = html;
}

/* ---------- 2) 생산요청서 ---------- */
function newDraft() {
  const d = A.todayStr();
  return { id: "po_" + Date.now().toString(36), no: nextNo(d), title: "생산요청서", date: d, due: dueDate(d), dueAuto: true,
    supplier: "좋은영농조합법인", buyer: "(주)굿에프앤비농업회사법인", manager: "백혜란", note: "", status: "open",
    lines: [blankLine()] };
}
const blankLine = () => ({ key: "", name: "", sub: "", code: "", ea: 0, boxes: 0, price: 0 });
function nextNo(date) {
  const ymd = date.replaceAll("-", ""), used = O.orders.map((o) => o.no).filter((n) => String(n).startsWith("PO-" + ymd));
  let i = 1; while (used.includes(`PO-${ymd}-${pad(i)}`)) i++;
  return `PO-${ymd}-${pad(i)}`;
}
const keyOf = (it) => it.name;
function lineFromItem(it, boxes = 0) {
  const prices = LS.get("prices", {});
  return { key: keyOf(it), name: it.name, sub: it.spec || "", code: it.code || "", ea: eaOf(it), boxes, price: prices[it.code || it.name] || 0 };
}
function lineFromProduct(p, boxes) {
  const it = catalog().items.find((x) => x.code === p.product_code && eaOf(x) === (p.box_qty || eaOf(x)));
  if (it) return lineFromItem(it, boxes);
  const prices = LS.get("prices", {});
  return { key: "", custom: true, name: p.name, sub: p.full_name || "", code: p.product_code, ea: p.box_qty || 1, boxes, price: prices[p.product_code] || 0 };
}
const persistDraft = () => LS.set("draft", O.draft);
const totals = (po) => po.lines.reduce((a, l) => ({ boxes: a.boxes + int(l.boxes), ea: a.ea + int(l.boxes) * int(l.ea), amt: a.amt + int(l.boxes) * int(l.price) }), { boxes: 0, ea: 0, amt: 0 });

function renderPo() {
  const D = O.draft, cat = catalog();
  const cats = [...new Set(cat.items.map((x) => x.cat || "기타"))];
  const opts = (sel) => `<option value="">— 품목 선택 —</option>` + cats.map((c) => `<optgroup label="${A.esc(c)}">${cat.items.filter((x) => (x.cat || "기타") === c)
    .map((x) => `<option value="${A.esc(keyOf(x))}" ${keyOf(x) === sel ? "selected" : ""}>${A.esc(x.name)}${x.code ? " · " + A.esc(x.code) : ""}</option>`).join("")}</optgroup>`).join("")
    + `<option value="__custom" ${sel === "__custom" ? "selected" : ""}>직접 입력</option>`;
  const saved = O.orders.some((o) => o.id === D.id);
  $("#oBody").innerHTML = `
  <div class="po-wrap">
   <div class="card po-edit">
    <div class="row between wrap gap"><h3>${saved ? "생산요청서 수정" : "새 생산요청서"}</h3>
      <div class="row gap"><button class="btn ghost sm" data-oact="new-po">새로 작성</button></div></div>
    <div class="po-grid">
      <label>문서 제목<select data-d="title">${["생산요청서", "발주서"].map((t) => `<option ${t === D.title ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label>발주번호<input data-d="no" value="${A.esc(D.no)}" /></label>
      <label>발주일<input type="date" data-d="date" value="${D.date}" /></label>
      <label>입고요청일 <span class="muted small">${D.dueAuto ? "발주일 +4주·영업일" : "직접 지정"}</span><input type="date" data-d="due" value="${D.due}" /></label>
      <label>공급처(제조)<input data-d="supplier" value="${A.esc(D.supplier)}" /></label>
      <label>발주처<input data-d="buyer" value="${A.esc(D.buyer)}" /></label>
      <label>담당자<input data-d="manager" value="${A.esc(D.manager)}" /></label>
    </div>
    <h4 class="po-h">품목 <span class="muted small">견적 시스템 제품 목록${cat.updated ? ` (${cat.updated} 기준)` : ""}</span></h4>
    <div class="po-lines">${D.lines.map((l, i) => `
      <div class="po-line" data-line="${i}">
        <select data-l="key">${opts(l.custom ? "__custom" : l.key)}</select>
        ${l.custom ? `<input data-l="name" placeholder="품목명" value="${A.esc(l.name)}" /><input data-l="sub" placeholder="규격 설명" value="${A.esc(l.sub)}" />` : ""}
        <label class="mini">ERP코드<input data-l="code" value="${A.esc(l.code)}" /></label>
        <label class="mini">박스입수<input type="number" min="1" data-l="ea" value="${l.ea || ""}" /></label>
        <label class="mini">발주(박스)<input type="number" min="0" data-l="boxes" value="${l.boxes || ""}" /></label>
        <label class="mini">단가(박스)<input type="number" min="0" data-l="price" value="${l.price || ""}" /></label>
        <span class="po-amt">${won(int(l.boxes) * int(l.price))}원</span>
        <button class="btn ghost sm" data-oact="del-line" data-i="${i}" title="삭제">✕</button>
      </div>`).join("")}</div>
    <div class="row gap wrap" style="margin-top:8px"><button class="btn sm" data-oact="add-line">+ 품목 추가</button>
      <label class="btn sm ghost" style="cursor:pointer">제품 목록 갱신 (견적 시스템 백업 JSON)<input type="file" accept=".json,application/json" id="catFile" hidden /></label></div>
    <label style="display:block;margin-top:12px">비고<textarea data-d="note" rows="3" placeholder="특이사항, 납품 조건 등">${A.esc(D.note)}</textarea></label>
    <div class="row gap wrap" style="margin-top:14px">
      <button class="btn primary" data-oact="save-po">${saved ? "변경 저장" : "요청 이력에 저장"}</button>
      <button class="btn" data-oact="print-po">인쇄 · PDF 저장</button>
      <button class="btn ghost" data-oact="xlsx-po">엑셀 다운로드</button>
    </div>
    <p class="muted small">단가는 이 브라우저에 품목별로 기억됩니다. 인쇄 창에서 '대상: PDF로 저장'을 고르면 PDF로 받을 수 있습니다.</p>
   </div>
   <div class="po-paper-wrap"><div id="poSheet">${sheetHtml(D)}</div></div>
  </div>`;
}
function sheetHtml(D) {
  const t = totals(D), title = (D.title || "생산요청서").split("").join(" ");
  const lines = D.lines.filter((l) => l.name || l.code);
  return `<div class="po-paper">
    <h1>${A.esc(title)}</h1>
    <table class="po-meta"><tr><th>발주번호</th><td>${A.esc(D.no)}</td><th>발주일</th><td>${A.esc(D.date)}</td></tr>
      <tr><th>공급처(제조)</th><td>${A.esc(D.supplier)}</td><th>입고요청일</th><td class="due">${A.esc(D.due)}${D.dueAuto ? " (발주일 +4주·영업일)" : ""}</td></tr>
      <tr><th>발주처</th><td>${A.esc(D.buyer)}</td><th>담당자</th><td>${A.esc(D.manager)}</td></tr></table>
    <table class="po-items"><thead><tr><th>No.</th><th>품목명</th><th>ERP코드</th><th>규격(박스입수)</th><th>발주수량(박스)</th><th>수량(EA)</th><th>단가(박스)</th><th>금액(원)</th></tr></thead><tbody>
    ${lines.map((l, i) => `<tr><td class="c">${i + 1}</td><td class="nm"><b>${A.esc(l.name)}</b>${l.sub ? `<small>${A.esc(l.sub)}</small>` : ""}</td><td class="c"><b>${A.esc(l.code)}</b></td>
      <td class="n"><b>${A.fmt(int(l.ea))}</b> EA</td><td class="n"><b>${A.fmt(int(l.boxes))}</b></td><td class="n">${A.fmt(int(l.boxes) * int(l.ea))}</td>
      <td class="n"><b>${l.price ? won(l.price) : ""}</b></td><td class="n">${l.price ? won(int(l.boxes) * int(l.price)) : ""}</td></tr>`).join("")}
    ${lines.length ? "" : `<tr><td colspan="8" class="c muted" style="height:60px">품목을 추가하세요</td></tr>`}
    </tbody><tfoot><tr><td></td><td><b>합계</b></td><td></td><td></td><td class="n"><b>${A.fmt(t.boxes)}</b></td><td class="n"><b>${A.fmt(t.ea)}</b></td><td></td><td class="n"><b>${t.amt ? won(t.amt) : ""}</b></td></tr></tfoot></table>
    <div class="po-note"><b>비고</b><div>${A.esc(D.note || "")}</div></div>
    <div class="po-sign"><div><span></span>발주 담당</div><div><span></span>승인</div></div>
  </div>`;
}
const refreshSheet = () => { const s = $("#poSheet"); if (s) s.innerHTML = sheetHtml(O.draft); };

/* ---------- 3) 요청 이력 ---------- */
function renderList() {
  const list = O.orders;
  $("#oBody").innerHTML = `<div class="card flush"><div class="card-head row between"><h3>생산요청 이력</h3>
    <button class="btn primary sm" data-oact="new-po">+ 새 생산요청서</button></div>
    <div class="scroll"><table class="grid"><thead><tr><th>발주번호</th><th>발주일</th><th>입고요청일</th><th>품목</th><th class="num">박스</th><th class="num">금액</th><th>상태</th><th></th></tr></thead><tbody>
    ${list.map((o) => { const t = totals(o), ls = (o.lines || []).filter((l) => l.name);
      return `<tr><td class="strong">${A.esc(o.no)}</td><td>${A.esc(o.date)}</td><td>${A.esc(o.due)}</td>
        <td class="small">${ls.map((l) => `${A.esc(l.name)} <b>${A.fmt(int(l.boxes))}</b>`).join("<br>")}</td>
        <td class="num">${A.fmt(t.boxes)}</td><td class="num">${t.amt ? won(t.amt) : ""}</td>
        <td><select data-ost="${A.esc(o.id)}">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${o.status === k ? "selected" : ""}>${v}</option>`).join("")}</select></td>
        <td class="row gap"><button class="btn sm" data-oact="open-po" data-id="${A.esc(o.id)}">열기</button><button class="btn sm ghost" data-oact="del-po" data-id="${A.esc(o.id)}">삭제</button></td></tr>`; }).join("")
      || `<tr><td colspan="8" class="empty">저장된 생산요청서가 없습니다.</td></tr>`}
    </tbody></table></div>
    <p class="muted small c-pad">상태가 <b>진행중</b>인 요청은 '발주 필요 상품'에서 입고예정으로 계산됩니다. 실제 입고는 <b>엑셀 업로드 → 입고</b>로 반영하고 여기서 <b>입고완료</b>로 바꾸세요.</p></div>`;
}

/* ---------------- 이벤트 ---------------- */
function bind() {
  const root = $("#orderRoot");
  root.addEventListener("click", async (e) => {
    const sub = e.target.closest("[data-osub]")?.dataset.osub;
    if (sub) { O.sub = sub; render(); return; }
    const b = e.target.closest("[data-oact]"); if (!b) return;
    const act = b.dataset.oact;
    try {
      if (act === "to-po") {
        const rows = analyze().filter((r) => O.sel.has(r.code));
        if (!O.draft.lines.some((l) => l.name || l.code) || O.orders.some((o) => o.id === O.draft.id)) O.draft = newDraft();
        O.draft.lines = O.draft.lines.filter((l) => l.name || l.code);
        rows.forEach((r) => O.draft.lines.push(lineFromProduct(r.p, r.need || 0)));
        if (!O.draft.lines.length) O.draft.lines.push(blankLine());
        O.sel.clear(); persistDraft(); O.sub = "po"; render();
      } else if (act === "export-need") {
        A.downloadXlsx([["발주필요", analyze().map((r) => ({ 기준상품: BASE_NAME[r.base] || r.base, 상품코드: r.code, 상품명: r.p.name, 박스입수: r.ea, 가용재고: r.usable, 입고예정: r.incoming, 경과재고: r.expired,
          [`${O.prm.days}일출고`]: r.out, 일평균: +r.daily.toFixed(2), 남은일수: r.coverNow == null ? "" : +r.coverNow.toFixed(1), 입고포함일수: r.coverAll == null ? "" : +r.coverAll.toFixed(1), 판정: ST_CHIP[r.st][1], 권장발주: r.need }))]],
          `발주필요_${A.todayStr()}.xlsx`);
      } else if (act === "add-line") { O.draft.lines.push(blankLine()); persistDraft(); renderPo(); }
      else if (act === "del-line") { O.draft.lines.splice(+b.dataset.i, 1); if (!O.draft.lines.length) O.draft.lines.push(blankLine()); persistDraft(); renderPo(); }
      else if (act === "new-po") { O.draft = newDraft(); persistDraft(); O.sub = "po"; render(); }
      else if (act === "save-po") {
        const D = O.draft; D.lines = D.lines.filter((l) => l.name || l.code);
        if (!D.lines.length) { D.lines.push(blankLine()); throw new Error("품목을 하나 이상 넣으세요."); }
        if (D.lines.some((l) => !int(l.boxes))) throw new Error("발주수량(박스)이 비어 있는 품목이 있습니다.");
        if (O.orders.some((o) => o.no === D.no && o.id !== D.id)) throw new Error(`발주번호 ${D.no} 가 이미 있습니다.`);
        D.updated_at = new Date().toISOString(); D.created_at ||= D.updated_at;
        await saveOrder(structuredClone(D)); persistDraft(); A.toast(`${D.no} 저장됨`); renderPo();
      } else if (act === "print-po") {
        let pp = document.getElementById("poPrint");
        if (!pp) { pp = document.createElement("div"); pp.id = "poPrint"; document.body.appendChild(pp); }
        pp.innerHTML = sheetHtml(O.draft);
        const t = document.title; document.title = `${O.draft.title}_${O.draft.no}`;
        document.body.classList.add("print-po"); window.print();
        setTimeout(() => { document.title = t; }, 500);
      }
      else if (act === "xlsx-po") {
        const D = O.draft, t = totals(D);
        const rows = [[D.title], [], ["발주번호", D.no, "", "발주일", D.date], ["공급처(제조)", D.supplier, "", "입고요청일", D.due], ["발주처", D.buyer, "", "담당자", D.manager], [],
          ["No.", "품목명", "규격", "ERP코드", "박스입수(EA)", "발주수량(박스)", "수량(EA)", "단가(박스)", "금액(원)"],
          ...D.lines.filter((l) => l.name || l.code).map((l, i) => [i + 1, l.name, l.sub, l.code, int(l.ea), int(l.boxes), int(l.boxes) * int(l.ea), int(l.price) || "", int(l.boxes) * int(l.price) || ""]),
          ["", "합계", "", "", "", t.boxes, t.ea, "", t.amt || ""], [], ["비고", D.note]];
        A.downloadXlsx([[D.title, rows]], `${D.title}_${D.no}.xlsx`);
      } else if (act === "open-po") { O.draft = structuredClone(O.orders.find((o) => o.id === b.dataset.id)); persistDraft(); O.sub = "po"; render(); }
      else if (act === "del-po") {
        const o = O.orders.find((x) => x.id === b.dataset.id);
        if (o && confirm(`${o.no} 을(를) 이력에서 삭제할까요?`)) { await deleteOrder(o.id); A.toast("삭제됨"); renderList(); }
      }
    } catch (err) { A.toast(err.message, true); }
  });
  root.addEventListener("change", async (e) => {
    const t = e.target;
    if (t.dataset.prm) {
      const k = t.dataset.prm; O.prm[k] = t.type === "checkbox" ? t.checked : Math.max(0, int(t.value) || (k === "days" ? 30 : 0));
      LS.set("prm", O.prm);
      if (k === "days") { try { await reloadOut(); } catch (err) { A.toast(err.message, true); } } else renderNeed();
      return;
    }
    if (t.dataset.osel) { t.checked ? O.sel.add(t.dataset.osel) : O.sel.delete(t.dataset.osel); renderNeed(); return; }
    if (t.dataset.ost) {
      const o = structuredClone(O.orders.find((x) => x.id === t.dataset.ost)); o.status = t.value;
      try { await saveOrder(o); A.toast(`${o.no} → ${STATUS[o.status]}`); } catch (err) { A.toast(err.message, true); }
      return;
    }
    if (t.id === "catFile" && t.files[0]) {
      try { const n = importCatalog(JSON.parse(await t.files[0].text())); A.toast(`제품 ${n}개로 목록을 갱신했습니다`); renderPo(); }
      catch (err) { A.toast(err.message, true); }
      return;
    }
    if (t.dataset.l === "key") {
      const i = +t.closest("[data-line]").dataset.line, D = O.draft;
      if (t.value === "__custom") D.lines[i] = { ...blankLine(), custom: true, boxes: D.lines[i].boxes || 0 };
      else if (t.value) { const it = catalog().items.find((x) => keyOf(x) === t.value); D.lines[i] = { ...lineFromItem(it), boxes: D.lines[i].boxes || 0 }; }
      else D.lines[i] = blankLine();
      persistDraft(); renderPo(); return;
    }
    if (t.dataset.d === "date") { O.draft.date = t.value; if (O.draft.dueAuto) O.draft.due = dueDate(t.value); if (!O.orders.some((o) => o.id === O.draft.id)) O.draft.no = nextNo(t.value); persistDraft(); renderPo(); return; }
    if (t.dataset.d === "due") { O.draft.due = t.value; O.draft.dueAuto = t.value === dueDate(O.draft.date); persistDraft(); renderPo(); return; }
    if (t.dataset.d === "title") { O.draft.title = t.value; persistDraft(); refreshSheet(); }
  });
  root.addEventListener("input", (e) => {
    const t = e.target;
    if (t.dataset.d && !["date", "due", "title"].includes(t.dataset.d)) { O.draft[t.dataset.d] = t.value; persistDraft(); refreshSheet(); return; }
    if (t.dataset.l && t.dataset.l !== "key") {
      const row = t.closest("[data-line]"), l = O.draft.lines[+row.dataset.line], f = t.dataset.l;
      l[f] = ["ea", "boxes", "price"].includes(f) ? int(t.value) : t.value;
      if (f === "price" && (l.code || l.name)) { const p = LS.get("prices", {}); p[l.code || l.name] = int(t.value); LS.set("prices", p); }
      row.querySelector(".po-amt").textContent = won(int(l.boxes) * int(l.price)) + "원";
      persistDraft(); refreshSheet();
    }
  });
  window.addEventListener("afterprint", () => document.body.classList.remove("print-po"));
}

window.Order = {
  install(bridge) { A = bridge; bind(); },
  show,
  invalidate() { O.loaded = false; },   // 재고가 바뀌면 다음 열 때 출고 실적 다시 읽기
  _O: O, _analyze: () => analyze(), _save: saveOrder, // 테스트·운영 보조용
};
})();
