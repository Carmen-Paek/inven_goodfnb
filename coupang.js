/* =========================================================
 * 쿠팡 출고 — 발주서 업로드 → 재고 확인(로트 배정) → 팔레트/택배 → 서류 출력 → 재고 차감
 *   규칙
 *   1) 같은 센터 · 같은 제품은 소비기한 1개만 납품 (로트 분할 금지)
 *   2) 납품 가능 소비기한 = 입고일 + N개월(기본 9) 이후
 *   3) 기준을 채우지 못하면 수량을 줄이고 '납품수량 조정 리스트'에 기록
 *   4) 팔레트 1개 최대 박스: 20입 192 · 40입 96 · 80입 40 (점유율 합계를 올림)
 *   5) 센터 총 박스가 10 미만이면 택배
 *   app.js 가 window.Coupang.install(bridge) 로 연결
 * ========================================================= */
(() => {
"use strict";
let A;
const $ = (s, r = document) => r.querySelector(s);
const LS = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem("inv-cp:" + k)); return v ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("inv-cp:" + k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};

/* ---------------- 기준정보 ---------------- */
// 쿠팡 상품코드 → 관리명 · 물류코드 · 입수 · 박스환산(발주수량 ÷ div) · 굿 단가(박스)
const SKU_DEF = {
  "12451117": { short: "달콤사과 20", lcode: "229", ea: 20, div: 1, good: 10140 },
  "12451116": { short: "달콤사과 40", lcode: "230", ea: 40, div: 1, good: 20280 },
  "21606719": { short: "달콤사과 80", lcode: "358", ea: 80, div: 8, good: 40560 },
  "21237464": { short: "배도라지 20", lcode: "207", ea: 20, div: 1, good: 8800 },
  "11813260": { short: "배도라지 40", lcode: "208", ea: 40, div: 1, good: 17600 },
  "21606718": { short: "배도라지 80", lcode: "356", ea: 80, div: 8, good: 35200 },
  "37290178": { short: "보리보리 20", lcode: "336", ea: 20, div: 1, good: 5300 },
  "37289217": { short: "보리보리 40", lcode: "337", ea: 40, div: 1, good: 10600 },
  "37778555": { short: "보리보리 80", lcode: "359", ea: 80, div: 8, good: 21200 },
};
const SET_DEF = {
  months: 9, parcelUnder: 10, cap20: 192, cap40: 96, cap80: 40,
  manager: "백혜란", worker: "백선희 주임님",
  saleCode: "120-88-00767.", saleName: "쿠팡로켓", buyCode: "4128129873", buyName: "좋은영농조합법인",
  vendor: "(주)굿에프앤비농업회사법인",
};
const skuMap = () => Object.assign({}, SKU_DEF, LS.get("sku", {}));
const settings = () => Object.assign({}, SET_DEF, LS.get("set", {}));

const C = { step: 1, pos: [], lines: [], groups: [], centers: [], mmdd: "", inDate: "", done: new Set(), refWarn: 0, busy: false };

/* ---------------- 유틸 ---------------- */
const pad = (n) => String(n).padStart(2, "0");
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dot = (s) => (s ? s.replaceAll("-", ".") : "");
const won = (n) => Math.round(+n || 0).toLocaleString("ko-KR");
const num = (v) => { const n = +String(v ?? "").replace(/[,\s]/g, ""); return Number.isFinite(n) ? n : 0; };
function edate(s, m) { // 엑셀 EDATE
  const [y, mo, d] = s.split("-").map(Number);
  const t = new Date(y, mo - 1 + m, 1); const last = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  t.setDate(Math.min(d, last)); return iso(t);
}
function loadScript(src) {
  return new Promise((ok, no) => { if ([...document.scripts].some((s) => s.src === src)) return ok(); const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => no(new Error("라이브러리를 불러오지 못했습니다: " + src)); document.head.appendChild(s); });
}
const LIB = {
  zip: "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js",
  xl: "https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js",
};
function save(blob, name) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const pcode = (s) => "AG00" + s.lcode;
const prodName = (code) => A.state.products.find((p) => p.product_code === code)?.name || "";

/* =========================================================
 * 1. 발주서 읽기
 * ========================================================= */
async function readFiles(fileList) {
  const bufs = [];
  for (const f of fileList) {
    if (/\.zip$/i.test(f.name)) {
      await loadScript(LIB.zip);
      const z = await window.JSZip.loadAsync(await f.arrayBuffer());
      for (const e of Object.values(z.files)) if (!e.dir && /\.xlsx$/i.test(e.name)) bufs.push({ name: e.name, buf: await e.async("arraybuffer") });
    } else if (/\.xlsx?$/i.test(f.name)) bufs.push({ name: f.name, buf: await f.arrayBuffer() });
  }
  const pos = [];
  for (const b of bufs) { try { const po = parsePO(b.buf); if (po) pos.push(po); } catch (e) { console.warn(b.name, e); } }
  return pos;
}
function fixRef(ws) { // 일부 다운로드 파일은 시트 범위(!ref)가 1행으로 잘못 기록됨 → 실제 셀로 다시 계산
  let r = 0, c = 0;
  for (const k of Object.keys(ws)) { if (k[0] === "!") continue; const a = XLSX.utils.decode_cell(k); if (a.r > r) r = a.r; if (a.c > c) c = a.c; }
  ws["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r, c } });
  return ws;
}
function parsePO(buf) {
  const wb = XLSX.read(buf, { type: "array" });
  const ws = fixRef(wb.Sheets[wb.SheetNames[0]]);
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "" });
  const flat = (r) => (r || []).map((x) => String(x ?? "").trim()).filter((x) => x !== "");
  let poNo = "", center = "", addr = "", inDate = "";
  aoa.forEach((r) => { const t = flat(r).join(" "); const m = t.match(/발주서\s*No\.?\s*(\d{6,})/); if (m && !poNo) poNo = m[1]; });
  for (let i = 0; i < aoa.length; i++) {
    const f = flat(aoa[i]);
    if (!poNo && f[0] === "발주번호" && /^\d+$/.test(f[1])) poNo = f[1];
    if (f.includes("입고예정일시") && f.includes("물류센터")) {
      const v = flat(aoa[i + 1]); center = v[0] || ""; addr = v[1] || "";
      const d = v.find((x) => /^\d{4}[/.-]\d{2}[/.-]\d{2}/.test(x)); if (d) inDate = d.slice(0, 10).replace(/[/.]/g, "-");
    }
  }
  const items = [];
  for (let i = 0; i < aoa.length; i++) {
    const v = flat(aoa[i]);
    if (v.length > 10 && /^\d+$/.test(v[0]) && /^\d{6,}$/.test(v[1])) {
      const nx = flat(aoa[i + 1]);
      const exp = [...nx].reverse().find((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)) || "";
      items.push({ code: v[1], name: v[2], qty: num(v[6]), avail: num(v[7]), buy: num(v[12]), sup: num(v[13]), vat: num(v[14]), poExp: exp });
    }
  }
  if (!poNo || !items.length) return null;
  return { po: poNo, center, addr, inDate, items, buf };
}

