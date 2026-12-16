/* =========================================================
 * 컬리 출고 — 컬리 발주내역 업로드 → 재고 확인(로트 배정) → 직배송/택배 → 서류 출력 → 재고 차감
 *   규칙
 *   1) 80입(박스당 8)만 출고
 *   2) 같은 센터 · 같은 제품은 소비기한 1개 (로트 분할 금지), 가급적 선입선출
 *   3) 소비기한 = 입고일 + 12개월 이후가 정상, 7~12개월은 '예외 제안' 표시, 7개월 미만은 불가
 *   4) 센터 총 박스 10 미만 → 택배 (입고시간·파렛트 칸에 '택배'), 이상 → 직배송 (80입 40박스 = 1PLT)
 *   5) 택배 센터는 Formtec Design Pro 라벨(.dgz) 생성 — 거래명세서코드는 컬리 입력 후 재업로드 시 자동 반영
 *   app.js 가 window.Kurly.install(bridge) 로 연결
 * ========================================================= */
(() => {
"use strict";
let A;
const $ = (s, r = document) => r.querySelector(s);
const LS = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem("inv-ku:" + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("inv-ku:" + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};
const DGF_TPL_B64 = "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";

/* ---------------- 기준정보 ---------------- */
const SKU_DEF = {
  M00000316265: { short: "달콤사과(80)", erpName: "헬로아이달콤사과", vol: "100ml", prod: "AG00358", unit: 507 },
  M00000316266: { short: "배도라지(80)", erpName: "헬로아이배도라지", vol: "80ml", prod: "AG00356", unit: 440 },
  M00000316267: { short: "보리보리(80)", erpName: "헬로아이보리보리", vol: "100ml", prod: "AG00359", unit: 265 },
};
const CENTER_DEF = {
  "김포냉장": { floor: "2층", time: "08시-08시59분", addr: "경기도김포시아라육로75켄달스퀘어김포LP2층A202~21\n (새벽입고:A210~211)" },
  "평택상온": { floor: "5층", time: "08시-08시59분", addr: "평택시 고렴리 1137, 5층 16~21번 도크" },
  "창원상온": { floor: "6층", time: "10시-10시59분", addr: "창원시진해구두동서로336층A601~604" },
};
const SET_DEF = {
  minMonths: 7, okMonths: 12, parcelUnder: 10, palletCap: 40, parcelFee: 2750, truckFee: 150000,
  manager: "백혜란", custCode: "2618123567", custName: "마켓컬리", vendor: "좋은영농조합법인(VD6344)",
};
const skuMap = () => { const o = LS.get("sku", {}); const r = {}; for (const k of new Set([...Object.keys(SKU_DEF), ...Object.keys(o)])) r[k] = Object.assign({}, SKU_DEF[k] || {}, o[k] || {}); return r; };
const centerMap = () => { const o = LS.get("center", {}); const r = {}; for (const k of new Set([...Object.keys(CENTER_DEF), ...Object.keys(o)])) r[k] = Object.assign({}, CENTER_DEF[k] || {}, o[k] || {}); return r; };
const settings = () => Object.assign({}, SET_DEF, LS.get("set", {}));

const K = { step: 1, rows: [], lines: [], groups: [], centers: [], inDate: "", mmdd: "", done: new Set(), busy: false, unknown: [], skipped: [] };

/* ---------------- 유틸 ---------------- */
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dot = (s) => (s ? s.replaceAll("-", ".") : "");
const won = (n) => Math.round(+n || 0).toLocaleString("ko-KR");
const num = (v) => { const n = +String(v ?? "").replace(/[,\s]/g, ""); return Number.isFinite(n) ? n : 0; };
function edate(s, m) { const [y, mo, d] = s.split("-").map(Number); const t = new Date(y, mo - 1 + m, 1); const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate(); t.setDate(Math.min(d, last)); return iso(t); }
const addDays = (s, n) => { const d = new Date(s + "T00:00:00"); d.setDate(d.getDate() + n); return iso(d); };
const dt = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
function loadScript(src) { return new Promise((ok, no) => { if ([...document.scripts].some((s) => s.src === src)) return ok(); const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("라이브러리를 불러오지 못했습니다: " + src)); document.head.appendChild(s); }); }
const LIB = { zip: "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js", xl: "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js" };
function save(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }
const shortC = (c) => String(c).replace(/(상온|냉장|냉동)$/, "");
const lotStock = (prod, exp) => A.state.lots.find((l) => l.product_code === prod && l.expiry_date === exp)?.qty || 0;

/* =========================================================
 * 1. 발주내역 읽기
 * ========================================================= */
function fixRef(ws) { // 일부 다운로드 파일은 시트 범위(!ref)가 1행으로 잘못 기록됨 → 실제 셀로 다시 계산
  let r = 0, c = 0;
  for (const k of Object.keys(ws)) { if (k[0] === "!") continue; const a = XLSX.utils.decode_cell(k); if (a.r > r) r = a.r; if (a.c > c) c = a.c; }
  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r, c } });
  return ws;
}
function parseFile(buf) {
  const wb = XLSX.read(buf, { type: "array" });
  const name = wb.SheetNames.find((n) => /발주\s*내역/.test(n)) || wb.SheetNames[0];
  const aoa = XLSX.utils.sheet_to_json(fixRef(wb.Sheets[name]), { header: 1, raw: false, defval: "" });
  const hi = aoa.findIndex((r) => r.includes("발주상품코드") && r.includes("마스터코드"));
  if (hi < 0) throw new Error("컬리 발주내역 파일이 아닙니다 (발주상품코드·마스터코드 열 없음)");
  const H = aoa[hi].map((h) => String(h).trim()), col = (n) => H.indexOf(n);
  const g = (r, n) => (col(n) >= 0 ? String(r[col(n)] ?? "").trim() : "");
  return aoa.slice(hi + 1).filter((r) => g(r, "발주상품코드")).map((r) => ({
    id: g(r, "발주상품코드"), created: g(r, "발주생성일").slice(0, 10), state: g(r, "상태"), stmt: g(r, "거래명세서코드"),
    inDate: g(r, "입고예정일").slice(0, 10).replace(/[/.]/g, "-"), resTime: g(r, "입고예약시간"),
    master: g(r, "마스터코드"), barcode: g(r, "대체코드(88코드)"), name: g(r, "상품명"), center: g(r, "입고지"), floor: g(r, "입고지 상세"),
    perBox: num(g(r, "박스당입수")), box: num(g(r, "발주수량")), ea: num(g(r, "총 발주수량")),
    unit: num(g(r, "공급단가")), sup: num(g(r, "공급가")), vat: num(g(r, "부가세")), total: num(g(r, "총 합계")),
  }));
}

/* =========================================================
 * 2. 재고 확인 · 로트 배정
 * ========================================================= */
