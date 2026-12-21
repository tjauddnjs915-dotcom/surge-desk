// 원시 데이터(일봉·공시·일정·희석·호가)에서 '그날 알 수 있었던' 정보만으로 특징을 계산한다.
'use strict';
const cal = require('./calendar');
const mean = a => a.reduce((s, x) => s + x, 0) / a.length;
const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const r4 = x => x == null || !isFinite(x) ? null : Math.round(x * 1e4) / 1e4;
const r2 = x => x == null || !isFinite(x) ? null : Math.round(x * 100) / 100;

const POS = new Set(['earnings_beat', 'guidance_raise', 'contract', 'regulatory_approval']);
const NEG = new Set(['guidance_cut', 'offering', 'regulatory_reject', 'delisting_notice']);
const CAT_LABEL = { earnings_beat: '실적 상회', earnings_miss: '실적 하회', guidance_raise: '가이던스 상향', guidance_cut: '가이던스 하향', contract: '계약 공시', regulatory_approval: '규제 승인', regulatory_reject: '규제 불허', offering: '증자', shelf: '발행 등록(S-3)', atm: 'ATM 프로그램', reverse_split: '역분할', delisting_notice: '상장유지 미달 통지', other: '기타 공시' };

// 최근 거래일 종료(ET 20:00) 시점까지 공개된 공시만 사용
function visibleUntil(day) { return `${day}T20:00:00${cal.etOffsetHours(day) === -4 ? '-04:00' : '-05:00'}`; }

function pivotHighs(bars, end, look, w = 5) {
  const out = []; const s = Math.max(w, end - look);
  for (let k = s; k <= end - w; k++) { let ok = true; for (let j = k - w; j <= k + w; j++) if (j !== k && bars[j] && bars[j].h > bars[k].h) { ok = false; break; } if (ok) out.push({ d: bars[k].d, p: bars[k].h }); }
  return out;
}