/* =========================================================
 * 2. 재고 확인 · 로트 배정
 * ========================================================= */
function buildLines() {
  const sk = skuMap(), st = settings();
  const dates = C.pos.map((p) => p.inDate).filter(Boolean).sort();
  C.inDate = C.inDate || dates[0] || A.todayStr();
  C.mmdd = C.mmdd || C.inDate.slice(5).replace("-", "");
  const lines = [], unknown = new Set();
  for (const p of C.pos) for (const it of p.items) {
    if (!it.avail) continue;                                   // 업체납품가능 0 → 제외
    const s = sk[it.code]; if (!s) { unknown.add(it.code + " " + it.name); continue; }
    const poBox = it.qty / s.div, availBox = Math.floor(it.avail / s.div);
    lines.push({ ...it, po: p.po, center: p.center, addr: p.addr, inDate: p.inDate || C.inDate, s, prod: pcode(s), poBox, availBox, ship: availBox, lot: "", note: "" });
  }
  C.lines = lines; C.unknown = [...unknown];
  C.minExp = edate(C.inDate, +st.months);
  allocate();
}
/** 센터 × 제품 그룹마다 한 로트 배정 */
function allocate(keepManual = false) {
  const gm = new Map();
  for (const l of C.lines) { const k = l.center + "|" + l.prod; if (!gm.has(k)) gm.set(k, { key: k, center: l.center, prod: l.prod, s: l.s, lines: [], need: 0 }); gm.get(k).lines.push(l); }
  const prev = new Map((C.groups || []).map((g) => [g.key, g]));
  C.groups = [...gm.values()].map((g) => { g.need = g.lines.reduce((a, l) => a + l.availBox, 0); const p = prev.get(g.key); if (keepManual && p?.manual) { g.manual = true; g.lot = p.lot; g.ship = p.ship; } return g; });
  const rem = new Map(A.state.lots.map((l) => [l.product_code + "|" + l.expiry_date, l.qty]));
  // 직접 고친 그룹 먼저 반영
  C.groups.filter((g) => g.manual).forEach((g) => { const k = g.prod + "|" + g.lot; rem.set(k, (rem.get(k) || 0) - g.ship); });
  const auto = C.groups.filter((g) => !g.manual).sort((a, b) => b.need - a.need);
  for (const g of auto) {
    const p = prev.get(g.key);
    if (groupDone(g) && p?.lot) { g.lot = p.lot; g.ship = p.ship; continue; }   // 이미 차감된 발주는 그대로
    const cands = A.state.lots.filter((l) => l.product_code === g.prod && l.expiry_date >= C.minExp && (rem.get(g.prod + "|" + l.expiry_date) || 0) > 0)
      .map((l) => ({ exp: l.expiry_date, q: rem.get(g.prod + "|" + l.expiry_date) })).sort((a, b) => a.exp.localeCompare(b.exp));
    const full = cands.find((c) => c.q >= g.need);
    const pick = full || cands.sort((a, b) => b.q - a.q || a.exp.localeCompare(b.exp))[0];
    g.lot = pick ? pick.exp : ""; g.ship = pick ? Math.min(pick.q, g.need) : 0;
    if (pick && !groupDone(g)) rem.set(g.prod + "|" + pick.exp, pick.q - g.ship);
  }
  distribute();
}
/** 그룹 출고 박스를 발주서 라인별로 나눔 (앞 발주부터 채움) */
function distribute() {
  for (const g of C.groups) {
    let left = g.ship;
    for (const l of g.lines) { l.lot = g.lot; l.ship = Math.min(l.availBox, left); left -= l.ship; }
    g.short = g.need - g.ship;
  }
  calcCenters();
}
const groupDone = (g) => g.lines.length > 0 && g.lines.every((l) => C.done.has(l.po));
function lotStock(prod, exp) { return A.state.lots.find((l) => l.product_code === prod && l.expiry_date === exp)?.qty || 0; }
function groupMsgs(g) {
  const m = [];
  if (groupDone(g)) return [["ok", "차감 완료"]];
  if (!g.lot) m.push(["warn", "납품 가능 로트 없음 → 조정 리스트"]);
  else if (g.lot < C.minExp) m.push(["error", "기준 소비기한 미달"]);
  const used = C.groups.filter((x) => x.prod === g.prod && x.lot === g.lot && !groupDone(x)).reduce((a, x) => a + x.ship, 0);
  if (g.lot && used > lotStock(g.prod, g.lot)) m.push(["error", `로트 재고 초과 (재고 ${lotStock(g.prod, g.lot)}, 배정 합계 ${used})`]);
  if (g.short > 0 && g.lot) m.push(["warn", `${g.short}박스 납품 불가 → 조정 리스트`]);
  return m;
}
function adjustList() {
  return C.lines.filter((l) => l.ship < l.availBox).map((l) => {
    const g = C.groups.find((x) => x.center === l.center && x.prod === l.prod);
    return { po: l.po, center: l.center, short: l.s.short, code: l.code, name: l.name, qty: l.qty, avail: l.avail, newAvail: l.ship * l.s.div, box: l.availBox, ship: l.ship,
      why: !g.lot ? `기준(${dot(C.minExp)}) 이후 로트 재고 없음` : `단일 로트(${dot(g.lot)}) 재고 부족` };
  });
}

/* =========================================================
 * 3. 출고방식 · 팔레트
 * ========================================================= */
function calcCenters() {
  const st = settings(), cap = { 20: +st.cap20, 40: +st.cap40, 80: +st.cap80 };
  const prev = new Map((C.centers || []).map((c) => [c.name, c]));
  const names = [...new Set(C.lines.map((l) => l.center))];
  C.centers = names.map((name) => {
    const ls = C.lines.filter((l) => l.center === name && l.ship > 0);
    const box = ls.reduce((a, l) => a + l.ship, 0);
    const occ = ls.reduce((a, l) => a + l.ship / (cap[l.s.ea] || cap[20]), 0);
    const autoMethod = box === 0 ? "없음" : box < +st.parcelUnder ? "택배" : "팔레트";
    const p = prev.get(name);
    const method = p?.methodManual ? p.method : autoMethod;
    const c = { name, addr: ls[0]?.addr || C.lines.find((l) => l.center === name)?.addr || "", inDate: ls[0]?.inDate || C.inDate, box, occ, autoMethod, method, methodManual: !!p?.methodManual, time: p?.time || "", lines: ls };
    c.pallets = method === "팔레트" || method === "밀크런" ? splitPallets(ls, cap) : [];
    return c;
  });
}
/** 품목을 팔레트에 채움 — 큰 품목부터, 남는 칸에 다음 품목(필요 시 박스 단위로 나눔) */
function splitPallets(ls, cap) {
  const items = ls.map((l) => ({ l, left: l.ship, cap: cap[l.s.ea] || cap[20] })).sort((a, b) => b.left / b.cap - a.left / a.cap);
  const n = Math.max(1, Math.ceil(items.reduce((a, x) => a + x.left / x.cap, 0) - 1e-9));
  const pals = [...Array(n)].map(() => ({ free: 1, items: [] }));
  for (const it of items) {
    for (const p of pals) {
      if (!it.left) break;
      const fit = Math.min(it.left, Math.floor(p.free * it.cap + 1e-9));
      if (fit <= 0) continue;
      p.items.push({ l: it.l, box: fit }); p.free -= fit / it.cap; it.left -= fit;
    }
    if (it.left) { pals.push({ free: 1 - it.left / it.cap, items: [{ l: it.l, box: it.left }] }); it.left = 0; }
  }
  return pals.filter((p) => p.items.length);
}