function buildLines() {
  const sk = skuMap(), st = settings();
  K.inDate = K.inDate || K.rows.map((r) => r.inDate).filter(Boolean).sort()[0] || A.todayStr();
  K.mmdd = K.inDate.slice(5).replace("-", "");
  K.minExp = edate(K.inDate, +st.minMonths); K.okExp = edate(K.inDate, +st.okMonths);
  K.unknown = []; K.skipped = [];
  K.lines = [];
  for (const r of K.rows) {
    if (r.state && /취소/.test(r.state)) { K.skipped.push(r); continue; }
    if (r.perBox && r.perBox !== 8) { K.skipped.push(r); continue; }       // 80입만
    const s = sk[r.master]; if (!s?.prod) { K.unknown.push(r.master + " " + r.name); continue; }
    K.lines.push({ ...r, s, prod: s.prod, need: r.box, ship: r.box, lot: "" });
  }
  allocate();
}
function allocate(keepManual = false) {
  const gm = new Map();
  for (const l of K.lines) { const k = l.center + "|" + l.prod; if (!gm.has(k)) gm.set(k, { key: k, center: l.center, prod: l.prod, s: l.s, lines: [] }); gm.get(k).lines.push(l); }
  const prev = new Map((K.groups || []).map((g) => [g.key, g]));
  K.groups = [...gm.values()].map((g) => { g.need = g.lines.reduce((a, l) => a + l.need, 0); const p = prev.get(g.key); if (keepManual && p?.manual) Object.assign(g, { manual: true, lot: p.lot, ship: p.ship }); return g; });
  const rem = new Map(A.state.lots.map((l) => [l.product_code + "|" + l.expiry_date, l.qty]));
  const done = (g) => g.lines.every((l) => K.done.has(l.id));
  K.groups.filter((g) => g.manual && !done(g)).forEach((g) => { const k = g.prod + "|" + g.lot; rem.set(k, (rem.get(k) || 0) - g.ship); });
  for (const g of K.groups.filter((x) => !x.manual).sort((a, b) => b.need - a.need)) {
    const p = prev.get(g.key);
    if (done(g) && p?.lot) { g.lot = p.lot; g.ship = p.ship; continue; }
    const cands = A.state.lots.filter((l) => l.product_code === g.prod && l.expiry_date >= K.minExp && (rem.get(g.prod + "|" + l.expiry_date) || 0) > 0)
      .map((l) => ({ exp: l.expiry_date, q: rem.get(g.prod + "|" + l.expiry_date) })).sort((a, b) => a.exp.localeCompare(b.exp));
    const pick = cands.find((c) => c.q >= g.need) || cands.sort((a, b) => b.q - a.q || a.exp.localeCompare(b.exp))[0];  // 선입선출 → 없으면 가장 많은 로트
    g.lot = pick ? pick.exp : ""; g.ship = pick ? Math.min(pick.q, g.need) : 0;
    if (pick && !done(g)) rem.set(g.prod + "|" + pick.exp, pick.q - g.ship);
  }
  const co = [...new Set(K.lines.map((l) => l.center))];
  K.groups.sort((a, b) => co.indexOf(a.center) - co.indexOf(b.center) || a.lines[0].master.localeCompare(b.lines[0].master));
  for (const g of K.groups) { let left = g.ship; for (const l of g.lines) { l.lot = g.lot; l.ship = Math.min(l.need, left); left -= l.ship; } g.short = g.need - g.ship; g.done = done(g); }
  calcCenters();
}
function groupMsgs(g) {
  if (g.done) return [["ok", "차감 완료"]];
  const m = [];
  if (!g.lot) m.push(["warn", `납품 가능 로트 없음 (${dot(K.minExp)} 이후) → 조정 리스트`]);
  else if (g.lot < K.minExp) m.push(["error", "7개월 미만 — 납품 불가"]);
  else if (g.lot < K.okExp) m.push(["warn", "7~12개월 — 예외 제안"]);
  const used = K.groups.filter((x) => x.prod === g.prod && x.lot === g.lot && !x.done).reduce((a, x) => a + x.ship, 0);
  if (g.lot && used > lotStock(g.prod, g.lot)) m.push(["error", `로트 재고 초과 (재고 ${lotStock(g.prod, g.lot)}, 배정 ${used})`]);
  if (g.short > 0 && g.lot) m.push(["warn", `${g.short}박스 부족 → 조정 리스트`]);
  return m;
}
const exceptionList = () => K.groups.filter((g) => g.lot && g.lot >= K.minExp && g.lot < K.okExp && g.ship > 0);
const adjustList = () => K.lines.filter((l) => l.ship < l.need).map((l) => ({ ...l, why: l.lot ? `단일 로트(${dot(l.lot)}) 재고 부족` : `${dot(K.minExp)} 이후 로트 재고 없음` }));

/* ---------------- 3. 직배송 / 택배 ---------------- */
function calcCenters() {
  const st = settings(), cm = centerMap();
  const prev = new Map((K.centers || []).map((c) => [c.name, c]));
  const names = [...new Set(K.lines.map((l) => l.center))];
  K.centers = names.map((name) => {
    const ls = K.lines.filter((l) => l.center === name), box = ls.reduce((a, l) => a + l.ship, 0);
    const auto = box === 0 ? "없음" : box < +st.parcelUnder ? "택배" : "직배송";
    const p = prev.get(name), info = cm[name] || {};
    const method = p?.methodManual ? p.method : auto;
    const stmt = ls.map((l) => l.stmt).find(Boolean) || p?.stmt || "";
    const resTime = ls.map((l) => l.resTime).find(Boolean);
    return { name, floor: ls[0]?.floor || info.floor || "", addr: info.addr || "", box, auto, method, methodManual: !!p?.methodManual,
      time: method === "택배" ? "택배" : (p?.timeManual ? p.time : resTime || info.time || ""), timeManual: !!p?.timeManual,
      pallets: method === "직배송" ? Math.max(1, Math.ceil(box / +st.palletCap)) : 0, stmt: p?.stmtManual ? p.stmt : stmt, stmtManual: !!p?.stmtManual, lines: ls };
  });
}

/* =========================================================
 * 화면
 * ========================================================= */