function computeAt(tk, i, ctx, cfg, opts = {}) {
  const light = !!opts.light; // 유사 사례·검증용: 피벗·최초 돌파·희석 계산 생략
  const W = cfg.windows, D = cfg.detect, bars = tk.bars, b = bars[i];
  const f = { ticker: tk.ticker, date: b.d, i, close: b.c, open: b.o, high: b.h, low: b.l, vol: b.v, vwap: b.vw ?? null };
  f.history = i + 1;
  f.insufficient = i < W.rvolLookback + 1;
  f.stale = b.d !== ctx.day;
  f.marketCap = tk.meta.sharesOut ? b.c * tk.meta.sharesOut : null;
  f.meltx = i === bars.length - 1 ? (tk.meta.melt || null) : null; // 녹을 위험 보조(발행주식수·시간외)는 오늘 값만
  f.social = i === bars.length - 1 ? (tk.meta.social || null) : null; // 레딧 언급은 오늘 값만 있음
  { let n = 0; for (let k = Math.max(1, i - 20); k < i; k++) if (bars[k].c / bars[k - 1].c - 1 >= 0.2) n++; f.spikes20 = n; }
  if (i >= 1) { const p = bars[i - 1]; f.prevClose = p.c; f.ret1 = r4(b.c / p.c - 1); f.gap = r4(b.o / p.c - 1); }
  f.range = b.h - b.l; f.clv = f.range > 0 ? r4((b.c - b.l) / f.range) : 0.5;
  f.vwapPos = b.vw ? r4(b.c / b.vw - 1) : null; f.fadeFromHigh = r4(b.c / b.h - 1);
  f.dollarVol = Math.round((b.vw || b.c) * b.v);
  if (!f.insufficient) {
    const pv = bars.slice(i - W.rvolLookback, i).map(x => x.v);
    const avg = mean(pv), med = median(pv);
    f.avgVol20 = Math.round(avg); f.rvol = r2(b.v / avg); f.rvolMed = r2(b.v / med);
    const lv = pv.map(v => Math.log(v + 1)); f.volZ = r2((Math.log(b.v + 1) - mean(lv)) / (sd(lv) || 1));
    const pdv = bars.slice(i - W.rvolLookback, i).map(x => (x.vw || x.c) * x.v); f.avgDollarVol20 = Math.round(mean(pdv)); f.dvMult = r2(f.dollarVol / mean(pdv));
    f.resistance = r4(Math.max(...bars.slice(i - W.resistanceLookback, i).map(x => x.h)));
    f.breakout = b.c > f.resistance; f.breakoutPct = r4(b.c / f.resistance - 1);
    const c20 = bars.slice(i - 19, i + 1).map(x => x.c); f.ma20 = r4(mean(c20));
    f.extMA20 = r4(b.c / f.ma20 - 1);
    if (i >= 50) f.ma50 = r4(mean(bars.slice(i - 49, i + 1).map(x => x.c)));
    let tr = []; for (let k = i - 13; k <= i; k++) { const q = bars[k], pq = bars[k - 1]; tr.push(Math.max(q.h - q.l, Math.abs(q.h - pq.c), Math.abs(q.l - pq.c))); } f.atr14 = r4(mean(tr));
    f.swingLow10 = r4(Math.min(...bars.slice(i - 10, i).map(x => x.l)));
    f.swingLow5 = r4(Math.min(...bars.slice(i - 5, i).map(x => x.l)));
  }
  // 변동성 축소(전일까지 기준)
  if (i > W.rangeLong + W.rangeShort + 1) {
    const width = k => { const s = bars.slice(k - W.rangeShort, k); return (Math.max(...s.map(x => x.h)) - Math.min(...s.map(x => x.l))) / bars[k - 1].c; };
    const wNow = width(i); const hist = []; for (let k = i - W.rangeLong; k < i - W.rangeShort; k++) hist.push(width(k));
    f.rangeRatio = r2(wNow / median(hist));
    f.volContraction = r2(mean(bars.slice(i - W.rangeShort, i).map(x => x.v)) / mean(bars.slice(i - W.rangeLong, i - W.rangeShort).map(x => x.v)));
    f.squeeze = f.rangeRatio <= D.squeezeRangeRatioMax && f.volContraction <= D.squeezeVolRatioMax;
  }
  // 매집 흔적(전일까지 20거래일, 오늘 제외): 가격은 박스권인데 거래량·자금 흐름은 매수 쪽으로 기우는 패턴
  // 일봉만으로 본 '흔적'이며 실제 매수 주체(기관·세력)는 확인할 수 없음
  const AW = D.accumWindow || 20;
  if (i >= AW * 3 + 1) {
    const S = bars.slice(i - AW, i), P = bars.slice(i - AW * 3, i - AW), avgV = mean(bars.slice(i - AW * 3, i).map(x => x.v));
    let up = 0, dn = 0, mfv = 0, vs = 0, absorb = 0;
    S.forEach((q, k) => { const pc = (k ? S[k - 1] : bars[i - AW - 1]).c, rt = q.c / pc - 1, rg = q.h - q.l, clv = rg > 0 ? (q.c - q.l) / rg : 0.5;
      if (q.c > pc) up += q.v; else if (q.c < pc) dn += q.v;
      mfv += (2 * clv - 1) * q.v; vs += q.v;
      if (q.v >= 1.5 * avgV && Math.abs(rt) < 0.025 && clv >= 0.5) absorb++; });
    let obv = 0; const obvs = []; for (let k = i - AW * 2; k < i; k++) { const q = bars[k], pc = bars[k - 1].c; obv += q.c > pc ? q.v : q.c < pc ? -q.v : 0; obvs.push(obv); }
    const closes2 = bars.slice(i - AW * 2, i).map(x => x.c), lastC = bars[i - 1].c;
    const hi = Math.max(...S.map(x => x.h)), lo = Math.min(...S.map(x => x.l));
    const dvNow = mean(S.map(x => (x.vw || x.c) * x.v)), dvPrev = mean(P.map(x => (x.vw || x.c) * x.v));
    const lowA = Math.min(...S.slice(AW / 2).map(x => x.l)), lowB = Math.min(...S.slice(0, AW / 2).map(x => x.l));
    const a = { udvr: r2(up / (dn || 1)), cmf: r2(mfv / (vs || 1)), absorb, obvLead: obvs[obvs.length - 1] >= Math.max(...obvs) && lastC < 0.97 * Math.max(...closes2), higherLows: lowA > lowB * 1.01, dvRise: r2(dvNow / (dvPrev || 1)),
      baseHigh: r4(hi), baseLow: r4(lo), baseWidth: r4((hi - lo) / lastC), baseRet: r4(lastC / bars[i - AW - 1].c - 1) };
    a.flat = Math.abs(a.baseRet) <= (D.accumMaxBaseRet ?? 0.12) && a.baseWidth <= (D.accumMaxBaseWidth ?? 0.3);
    const items = [];
    if (a.udvr >= 1.4) items.push(`상승일 거래량이 하락일의 ${a.udvr}배`);
    if (a.cmf >= 0.1) items.push(`자금 흐름(CMF) +${a.cmf} — 종가가 일중 상단에 몰림`);
    if (a.obvLead) items.push('누적 거래량(OBV)이 가격보다 먼저 신고점');
    if (absorb >= 2) items.push(`큰 거래량에도 가격이 버틴 날 ${absorb}일 (물량 흡수)`);
    if (a.higherLows) items.push('저점이 점점 높아짐');
    if (a.dvRise >= 1.3) items.push(`거래대금 바닥이 이전 대비 ${a.dvRise}배로 상승`);
    a.items = items; a.score = items.length; f.accum = a;
  }
  // 최근 급등일(후속 강세 판정용, 오늘 제외)
  for (let j = i - 1; j >= Math.max(W.rvolLookback + 1, i - D.followWindowDays); j--) {
    const q = bars[j], pq = bars[j - 1]; const pv = bars.slice(j - W.rvolLookback, j).map(x => x.v); const rv = q.v / mean(pv); const rt = q.c / pq.c - 1;
    if (rt >= D.surgeRetMin && rv >= D.rvolMin) {
      const lvl = Math.max(...bars.slice(j - W.resistanceLookback, j).map(x => x.h));
      f.recentSurge = { date: q.d, daysAgo: i - j, ret: r4(rt), rvol: r2(rv), level: r4(lvl), vol: q.v, high: q.h, close: q.c };
      const held = bars.slice(j + 1, i + 1).every(x => x.c >= lvl);
      f.recentSurge.heldLevel = held;
      const prevV = bars[i - 1].v;
      if (b.l >= lvl * (1 - cfg.entry.invalidationBufferPct / 100) && b.v < 0.7 * q.v) f.pullback = '거래량 감소 속 지지';
      else if (b.c < lvl && b.v > prevV) f.pullback = '거래량 증가 속 이탈';
      else if (b.c < lvl) f.pullback = '돌파 가격 하회';
      else f.pullback = '혼조';
      break;
    }
  }
  // 최초 돌파 감지와 종가 유지
  if (!f.insufficient && !light) {
    for (let j = Math.max(W.rvolLookback + 1, i - 9); j <= i; j++) {
      const q = bars[j]; const lvl = Math.max(...bars.slice(j - W.resistanceLookback, j).map(x => x.h));
      const pdv = mean(bars.slice(j - W.rvolLookback, j).map(x => (x.vw || x.c) * x.v));
      if (q.c > lvl && (q.vw || q.c) * q.v >= D.breakoutDollarVolMult * pdv) {
        const after = bars.slice(j, i + 1); const held = after.every(x => x.c >= lvl);
        f.firstBreakout = { date: q.d, price: r4(lvl), daysAgo: i - j, closeHeld: held, detectedAt: q.intradayBreakTs || `${q.d} 종가 확정` };
        break;
      }
    }
  }
  // 다음 저항(피벗 고점)
  const piv = light && !opts.pivots ? [] : pivotHighs(bars, i, W.pivotLookback).concat(f.recentSurge ? [{ d: f.recentSurge.date, p: f.recentSurge.high, k: '최근 급등일 고점' }] : []).filter(p => p.p > b.c * 1.005).sort((x, y) => x.p - y.p);
  if (piv.length) f.nextRes = { price: r4(piv[0].p), date: piv[0].d, basis: piv[0].k || `피벗 고점(${piv[0].d})` };
  else if (f.atr14 && (!light || opts.pivots)) f.nextRes = { price: r4(b.c + 2 * f.atr14), date: null, basis: '상단 매물 없음 · ATR×2 추정' };
  // 시장·업종
  const ix = ctx.index[b.d], sx = ctx.sector[tk.meta.sector]?.[b.d];
  if (ix) { f.idxRet = ix.ret; f.idxAboveMA50 = ix.aboveMA50; f.excessIdx = f.ret1 != null ? r4(f.ret1 - ix.ret) : null; }
  if (sx) { f.secRet = sx.ret; f.excessSec = f.ret1 != null ? r4(f.ret1 - sx.ret) : null; }
  const peers = ctx.peerRets[tk.meta.sector]?.[b.d];
  if (peers && f.ret1 != null) { f.sectorRank = 1 + peers.filter(x => x > f.ret1).length; f.sectorN = peers.length; f.breadth = r2(peers.filter(x => x > 0).length / peers.length); }
  // 공시·재료
  const vis = visibleUntil(b.d); const from = cal.tradingDaysBack(b.d, 3)[0];
  f.catalysts = (tk.filings || []).filter(x => x.ts <= vis && x.ts.slice(0, 10) >= from).map(x => {
    const lagMin = x.reactionTs ? Math.round((Date.parse(x.reactionTs) - Date.parse(x.ts)) / 60000) : null;
    return { type: x.category, label: x.label || CAT_LABEL[x.category] || x.category, form: x.form, ts: x.ts, title: x.title, source: x.source, url: x.url || null, reactionTs: x.reactionTs || null, lagMin, recirculated: !!x.recirculated, rumor: !!x.rumor, polarity: POS.has(x.category) ? 1 : NEG.has(x.category) ? -1 : 0 };
  });
  f.filingsOk = tk.filingsOk !== false;
  if (light) { f.dilution = []; f.name = tk.meta.name; f.sector = tk.meta.sector; return f; }
  // 실적 일정
  const ne = (tk.earnings?.dates || []).filter(d => d > b.d).sort()[0];
  if (ne) { f.nextEarnings = ne; f.earningsInDays = cal.tradingDaysBetween(b.d, ne); }
  f.earningsKnown = tk.earnings?.known !== false;
  f.lastEarnings = (tk.earnings?.history || []).filter(e => e.date <= b.d).slice(-1)[0] || null;
  // 희석·재무
  const dil = tk.dilution || {}; const dd = [];
  const fl = (tk.filings || []).filter(x => x.ts <= vis);
  const within = (x, days) => cal.tradingDaysBetween(x.ts.slice(0, 10), b.d) <= days;
  const fname = x => x.form === 'NEWS' ? '보도' : x.form;
  const shelf = fl.filter(x => (['S-3', 'S-3ASR', 'S-1', 'F-3'].includes(x.form) || (x.form === 'NEWS' && x.category === 'shelf')) && within(x, 250)).slice(-1)[0];
  if (shelf) dd.push({ stage: '발행 등록', text: `${fname(shelf)} 등록 ${shelf.ts.slice(0, 10)}`, sev: -1 });
  const issued = fl.filter(x => (/^424B/.test(x.form) || (x.form === 'NEWS' && x.category === 'offering' && !x.rumor)) && within(x, 20)).slice(-1)[0];
  if (issued) dd.push({ stage: '실제 발행', text: `${fname(issued)} 발행 ${issued.ts.slice(0, 10)}${issued.amount ? ` · $${(issued.amount / 1e6).toFixed(0)}M` : ''}`, sev: -2 });
  const atmNews = fl.filter(x => x.form === 'NEWS' && x.category === 'atm' && within(x, 250)).slice(-1)[0];
  if (atmNews && !dil.atm) dd.push({ stage: '향후 발행 가능', text: `ATM 프로그램 보도 ${atmNews.ts.slice(0, 10)} (잔여 한도 미확인)`, sev: -1 });
  if (dil.atm && dil.atm.start <= b.d) dd.push({ stage: '향후 발행 가능', text: `ATM 잔여 $${(dil.atm.remaining / 1e6).toFixed(0)}M (시총 대비 ${f.marketCap ? Math.round(dil.atm.remaining / f.marketCap * 100) : '?'}%)`, sev: -1 });
  if (dil.convertPct) dd.push({ stage: '향후 발행 가능', text: `전환증권·워런트 잠재 희석 ${dil.convertPct}%`, sev: dil.convertPct >= 10 ? -1 : 0 });
  const rs = fl.filter(x => x.category === 'reverse_split' && within(x, 250)).slice(-1)[0];
  if (rs) dd.push({ stage: '역분할', text: `역분할 ${rs.ts.slice(0, 10)}`, sev: -1 });
  if (dil.runwayQuarters != null && dil.runwayQuarters < 4) dd.push({ stage: '현금 소진', text: `현금 여력 약 ${dil.runwayQuarters}분기 · 차환 부담`, sev: -1 });
  f.dilution = dd; f.dilutionKnown = !!tk.dilution;
  // 체결 가능성
  const q = (tk.quotes || {})[b.d] || {};
  f.spreadPct = q.spreadPct ?? null; f.halted = !!q.halted; f.haltReason = q.haltReason || null;
  f.premarket = (tk.sessions || {})[b.d]?.pre || null; f.afterhours = (tk.sessions || {})[b.d]?.post || null;
  f.regularDollarVol = f.dollarVol;
  f.optional = { float: tk.meta.float ?? null, shortInterest: tk.meta.shortInterest ?? null, options: null };
  f.name = tk.meta.name; f.sector = tk.meta.sector; f.exchange = tk.meta.exchange;
  return f;
}

module.exports = { computeAt, mean, median, r2, r4, CAT_LABEL, visibleUntil };