/* =========================================================
 * 화면
 * ========================================================= */
function render() {
  const root = $("#coupangRoot"); if (!root) return;
  const st = settings();
  const steps = ["발주서 업로드", "재고 확인 · 로트", "출고방식 · 팔레트", "서류 출력 · 재고 차감"];
  let h = `<div class="cp-steps">${steps.map((s, i) => `<button class="cp-step ${C.step === i + 1 ? "on" : ""} ${C.pos.length || i === 0 ? "" : "dis"}" data-cp-step="${i + 1}"><b>${i + 1}</b>${s}</button>`).join("")}<span class="spacer"></span><button class="btn sm ghost" data-cp="settings">⚙ 기준 설정</button></div>`;
  if (C.step === 1) h += vUpload(st);
  else if (C.step === 2) h += vLots(st);
  else if (C.step === 3) h += vPallets(st);
  else h += vOutput(st);
  root.innerHTML = h;
}
function vUpload(st) {
  let h = `<div class="card"><h3>쿠팡 발주서 업로드</h3>
    <label class="drop" id="cpDrop"><input type="file" id="cpFile" accept=".zip,.xlsx" multiple hidden />
      <strong>발주서리스트 zip 또는 발주서 xlsx(여러 개)를 끌어다 놓거나 클릭</strong>
      <span class="muted small">추가 발주가 오면 같은 화면에서 다시 올리세요 — 이미 차감된 발주는 자동으로 표시됩니다.</span></label>
    <p class="muted small">기준: 같은 센터·같은 제품은 소비기한 1개 · 소비기한 입고일+${st.months}개월 이후 · 팔레트 20입 ${st.cap20} / 40입 ${st.cap40} / 80입 ${st.cap80}박스 · ${st.parcelUnder}박스 미만 택배</p></div>`;
  if (C.pos.length) {
    h += `<div class="card"><div class="row between wrap"><h3>읽은 발주서 ${C.pos.length}건</h3>
      <div class="row gap"><label class="small">입고일 <input type="date" id="cpInDate" value="${C.inDate}"></label><label class="small">출고건 <input id="cpMmdd" value="${A.esc(C.mmdd)}" size="5"></label><button class="btn sm" data-cp="clear">비우기</button><button class="btn primary" data-cp-step="2">재고 확인 →</button></div></div>
      ${C.refWarn ? `<div class="cp-alert warn">재고 이력에 이미 '쿠팡 ${A.esc(C.mmdd)}' 출고 ${C.refWarn}건이 있습니다. 이 화면 밖에서 올린 차감이라 발주번호를 알 수 없어요 — 중복인지 확인하세요.</div>` : ""}
      ${C.unknown?.length ? `<div class="cp-alert error">등록되지 않은 쿠팡 상품코드: ${C.unknown.map(A.esc).join(", ")} — ⚙ 기준 설정에서 추가하세요.</div>` : ""}
      <div class="scroll"><table class="grid"><thead><tr><th>발주번호</th><th>센터</th><th>입고일</th><th>상품</th><th class="num">발주수량</th><th class="num">납품가능</th><th class="num">공급가액</th><th>상태</th></tr></thead><tbody>
      ${C.pos.map((p) => p.items.map((it, i) => `<tr class="${it.avail ? "" : "faint"}">${i === 0 ? `<td rowspan="${p.items.length}">${p.po}</td><td rowspan="${p.items.length}">${A.esc(p.center)}</td><td rowspan="${p.items.length}">${dot(p.inDate)}</td>` : ""}
        <td>${A.esc(skuMap()[it.code]?.short || it.name)} <span class="muted small">${it.code}</span></td><td class="num">${A.fmt(it.qty)}</td><td class="num">${A.fmt(it.avail)}</td><td class="num">${won(it.sup)}</td>
        <td>${C.done.has(p.po) ? '<span class="chip ok">차감 완료</span>' : it.avail ? "" : '<span class="chip">납품가능 0 · 제외</span>'}</td></tr>`).join("")).join("")}
      </tbody></table></div></div>`;
  }
  return h;
}
function vLots() {
  const adj = adjustList(), err = C.groups.some((g) => groupMsgs(g).some((m) => m[0] === "error"));
  let h = `<div class="card"><div class="row between wrap"><h3>재고 확인 · 로트 배정 <span class="muted small">기준 소비기한 ${dot(C.minExp)} 이후 (입고일 ${dot(C.inDate)} + ${settings().months}개월)</span></h3>
    <div class="row gap"><button class="btn sm" data-cp="realloc">자동 배정 다시</button><button class="btn primary" data-cp-step="3">다음: 팔레트 →</button></div></div>
    <div class="scroll"><table class="grid"><thead><tr><th>센터</th><th>제품</th><th>발주번호</th><th class="num">납품가능(박스)</th><th>배정 로트</th><th class="num">로트 재고</th><th class="num">출고(박스)</th><th>확인</th></tr></thead><tbody>`;
  for (const g of C.groups) {
    const lots = A.state.lots.filter((l) => l.product_code === g.prod && (l.qty > 0 || l.expiry_date === g.lot)).sort((a, b) => a.expiry_date.localeCompare(b.expiry_date));
    const ms = groupMsgs(g);
    h += `<tr class="${ms.some((m) => m[0] === "error") ? "row-error" : ms.length ? "row-warn" : ""}"><td>${A.esc(g.center)}</td><td>${A.esc(g.s.short)} <span class="muted small">${g.prod}</span></td>
      <td class="small">${[...new Set(g.lines.map((l) => l.po))].join("<br>")}</td><td class="num">${g.need}</td>
      <td><select data-cp-lot="${A.esc(g.key)}"><option value="">— 없음 —</option>${lots.map((l) => `<option value="${l.expiry_date}" ${l.expiry_date === g.lot ? "selected" : ""}>${dot(l.expiry_date)} (${l.qty})${l.expiry_date < C.minExp ? " · 기준미달" : ""}</option>`).join("")}</select>${g.manual ? ' <span class="chip">수정</span>' : ""}</td>
      <td class="num">${g.lot ? lotStock(g.prod, g.lot) : "-"}</td>
      <td class="num"><input type="number" min="0" max="${g.need}" value="${g.ship}" data-cp-ship="${A.esc(g.key)}" style="width:70px"></td>
      <td class="small">${ms.map((m) => `<span class="chip ${m[0] === "error" ? "alert" : m[0] === "ok" ? "ok" : "warn"}">${A.esc(m[1])}</span>`).join(" ") || '<span class="chip ok">OK</span>'}</td></tr>`;
  }
  h += `</tbody></table></div>${err ? '<div class="cp-alert error">빨간 행을 해결해야 서류를 출력·차감할 수 있습니다.</div>' : ""}</div>`;
  h += `<div class="card"><div class="row between"><h3>납품수량 조정 리스트 <span class="muted small">${adj.length}건 — 쿠팡 업체납품가능수량을 이 값으로 입력</span></h3>${adj.length ? '<button class="btn sm" data-cp="dl-adj">엑셀</button>' : ""}</div>
    ${adj.length ? `<div class="scroll"><table class="grid"><thead><tr><th>센터</th><th>발주번호</th><th>제품</th><th class="num">발주수량</th><th class="num">현재 납품가능</th><th class="num">조정 납품가능</th><th class="num">박스</th><th>사유</th></tr></thead><tbody>
    ${adj.map((a) => `<tr><td>${A.esc(a.center)}</td><td>${a.po}</td><td>${A.esc(a.short)}</td><td class="num">${a.qty}</td><td class="num">${a.avail}</td><td class="num"><b>${a.newAvail}</b></td><td class="num">${a.box} → ${a.ship}</td><td class="small">${A.esc(a.why)}</td></tr>`).join("")}</tbody></table></div>` : '<p class="muted">조정할 발주가 없습니다.</p>'}</div>`;
  return h;
}
function vPallets() {
  const st = settings();
  let h = `<div class="card"><div class="row between wrap"><h3>출고방식 · 팔레트 <span class="muted small">${st.parcelUnder}박스 미만 택배 · 팔레트 수 = 박스 ÷ 최대 박스(20입 ${st.cap20}/40입 ${st.cap40}/80입 ${st.cap80}) 합계 올림</span></h3>
    <button class="btn primary" data-cp-step="4">다음: 서류 출력 →</button></div><div class="cp-centers">`;
  for (const c of C.centers) {
    h += `<div class="cp-center"><div class="row between"><b>${A.esc(c.name)}</b><span class="muted small">${dot(c.inDate)} · ${c.box}박스 · 점유 ${c.occ.toFixed(2)}</span></div>
      <div class="row gap small" style="margin:6px 0"><select data-cp-method="${A.esc(c.name)}">${["팔레트", "택배", "밀크런", "없음"].map((m) => `<option ${m === c.method ? "selected" : ""}>${m}</option>`).join("")}</select>
      ${c.methodManual && c.method !== c.autoMethod ? `<span class="chip warn">자동: ${c.autoMethod}</span>` : ""}
      <input placeholder="입고시간 (예 09:30)" value="${A.esc(c.time)}" data-cp-time="${A.esc(c.name)}" size="12"></div>
      ${c.pallets.length ? c.pallets.map((p, i) => `<div class="cp-pal"><span class="chip">${c.pallets.length}-${i + 1} · PALLET_${pad3(i + 1)}</span> ${p.items.map((x) => `${A.esc(x.l.s.short)} ${x.box}`).join(" + ")}박스</div>`).join("")
        : `<div class="muted small">${c.lines.map((l) => `${A.esc(l.s.short)} ${l.ship}`).join(" + ")}박스 ${c.method === "택배" ? "· 팔레트라벨링 제외" : ""}</div>`}</div>`;
  }
  return h + "</div></div>";
}
const pad3 = (n) => String(n).padStart(3, "0");
function vOutput() {
  const tot = C.lines.reduce((a, l) => a + l.ship, 0), sup = C.lines.reduce((a, l) => a + amt(l).sup, 0);
  const pending = C.lines.filter((l) => l.ship > 0 && !C.done.has(l.po));
  const blocked = C.groups.some((g) => groupMsgs(g).some((m) => m[0] === "error"));
  return `<div class="card"><h3>서류 출력 <span class="muted small">출고건 ${A.esc(C.mmdd)} · ${C.centers.filter((c) => c.box).length}센터 · ${tot}박스 · 쿠팡 공급가액 ${won(sup)}</span></h3>
    ${blocked ? '<div class="cp-alert error">재고 확인 단계에 해결하지 않은 오류가 있습니다.</div>' : ""}
    <div class="cp-dl">
      <button class="btn" data-cp="dl-order" ${blocked ? "disabled" : ""}>① ${A.esc(C.mmdd)} 쿠팡발주.xlsx</button>
      <button class="btn" data-cp="dl-label" ${blocked ? "disabled" : ""}>② ${A.esc(C.mmdd)}_팔레트라벨링리스트.docx</button>
      <button class="btn" data-cp="dl-sheet" ${blocked ? "disabled" : ""}>③ 발주서내역 ${A.esc(C.mmdd)}시트.xlsx</button>
      <button class="btn" data-cp="dl-upform" ${blocked ? "disabled" : ""}>④ 출고_업로드양식.xlsx</button>
      <button class="btn" data-cp="dl-adj">⑤ 납품수량 조정 리스트.xlsx</button>
      <button class="btn primary" data-cp="dl-all" ${blocked ? "disabled" : ""}>전체 zip 다운로드</button>
    </div></div>
    <div class="card"><h3>재고 차감</h3>
      <p class="muted small">참조 '쿠팡 ${A.esc(C.mmdd)}'로 소비기한 로트에서 차감합니다. 발주번호가 함께 기록되어 같은 발주는 두 번 차감되지 않습니다.</p>
      ${pending.length ? `<div class="scroll"><table class="grid"><thead><tr><th>자식코드</th><th>제품</th><th class="num">수량</th><th>센터 · 발주</th></tr></thead><tbody>${upRows(pending).map((r) => `<tr><td>${r.product_code}-${r.expiry_date.replaceAll("-", "")}</td><td>${A.esc(prodName(r.product_code))}</td><td class="num">${r.qty}</td><td class="small">${A.esc(r.memo)}</td></tr>`).join("")}</tbody></table></div>
      <div class="row gap actions"><button class="btn primary" data-cp="apply" ${blocked || C.busy ? "disabled" : ""}>재고에 반영 (${pending.reduce((a, l) => a + l.ship, 0)}박스)</button></div>`
      : '<p><span class="chip ok">이 출고건의 발주는 모두 차감되었습니다.</span></p>'}</div>`;
}