function render() {
  const root = $("#kurlyRoot"); if (!root) return;
  const steps = ["발주내역 업로드", "재고 확인 · 소비기한", "직배송 · 택배", "서류 출력 · 재고 차감"];
  let h = `<div class="cp-steps">${steps.map((s, i) => `<button class="cp-step ${K.step === i + 1 ? "on" : ""} ${K.rows.length || i === 0 ? "" : "dis"}" data-ku-step="${i + 1}"><b>${i + 1}</b>${s}</button>`).join("")}<span class="spacer"></span><button class="btn sm ghost" data-ku="settings">⚙ 기준 설정</button></div>`;
  h += [vUpload, vLots, vCenters, vOutput][K.step - 1]();
  root.innerHTML = h;
}
function vUpload() {
  const st = settings();
  let h = `<div class="card"><h3>컬리 발주내역 업로드</h3>
    <label class="drop" id="kuDrop"><input type="file" id="kuFile" accept=".xlsx,.xls" multiple hidden />
      <strong>컬리 「발주 내역 다운로드」 엑셀을 끌어다 놓거나 클릭</strong>
      <span class="muted small">컬리에 입력을 마친 뒤 다시 다운로드해서 올리면 거래명세서코드가 택배 라벨에 자동으로 들어갑니다.</span></label>
    <p class="muted small">기준: 80입만 · 같은 센터·제품은 소비기한 1개(선입선출) · 입고일+${st.okMonths}개월 이후 정상, ${st.minMonths}~${st.okMonths}개월 예외 제안 · 센터 ${st.parcelUnder}박스 미만 택배 · 직배송 ${st.palletCap}박스 = 1PLT</p></div>`;
  if (!K.rows.length) return h;
  h += `<div class="card"><div class="row between wrap"><h3>읽은 발주 ${K.rows.length}건</h3>
    <div class="row gap"><label class="small">입고일 <input type="date" id="kuInDate" value="${K.inDate}"></label><button class="btn sm" data-ku="clear">비우기</button><button class="btn primary" data-ku-step="2">재고 확인 →</button></div></div>
    ${K.unknown.length ? `<div class="cp-alert error">등록되지 않은 마스터코드: ${K.unknown.map(A.esc).join(", ")} — ⚙ 기준 설정에서 ERP 코드를 연결하세요.</div>` : ""}
    ${K.skipped.length ? `<div class="cp-alert warn">80입이 아니거나 취소된 발주 ${K.skipped.length}건은 제외했습니다.</div>` : ""}
    <div class="scroll"><table class="grid"><thead><tr><th>입고지</th><th>입고예정일</th><th>상품</th><th class="num">박스</th><th class="num">총수량</th><th class="num">공급가</th><th>거래명세서코드</th><th>상태</th></tr></thead><tbody>
    ${K.rows.map((r) => `<tr><td>${A.esc(r.center)} ${A.esc(r.floor)}</td><td>${dot(r.inDate)}</td><td>${A.esc(skuMap()[r.master]?.short || r.name)} <span class="muted small">${A.esc(r.master)}</span></td><td class="num">${r.box}</td><td class="num">${r.ea}</td><td class="num">${won(r.sup)}</td><td class="small">${A.esc(r.stmt) || '<span class="muted">입력 전</span>'}</td><td>${K.done.has(r.id) ? '<span class="chip ok">차감 완료</span>' : ""}</td></tr>`).join("")}
    </tbody></table></div></div>`;
  return h;
}
function vLots() {
  const adj = adjustList(), exc = exceptionList(), err = K.groups.some((g) => groupMsgs(g).some((m) => m[0] === "error"));
  let h = `<div class="card"><div class="row between wrap"><h3>재고 확인 · 소비기한 <span class="muted small">정상 ${dot(K.okExp)} 이후 · 예외 제안 ${dot(K.minExp)}~${dot(K.okExp)} (입고일 ${dot(K.inDate)})</span></h3>
    <div class="row gap"><button class="btn sm" data-ku="realloc">자동 배정 다시</button><button class="btn primary" data-ku-step="3">다음: 직배송·택배 →</button></div></div>
    <div class="scroll"><table class="grid"><thead><tr><th>입고지</th><th>제품</th><th class="num">발주(박스)</th><th>배정 소비기한</th><th class="num">로트 재고</th><th class="num">출고(박스)</th><th>확인</th></tr></thead><tbody>`;
  for (const g of K.groups) {
    const lots = A.state.lots.filter((l) => l.product_code === g.prod && (l.qty > 0 || l.expiry_date === g.lot)).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
    const ms = groupMsgs(g);
    h += `<tr class="${ms.some((m) => m[0] === "error") ? "row-error" : ms.some((m) => m[0] === "warn") ? "row-warn" : ""}"><td>${A.esc(g.center)}</td><td>${A.esc(g.s.short)} <span class="muted small">${g.prod}</span></td><td class="num">${g.need}</td>
      <td><select data-ku-lot="${A.esc(g.key)}"><option value="">— 없음 —</option>${lots.map((l) => `<option value="${l.expiry_date}" ${l.expiry_date === g.lot ? "selected" : ""}>${dot(l.expiry_date)} (${l.qty})${l.expiry_date < K.minExp ? " · 불가" : l.expiry_date < K.okExp ? " · 예외" : ""}</option>`).join("")}</select>${g.manual ? ' <span class="chip">수정</span>' : ""}</td>
      <td class="num">${g.lot ? lotStock(g.prod, g.lot) : "-"}</td><td class="num"><input type="number" min="0" max="${g.need}" value="${g.ship}" data-ku-ship="${A.esc(g.key)}" style="width:70px"></td>
      <td class="small">${ms.map((m) => `<span class="chip ${m[0] === "error" ? "alert" : m[0] === "ok" ? "ok" : "warn"}">${A.esc(m[1])}</span>`).join(" ") || '<span class="chip ok">OK</span>'}</td></tr>`;
  }
  h += `</tbody></table></div>${err ? '<div class="cp-alert error">빨간 행을 해결해야 서류 출력·차감이 됩니다.</div>' : ""}</div>`;
  h += `<div class="card"><h3>예외 제안 (소비기한 ${settings().minMonths}~${settings().okMonths}개월) <span class="muted small">${exc.length}건 — 컬리 MD에게 예외 승인 요청</span></h3>
    ${exc.length ? `<table class="grid"><thead><tr><th>입고지</th><th>제품</th><th class="num">박스</th><th>소비기한</th><th class="num">입고일 기준 잔여</th></tr></thead><tbody>${exc.map((g) => `<tr><td>${A.esc(g.center)}</td><td>${A.esc(g.s.short)}</td><td class="num">${g.ship}</td><td>${dot(g.lot)}</td><td class="num">${monthsLeft(g.lot)}개월</td></tr>`).join("")}</tbody></table>` : '<p class="muted">없음</p>'}</div>`;
  h += `<div class="card"><h3>납품수량 조정 리스트 <span class="muted small">${adj.length}건 — 컬리 발주수량 변경 요청</span></h3>
    ${adj.length ? `<table class="grid"><thead><tr><th>입고지</th><th>발주상품코드</th><th>제품</th><th class="num">발주</th><th class="num">가능</th><th>사유</th></tr></thead><tbody>${adj.map((a) => `<tr><td>${A.esc(a.center)}</td><td class="small">${A.esc(a.id)}</td><td>${A.esc(a.s.short)}</td><td class="num">${a.need}</td><td class="num"><b>${a.ship}</b></td><td class="small">${A.esc(a.why)}</td></tr>`).join("")}</tbody></table>` : '<p class="muted">없음</p>'}</div>`;
  return h;
}
function monthsLeft(exp) { const a = new Date(K.inDate + "T00:00:00"), b = new Date(exp + "T00:00:00"); return ((b - a) / (86400000 * 30.44)).toFixed(1); }
function vCenters() {
  const st = settings();
  let h = `<div class="card"><div class="row between wrap"><h3>직배송 · 택배 <span class="muted small">${st.parcelUnder}박스 미만 택배 · 직배송 ${st.palletCap}박스당 1PLT</span></h3><button class="btn primary" data-ku-step="4">다음: 서류 출력 →</button></div><div class="cp-centers">`;
  for (const c of K.centers) {
    h += `<div class="cp-center"><div class="row between"><b>${A.esc(c.name)} ${A.esc(c.floor)}</b><span class="muted small">${c.box}박스</span></div>
      <div class="row gap small" style="margin:6px 0;flex-wrap:wrap"><select data-ku-method="${A.esc(c.name)}">${["직배송", "택배", "없음"].map((m) => `<option ${m === c.method ? "selected" : ""}>${m}</option>`).join("")}</select>
      ${c.methodManual && c.method !== c.auto ? `<span class="chip warn">자동: ${c.auto}</span>` : ""}
      ${c.method === "직배송" ? `<input value="${A.esc(c.time)}" data-ku-time="${A.esc(c.name)}" size="13" placeholder="입고시간"><span class="chip">${c.pallets}PLT</span>` : '<span class="chip">택배</span>'}</div>
      ${c.method === "택배" ? `<label class="small">거래명세서코드 <input value="${A.esc(c.stmt)}" data-ku-stmt="${A.esc(c.name)}" size="18" placeholder="컬리 입력 후 생성"></label>` : ""}
      <div class="muted small" style="margin-top:6px">${c.lines.filter((l) => l.ship).map((l) => `${A.esc(l.s.short)} ${l.ship}박스 · ${dot(l.lot)}`).join("<br>")}</div></div>`;
  }
  return h + "</div></div>";
}
function vOutput() {
  const tot = K.lines.reduce((a, l) => a + l.ship, 0), blocked = K.groups.some((g) => groupMsgs(g).some((m) => m[0] === "error"));
  const pending = K.lines.filter((l) => l.ship > 0 && !K.done.has(l.id));
  const parcels = K.centers.filter((c) => c.method === "택배" && c.box);
  const D = blocked ? "disabled" : "";
  return `<div class="card"><h3>서류 출력 <span class="muted small">입고 ${dot(K.inDate)} · ${K.centers.filter((c) => c.box).length}센터 · ${tot}박스</span></h3>
    ${blocked ? '<div class="cp-alert error">재고 확인 단계에 해결하지 않은 오류가 있습니다.</div>' : ""}
    <div class="cp-dl"><button class="btn" data-ku="dl-sum" ${D}>① 컬리 발주 정리_${K.inDate.replaceAll("-", "")}.xlsx</button>
      ${parcels.map((c) => `<button class="btn" data-ku="dl-label" data-c="${A.esc(c.name)}" ${D}>② ${K.mmdd}_${A.esc(shortC(c.name))}_라벨.dgz ${c.stmt ? "" : "(코드 없음)"}</button>`).join("")}
      <button class="btn" data-ku="dl-up" ${D}>③ 출고_업로드양식.xlsx</button>
      <button class="btn primary" data-ku="dl-all" ${D}>전체 zip</button></div>
    ${parcels.some((c) => !c.stmt) ? '<p class="muted small">택배 라벨의 발주코드(거래명세서코드)는 비어 있습니다. 컬리 입력 후 발주내역을 다시 올리거나 ③ 단계에서 코드를 입력하면 채워집니다.</p>' : ""}</div>
    <div class="card"><h3>재고 차감</h3><p class="muted small">참조 '컬리 ${K.mmdd}'로 차감합니다. 발주상품코드가 기록되어 같은 발주는 두 번 차감되지 않습니다.</p>
    ${pending.length ? `<div class="scroll"><table class="grid"><thead><tr><th>자식코드</th><th>제품</th><th class="num">박스</th><th>입고지</th></tr></thead><tbody>${pending.map((l) => `<tr><td>${l.prod}-${l.lot.replaceAll("-", "")}</td><td>${A.esc(l.s.short)}</td><td class="num">${l.ship}</td><td>${A.esc(l.center)}</td></tr>`).join("")}</tbody></table></div>
      <div class="row gap actions"><button class="btn primary" data-ku="apply" ${blocked || K.busy ? "disabled" : ""}>재고에 반영 (${pending.reduce((a, l) => a + l.ship, 0)}박스)</button></div>` : '<p><span class="chip ok">모두 차감되었습니다.</span></p>'}</div>`;
}

