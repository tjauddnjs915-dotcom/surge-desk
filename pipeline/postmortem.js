// 급락 사후 분석: 한 종목이 특정 날 왜 녹았는지 가능한 데이터를 모두 모아 시간 순으로 정리.
// 사용법: node pipeline/postmortem.js --ticker NXL --date 2026-12-16 [--out reports/postmortem]
//   --date = 급락한 날(D1). 직전 거래일(D0)·시간외·프리마켓·장중 1분봉, 뉴스, 발행주식수 변화, 레딧 언급(캐시)을 확인.
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const NEWS = require('../adapters/news');
const { meltRisk } = require('../engine/meltrisk');
const CACHE = process.env.SURGE_CACHE || path.join(__dirname, '..', '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const T = String(arg('ticker', '')).toUpperCase(), D1 = arg('date'); if (!T || !D1) { console.error('--ticker, --date 필요'); process.exit(1); }
const D0 = cal.tradingDaysBack(D1, 2)[0];
const pct = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`, $ = x => x == null ? '—' : `$${x < 1 ? x.toFixed(4) : x.toFixed(2)}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0; const gap = 60000 / Number(process.env.POLYGON_RATE_PER_MIN || 5) + 300;
async function poly(p) {
  const key = process.env.POLYGON_API_KEY; if (!key) throw new Error('POLYGON_API_KEY 없음');
  for (let k = 0; k < 4; k++) {
    const w = last + gap - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    const r = await fetch(`https://api.polygon.io${p}${p.includes('?') ? '&' : '?'}apiKey=${key}`);
    if (r.ok) return r.json();
    if (r.status === 429 || r.status >= 500) { await sleep(15000); continue; }
    return { error: `HTTP ${r.status}` };
  }
  return { error: '재시도 실패' };
}
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const et = t => fmt.format(new Date(t)), etMin = t => { const [h, m] = et(t).split(':').map(Number); return h * 60 + m; };
const seg = (M, a, b) => { const S = M.filter(x => x.m >= a && x.m < b); if (!S.length) return null; const lo = S.reduce((p, x) => x.l < p.l ? x : p), hi = S.reduce((p, x) => x.h > p.h ? x : p); return { n: S.length, open: S[0].o, close: S[S.length - 1].c, high: hi.h, highAt: et(hi.t), low: lo.l, lowAt: et(lo.t), vol: S.reduce((s, x) => s + x.v, 0), dv: S.reduce((s, x) => s + x.v * x.vw, 0) }; };

(async () => {
  const from = cal.tradingDaysBack(D0, 80)[0], to = cal.tradingDaysBack(D1, 1)[0];
  const daily = ((await poly(`/v2/aggs/ticker/${T}/range/1/day/${from}/${D1}?adjusted=true&limit=500`)).results || []).map(b => ({ d: new Date(b.t + 12 * 3600e3).toISOString().slice(0, 10), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, vw: b.vw }));
  const mins = {}; for (const d of [D0, D1]) mins[d] = ((await poly(`/v2/aggs/ticker/${T}/range/1/minute/${d}/${d}?adjusted=true&sort=asc&limit=50000`)).results || []).map(b => ({ t: b.t, m: etMin(b.t), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, vw: b.vw ?? b.c }));
  const nj = await poly(`/v2/reference/news?ticker=${T}&published_utc.gte=${cal.tradingDaysBack(D0, 15)[0]}T00:00:00Z&published_utc.lte=${D1}T23:59:59Z&order=asc&sort=published_utc&limit=100`);
  const news = (nj.results || []).map(a => ({ ts: a.published_utc, et: `${a.published_utc.slice(0, 10)} ${et(Date.parse(a.published_utc))} ET`, title: a.title, publisher: a.publisher?.name, cat: NEWS.classify(`${a.title} ${a.description || ''}`), rumor: NEWS.RUMOR.test(a.title), url: a.article_url }));
  const detNow = (await poly(`/v3/reference/tickers/${T}`)).results || {};
  const detOld = (await poly(`/v3/reference/tickers/${T}?date=${cal.tradingDaysBack(D0, 60)[0]}`)).results || {};
  const sharesNow = detNow.weighted_shares_outstanding || detNow.share_class_shares_outstanding || null, sharesOld = detOld.weighted_shares_outstanding || detOld.share_class_shares_outstanding || null;
  let social = null; try { social = JSON.parse(fs.readFileSync(path.join(CACHE, 'social', `${D0}.json`)))[T] || null; } catch { }

  const i1 = daily.findIndex(b => b.d === D1), i0 = daily.findIndex(b => b.d === D0);
  const b0 = daily[i0], b1 = daily[i1], p0 = daily[i0 - 1];
  const prev20 = daily.slice(Math.max(0, i0 - 20), i0), avgV = prev20.length ? prev20.reduce((s, b) => s + b.v, 0) / prev20.length : null;
  const spikes = daily.slice(Math.max(1, i0 - 60), i0).map((b, k, A) => ({ d: b.d, r: b.c / daily[daily.indexOf(b) - 1].c - 1 })).filter(x => x.r >= 0.2);
  const f0 = b0 && p0 ? { ret: b0.c / p0.c - 1, rvol: avgV ? b0.v / avgV : null, fade: b0.c / b0.h - 1, vwapPos: b0.vw ? b0.c / b0.vw - 1 : null, mcap: sharesNow ? b0.c * sharesNow : null } : null;
  if (f0) f0.turnover = f0.mcap ? (b0.vw * b0.v) / f0.mcap : null;
  const mr = f0 ? meltRisk({ ret: f0.ret, fade: f0.fade, vwapPos: f0.vwapPos, turnover: f0.turnover, rvol: f0.rvol }, { minRet: 0.1 }) : null;
  const M0 = mins[D0], M1 = mins[D1];
  const s = { reg0: seg(M0, 570, 960), ah0: seg(M0, 960, 1200), pre1: seg(M1, 240, 570), reg1: seg(M1, 570, 960), first30: seg(M1, 570, 600) };

  // 원인 후보 판정(증거 기반, 여러 개 가능)
  const cause = [], near = news.filter(n => n.ts.slice(0, 10) >= D0);
  const dil = near.filter(n => ['offering', 'atm', 'shelf'].includes(n.cat));
  if (dil.length) cause.push(`증자·발행 보도 ${dil.length}건 (${dil.map(n => `${n.et} "${n.title.slice(0, 80)}"`).join(' / ')}) — 급등 직후 증자로 물량이 나온 전형적인 모양`);
  if (near.some(n => n.cat === 'reverse_split')) cause.push('역분할 보도 — 역분할 전후 매도 압력');
  if (near.some(n => n.cat === 'delisting_notice')) cause.push('상장유지 미달 통지 보도');
  if (sharesNow && sharesOld && sharesNow / sharesOld >= 1.2) cause.push(`발행주식수 ${Math.round(sharesOld).toLocaleString()} → ${Math.round(sharesNow).toLocaleString()} (+${Math.round((sharesNow / sharesOld - 1) * 100)}%, 약 60거래일) — 보도 없이도 ATM 등으로 계속 찍어낸 흔적`);
  if (s.ah0 && b0 && s.ah0.low < b0.c * 0.85) cause.push(`D0 장 마감 뒤 시간외에서 이미 ${pct(s.ah0.low / b0.c - 1)}까지 하락(최저 ${s.ah0.lowAt} ET) — 장 마감 뒤 나온 소식·물량`);
  if (s.ah0 && b0 && s.ah0.high > b0.c * 1.3) cause.unshift(`D0 장 마감 뒤 시간외에서 ${pct(s.ah0.high / b0.c - 1)}까지 급등(${s.ah0.highAt} ET, 거래량 ${Math.round(s.ah0.vol).toLocaleString()} = 정규장의 ${b0.v ? (s.ah0.vol / b0.v).toFixed(1) : '—'}배)${near.filter(n => n.ts >= D0 + 'T20:00').length ? '' : ' · 관련 뉴스 없음'} — 시간외 펌핑 후 정규장 덤핑 모양`);
  if (s.pre1 && s.ah0 && s.reg1 && s.pre1.high > s.reg1.close * 1.5) cause.splice(1, 0, `D1 프리마켓 고점 ${$(s.pre1.high)} (${s.pre1.highAt} ET) → 정규장 종가 ${$(s.reg1.close)} (${pct(s.reg1.close / s.pre1.high - 1)}) — 시간외에 산 매수자에게 물량을 넘긴 흐름`);
  if (s.pre1 && b0 && s.pre1.low < b0.c * 0.85) cause.push(`D1 프리마켓 최저 ${pct(s.pre1.low / b0.c - 1)} (${s.pre1.lowAt} ET) — 정규장 시작 전에 이미 녹음`);
  if (f0 && !near.length && f0.rvol >= 3) cause.push('D0 급등에 뉴스가 없었음 — 재료 없이 끌어올린 뒤 차익 매물(펌프 후 덤프) 모양');
  if (f0 && f0.fade <= -0.2) cause.push(`D0에 이미 고가 대비 ${pct(f0.fade)} 밀려 마감 — 고점에서 대량 매도`);
  if (s.reg1 && s.first30 && s.first30.low <= s.reg1.low * 1.02) cause.push(`D1 저점이 장 시작 30분 안(${s.reg1.lowAt} ET)에 나옴 — 시초가 투매`);
  if (!cause.length) cause.push('뚜렷한 원인 증거 없음 — 급등 후 일반적인 되돌림');

  const L = [];
  L.push(`# 사후 분석: ${T} — ${D1} 급락`, '', `D0 = ${D0} (직전 거래일), D1 = ${D1}. 출처: Massive(구 Polygon) 일봉·1분봉·뉴스·종목 정보, ApeWisdom(레딧, 캐시). 투자 권유 아님.`, '');
  L.push('## 원인 후보 (증거 순)', ...cause.map(c => `- ${c}`), '');
  L.push('## 숫자로 본 흐름', '| 구간 | 시가 | 고가 (시각) | 저가 (시각) | 종가 | 거래량 |', '|---|---|---|---|---|---|');
  const r = (n, x) => x ? `| ${n} | ${$(x.open)} | ${$(x.high)} (${x.highAt}) | ${$(x.low)} (${x.lowAt}) | ${$(x.close)} | ${Math.round(x.vol).toLocaleString()} |` : `| ${n} | 자료 없음 | | | | |`;
  L.push(r(`D0 정규장 ${D0}`, s.reg0), r('D0 시간외 16:00–20:00', s.ah0), r(`D1 프리마켓 04:00–09:30`, s.pre1), r(`D1 정규장 ${D1}`, s.reg1), r('D1 첫 30분', s.first30), '');
  if (b0 && b1) L.push(`- D0 종가 ${$(b0.c)} → D1 종가 ${$(b1.c)} (${pct(b1.c / b0.c - 1)}), D1 저가 ${$(b1.l)} (${pct(b1.l / b0.c - 1)})`);
  if (f0) L.push(`- D0: 등락 ${pct(f0.ret)} · 거래량 ${f0.rvol?.toFixed(1)}배 · 고가 대비 ${pct(f0.fade)} · 종가/VWAP ${pct(f0.vwapPos)} · 시총 ${f0.mcap ? `$${(f0.mcap / 1e6).toFixed(1)}M` : '—'} · 회전율 ${f0.turnover?.toFixed(1) ?? '—'}배`);
  L.push(`- 녹을 위험(+10% 이상까지 넓힌 기준): ${mr ? `${mr.level}${mr.flags.length ? ' — ' + mr.flags.join(', ') : ''}` : 'D0 상승 10% 미만 또는 거래량 3배 미만 — 해당 없음'}`);
  L.push(`- 최근 60거래일 +20% 급등: ${spikes.length ? spikes.map(x => `${x.d} ${pct(x.r)}`).join(', ') : '없음'}`);
  L.push(`- 발행주식수: 60거래일 전 ${sharesOld ? Math.round(sharesOld).toLocaleString() : '—'} → 현재 ${sharesNow ? Math.round(sharesNow).toLocaleString() : '—'}`);
  L.push(`- 레딧 언급(D0): ${social ? `${social.mentions}건 (24시간 전 ${social.mentions24 ?? 0}건)` : '집계 목록에 없음'}`, '');
  L.push('## 뉴스 (최근 15거래일)', news.length ? '| 시각 (ET) | 분류 | 제목 | 출처 |\n|---|---|---|---|\n' + news.map(n => `| ${n.et} | ${n.cat}${n.rumor ? ' (소문)' : ''} | ${n.title.replace(/\|/g, '/')} | ${n.publisher || ''} |`).join('\n') : '_뉴스 없음_', '');
  L.push('## 같은 모양을 미리 피하려면', '- 위 원인 후보 중 D0 장 마감 시점에 알 수 있었던 것(뉴스 없음 급등, 고가 대비 밀림, 발행주식수 급증, 최근 급등 반복)을 녹을 위험 점검에 반영할지 검토.', '- 시간외·프리마켓 급락은 D0 마감 뒤 정보라 오후 3시 알림 시점(D1 장 전)에는 확인 가능 — 알림 전에 시간외 가격을 점검하는 것이 다음 개선 후보.');
  const outDir = arg('out', 'reports/postmortem'); fs.mkdirSync(outDir, { recursive: true });
  const f = path.join(outDir, `${T}-${D1}.md`); fs.writeFileSync(f, L.join('\n') + '\n');
  fs.writeFileSync(f.replace(/\.md$/, '.json'), JSON.stringify({ T, D0, D1, cause, segments: s, f0, meltRisk: mr, spikes, sharesOld, sharesNow, social, news }, null, 1));
  console.error(`[postmortem] ${f}\n${cause.join('\n')}`);
})().catch(e => { console.error(e); process.exit(1); });
