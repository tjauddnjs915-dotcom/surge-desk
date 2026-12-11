'use strict';
const { computeAt } = require('../engine/features');
const Decide = require('../engine/decide');

function buildContext(data) {
  const peerRets = {};
  for (const tk of Object.values(data.tickers)) {
    const s = tk.meta.sector; peerRets[s] = peerRets[s] || {};
    tk._idx = {}; tk.bars.forEach((b, i) => { tk._idx[b.d] = i; if (i) (peerRets[s][b.d] = peerRets[s][b.d] || []).push(b.c / tk.bars[i - 1].c - 1); });
  }
  return { index: data.index, sector: data.sector, peerRets };
}

// 전 종목·전 거래일 특징 (검증·유사 사례용). 각 날짜의 특징은 그날까지의 데이터만 사용.
function allFeatures(data, ctx, cfg, opts = {}) {
  const out = {};
  for (const tk of Object.values(data.tickers)) {
    out[tk.ticker] = tk.bars.map((b, i) => computeAt(tk, i, { ...ctx, day: b.d }, cfg, opts));
  }
  return out;
}

const bucket = f => ({
  cap: f.marketCap == null ? '?' : f.marketCap < 3e8 ? '초소형' : f.marketCap < 2e9 ? '소형' : f.marketCap < 1e10 ? '중형' : '대형',
  liq: f.avgDollarVol20 == null ? '?' : f.avgDollarVol20 < 5e6 ? '<$5M' : f.avgDollarVol20 < 2e7 ? '$5–20M' : f.avgDollarVol20 < 1e8 ? '$20–100M' : '≥$100M',
  cat: !f.catalysts || !f.catalysts.length ? '재료 없음' : f.catalysts.some(x => x.rumor || x.recirculated) ? '루머·재유통' : f.catalysts.some(x => x.polarity > 0) ? '호재 공시' : f.catalysts.some(x => x.polarity < 0) ? '악재 공시' : '기타 공시',
  clv: f.clv < 0.33 ? '하단' : f.clv < 0.67 ? '중간' : '상단'
});

// 유사 사례 DB: 오늘 이전에 5거래일 결과가 확정된 포착만 포함
function eventDB(data, feats, cfg, today) {
  const ev = [];
  for (const tk of Object.values(data.tickers)) {
    const F = feats[tk.ticker], B = tk.bars;
    for (let i = 25; i < B.length - 5; i++) {
      if (B[i + 5].d >= today) break;
      const f = F[i]; const c = Decide.classify(f, cfg); if (!c.category) continue;
      const fw = k => B[i + k].c / B[i].c - 1; const dn = Math.min(...B.slice(i + 1, i + 6).map(x => x.l)) / B[i].c - 1;
      ev.push({ t: tk.ticker, d: B[i].d, category: c.category, b: bucket(f), r1: fw(1), r3: fw(3), r5: fw(5), dn });
    }
  }
  return ev;
}

function quant(a, q) { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const p = (s.length - 1) * q, lo = Math.floor(p); return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (p - lo); }
function analogs(f, category, db, cfg) {
  if (!category) return null;
  const b = bucket(f);
  const m = db.filter(e => e.category === category && ['cap', 'liq', 'cat', 'clv'].filter(k => e.b[k] === b[k]).length >= 3 && e.t !== f.ticker);
  const stat = k => ({ p25: quant(m.map(e => e[k]), 0.25), med: quant(m.map(e => e[k]), 0.5), p75: quant(m.map(e => e[k]), 0.75), win: m.length ? m.filter(e => e[k] > 0).length / m.length : null });
  return { n: m.length, basis: `${category} · 시총 ${b.cap} · 거래대금 ${b.liq} · ${b.cat} · 종가 위치 ${b.clv} (4개 중 3개 이상 일치)`, enough: m.length >= cfg.analog.minSamples, r1: stat('r1'), r3: stat('r3'), r5: stat('r5'), dn: { med: quant(m.map(e => e.dn), 0.5), p10: quant(m.map(e => e.dn), 0.1) } };
}

module.exports = { buildContext, allFeatures, eventDB, analogs, bucket, quant };