/* =========================================================
 * 4. 서류
 * ========================================================= */
const B = { style: "thin" }, BORDER = { top: B, left: B, bottom: B, right: B };
const FILL = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9E1F2" } };
function cell(ws, addr, v, o = {}) {
  const c = ws.getCell(addr); c.value = v;
  c.font = { name: "맑은 고딕", size: 10, bold: !!o.bold }; c.alignment = { horizontal: o.left ? "left" : "center", vertical: "middle", wrapText: true };
  if (!o.nob) c.border = BORDER; if (o.fill) c.fill = FILL; if (o.fmt) c.numFmt = o.fmt; else if (typeof v === "number" || v?.formula) c.numFmt = "#,##0";
  if (v instanceof Date) c.numFmt = "yyyy-mm-dd";
  return c;
}
const colL = (n) => { let s = ""; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const shipLines = () => { const o = K.centers.map((c) => c.name); return K.lines.filter((l) => l.ship > 0).sort((a, b) => o.indexOf(a.center) - o.indexOf(b.center)); };
const prods = () => { const sk = skuMap(); const seen = []; for (const l of K.lines) if (!seen.includes(l.master)) seen.push(l.master); return seen.sort().map((m) => ({ master: m, s: sk[m], ctn: (K.lines.find((l) => l.master === m)?.unit || 0) * 8 })); };

async function makeSummary() {
  await loadScript(LIB.xl); const st = settings();
  const wb = new ExcelJS.Workbook(); const ymd = K.inDate.replaceAll("-", "");
  const cs = K.centers.filter((c) => c.box > 0), P = prods(), ls = shipLines();
  const qty = (c, m) => ls.filter((l) => l.center === c.name && l.master === m).reduce((a, l) => a + l.ship, 0);
  const lotOf = (c, m) => ls.find((l) => l.center === c.name && l.master === m)?.lot || "";
  // ---- 시트1: yyyymmdd
  const ws = wb.addWorksheet(ymd);
  let col = 6; const cc = cs.map((c) => { const x = col; col += 2; return x; });
  const L = col, M = col + 1, N = col + 2, O = col + 3, Pc = col + 4, Q = col + 5, R = col + 6, U = col + 9, V = col + 10;
  ["제품명", "용량", "RRP", "CTN"].forEach((t, i) => { cell(ws, `${colL(2 + i)}2`, t, { fill: 1, bold: 1 }); ws.mergeCells(`${colL(2 + i)}2:${colL(2 + i)}3`); });
  cs.forEach((c, i) => { cell(ws, `${colL(cc[i])}2`, `${c.name}${c.floor}${c.method === "택배" ? " (택배)" : ""}`, { fill: 1, bold: 1 }); ws.mergeCells(`${colL(cc[i])}2:${colL(cc[i] + 1)}2`); cell(ws, `${colL(cc[i])}3`, "수량(CTN)", { fill: 1 }); cell(ws, `${colL(cc[i] + 1)}3`, "총수량(RRP)", { fill: 1 }); });
  cell(ws, `${colL(L)}2`, "발주합계", { fill: 1, bold: 1 }); cell(ws, `${colL(L)}3`, "수량(CTN)", { fill: 1 });
  [[M, "재고\n확인"], [N, "소비기한"], [O, "ERP CODE"], [Pc, "CTN단가"], [Q, "갯단가"], [U, "이익"]].forEach(([c, t]) => { cell(ws, `${colL(c)}2`, t, { fill: 1, bold: 1 }); ws.mergeCells(`${colL(c)}2:${colL(c)}3`); });
  cell(ws, `${colL(R)}2`, "컬리 매입단가", { fill: 1, bold: 1 }); ws.mergeCells(`${colL(R)}2:${colL(R + 2)}2`); ["공급가액", "세액", "합계"].forEach((t, i) => cell(ws, `${colL(R + i)}3`, t, { fill: 1 }));
  cell(ws, `${colL(V)}2`, "입력단가", { fill: 1, bold: 1 }); ws.mergeCells(`${colL(V)}2:${colL(V + 4)}2`); ["개당", "박스단가", "공급가", "세액", "합계"].forEach((t, i) => cell(ws, `${colL(V + i)}3`, t, { fill: 1 }));
  let r = 4;
  for (const p of P) {
    cell(ws, `B${r}`, p.s.erpName || p.s.short); cell(ws, `C${r}`, p.s.vol || ""); cell(ws, `D${r}`, 10); cell(ws, `E${r}`, 8);
    cs.forEach((c, i) => { cell(ws, `${colL(cc[i])}${r}`, qty(c, p.master)); cell(ws, `${colL(cc[i] + 1)}${r}`, { formula: `${colL(cc[i])}${r}*E${r}` }); });
    cell(ws, `${colL(L)}${r}`, { formula: cs.map((c, i) => `${colL(cc[i])}${r}`).join("+") || "0" });
    const g = K.groups.filter((x) => x.s === p.s || x.lines[0]?.master === p.master);
    cell(ws, `${colL(M)}${r}`, g.some((x) => groupMsgs(x).some((m) => m[0] !== "ok")) ? "확인필요" : "OK");
    const lots = [...new Set(cs.map((c) => lotOf(c, p.master)).filter(Boolean))];
    cell(ws, `${colL(N)}${r}`, lots.length <= 1 ? dot(lots[0] || "") : cs.filter((c) => lotOf(c, p.master)).map((c) => `${shortC(c.name)} ${dot(lotOf(c, p.master))}`).join("\n"));
    cell(ws, `${colL(O)}${r}`, p.s.prod); cell(ws, `${colL(Pc)}${r}`, p.ctn); cell(ws, `${colL(Q)}${r}`, { formula: `${colL(Pc)}${r}/80` }, { fmt: "#,##0.0" });
    cell(ws, `${colL(R)}${r}`, { formula: `${colL(Pc)}${r}*${colL(L)}${r}` }); cell(ws, `${colL(R + 1)}${r}`, { formula: `ROUND(${colL(R)}${r}*10%,0)` }); cell(ws, `${colL(R + 2)}${r}`, { formula: `${colL(R)}${r}+${colL(R + 1)}${r}` });
    cell(ws, `${colL(U)}${r}`, { formula: `${colL(R + 2)}${r}-${colL(V + 4)}${r}` });
    cell(ws, `${colL(V)}${r}`, +p.s.unit || 0); cell(ws, `${colL(V + 1)}${r}`, { formula: `${colL(V)}${r}*80` }); cell(ws, `${colL(V + 2)}${r}`, { formula: `${colL(V + 1)}${r}*${colL(L)}${r}` });
    cell(ws, `${colL(V + 3)}${r}`, { formula: `ROUND(${colL(V + 2)}${r}*10%,0)` }); cell(ws, `${colL(V + 4)}${r}`, { formula: `${colL(V + 2)}${r}+${colL(V + 3)}${r}` });
    r++;
  }
  const e = r - 1; cell(ws, `B${r}`, "합계", { bold: 1 }); ws.mergeCells(`B${r}:E${r}`);
  [...cc, L, R, R + 1, R + 2, V + 2, V + 3, V + 4].forEach((c) => cell(ws, `${colL(c)}${r}`, { formula: `SUM(${colL(c)}4:${colL(c)}${e})` }, { bold: 1 }));
  cell(ws, `${colL(U)}${r}`, { formula: `${colL(R + 2)}${r}-${colL(V + 4)}${r}` }, { bold: 1 });
  const sumR = r; r++;
  cell(ws, `B${r}`, "운송비"); ws.mergeCells(`B${r}:C${r + 1}`); cell(ws, `D${r}`, "택배"); ws.mergeCells(`D${r}:E${r}`); cell(ws, `D${r + 1}`, "배차"); ws.mergeCells(`D${r + 1}:E${r + 1}`);
  cs.forEach((c, i) => { const a = colL(cc[i]); cell(ws, `${a}${r}`, c.method === "택배" ? { formula: `${a}${sumR}*${st.parcelFee}` } : 0); cell(ws, `${a}${r + 1}`, c.method === "직배송" ? +st.truckFee : 0); ws.mergeCells(`${a}${r}:${colL(cc[i] + 1)}${r}`); ws.mergeCells(`${a}${r + 1}:${colL(cc[i] + 1)}${r + 1}`); });
  cell(ws, `${colL(L)}${r}`, { formula: `SUM(${colL(cc[0] || 6)}${r}:${colL(L - 1)}${r})` }); cell(ws, `${colL(L)}${r + 1}`, { formula: `SUM(${colL(cc[0] || 6)}${r + 1}:${colL(L - 1)}${r + 1})` });
  r += 2;
  ["거래명세서", "입고라벨", "출고작업", "ERP", "검수"].forEach((t) => { cell(ws, `B${r}`, t); ws.mergeCells(`B${r}:E${r}`); cs.forEach((c, i) => { cell(ws, `${colL(cc[i])}${r}`, t === "입고라벨" && c.method !== "택배" ? "-" : ""); ws.mergeCells(`${colL(cc[i])}${r}:${colL(cc[i] + 1)}${r}`); }); r++; });
  const created = K.rows.map((x) => x.created).filter(Boolean).sort()[0];
  [["발주일", created], ["출고일", addDays(K.inDate, -1)], ["입고일", K.inDate], ["입고확정", ""]].forEach(([t, d]) => { cell(ws, `B${r}`, t); ws.mergeCells(`B${r}:E${r}`); cs.forEach((c, i) => { cell(ws, `${colL(cc[i])}${r}`, d ? dt(d) : ""); ws.mergeCells(`${colL(cc[i])}${r}:${colL(cc[i] + 1)}${r}`); }); r++; });
  ws.getColumn(2).width = 16; ws.getColumn(N).width = 16; for (let c = 3; c <= V + 4; c++) if (c !== N) ws.getColumn(c).width = c >= 6 ? 11 : 7;

  // ---- 시트2: 직배송_택배
  const w2 = wb.addWorksheet("직배송_택배"); r = 1;
  const block = (c) => {
    ["입고일", "입고지", "입고시간", "제품", "소비기한", "수량", "", "파렛트수량", "주소지"].forEach((t, i) => cell(w2, `${colL(i + 1)}${r}`, t, { fill: 1, bold: 1 }));
    w2.mergeCells(`F${r}:G${r}`); r++;
    const cl = ls.filter((l) => l.center === c.name), r0 = r;
    cl.forEach((l, i) => { cell(w2, `A${r}`, i ? "" : dt(K.inDate)); cell(w2, `B${r}`, i ? "" : c.name); cell(w2, `C${r}`, i ? "" : c.time); cell(w2, `D${r}`, l.s.short); cell(w2, `E${r}`, dot(l.lot)); cell(w2, `F${r}`, l.ship); cell(w2, `G${r}`, "BOX"); cell(w2, `H${r}`, i ? "" : c.method === "택배" ? "택배" : `${c.pallets}PLT`); cell(w2, `I${r}`, i ? "" : c.addr, { left: 1 }); r++; });
    if (cl.length > 1) ["A", "B", "C", "H", "I"].forEach((x) => w2.mergeCells(`${x}${r0}:${x}${r - 1}`));
    cell(w2, `F${r}`, { formula: `SUM(F${r0}:F${r - 1})` }, { bold: 1 }); r += 2;
  };
  const direct = K.centers.filter((c) => c.box && c.method === "직배송"), parcel = K.centers.filter((c) => c.box && c.method === "택배");
  if (direct.length) { cell(w2, `A${r}`, "컬리", { bold: 1, nob: 1 }); r++; direct.forEach(block); }
  if (parcel.length) { cell(w2, `A${r}`, "컬리 (택배)", { bold: 1, nob: 1 }); cell(w2, `K${r}`, "택배 박스 내 거래명세서 1부씩 동봉 · 택배 박스 부착 가이드에 맞춰 라벨 인쇄 후 부착", { nob: 1, left: 1 }); r++; parcel.forEach(block); }
  cell(w2, `C${r}`, "▼▼▼▼▼▼ 출고 작업용 ▼▼▼▼▼▼", { nob: 1, bold: 1 }); r += 2;
  for (const c of K.centers.filter((x) => x.box)) {
    ["출고지", "제품명", "소비기한", "발주합계", "배송", "입고처"].forEach((t, i) => cell(w2, `${colL(i + 3)}${r}`, t, { fill: 1, bold: 1 })); r++;
    const cl = ls.filter((l) => l.center === c.name), r0 = r;
    cl.forEach((l, i) => { cell(w2, `C${r}`, i ? "" : shortC(c.name)); cell(w2, `D${r}`, l.s.short); cell(w2, `E${r}`, dot(l.lot)); cell(w2, `F${r}`, l.ship); cell(w2, `G${r}`, i ? "" : c.method); cell(w2, `H${r}`, i ? "" : "컬리"); r++; });
    if (cl.length > 1) ["C", "G", "H"].forEach((x) => w2.mergeCells(`${x}${r0}:${x}${r - 1}`)); r++;
  }
  cell(w2, `C${r}`, "※ 카톤 박스라벨은 발주합계 수량에 맞춰 인쇄 > 박스내 몇 입인지 확인하기 위한 용도", { nob: 1, left: 1 });
  [12, 11, 14, 14, 12, 7, 6, 11, 46].forEach((w, i) => (w2.getColumn(i + 1).width = w));

  // ---- 시트3: ERP
  const w3 = wb.addWorksheet("ERP");
  const H = ["발주생성일", "발주상품코드", "상태", "거래명세서코드", "입고예정일", "입고예약시간", "마스터코드", "대체코드(88코드)", "상품명", "입고지", "입고지 상세", "박스당입수", "발주수량", "총 발주수량", "공급단가", "공급가", "부가세", "총 합계", "출고(박스)", "소비기한"];
  H.forEach((t, i) => cell(w3, `${colL(i + 1)}1`, t, { fill: 1, bold: 1 }));
  K.rows.forEach((x, i) => { const l = K.lines.find((y) => y.id === x.id); [x.created, x.id, x.state, x.stmt, x.inDate, x.resTime, x.master, x.barcode, x.name, x.center, x.floor, x.perBox, x.box, x.ea, x.unit, x.sup, x.vat, x.total, l ? l.ship : 0, l ? dot(l.lot) : ""].forEach((v, j) => cell(w3, `${colL(j + 1)}${i + 2}`, v)); });
  r = K.rows.length + 4;
  ["일자-No.", "순번", "거래처", "거래처명", "담당자", "출하창고", "거래유형", "통화", "환율", "수출업자 P/O No", "비고", "판매No.", "품목코드", "품목명", "수량", "단가", "외화공급가액", "공급가액", "부가세", "합계액", "유통기한(소비기한)"].forEach((t, i) => cell(w3, `${colL(i + 1)}${r}`, t, { fill: 1, bold: 1 })); r++;
  const agg = new Map(); for (const l of ls) { const k = l.prod + "|" + l.lot; if (!agg.has(k)) agg.set(k, { l, q: 0 }); agg.get(k).q += l.ship; }
  for (const { l, q } of agg.values()) {
    const unitBox = (+l.s.unit || 0) * 80, sup = unitBox * q, vat = Math.round(sup * 0.1);
    [+ymd, 1, +st.custCode, st.custName, st.manager, 120, 11, "", "", "", "", "", l.prod, l.s.erpName || l.s.short, q, unitBox, "", sup, vat, sup + vat, dot(l.lot)].forEach((v, j) => cell(w3, `${colL(j + 1)}${r}`, v, j <= 2 || j === 6 || j === 5 ? { fmt: "0" } : {})); r++;
  }
  w3.columns.forEach((c, i) => (c.width = [11, 28, 9, 18, 11, 10, 15, 15, 40][i] || 10));

  // ---- 시트4: 예외 · 조정
  const exc = exceptionList(), adj = adjustList();
  if (exc.length || adj.length) {
    const w4 = wb.addWorksheet("예외제안_조정"); r = 1;
    cell(w4, `A${r}`, `예외 제안 (소비기한 ${st.minMonths}~${st.okMonths}개월)`, { bold: 1, nob: 1 }); r++;
    ["입고지", "제품", "박스", "소비기한", "잔여(개월)"].forEach((t, i) => cell(w4, `${colL(i + 1)}${r}`, t, { fill: 1 })); r++;
    exc.forEach((g) => { [g.center, g.s.short, g.ship, dot(g.lot), +monthsLeft(g.lot)].forEach((v, j) => cell(w4, `${colL(j + 1)}${r}`, v)); r++; });
    r++; cell(w4, `A${r}`, "납품수량 조정", { bold: 1, nob: 1 }); r++;
    ["입고지", "발주상품코드", "제품", "발주", "가능", "사유"].forEach((t, i) => cell(w4, `${colL(i + 1)}${r}`, t, { fill: 1 })); r++;
    adj.forEach((a) => { [a.center, a.id, a.s.short, a.need, a.ship, a.why].forEach((v, j) => cell(w4, `${colL(j + 1)}${r}`, v)); r++; });
    [12, 28, 14, 8, 8, 30].forEach((w, i) => (w4.getColumn(i + 1).width = w));
  }
  return new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/* ---------------- Formtec Design Pro 9 라벨 (.dgf → .dgz) ---------------- */
const TPL = Uint8Array.from(atob(DGF_TPL_B64), (c) => c.charCodeAt(0));
const T_HEAD = TPL.slice(0, 61), T_PAGE = TPL.slice(61, 431), T_BODY = TPL.slice(431);
const TPL_VALS = { code: "K261215-YHPX9ZE", vendor: "좋은영농조합법인(VD6344)", name: "[아올다] 헬로아이 유기농 보리차 (100mL X 10개)", pcode: "M00000316267\r\n ( 8809114981753 )",
  qty: "박스 내 입수량 (  8  )  / \r\n 총 입고수량 (  40    )", exp: "2028-03-03", ct: "박스 번호 (   1    )  /  \r\n전체 박스 수 (    5      )" };
function u16(s) { const b = new Uint8Array(4 + s.length * 2); new DataView(b.buffer).setUint32(0, s.length, true); for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); b[4 + i * 2] = c & 255; b[5 + i * 2] = c >> 8; } return b; }
function find(h, n) { outer: for (let i = 0; i <= h.length - n.length; i++) { for (let j = 0; j < n.length; j++) if (h[i + j] !== n[j]) continue outer; return i; } return -1; }
function cat(parts) { const n = parts.reduce((a, p) => a + p.length, 0), o = new Uint8Array(n); let k = 0; for (const p of parts) { o.set(p, k); k += p.length; } return o; }
function labelBody(v) { let b = T_BODY; for (const [k, old] of Object.entries(TPL_VALS)) { const o = u16(old), i = find(b, o); if (i < 0) throw new Error("라벨 양식 오류: " + k); b = cat([b.slice(0, i), u16(v[k]), b.slice(i + o.length)]); } return b; }
function u32(n) { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; }
function buildDgf(groups) {
  const pages = []; for (const g of groups) for (let i = 0; i < g.length; i += 10) pages.push(g.slice(i, i + 10));
  const parts = [T_HEAD, u32(pages.length)]; let off = T_HEAD.length + 4; const idx = [];
  for (const pg of pages) {
    const start = off; parts.push(T_PAGE); off += T_PAGE.length;
    pg.forEach((v, i) => { const body = labelBody(v); parts.push(u32(i + 1), u32(body.length), body); off += 8 + body.length; });
    idx.push(`${start},${off - start}/`);
  }
  const s = idx.join(""); if (s.length > 256) throw new Error("라벨 장수가 너무 많습니다");
  parts.push(u32(256), new TextEncoder().encode(s.padEnd(256, " ")));
  return cat(parts);
}
async function makeLabel(cname) {
  await loadScript(LIB.zip); const st = settings();
  const c = K.centers.find((x) => x.name === cname), ls = shipLines().filter((l) => l.center === cname);
  const byM = new Map(); ls.forEach((l) => { if (!byM.has(l.master)) byM.set(l.master, { l, n: 0 }); byM.get(l.master).n += l.ship; });
  const groups = [...byM.values()].sort((a, b) => a.l.master.localeCompare(b.l.master)).map(({ l, n }) => Array.from({ length: n }, (_, i) => ({
    code: c.stmt || "", vendor: st.vendor, name: l.name, pcode: `${l.master}\r\n ( ${l.barcode} )`,
    qty: `박스 내 입수량 (  ${l.perBox || 8}  )  / \r\n 총 입고수량 (  ${n * (l.perBox || 8)}    )`, exp: l.lot,
    ct: `박스 번호 (   ${i + 1}    )  /  \r\n전체 박스 수 (    ${n}      )`,
  })));
  const name = `${K.mmdd}_${shortC(cname)}_라벨`;
  const z = new window.JSZip(); z.file(`Design/${name}.dgf`, buildDgf(groups));
  return [await z.generateAsync({ type: "blob", compression: "DEFLATE" }), name + ".dgz"];
}
async function makeUp() {
  await loadScript(LIB.xl);
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet("출고양식");
  ws.addRow(["상품코드", "소비기한", "수량", "주문번호/출고처"]);
  shipLines().forEach((l) => ws.addRow([l.prod, dot(l.lot), l.ship, `컬리 ${K.mmdd}`]));
  return new Blob([await wb.xlsx.writeBuffer()]);
}
async function download(kind, cname) {
  try {
    const sumName = `컬리 발주 정리_${K.inDate.replaceAll("-", "")}.xlsx`, upName = `출고_업로드양식_컬리${K.mmdd}.xlsx`;
    if (kind === "sum") save(await makeSummary(), sumName);
    else if (kind === "label") { const [b, n] = await makeLabel(cname); save(b, n); }
    else if (kind === "up") save(await makeUp(), upName);
    else if (kind === "all") {
      await loadScript(LIB.zip); const z = new window.JSZip();
      z.file(sumName, await makeSummary()); z.file(upName, await makeUp());
      for (const c of K.centers.filter((x) => x.method === "택배" && x.box)) { const [b, n] = await makeLabel(c.name); z.file(n, b); }
      save(await z.generateAsync({ type: "blob" }), `컬리_${K.mmdd}_출고서류.zip`);
    }
  } catch (e) { console.error(e); A.toast("서류 생성 실패: " + e.message, true); }
}

