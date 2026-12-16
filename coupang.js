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
  docx: "https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.js",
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

// ② 팔레트라벨링리스트.docx
async function makeLabelDocx() {
  await loadScript(LIB.docx); const D = window.docx, st = settings();
  const F = "맑은 고딕";
  const P = (text, size, bold = false, pageBreakBefore = false) => new D.Paragraph({ pageBreakBefore, children: [new D.TextRun({ text, size: size * 2, bold, font: { name: F, eastAsia: F } })] });
  const kids = []; let first = true;
  const [, m, d] = C.inDate.split("-").map(Number);
  for (const c of C.centers) {
    if (!c.pallets.length) continue;
    const md = c.inDate ? `${+c.inDate.slice(5, 7)}/${+c.inDate.slice(8, 10)}` : `${m}/${d}`;
    c.pallets.forEach((p, i) => {
      const n = p.items.reduce((a, x) => a + x.box * x.l.s.div, 0);
      const pos = [...new Set(p.items.map((x) => x.l.po))], codes = [...new Set(p.items.map((x) => x.l.code))];
      kids.push(P("팔레트 라벨링 리스트", 22, true, !first)); first = false;
      kids.push(P(" ".repeat(30) + `(   ${n}   box)`, 22));
      kids.push(P(`${c.pallets.length}-${i + 1}`, 20));
      kids.push(P(`(${md} ${c.name} 물류센터)`, 20, true));
      kids.push(P("발주번호 :   " + pos.join(", "), 18));
      kids.push(P("컨테이너명 : PALLET_" + pad3(i + 1), 18));
      kids.push(P("업체명 : " + st.vendor, 18));
      kids.push(P("SKU ID : " + codes.join(", "), 18));
      kids.push(P("", 18)); kids.push(P("", 18));
      // 같은 SKU는 한 줄로 합침
      const byCode = new Map(); p.items.forEach((x) => { const k = x.l.code; if (!byCode.has(k)) byCode.set(k, { l: x.l, box: 0 }); byCode.get(k).box += x.box; });
      [...byCode.values()].forEach((x, j) => kids.push(P(x.l.s.div > 1 ? `${j + 1}. ${x.l.name}- ${x.box * x.l.s.div}(${x.box})BOX` : `${j + 1}. ${x.l.name}- ${x.box} BOX`, 18)));
    });
  }
  if (!kids.length) kids.push(P("팔레트 출고 센터가 없습니다 (전부 택배).", 14));
  const doc = new D.Document({ sections: [{ properties: { page: { margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } }, children: kids }] });
  return D.Packer.toBlob(doc);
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
