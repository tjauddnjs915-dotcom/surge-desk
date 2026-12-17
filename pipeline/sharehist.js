// 희석 이력 검증: 급등일(D0) 기준 직전 60거래일 발행주식수 증가율이 다음 날 '녹는 날'을 가르는지.
// 사용법: node pipeline/sharehist.js --events a.json,b.json [--budget 150] [--out reports/dilution.json] [--md reports/dilution.md]
//   발행주식수 = Massive 종목 정보(date 지정 시 그 시점 값). .cache/shares/<티커>/<날짜>.json 에 저장해 이어 받음.
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const CACHE = process.env.SURGE_CACHE || path.join(__dirname, '..', '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BUDGET = Number(arg('budget', 150)) * 60e3, T0 = Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
let last = 0; const gap = 60000 / Number(process.env.POLYGON_RATE_PER_MIN || 5) + 300;
async function sharesAt(T, d) {
  const f = path.join(CACHE, 'shares', T, d + '.json');
  try { return JSON.parse(fs.readFileSync(f)).s; } catch { }
  if (Date.now() - T0 > BUDGET) return undefined;
  const key = process.env.POLYGON_API_KEY; if (!key) throw new Error('POLYGON_API_KEY 없음');
  for (let k = 0; k < 4; k++) {
    const w = last + gap - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    let r; try { r = await fetch(`https://api.polygon.io/v3/reference/tickers/${encodeURIComponent(T)}?date=${d}&apiKey=${key}`); } catch { await sleep(3000); continue; }
    if (r.status === 429 || r.status >= 500) { await sleep(15000 * (k + 1)); continue; }
    let s = null; if (r.ok) { const x = (await r.json()).results || {}; s = x.weighted_shares_outstanding || x.share_class_shares_outstanding || null; }
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ s })); return s;
  }
  return undefined;
}
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const pct = x => x == null ? '—' : `${(x * 100).toFixed(1)}%`;
(async () => {
  const ev = []; for (const f of String(arg('events')).split(',')) { const band = /10/.test(path.basename(f)) ? '+10~20%' : '+20% 이상'; for (const e of JSON.parse(fs.readFileSync(f))) ev.push({ ...e, band }); }
  ev.sort((a, b) => b.d.localeCompare(a.d)); // 최근 사건부터
  let skip = 0; const res = [];
  for (const e of ev) {
    const d60 = cal.tradingDaysBack(e.d, 61)[0];
    const s0 = await sharesAt(e.T, e.d); if (s0 === undefined) { skip++; continue; }
    const s60 = await sharesAt(e.T, d60); if (s60 === undefined) { skip++; continue; }
    if (!s0 || !s60) continue;
    res.push({ ...e, g: s0 / s60 - 1 });
  }
  console.error(`[sharehist] 분석 ${res.length}건 · 미수집 ${skip}건`);
  res.sort((a, b) => a.d.localeCompare(b.d)); const cut = res.length ? res[Math.floor(res.length / 2)].d : null;
  const B = [['증가 5% 미만', g => g < 0.05], ['5~20%', g => g >= 0.05 && g < 0.2], ['20~50%', g => g >= 0.2 && g < 0.5], ['50% 이상', g => g >= 0.5]];
  const st = L => ({ n: L.length, dump: L.length ? L.filter(e => e.dump).length / L.length : null });
  const rows = [];
  for (const band of ['+20% 이상', '+10~20%']) for (const [name, fn] of B) { const L = res.filter(e => e.band === band && fn(e.g)); rows.push({ band, name, all: st(L), front: st(L.filter(e => e.d < cut)), back: st(L.filter(e => e.d >= cut)) }); }
  const out = { generatedAt: new Date().toISOString(), n: res.length, skipped: skip, split: cut, rows };
  fs.mkdirSync('reports', { recursive: true }); fs.writeFileSync(arg('out', 'reports/dilution.json'), JSON.stringify(out, null, 1));
  const md = arg('md'); if (md) fs.writeFileSync(md, `# 희석 이력과 다음 날 '녹는 날'

급등일(D0, 시총 $34M 이하·거래량 3배 이상) 직전 60거래일 발행주식수 증가율별로, 다음 날 녹은 비율(갭 −15% 이하 또는 D0 종가 대비 −25% 이하). 분석 ${res.length}건${skip ? ` (미수집 ${skip}건 — 다음 실행에서 이어 받음)` : ''} · 앞/뒤 분할 ${cut}

| 급등 구간 | 60일 주식수 증가 | 건수 | 녹는 비율 | 앞 기간 | 뒤 기간 |
|---|---|---|---|---|---|
${rows.map(r => `| ${r.band} | ${r.name} | ${r.all.n} | ${pct(r.all.dump)} | ${pct(r.front.dump)} (${r.front.n}) | ${pct(r.back.dump)} (${r.back.n}) |`).join('\n')}

- 발행주식수는 회사가 보고한 시점 기준(가중평균)이라 실제 발행보다 늦게 반영될 수 있음.
- 상장폐지 종목 미포함(생존 편향).
`);
})().catch(e => { console.error(e); process.exit(1); });