/* ---------------- 5. 재고 차감 ---------------- */
const TAG = "컬리출고";
async function loadDone() {
  K.done = new Set(); const api = A.getApi(); if (!api) return;
  try { (await api.listUploads()).filter((u) => u.status === "applied" && String(u.file_name || "").startsWith(TAG)).forEach((u) => (String(u.file_name).match(/PO:(.+)$/)?.[1] || "").split(",").filter(Boolean).forEach((p) => K.done.add(p))); }
  catch (e) { console.warn(e); }
}
async function applyStock() {
  const ls = K.lines.filter((l) => l.ship > 0 && !K.done.has(l.id)); if (!ls.length) return;
  const total = ls.reduce((a, l) => a + l.ship, 0);
  if (!confirm(`컬리 ${K.mmdd} · ${ls.length}건 · ${total}박스를 재고에서 차감합니다.`)) return;
  K.busy = true; render();
  try {
    const rows = ls.map((l, i) => ({ row: i + 1, product_code: l.prod, expiry_date: l.lot, qty: l.ship, ref: `컬리 ${K.mmdd}` }));
    const name = `${TAG}_${K.mmdd}_PO:${ls.map((l) => l.id).join(",")}`;
    await A.getApi().applyUpload("out", name, await A.sha256(new TextEncoder().encode(name + JSON.stringify(rows))), rows);
    await A.refresh(); await loadDone(); allocate(true); A.toast(`차감 완료 · ${total}박스`);
  } catch (e) { A.toast("차감 실패: " + e.message, true); }
  K.busy = false; render();
}

