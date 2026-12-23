// 종목 추세 점검(일회성): 1년 일봉 + 최근 뉴스 + 발행주식수 변화로 추세·위험 요약. 결과는 표준출력(파일로 커밋하지 않음).
// 사용법: node pipeline/trend.js --tickers AAPL,MSFT   (개인 관심 종목은 로컬에서만 실행 — 공개 Actions 로그에 남지 않게)
'use strict';
const cal = require('../engine/calendar');
const NEWS = require('../adapters/news');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const TICKERS = String(arg('tickers', '')).toUpperCase().split(',').map(s => s.trim()).filter(Boolean);
const sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0; const gap = 60000 / Number(process.env.POLYGON_RATE_PER_MIN || 5) + 300;
async function poly(p) {
  for (let k = 0; k < 4; k++) {
    const w = last + gap - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    const r = await fetch(`https://api.polygon.io${p}${p.includes('?') ? '&' : '?'}apiKey=${process.env.POLYGON_API_KEY}`);
    if (r.ok) return r.json(); if (r.status === 429 || r.status >= 500) { await sleep(15000); continue; } return {};
  }
  return {};
}
const pct = x => x == null || !isFinite(x) ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const sma = (a, n, i = a.length - 1) => i + 1 < n ? null : a.slice(i + 1 - n, i + 1).reduce((s, x) => s + x, 0) / n;
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
(async () => {
  const end = cal.tradingDaysBack(new Date(Date.now() - 864e5 * 1).toISOString().slice(0, 10), 1)[0];
  const from = cal.tradingDaysBack(end, 260)[0];
  for (const T of TICKERS) {
    const B = ((await poly(`/v2/aggs/ticker/${T}/range/1/day/${from}/${end}?adjusted=true&limit=500`)).results || []).map(b => ({ d: new Date(b.t + 12 * 3600e3).toISOString().slice(0, 10), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, vw: b.vw }));
    const det = (await poly(`/v3/reference/tickers/${T}`)).results || {};
    const old = (await poly(`/v3/reference/tickers/${T}?date=${cal.tradingDaysBack(end, 121)[0]}`)).results || {};
    const nj = await poly(`/v2/reference/news?ticker=${T}&published_utc.gte=${cal.tradingDaysBack(end, 20)[0]}T00:00:00Z&order=desc&sort=published_utc&limit=30`);
    if (B.length < 30) { console.log(`\n## ${T}\n일봉 부족(${B.length}일) — 티커 확인 필요\n`); continue; }
    const C = B.map(b => b.c), n = C.length - 1, c = C[n];
    const ret = k => n - k >= 0 ? c / C[n - k] - 1 : null;
    const m20 = sma(C, 20), m50 = sma(C, 50), m200 = sma(C, 200), m50p = sma(C, 50, n - 10), m20p = sma(C, 20, n - 5);
    const hi = Math.max(...B.map(b => b.h)), lo = Math.min(...B.map(b => b.l));
    const tr = B.slice(-14).map((b, k, A) => { const p = B[B.length - 15 + k]?.c ?? b.o; return Math.max(b.h - b.l, Math.abs(b.h - p), Math.abs(b.l - p)); });
    const atr = mean(tr) / c;
    let g = 0, l = 0; for (let k = n - 13; k <= n; k++) { const d = C[k] - C[k - 1]; if (d > 0) g += d; else l -= d; } const rsi = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    const v20 = mean(B.slice(-20).map(b => b.v)), v60 = mean(B.slice(-60).map(b => b.v)), dv20 = mean(B.slice(-20).map(b => b.v * (b.vw || b.c)));
    let peak = C[0], mdd = 0; for (const x of C) { peak = Math.max(peak, x); mdd = Math.min(mdd, x / peak - 1); }
    const big = B.slice(-60).map((b, k, A) => ({ d: b.d, r: b.c / B[B.length - 61 + k].c - 1, rv: b.v / v60 })).filter(x => Math.abs(x.r) >= 0.12).slice(-6);
    const sh = det.weighted_shares_outstanding || det.share_class_shares_outstanding, sh0 = old.weighted_shares_outstanding || old.share_class_shares_outstanding;
    const align = m20 && m50 && m200 ? (c > m20 && m20 > m50 && m50 > m200 ? '정배열(상승 추세)' : c < m20 && m20 < m50 && m50 < m200 ? '역배열(하락 추세)' : '혼조') : m20 && m50 ? (c > m20 && m20 > m50 ? '단기 상승' : c < m20 && m20 < m50 ? '단기 하락' : '혼조') : '—';
    const news = (nj.results || []).slice(0, 8).map(a => `- ${a.published_utc.slice(0, 10)} [${NEWS.classify(`${a.title} ${a.description || ''}`)}] ${a.title}`);
    console.log(`\n## ${T} — ${det.name || ''}
- 종가 ${end}: $${c} · 시총 ${det.market_cap ? `$${(det.market_cap / 1e6).toFixed(0)}M` : sh ? `$${(c * sh / 1e6).toFixed(0)}M` : '—'} · 일봉 ${B.length}일 (${B[0].d}~)
- 수익률: 1주 ${pct(ret(5))} · 1개월 ${pct(ret(21))} · 3개월 ${pct(ret(63))} · 6개월 ${pct(ret(126))} · 기간 전체 ${pct(c / C[0] - 1)}
- 이동평균: 20일 $${m20?.toFixed(2)} (${pct(c / m20 - 1)}, 5일 전 대비 ${pct(m20 / m20p - 1)}) · 50일 $${m50?.toFixed(2)} (${pct(c / m50 - 1)}, 10일 전 대비 ${pct(m50 / m50p - 1)}) · 200일 ${m200 ? `$${m200.toFixed(2)} (${pct(c / m200 - 1)})` : '—'} → ${align}
- 1년 고가 $${hi} (${pct(c / hi - 1)}) · 저가 $${lo} (${pct(c / lo - 1)}) · 최대 낙폭 ${pct(mdd)}
- RSI14 ${rsi.toFixed(0)} · 하루 변동폭(ATR) ${pct(atr)} · 거래량 20일/60일 ${(v20 / v60).toFixed(2)}배 · 하루 거래대금 $${(dv20 / 1e6).toFixed(1)}M
- 발행주식수: 약 120거래일 전 ${sh0 ? Math.round(sh0).toLocaleString() : '—'} → 현재 ${sh ? Math.round(sh).toLocaleString() : '—'}${sh && sh0 ? ` (${pct(sh / sh0 - 1)})` : ''}
- 최근 60일 큰 움직임(±12%): ${big.length ? big.map(x => `${x.d} ${pct(x.r)}(거래량 ${x.rv.toFixed(1)}배)`).join(', ') : '없음'}
- 최근 뉴스:
${news.join('\n') || '- 없음'}`);
  }
})().catch(e => { console.error(e); process.exit(1); });