/* ---------------- 금액 ---------------- */
function amt(l) { // 부분 납품이면 발주금액 × 출고박스/발주박스
  const f = l.poBox ? l.ship / l.poBox : 0;
  const sup = Math.round(l.sup * f), vat = Math.round(l.vat * f);
  return { buy: sup + vat, sup, vat, gsup: l.s.good * l.ship, gvat: Math.round(l.s.good * l.ship * 0.1) };
}
function shipLines() { // 센터 순서대로, 출고 박스 > 0
  const order = C.centers.map((c) => c.name);
  return C.lines.filter((l) => l.ship > 0).sort((a, b) => order.indexOf(a.center) - order.indexOf(b.center));
}
function upRows(ls) {
  return ls.map((l) => ({ product_code: l.prod, expiry_date: l.lot, qty: l.ship, ref: `쿠팡 ${C.mmdd}`, memo: `${l.center} · ${l.po}` }));
}

/* =========================================================
 * 4. 서류
 * ========================================================= */
const BORDER = { top: { style: "thin" }, left: { style: "thin" }, bottom: { style: "thin" }, right: { style: "thin" } };
const HEAD = { font: { bold: true, name: "맑은 고딕", size: 10 }, fill: { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9E1F2" } }, alignment: { horizontal: "center", vertical: "middle", wrapText: true }, border: BORDER };
function putRow(ws, r, vals, opt = {}) {
  vals.forEach((v, i) => {
    if (v === undefined) return;
    const c = ws.getCell(r, i + 1 + (opt.off || 0)); c.value = v;
    c.font = Object.assign({ name: "맑은 고딕", size: 10 }, opt.font || {}); c.border = BORDER;
    c.alignment = { horizontal: typeof v === "number" ? "right" : "center", vertical: "middle", wrapText: !!opt.wrap };
    if (typeof v === "number" && !opt.plain) c.numFmt = "#,##0";
    if (v instanceof Date) c.numFmt = "yyyy-mm-dd";
    if (opt.fill) c.fill = opt.fill;
  });
}
function headRow(ws, r, vals, off = 0) { vals.forEach((v, i) => { const c = ws.getCell(r, i + 1 + off); c.value = v; Object.assign(c, HEAD); c.font = HEAD.font; c.fill = HEAD.fill; c.alignment = HEAD.alignment; c.border = BORDER; }); }
const dt = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
async function wbBuffer(wb) { return new Blob([await wb.xlsx.writeBuffer()], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }); }

// ① 쿠팡발주.xlsx
async function makeOrderXlsx() {
  await loadScript(LIB.xl); const st = settings();
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("Sheet1");
  ws.columns = [4, 12, 10, 11, 9, 13, 11, 11, 34, 11, 3, 7, 12, 12, 11, 12, 12, 11].map((w) => ({ width: w }));
  ws.mergeCells("M2:O2"); ws.mergeCells("P2:R2"); headRow(ws, 2, ["쿠팡판매"], 12); headRow(ws, 2, ["좋은영농 구매"], 15);
  headRow(ws, 3, ["", "발주번호", "센터명", "날짜", "물류코드", "상품명", "소비기한", "상품코드", "제품명", "소비기한", "", "수량", "매입가", "공급가액", "부가세", "매입가", "공급가액", "부가세"]);
  let r = 4; const ls = shipLines();
  for (const l of ls) { const a = amt(l); putRow(ws, r++, [l.s.short + dot(l.lot), +l.po, l.center, dt(l.inDate), +l.s.lcode, l.s.short, dt(l.lot), +l.code, l.name, l.poExp ? dt(l.poExp) : "", "", l.ship, a.buy, a.sup, a.vat, a.gsup + a.gvat, a.gsup, a.gvat], { plain: false }); }
  const e = r - 1;
  putRow(ws, r, ["", "합계", "", "", "", "", "", "", "", "", "", { formula: `SUM(L4:L${e})` }, { formula: `SUM(M4:M${e})` }, { formula: `SUM(N4:N${e})` }, { formula: `SUM(O4:O${e})` }, { formula: `SUM(P4:P${e})` }, { formula: `SUM(Q4:Q${e})` }, { formula: `SUM(R4:R${e})` }], { font: { bold: true } });
  for (let c = 12; c <= 18; c++) ws.getCell(r, c).numFmt = "#,##0";
  // SKU별 정리
  const sk = new Map(); for (const l of ls) { const k = l.prod + "|" + l.lot; if (!sk.has(k)) sk.set(k, { prod: l.prod, s: l.s, lot: l.lot, q: 0, sup: 0, vat: 0 }); const x = sk.get(k), a = amt(l); x.q += l.ship; x.sup += a.sup; x.vat += a.vat; }
  r += 2; ws.getCell(r, 2).value = `SKU별 정리 (${C.mmdd} 출고건)`; ws.getCell(r, 2).font = { bold: true, name: "맑은 고딕" }; r++;
  ws.mergeCells(r, 6, r, 9); ws.mergeCells(r, 10, r, 13); headRow(ws, r, ["쿠팡 판매"], 5); headRow(ws, r, ["좋은영농 구매"], 9); r++;
  headRow(ws, r, ["SKU코드", "상품명", "소비기한", "주문수량", "쿠팡매입단가(개당)", "공급가액", "세액", "합산", "좋은영농단가(개당)", "공급가액", "세액", "합산"], 1); r++;
  const s0 = r, skus = [...sk.values()];
  for (const x of skus) { const g = x.s.good * x.q, gv = Math.round(g * 0.1); putRow(ws, r++, [x.prod, x.s.short, dt(x.lot), x.q, Math.round(x.sup / x.q), x.sup, x.vat, x.sup + x.vat, x.s.good, g, gv, g + gv], { off: 1 }); }
  putRow(ws, r, ["합계", "", "", { formula: `SUM(E${s0}:E${r - 1})` }, "", { formula: `SUM(G${s0}:G${r - 1})` }, { formula: `SUM(H${s0}:H${r - 1})` }, { formula: `SUM(I${s0}:I${r - 1})` }, "", { formula: `SUM(K${s0}:K${r - 1})` }, { formula: `SUM(L${s0}:L${r - 1})` }, { formula: `SUM(M${s0}:M${r - 1})` }], { off: 1, font: { bold: true } });
  // 판매입력 / 구매입력 (ERP 붙여넣기)
  const ymdN = +C.inDate.replaceAll("-", "");
  r += 2; ws.getCell(r, 1).value = "판매입력"; ws.getCell(r, 1).font = { bold: true }; r++;
  headRow(ws, r++, ["일자", "순번", "거래처코드", "거래처명", "담당자", "출하창고", "거래유형", "통화", "환율", "품목코드", "품목명", "수량", "단가", "외화금액", "공급가액", "부가세", "합계액", "적요"]);
  for (const x of skus) putRow(ws, r++, [ymdN, 1, st.saleCode, st.saleName, st.manager, 100, 11, "", "", x.prod, "", x.q, "", "", x.sup, x.vat, x.sup + x.vat, ""], { plain: false });
  r += 1; ws.getCell(r, 1).value = "구매입력"; ws.getCell(r, 1).font = { bold: true }; r++;
  headRow(ws, r++, ["일자", "순번", "거래처코드", "거래처명", "담당자", "입고창고", "거래유형", "통화", "환율", "품목코드", "품목명", "규격명", "수량", "단가", "외화금액", "공급가액", "부가세", "합계"]);
  for (const x of skus) { const g = x.s.good * x.q, gv = Math.round(g * 0.1); putRow(ws, r++, [ymdN, 1, +st.buyCode, st.buyName, st.manager, 100, 21, "", "", x.prod, "", "", x.q, x.s.good, "", g, gv, g + gv]); }
  [1, 2, 6, 7].forEach((c) => { for (let i = 1; i <= r; i++) { const cell = ws.getCell(i, c); if (typeof cell.value === "number" && c !== 1) cell.numFmt = "0"; } });
  // 발주서 원본 시트
  const done = new Set();
  for (const l of ls) { if (done.has(l.po)) continue; done.add(l.po); const p = C.pos.find((x) => x.po === l.po); if (p) await copyPoSheet(wb, p); }
  return wbBuffer(wb);
}
async function copyPoSheet(wb, p) {
  const src = new ExcelJS.Workbook(); await src.xlsx.load(p.buf.slice(0));
  const s = src.worksheets[0]; const d = wb.addWorksheet(`발주서리스트_${p.po}_${p.po}`.slice(0, 31));
  s.columns?.forEach((col, i) => { if (col?.width) d.getColumn(i + 1).width = col.width; });
  s.eachRow({ includeEmpty: true }, (row, rn) => {
    if (row.height) d.getRow(rn).height = row.height;
    row.eachCell({ includeEmpty: true }, (cell, cn) => { const t = d.getCell(rn, cn); t.value = cell.value; t.style = JSON.parse(JSON.stringify(cell.style || {})); });
  });
  (s.model?.merges || []).forEach((m) => { try { d.mergeCells(m); } catch { /* 무시 */ } });
}

// ② 팔레트라벨링리스트.docx — 기존 수기 양식(1217_팔레트라벨링리스트.docx)을 그대로 복제해 글자만 바꿈
const LABEL_DOCX_B64 = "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";
async function makeLabelDocx() {
  await loadScript(LIB.zip); const st = settings();
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const zip = await window.JSZip.loadAsync(Uint8Array.from(atob(LABEL_DOCX_B64), (c) => c.charCodeAt(0)));
  const doc = new DOMParser().parseFromString(await zip.file("word/document.xml").async("string"), "application/xml");
  const body = doc.getElementsByTagNameNS(W, "body")[0];
  const paras = [...body.childNodes].filter((n) => n.localName === "p");
  const T = { first: paras.slice(0, 10), item: paras[10], breakHead: paras[11] };   // 0~9: 머리 블록, 10: 품목 줄, 11: 페이지나눔+제목
  paras.forEach((p) => body.removeChild(p));
  const sect = [...body.childNodes].find((n) => n.localName === "sectPr");
  const setText = (p, text) => { // 첫 글자 런에 전체 문장, 나머지 글자 런 삭제 (페이지나눔 런은 유지)
    const runs = [...p.getElementsByTagNameNS(W, "r")].filter((r) => r.getElementsByTagNameNS(W, "t").length);
    runs.forEach((r, i) => { if (i === 0) { const t = r.getElementsByTagNameNS(W, "t")[0]; t.textContent = text; t.setAttributeNS("http://www.w3.org/XML/1998/namespace", "xml:space", "preserve"); } else r.parentNode.removeChild(r); });
    return p;
  };
  const add = (tpl, text) => body.insertBefore(text == null ? tpl.cloneNode(true) : setText(tpl.cloneNode(true), text), sect);
  let first = true, n = 0;
  for (const c of C.centers) {
    if (!c.pallets.length) continue;
    const md = `${+c.inDate.slice(5, 7)}/${+c.inDate.slice(8, 10)}`;
    c.pallets.forEach((p, i) => {
      const ea = p.items.reduce((a, x) => a + x.box * x.l.s.div, 0);
      const pos = [...new Set(p.items.map((x) => x.l.po))], codes = [...new Set(p.items.map((x) => x.l.code))];
      add(first ? T.first[0] : T.breakHead, "팔레트 라벨링 리스트"); first = false;
      add(T.first[1], " ".repeat(30) + `(   ${ea}   box)`);
      add(T.first[2], `${c.pallets.length}-${i + 1}`);
      add(T.first[3], `(${md} ${c.name} 물류센터)`);
      add(T.first[4], "발주번호 :   " + pos.join(", "));
      add(T.first[5], "컨테이너명 : PALLET_" + pad3(i + 1));
      add(T.first[6], "업체명 : " + st.vendor);
      add(T.first[7], "SKU ID : " + codes.join(", "));
      add(T.first[8]); add(T.first[9]);
      const byCode = new Map(); p.items.forEach((x) => { const k = x.l.code; if (!byCode.has(k)) byCode.set(k, { l: x.l, box: 0 }); byCode.get(k).box += x.box; });
      [...byCode.values()].forEach((x, j) => add(T.item, x.l.s.div > 1 ? `${j + 1}. ${x.l.name}- ${x.box * x.l.s.div}(${x.box})BOX` : `${j + 1}. ${x.l.name}- ${x.box} BOX`));
      n++;
    });
  }
  if (!n) add(T.first[0], "팔레트 출고 센터가 없습니다 (전부 택배).");
  zip.file("word/document.xml", new XMLSerializer().serializeToString(doc));
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}

// ③ 발주서내역 mmdd 시트
async function makeSheetXlsx() {
  await loadScript(LIB.xl); const st = settings();
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet(C.mmdd);
  ws.columns = [7, 9, 11, 9, 11, 10, 11, 10, 9, 12, 13, 11, 7, 7, 8, 50, 26].map((w) => ({ width: w }));
  ws.getCell("B3").value = "굿"; ws.getCell("D3").value = "쿠팡"; ws.getCell("H3").value = "[굿에프앤비 발주]";
  ws.getCell("G3").value = dt(C.minExp); ws.getCell("G3").numFmt = "yyyy-mm-dd"; ws.getCell("F3").value = "기준기한";
  headRow(ws, 4, ["코드", "단가", "금액", "단가", "금액", "", "입고일", "센터", "입고시간", "발주번호", "제품명", "소비기한", "실출고", "팔레트", "쿠팡수량", "주소지", "비고"]);
  let r = 5; const ls = shipLines(); const first = r;
  for (const c of C.centers) {
    const cl = ls.filter((l) => l.center === c.name); if (!cl.length) continue;
    const r0 = r;
    cl.forEach((l, i) => {
      const a = amt(l), adj = l.ship < l.availBox ? `납품조정 ${l.availBox}→${l.ship}` : "";
      putRow(ws, r, [+l.s.lcode, l.s.good, a.gsup, Math.round(a.sup / l.ship), a.sup, pcode(l.s),
        r === first ? dt(c.inDate) : "", i === 0 ? c.name : "", i === 0 ? (c.method === "팔레트" ? c.time : c.method === "밀크런" ? "밀크런" : c.method) : "",
        +l.po, l.s.short, dot(l.lot), l.ship, i === 0 ? (c.pallets.length || (c.method === "택배" ? "택배" : 0)) : "", l.ship, i === 0 ? c.addr : "", adj], { wrap: true });
      r++;
    });
    if (cl.length > 1) ["H", "I", "N", "P"].forEach((col) => ws.mergeCells(`${col}${r0}:${col}${r - 1}`));
  }
  if (r - 1 > first) ws.mergeCells(`G${first}:G${r - 1}`);
  ws.getCell("C2").value = { formula: `SUM(C${first}:C${r - 1})` }; ws.getCell("E2").value = { formula: `SUM(E${first}:E${r - 1})` };
  ["C2", "E2"].forEach((k) => (ws.getCell(k).numFmt = "#,##0"));
  ["M", "N", "O"].forEach((col) => { const c = ws.getCell(`${col}${r}`); c.value = { formula: `SUM(${col}${first}:${col}${r - 1})` }; c.font = { bold: true }; c.border = BORDER; });
  // 작업요청 (80 품목 라벨)
  r += 2; ws.getCell(`G${r}`).value = `작업요청 TO ${st.worker}`; ws.getCell(`G${r}`).font = { bold: true }; r++;
  headRow(ws, r++, ["발주번호", "제품명", "라벨 수량", "지점", "요청사항", "비 고"], 6);
  const lab = new Map(); ls.filter((l) => l.s.div > 1).forEach((l) => { const k = l.po + "|" + l.s.short; if (!lab.has(k)) lab.set(k, { l, box: 0 }); lab.get(k).box += l.ship; });
  for (const { l, box } of lab.values()) { const c = C.centers.find((x) => x.name === l.center); putRow(ws, r++, [+l.po, l.s.short, box, l.center, c?.method === "택배" ? "* 택배" : "", ""], { off: 6, plain: true }); }
  // 서류 출력
  r += 1; headRow(ws, r++, ["서류", "출력 부수"], 6);
  [["라벨+적재리스트", "각 2부"], ["팔레트라벨링 리스트", "각 2부"], ["80 카톤 박스 스티커", "해당 상품"], ["이동전표", "출력"], ["출고 요청서 (소장님)", "출력"]].forEach((x) => putRow(ws, r++, x, { off: 6 }));
  return wbBuffer(wb);
}
// ④ 출고_업로드양식
async function makeUpForm() {
  await loadScript(LIB.xl);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("출고양식");
  ws.addRow(["상품코드", "소비기한", "수량", "주문번호/출고처"]);
  shipLines().forEach((l) => ws.addRow([l.prod, dot(l.lot), l.ship, `쿠팡 ${C.mmdd}`]));
  ws.columns = [{ width: 12 }, { width: 12 }, { width: 8 }, { width: 18 }];
  return wbBuffer(wb);
}
// ⑤ 조정 리스트
async function makeAdjXlsx() {
  await loadScript(LIB.xl);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet("납품수량 조정");
  headRow(ws, 1, ["센터", "발주번호", "상품코드", "제품", "발주수량", "현재 납품가능", "조정 납품가능", "박스(전→후)", "사유"]);
  adjustList().forEach((a, i) => putRow(ws, i + 2, [a.center, +a.po, +a.code, a.short, a.qty, a.avail, a.newAvail, `${a.box} → ${a.ship}`, a.why], { plain: true }));
  ws.columns = [10, 12, 11, 13, 9, 11, 11, 11, 32].map((w) => ({ width: w }));
  return wbBuffer(wb);
}
const MAKERS = {
  order: [makeOrderXlsx, () => `${C.mmdd} 쿠팡발주.xlsx`],
  label: [makeLabelDocx, () => `${C.mmdd}_팔레트라벨링리스트.docx`],
  sheet: [makeSheetXlsx, () => `${C.mmdd}_발주서내역(${C.mmdd}시트).xlsx`],
  upform: [makeUpForm, () => `출고_업로드양식_${C.mmdd}.xlsx`],
  adj: [makeAdjXlsx, () => `${C.mmdd}_납품수량_조정리스트.xlsx`],
};
async function download(kind) {
  try {
    if (kind === "all") {
      await loadScript(LIB.zip); const z = new window.JSZip();
      for (const k of ["order", "label", "sheet", "upform", "adj"]) { const [f, n] = MAKERS[k]; z.file(n(), await f()); }
      save(await z.generateAsync({ type: "blob" }), `${C.mmdd}_쿠팡출고서류.zip`);
    } else { const [f, n] = MAKERS[kind]; save(await f(), n()); }
  } catch (e) { console.error(e); A.toast("서류 생성 실패: " + e.message, true); }
}

/* =========================================================
 * 5. 재고 차감
 * ========================================================= */
const FILE_TAG = "쿠팡출고";
async function loadDone() {
  C.done = new Set(); C.refWarn = 0;
  const api = A.getApi(); if (!api) return;
  try {
    const ups = await api.listUploads();
    ups.filter((u) => u.status === "applied" && String(u.file_name || "").startsWith(FILE_TAG)).forEach((u) => { (String(u.file_name).match(/PO:([\d,]+)/)?.[1] || "").split(",").filter(Boolean).forEach((p) => C.done.add(p)); });
    if (C.mmdd) {
      const mv = await api.listMovements();
      const legacy = new Set(ups.filter((u) => u.status === "applied" && !String(u.file_name || "").startsWith(FILE_TAG)).map((u) => u.id));
      C.refWarn = mv.filter((m) => m.kind === "out" && m.ref === `쿠팡 ${C.mmdd}` && legacy.has(m.upload_id)).length;
    }
  } catch (e) { console.warn(e); }
}
async function applyStock() {
  const ls = C.lines.filter((l) => l.ship > 0 && !C.done.has(l.po));
  if (!ls.length) return;
  const pos = [...new Set(ls.map((l) => l.po))].sort();
  const total = ls.reduce((a, l) => a + l.ship, 0);
  if (!confirm(`쿠팡 ${C.mmdd} · 발주 ${pos.length}건 · ${total}박스를 재고에서 차감합니다.`)) return;
  C.busy = true; render();
  try {
    const rows = upRows(ls).map((r, i) => ({ row: i + 1, product_code: r.product_code, expiry_date: r.expiry_date, qty: r.qty, ref: r.ref }));
    const name = `${FILE_TAG}_${C.mmdd}_PO:${pos.join(",")}`;
    const hash = await A.sha256(new TextEncoder().encode(name + JSON.stringify(rows)));
    await A.getApi().applyUpload("out", name, hash, rows);
    await A.refresh(); await loadDone();
    A.toast(`차감 완료 · ${total}박스`);
  } catch (e) { A.toast("차감 실패: " + e.message, true); }
  C.busy = false; render();
}

/* =========================================================
 * 기준 설정 (모달)
 * ========================================================= */
function openSettings() {
  const st = settings(), sk = LS.get("sku", {});
  const box = document.createElement("div"); box.className = "cp-modal";
  const f = (k, l, t = "text") => `<label>${l}<input data-set="${k}" type="${t}" value="${A.esc(st[k])}"></label>`;
  box.innerHTML = `<div class="card cp-modal-in"><div class="row between"><h3>쿠팡 출고 기준 설정</h3><button class="btn sm ghost" data-close>닫기</button></div>
    <div class="cp-form">${f("months", "납품 가능 소비기한 (입고일 + 개월)", "number")}${f("parcelUnder", "택배 기준 (센터 총 박스 미만)", "number")}
    ${f("cap20", "팔레트 최대 박스 · 20입", "number")}${f("cap40", "팔레트 최대 박스 · 40입", "number")}${f("cap80", "팔레트 최대 박스 · 80입", "number")}
    ${f("manager", "담당자 (판매·구매입력)")}${f("worker", "작업요청 받는 사람")}${f("vendor", "업체명 (팔레트 라벨)")}</div>
    <h4>쿠팡 상품코드 추가 · 수정</h4><p class="muted small">기본 9개 품목은 등록되어 있습니다. 새 상품코드만 추가하세요. 입수: 20/40/80, 환산: 발주수량 ÷ 값 = 박스 (80입=8).</p>
    <table class="grid"><thead><tr><th>쿠팡코드</th><th>관리명</th><th>물류코드</th><th>입수</th><th>환산</th><th>굿단가</th><th></th></tr></thead><tbody id="cpSkuRows">
    ${Object.entries(Object.assign({}, SKU_DEF, sk)).map(([k, v]) => `<tr><td>${k}</td><td>${A.esc(v.short)}</td><td>${v.lcode}</td><td>${v.ea}</td><td>${v.div}</td><td class="num">${won(v.good)}</td><td>${sk[k] ? `<button class="btn sm ghost" data-delsku="${k}">삭제</button>` : ""}</td></tr>`).join("")}
    <tr><td><input id="nk" size="9"></td><td><input id="ns" size="10" placeholder="달콤사과 20"></td><td><input id="nl" size="4"></td><td><input id="ne" size="3"></td><td><input id="nd" size="2" value="1"></td><td><input id="ng" size="7"></td><td><button class="btn sm" data-addsku>추가</button></td></tr></tbody></table>
    <div class="row gap actions"><button class="btn primary" data-saveset>저장</button></div></div>`;
  document.body.appendChild(box);
  box.addEventListener("click", (e) => {
    if (e.target === box || e.target.closest("[data-close]")) box.remove();
    if (e.target.closest("[data-saveset]")) {
      const v = {}; box.querySelectorAll("[data-set]").forEach((i) => (v[i.dataset.set] = i.type === "number" ? +i.value : i.value));
      LS.set("set", v); box.remove(); if (C.pos.length) { buildLines(); } render(); A.toast("기준을 저장했습니다");
    }
    if (e.target.closest("[data-addsku]")) {
      const k = $("#nk", box).value.trim(); if (!/^\d{6,}$/.test(k)) return A.toast("쿠팡 상품코드를 확인하세요", true);
      const s2 = LS.get("sku", {}); s2[k] = { short: $("#ns", box).value.trim(), lcode: $("#nl", box).value.trim(), ea: +$("#ne", box).value, div: +$("#nd", box).value || 1, good: num($("#ng", box).value) };
      LS.set("sku", s2); box.remove(); openSettings();
    }
    const del = e.target.closest("[data-delsku]")?.dataset.delsku; if (del) { const s2 = LS.get("sku", {}); delete s2[del]; LS.set("sku", s2); box.remove(); openSettings(); }
  });
}

/* =========================================================
 * 이벤트
 * ========================================================= */
async function onFiles(files) {
  if (!files?.length) return;
  try {
    const pos = await readFiles(files);
    if (!pos.length) return A.toast("발주서를 찾지 못했습니다. 쿠팡 발주서리스트 zip/xlsx인지 확인하세요.", true);
    const map = new Map(C.pos.map((p) => [p.po, p])); pos.forEach((p) => map.set(p.po, p));   // 추가 발주는 합침
    C.pos = [...map.values()].sort((a, b) => a.po.localeCompare(b.po));
    C.inDate = ""; C.mmdd = ""; C.groups = []; C.centers = [];
    buildLines(); await loadDone(); allocate(true); render();
    A.toast(`발주서 ${pos.length}건을 읽었습니다`);
  } catch (e) { console.error(e); A.toast("읽기 실패: " + e.message, true); }
}
function bind() {
  document.addEventListener("click", async (e) => {
    if (!e.target.closest("#coupangRoot")) return;
    const stp = e.target.closest("[data-cp-step]"); if (stp && !stp.classList.contains("dis")) { C.step = +stp.dataset.cpStep; render(); window.scrollTo({ top: 0 }); return; }
    const a = e.target.closest("[data-cp]")?.dataset.cp; if (!a) return;
    if (a === "settings") openSettings();
    else if (a === "clear") { C.pos = []; C.lines = []; C.groups = []; C.centers = []; C.mmdd = ""; C.inDate = ""; C.step = 1; render(); }
    else if (a === "realloc") { C.groups.forEach((g) => (g.manual = false)); allocate(); render(); }
    else if (a === "apply") applyStock();
    else if (a.startsWith("dl-")) download(a.slice(3));
  });
  document.addEventListener("change", (e) => {
    if (!e.target.closest("#coupangRoot")) return;
    const t = e.target;
    if (t.id === "cpFile") return onFiles(t.files);
    if (t.id === "cpInDate") { C.inDate = t.value; C.mmdd = t.value.slice(5).replace("-", ""); buildLines(); loadDone().then(render); return; }
    if (t.id === "cpMmdd") { C.mmdd = t.value.trim(); loadDone().then(render); return; }
    const gk = t.dataset.cpLot ?? t.dataset.cpShip;
    if (gk != null) {
      const g = C.groups.find((x) => x.key === gk); g.manual = true;
      if (t.dataset.cpLot != null) { g.lot = t.value; g.ship = g.lot ? Math.min(g.need, lotStock(g.prod, g.lot)) : 0; }
      else g.ship = Math.max(0, Math.min(g.need, Math.floor(+t.value || 0)));
      allocate(true); render(); return;
    }
    if (t.dataset.cpMethod) { const c = C.centers.find((x) => x.name === t.dataset.cpMethod); c.method = t.value; c.methodManual = true; calcCenters(); render(); return; }
    if (t.dataset.cpTime) { const c = C.centers.find((x) => x.name === t.dataset.cpTime); c.time = t.value; }
  });
  document.addEventListener("dragover", (e) => { const d = e.target.closest?.("#cpDrop"); if (d) { e.preventDefault(); d.classList.add("over"); } });
  document.addEventListener("dragleave", (e) => e.target.closest?.("#cpDrop")?.classList.remove("over"));
  document.addEventListener("drop", (e) => { const d = e.target.closest?.("#cpDrop"); if (d) { e.preventDefault(); d.classList.remove("over"); onFiles(e.dataTransfer.files); } });
}
async function show() {
  if (C.pos.length) { await loadDone(); allocate(true); }
  render();
}

window.Coupang = {
  install(bridge) { A = bridge; bind(); },
  show,
  _test: { C, parsePO, buildLines, allocate, calcCenters, splitPallets, adjustList, makeOrderXlsx, makeLabelDocx, makeSheetXlsx, makeUpForm, makeAdjXlsx, onFiles },
};
})();