/* ---------------- 기준 설정 ---------------- */
function openSettings() {
  const st = settings(), sk = skuMap(), cm = centerMap();
  const box = document.createElement("div"); box.className = "cp-modal";
  const f = (k, l, t = "number") => `<label>${l}<input data-set="${k}" type="${t}" value="${A.esc(st[k])}"></label>`;
  box.innerHTML = `<div class="card cp-modal-in"><div class="row between"><h3>컬리 출고 기준 설정</h3><button class="btn sm ghost" data-close>닫기</button></div>
    <div class="cp-form">${f("okMonths", "정상 소비기한 (입고일 + 개월 이상)")}${f("minMonths", "예외 제안 하한 (개월, 미만은 불가)")}${f("parcelUnder", "택배 기준 (센터 총 박스 미만)")}${f("palletCap", "직배송 1PLT 박스 수")}
    ${f("parcelFee", "택배비 (박스당)")}${f("truckFee", "배차비 (센터당)")}${f("manager", "담당자", "text")}${f("custCode", "ERP 거래처코드", "text")}${f("vendor", "라벨 공급사명", "text")}</div>
    <h4>상품 (마스터코드 → ERP)</h4><table class="grid"><thead><tr><th>마스터코드</th><th>표기</th><th>ERP 품목명</th><th>용량</th><th>ERP 코드</th><th>입력단가(개당)</th></tr></thead><tbody>
    ${Object.entries(sk).map(([k, v]) => `<tr data-sku="${k}"><td>${k}</td>${["short", "erpName", "vol", "prod", "unit"].map((x) => `<td><input data-f="${x}" value="${A.esc(v[x] ?? "")}" size="${x === "erpName" ? 14 : 9}"></td>`).join("")}</tr>`).join("")}
    <tr data-sku="new"><td><input data-f="key" placeholder="M000…" size="13"></td>${["short", "erpName", "vol", "prod", "unit"].map((x) => `<td><input data-f="${x}" size="${x === "erpName" ? 14 : 9}"></td>`).join("")}</tr></tbody></table>
    <h4>센터</h4><table class="grid"><thead><tr><th>입고지</th><th>층</th><th>입고시간</th><th>주소</th></tr></thead><tbody>
    ${Object.entries(cm).map(([k, v]) => `<tr data-ctr="${A.esc(k)}"><td>${A.esc(k)}</td><td><input data-f="floor" value="${A.esc(v.floor || "")}" size="4"></td><td><input data-f="time" value="${A.esc(v.time || "")}" size="13"></td><td><input data-f="addr" value="${A.esc(v.addr || "")}" size="40"></td></tr>`).join("")}
    <tr data-ctr="new"><td><input data-f="key" placeholder="입고지명" size="9"></td><td><input data-f="floor" size="4"></td><td><input data-f="time" size="13"></td><td><input data-f="addr" size="40"></td></tr></tbody></table>
    <div class="row gap actions"><button class="btn primary" data-saveset>저장</button></div></div>`;
  document.body.appendChild(box);
  box.addEventListener("click", (e) => {
    if (e.target === box || e.target.closest("[data-close]")) return box.remove();
    if (!e.target.closest("[data-saveset]")) return;
    const v = {}; box.querySelectorAll("[data-set]").forEach((i) => (v[i.dataset.set] = i.type === "number" ? +i.value : i.value)); LS.set("set", v);
    const s2 = {}; box.querySelectorAll("tr[data-sku]").forEach((tr) => { const o = {}; tr.querySelectorAll("[data-f]").forEach((i) => (o[i.dataset.f] = i.value.trim())); const k = tr.dataset.sku === "new" ? o.key : tr.dataset.sku; delete o.key; if (k && o.prod) { o.unit = +o.unit || 0; s2[k] = o; } }); LS.set("sku", s2);
    const c2 = {}; box.querySelectorAll("tr[data-ctr]").forEach((tr) => { const o = {}; tr.querySelectorAll("[data-f]").forEach((i) => (o[i.dataset.f] = i.value)); const k = tr.dataset.ctr === "new" ? o.key?.trim() : tr.dataset.ctr; delete o.key; if (k) c2[k] = o; }); LS.set("center", c2);
    box.remove(); if (K.rows.length) buildLines(); render(); A.toast("기준을 저장했습니다");
  });
}

