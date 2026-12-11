// 합성(가상) 데이터 어댑터 — 실제 시장 데이터가 아님.
// 티커에 숫자를 넣어 실제 상장 종목과 겹치지 않게 했다. 판정·검증 로직과 화면 상태를 재현하기 위한 용도.
'use strict';
const cal = require('../engine/calendar');
function rng(seed) { let s = seed >>> 0; return () => { s += 0x6D2B79F5; let t = s; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const SECTORS = [['기술', 'SEC-TEC'], ['헬스케어', 'SEC-HLT'], ['에너지', 'SEC-ENR'], ['산업재', 'SEC-IND'], ['금융', 'SEC-FIN'], ['소비재', 'SEC-CON'], ['유틸리티', 'SEC-UTL'], ['소재', 'SEC-MAT']];
const SYL = ['AR', 'BE', 'CO', 'DI', 'EX', 'FA', 'GO', 'HU', 'IN', 'JO', 'KA', 'LU', 'MO', 'NE', 'OP', 'PR', 'QU', 'RI', 'SA', 'TE', 'UL', 'VA', 'WE', 'XO', 'YA', 'ZE'];
const ET = (d, hm) => `${d}T${hm}:00${cal.etOffsetHours(d) === -4 ? '-04:00' : '-05:00'}`;

function bar(d, P, ret, gap, clv, vol, R, sig) {
  const o = P * (1 + gap), c = P * (1 + ret);
  let rng_ = Math.abs(c - o) + P * sig * (0.6 + R() * 0.8);
  let l = c - clv * rng_, h = l + rng_;
  if (h < Math.max(o, c)) h = Math.max(o, c) * (1 + 0.002); if (l > Math.min(o, c)) l = Math.min(o, c) * (1 - 0.002);
  const vw = (h + l + 2 * c + o) / 5;
  const r = x => Math.round(x * 100) / 100;
  return { d, o: r(o), h: r(h), l: r(l), c: r(c), v: Math.round(vol), vw: r(vw) };
}

function generate(opts = {}) {
  const end = opts.end || '2026-12-10', N = opts.days || 520, R = rng(opts.seed || 7);
  const days = cal.tradingDaysBack(end, N), gauss = () => { let u = 0, v = 0; while (!u) u = R(); v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  const mkt = days.map((_, i) => 0.0004 + 0.009 * gauss() + (i > N - 40 ? 0.001 : 0));
  const sec = SECTORS.map(() => days.map(() => 0.0002 + 0.007 * gauss()));
  const mkSeries = (rets, p0, volBase) => { let P = p0; return days.map((d, i) => { const r = rets[i]; const b = bar(d, P, r, r * 0.3, 0.5 + (r > 0 ? 0.15 : -0.15), volBase * Math.exp(0.25 * gauss()), R, 0.008); P = b.c; return b; }); };
  const index = mkSeries(mkt, 5000, 3e9); const sectorBars = {};
  SECTORS.forEach(([n, etf], k) => { sectorBars[n] = { etf, bars: mkSeries(mkt.map((m, i) => m * 1.0 + sec[k][i]), 80, 2e7) }; });
  const tickers = {}; let used = new Set();
  const special = { VOLT7: ['기술', 'Voltaic Grid Systems'], GLNT4: ['산업재', 'Gallant Machining'], HALO2: ['헬스케어', 'Halo Ridge Therapeutics'], ORCA5: ['에너지', 'Orca Basin Energy'], PXL8: ['기술', 'Pixelforge Semi'], MIRA9: ['소비재', 'Mirabel Brands'], TRDX3: ['금융', 'Tradex Capital'], NEWB1: ['기술', 'Newbridge Cloud'], KELP6: ['소비재', 'Kelp & Co Foods'], ARCX1: ['산업재', 'Arcturus Rail'], BOLT6: ['기술', 'Boltline Devices'], CEDR2: ['유틸리티', 'Cedar Power'], DUNE5: ['에너지', 'Dune Midstream'], ZENO3: ['소재', 'Zenith Ore'] };
  const names = [];
  SECTORS.forEach(([s]) => { for (let k = 0; k < 13; k++) { let t; do { t = SYL[Math.floor(R() * 26)] + SYL[Math.floor(R() * 26)].slice(0, 1 + Math.floor(R() * 2)) + Math.floor(R() * 9 + 1); } while (used.has(t) || special[t]); used.add(t); names.push([t, s, `${t.replace(/\d/, '')} ${['Holdings', 'Group', 'Labs', 'Industries', 'Systems'][k % 5]}`]); } });
  Object.entries(special).forEach(([t, [s, n]]) => names.push([t, s, n]));
  const earnDates = off => days.filter((_, i) => (i + off) % 63 === 0);
  const extraEnd = cal.tradingDaysBack(cal.addDays(end, 40), 30).filter(d => d > end);

  for (const [t, s, name] of names) {
    const k = SECTORS.findIndex(x => x[0] === s), sp = !!special[t];
    const small = !sp && R() < 0.3, beta = 0.7 + R() * 0.8, idioS = small ? 0.035 : 0.017;
    const vb = small ? 4e5 + R() * 8e5 : 1.5e6 + R() * 6e6, p0 = small ? 3 + R() * 10 : 20 + R() * 120;
    const rets = days.map((_, i) => beta * mkt[i] + sec[k][i] + idioS * gauss());
    const volm = days.map(() => Math.exp(0.28 * gauss())); const gap = days.map(() => 0), clv = days.map(() => null);
    const filings = [], quotes = {}, eoff = Math.floor(R() * 63);
    const eDates = earnDates(eoff), history = [];
    const plantEnd = sp ? N - 80 : N - 6;
    // 과거 이벤트 심기 (검증 표본)
    for (let i = 70; i < plantEnd; i += 25 + Math.floor(R() * 50)) {
      const u = R(), d0 = days[i];
      if (u < 0.32) { // 변동성 축소 → 돌파
        for (let j = i - 12; j < i; j++) { rets[j] *= 0.35; volm[j] *= 0.6; }
        const ok = R() < 0.62; rets[i] = 0.03 + R() * 0.05; volm[i] = 2.4 + R() * 1.8; clv[i] = 0.75 + R() * 0.2; gap[i] = rets[i] * 0.2;
        for (let j = 1; j <= 8 && i + j < N; j++) { rets[i + j] += ok ? 0.009 - j * 0.0005 : -0.012; volm[i + j] *= ok ? 1.3 - j * 0.04 : 1.4; }
        i += 8;
      } else if (u < 0.55) { // 실적·가이던스 갭
        const good = R() < 0.6; rets[i] = 0.08 + R() * 0.14; gap[i] = rets[i] * (0.6 + R() * 0.3); volm[i] = 4 + R() * 4; clv[i] = good ? 0.7 + R() * 0.25 : 0.25 + R() * 0.3;
        for (let j = 1; j <= 6 && i + j < N; j++) { rets[i + j] += good ? 0.004 : -0.009; volm[i + j] *= 1.6; }
        const cat = R() < 0.5 ? 'earnings_beat' : R() < 0.6 ? 'guidance_raise' : 'contract';
        filings.push({ form: '8-K', category: cat, ts: ET(d0, '07:00'), reactionTs: ET(d0, '07:04'), title: cat === 'contract' ? '주요 공급 계약 체결' : '분기 실적 발표', source: '합성 공시' });
      } else if (u < 0.72) { // 펌프 후 소멸
        rets[i] = 0.15 + R() * 0.35; gap[i] = rets[i] * 0.3; volm[i] = 6 + R() * 8; clv[i] = 0.15 + R() * 0.35;
        for (let j = 1; j <= 5 && i + j < N; j++) { rets[i + j] += -0.04; volm[i + j] *= 2.2; }
        if (R() < 0.5) filings.push({ form: 'NEWS', category: 'other', rumor: true, ts: ET(d0, '09:50'), title: '출처 불명 인수설', source: '소셜 미디어' });
        if (R() < 0.3) quotes[days[i + 1] || d0] = { halted: true, haltReason: 'LULD' };
      } else if (u < 0.84) { // 증자
        filings.push({ form: 'S-3', category: 'shelf', ts: ET(days[i - 40], '16:30'), title: '일괄신고서 제출', source: '합성 공시' });
        filings.push({ form: '424B5', category: 'offering', ts: ET(days[i - 1], '21:10'), title: '공모 가격 결정', amount: 5e7, source: '합성 공시' });
        rets[i] = -0.1 - R() * 0.1; gap[i] = rets[i] * 0.9; volm[i] = 5; clv[i] = 0.4;
      } else { // 실패한 돌파
        rets[i] = 0.035 + R() * 0.04; volm[i] = 2.2 + R(); clv[i] = 0.6;
        for (let j = 1; j <= 5 && i + j < N; j++) { rets[i + j] += -0.016; volm[i + j] *= 1.5 + j * 0.1; }
        i += 5;
      }
    }
    let n0 = 0, nEnd = N;
    if (!sp && R() < 0.06) nEnd = 200 + Math.floor(R() * 250); // 상장폐지 표본
    if (t === 'NEWB1') n0 = N - 12;
    if (t === 'DUNE5') nEnd = N - 1;
    tickers[t] = { ticker: t, meta: { name: `${name} (가상)`, sector: s, exchange: R() < 0.6 ? 'XNAS' : 'XNYS', type: 'CS', sharesOut: Math.round((small ? 2e7 : 1e8) * (0.5 + R())), delisted: nEnd < N ? days[nEnd - 1] : null },
      _r: { rets, volm, gap, clv, vb, p0, idioS, n0, nEnd }, filings, quotes, earnings: { dates: eDates.concat(extraEnd.filter((_, j) => (j + eoff) % 63 === 0)), history: eDates.filter(d => d <= end).map(d => ({ date: d, surprise: R() < 0.6 ? 'beat' : 'miss', guidance: R() < 0.2 ? 'raise' : R() < 0.1 ? 'cut' : 'none' })) },
      dilution: { atm: null, convertPct: small && R() < 0.4 ? Math.round(5 + R() * 20) : 0, runwayQuarters: small ? Math.round(2 + R() * 8) : null }, sessions: {} };
  }
  if (opts.calm) { for (const tk of Object.values(tickers)) { const r = tk._r; for (let i = N - 4; i < N; i++) { r.rets[i] = r.rets[i] * 0.4; r.volm[i] = 0.9 + 0.2 * R(); } } } else applyScenarios(tickers, days, N, R, ET);
  // 일봉 생성
  for (const tk of Object.values(tickers)) {
    const { rets, volm, gap, clv, vb, p0, idioS, n0, nEnd, path } = tk._r; let P = p0; const bars = [];
    for (let i = n0; i < nEnd; i++) {
      const r = path ? path[i] : rets[i];
      const cl = clv[i] != null ? clv[i] : Math.min(0.95, Math.max(0.05, 0.5 + r / (idioS * 3) * 0.3 + (R() - 0.5) * 0.3));
      bars.push(bar(days[i], P, r, gap[i] || r * (0.2 + R() * 0.2), cl, vb * volm[i], R, idioS * 0.9)); P = bars[bars.length - 1].c;
    }
    tk.bars = bars; for (const d of Object.keys(tk.quotes)) if (!tk.quotes[d].halted && tk.quotes[d].spreadPct == null) delete tk.quotes[d];
    const lb = bars[bars.length - 1];
    if (lb && lb.d === end && tk.quotes[end] == null) tk.quotes[end] = { spreadPct: R() < 0.12 ? null : Math.round((lb.c * lb.v > 5e7 ? 0.03 + R() * 0.08 : 0.15 + R() * 0.4) * 100) / 100 };
    delete tk._r;
  }
  const idxRet = arr => { const o = {}; arr.forEach((b, i) => { if (i) { const ma = arr.slice(Math.max(0, i - 49), i + 1).reduce((s, x) => s + x.c, 0) / Math.min(50, i + 1); o[b.d] = { ret: Math.round((b.c / arr[i - 1].c - 1) * 1e4) / 1e4, aboveMA50: b.c > ma, close: b.c }; } }); return o; };
  const sector = {}; for (const [n, v] of Object.entries(sectorBars)) sector[n] = idxRet(v.bars);
  return { meta: { source: '합성 데모 데이터(Surge Desk 내장 생성기, seed ' + (opts.seed || 7) + ')', delay: '종가 기준(EOD)', providerNote: '실제 시장 데이터 아님' }, days, tickers, index: idxRet(index), indexName: 'IDX-500 (가상 지수)', sector, sectorEtf: Object.fromEntries(Object.entries(sectorBars).map(([k, v]) => [k, v.etf])) };
}

// 오늘(마지막 거래일) 화면 상태를 재현하는 시나리오
function applyScenarios(T, days, N, R, ET) {
  const L = N - 1, today = days[L], yday = days[L - 1];
  const design = (tk, pts, noise = 0.006) => { // pts: [[offsetFromEnd, price]], 마지막 구간은 개별 설정
    const r = tk._r; const path = r.rets.slice(); const lp = []; for (let k = 0; k < pts.length - 1; k++) { const [a, pa] = pts[k], [b, pb] = pts[k + 1]; for (let i = a; i < b; i++) lp[N - 1 - i] = null; const n = a - b; const z = Array.from({ length: n }, () => noise * (R() - 0.5) * 2); const zm = z.reduce((x, y) => x + y, 0) / n; for (let s = 0; s < n; s++) { path[N - a + s] = Math.log(pb / pa) / n + z[s] - zm; } }
    r.path = path; r.p0 = pts[0][1] * Math.exp(-path.slice(0, N - pts[0][0]).reduce((s, x) => s + x, 0)); r.gap = r.gap.map(() => 0); r.clv = r.clv.map(() => null);
    for (let i = N - pts[0][0]; i < N; i++) r.volm[i] = Math.exp(0.15 * (R() - 0.5));
    return r;
  };
  const sq = (r, from, to) => { for (let i = N - from; i < N - to; i++) { r.path[i] *= 0.3; r.volm[i] *= 0.55; } };
  const day = (r, off, ret, vm, cl, g) => { const i = N - 1 - off; r.path[i] = ret; r.volm[i] = vm; r.clv[i] = cl; r.gap[i] = g ?? ret * 0.3; };
  let r;
  r = design(T.VOLT7, [[220, 40], [140, 62], [70, 46], [16, 48.5], [1, 48.8]], 0.004); sq(r, 14, 1); day(r, 0, 0.044, 2.7, 0.86, 0.012); r.vb = 3e6; r.idioS = 0.015;
  T.VOLT7.filings.push({ form: '8-K', category: 'contract', ts: ET(today, '07:05'), reactionTs: ET(today, '09:32'), title: '전력망 장비 3년 공급 계약 (Item 1.01)', source: '합성 공시 (EDGAR 8-K 형식)' });
  T.VOLT7.sessions[today] = { pre: { last: 49.9, chg: 0.021, vol: 210000 }, post: { last: 51.3, chg: 0.003, vol: 95000 } };
  T.VOLT7.meta = T.VOLT7.meta || {};
  r = design(T.GLNT4, [[200, 70], [120, 82], [40, 74], [1, 78]], 0.005); day(r, 0, 0.21, 6.2, 0.8, 0.17); r.vb = 1.8e6;
  T.GLNT4.filings.push({ form: '8-K', category: 'guidance_raise', ts: ET(today, '07:00'), reactionTs: ET(today, '07:03'), title: '3분기 실적 및 연간 가이던스 상향 (Item 2.02)', source: '합성 공시 (EDGAR 8-K 형식)' });
  T.GLNT4.earnings.history.push({ date: today, surprise: 'beat', guidance: 'raise' });
  T.GLNT4.sessions[today] = { pre: { last: 90.1, chg: 0.155, vol: 640000 }, post: { last: 93.8, chg: -0.012, vol: 180000 } };
  r = design(T.HALO2, [[200, 9], [90, 14], [1, 11]], 0.01); day(r, 0, 0.38, 11, 0.72, 0.31); r.vb = 1.4e6; r.idioS = 0.03;
  T.HALO2.filings.push({ form: '8-K', category: 'regulatory_approval', ts: ET(yday, '17:45'), reactionTs: ET(yday, '17:52'), title: '규제기관 신약 승인 발표 (Item 8.01)', source: '합성 공시 (EDGAR 8-K 형식)' });
  T.HALO2.filings.push({ form: 'S-3', category: 'shelf', ts: ET(days[L - 120], '16:10'), title: '일괄신고서 — ATM 판매약정 포함', source: '합성 공시' });
  T.HALO2.dilution = { atm: { start: days[L - 118], remaining: 1.5e8 }, convertPct: 12, runwayQuarters: 5 };
  T.HALO2.sessions[today] = { pre: null, post: { last: 15.9, chg: 0.026, vol: 900000 } };
  r = design(T.ORCA5, [[200, 30], [150, 41], [60, 28], [4, 30], [3, 30.3]], 0.004); day(r, 2, 0.105, 3.6, 0.82, 0.05); day(r, 1, -0.05, 1.5, 0.35, -0.01); day(r, 0, 0.006, 1.0, 0.72, -0.004); r.vb = 2.5e6; r.idioS = 0.014;
  T.ORCA5.filings.push({ form: '8-K', category: 'guidance_raise', ts: ET(days[L - 2], '06:55'), reactionTs: ET(days[L - 2], '07:01'), title: '생산 가이던스 상향 (Item 7.01)', source: '합성 공시 (EDGAR 8-K 형식)' });
  r = design(T.PXL8, [[200, 25], [100, 31], [16, 22], [1, 22.4]], 0.004); sq(r, 14, 1); day(r, 0, 0.074, 3.2, 0.85, 0.02); r.vb = 4e6;
  T.PXL8.filings.push({ form: '8-K', category: 'contract', ts: ET(today, '08:00'), reactionTs: ET(today, '08:06'), title: '데이터센터 고객 설계 수주', source: '합성 공시' });
  T.PXL8.filings.push({ form: 'S-3', category: 'shelf', ts: ET(days[L - 30], '16:00'), title: '일괄신고서 제출', source: '합성 공시' });
  T.PXL8.filings.push({ form: '424B5', category: 'offering', ts: ET(today, '16:20'), title: '보통주 1,200만 주 공모 가격 결정', amount: 2.6e8, source: '합성 공시' });
  r = design(T.MIRA9, [[150, 4], [1, 3.1]], 0.02); day(r, 0, 0.45, 14, 0.4, 0.15); r.vb = 2.5e5; r.idioS = 0.05; T.MIRA9.quotes[today] = { spreadPct: 2.4 };
  T.MIRA9.filings.push({ form: 'NEWS', category: 'other', rumor: true, ts: ET(today, '10:12'), reactionTs: ET(today, '09:58'), title: '대형 유통사 인수설 (출처 불명)', source: '소셜 미디어' });
  r = design(T.TRDX3, [[150, 18], [1, 19]], 0.006); day(r, 0, 0.12, 4.5, 0.9, 0.02);
  T.TRDX3.quotes[today] = { halted: true, haltReason: '뉴스 대기 정지(T1), 14:41 ET 이후' };
  r = T.NEWB1._r; for (let i = N - 12; i < N; i++) { r.rets[i] = 0.01 * (R() - 0.4); r.volm[i] = 1; } r.rets[N - 1] = 0.16; r.volm[N - 1] = 3; r.clv[N - 1] = 0.8; r.vb = 3e6; r.p0 = 24;
  r = design(T.KELP6, [[150, 36], [80, 40], [1, 36]], 0.005); day(r, 0, 0.088, 2.5, 0.25, 0.07);
  T.KELP6.filings.push({ form: 'NEWS', category: 'contract', recirculated: true, ts: ET(today, '09:40'), reactionTs: ET(today, '09:41'), title: '10월 발표된 납품 계약 기사 재유통', source: '뉴스 재배포' });
  // 보유 종목
  r = design(T.ARCX1, [[150, 36], [5, 47], [1, 47.6]], 0.004); day(r, 1, 0.004, 0.9, 0.55); day(r, 0, -0.068, 2.4, 0.12, -0.01); r.vb = 2e6;
  T.ARCX1.filings.push({ form: '8-K', category: 'other', ts: ET(today, '08:30'), title: '최고재무책임자 사임 (Item 5.02)', source: '합성 공시' });
  r = design(T.BOLT6, [[150, 50], [20, 62], [1, 72]], 0.004); r.vb = 3e6;
  T.BOLT6.earnings.dates = ['2026-12-15', '2027-03-16'];
  r = design(T.CEDR2, [[150, 30], [1, 34]], 0.003); r.vb = 1.6e6; T.CEDR2.earnings.dates = ['2027-02-18'];
  r = design(T.DUNE5, [[150, 20], [1, 23]], 0.003); r.vb = 1.5e6; T.DUNE5.earnings.dates = ['2027-02-24'];
  r = design(T.ZENO3, [[150, 14], [1, 15]], 0.004); r.vb = 1.5e6;
  T.HALO2.earnings.dates = ['2027-02-26']; T.VOLT7.earnings.dates = ['2027-02-11']; T.ORCA5.earnings.dates = ['2027-02-05']; T.GLNT4.earnings.dates = ['2027-03-04'];
  T.VOLT7.meta.float = { shares: 9.1e7, asOf: '2026-11-30', source: '합성' }; T.HALO2.meta.shortInterest = { pctFloat: 18.4, asOf: '2026-11-28', source: '합성(격주 공시 형식)' };
}
module.exports = { generate };