/* ---------------- 이벤트 ---------------- */
async function onFiles(files) {
  if (!files?.length) return;
  try {
    const rows = []; for (const f of files) rows.push(...parseFile(await f.arrayBuffer()));
    if (!rows.length) return A.toast("발주 행이 없습니다", true);
    const map = new Map(K.rows.map((r) => [r.id, r])); let upd = 0;
    rows.forEach((r) => { if (map.has(r.id)) upd++; map.set(r.id, r); });   // 같은 발주상품코드는 최신(거래명세서코드 포함)으로 교체
    K.rows = [...map.values()]; K.inDate = ""; buildLines(); await loadDone(); allocate(true); render();
    A.toast(`발주 ${rows.length}건을 읽었습니다${upd ? ` (기존 ${upd}건 갱신)` : ""}`);
  } catch (e) { console.error(e); A.toast("읽기 실패: " + e.message, true); }
}
function bind() {
  document.addEventListener("click", (e) => {
    if (!e.target.closest("#kurlyRoot")) return;
    const s = e.target.closest("[data-ku-step]"); if (s && !s.classList.contains("dis")) { K.step = +s.dataset.kuStep; render(); window.scrollTo({ top: 0 }); return; }
    const b = e.target.closest("[data-ku]"); if (!b) return; const a = b.dataset.ku;
    if (a === "settings") openSettings();
    else if (a === "clear") { Object.assign(K, { rows: [], lines: [], groups: [], centers: [], inDate: "", step: 1 }); render(); }
    else if (a === "realloc") { K.groups.forEach((g) => (g.manual = false)); allocate(); render(); }
    else if (a === "apply") applyStock();
    else if (a.startsWith("dl-")) download(a.slice(3), b.dataset.c);
  });
  document.addEventListener("change", (e) => {
    if (!e.target.closest("#kurlyRoot")) return; const t = e.target;
    if (t.id === "kuFile") return onFiles(t.files);
    if (t.id === "kuInDate") { K.inDate = t.value; buildLines(); render(); return; }
    const gk = t.dataset.kuLot ?? t.dataset.kuShip;
    if (gk != null) { const g = K.groups.find((x) => x.key === gk); g.manual = true; if (t.dataset.kuLot != null) { g.lot = t.value; g.ship = g.lot ? Math.min(g.need, lotStock(g.prod, g.lot)) : 0; } else g.ship = Math.max(0, Math.min(g.need, Math.floor(+t.value || 0))); allocate(true); render(); return; }
    const c = K.centers.find((x) => x.name === (t.dataset.kuMethod || t.dataset.kuTime || t.dataset.kuStmt)); if (!c) return;
    if (t.dataset.kuMethod) { c.method = t.value; c.methodManual = true; calcCenters(); render(); }
    else if (t.dataset.kuTime) { c.time = t.value; c.timeManual = true; }
    else if (t.dataset.kuStmt) { c.stmt = t.value.trim(); c.stmtManual = true; }
  });
  document.addEventListener("dragover", (e) => { const d = e.target.closest?.("#kuDrop"); if (d) { e.preventDefault(); d.classList.add("over"); } });
  document.addEventListener("dragleave", (e) => e.target.closest?.("#kuDrop")?.classList.remove("over"));
  document.addEventListener("drop", (e) => { const d = e.target.closest?.("#kuDrop"); if (d) { e.preventDefault(); d.classList.remove("over"); onFiles(e.dataTransfer.files); } });
}
async function show() { if (K.rows.length) { await loadDone(); allocate(true); } render(); }

window.Kurly = { install(b) { A = b; bind(); }, show, _test: { K, parseFile, buildDgf, makeLabel, makeSummary } };
})();
