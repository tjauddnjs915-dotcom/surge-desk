// 장중 급등 초입 감지 백테스트: 실제 1분봉을 시간 순서대로 엔진에 넣어 '언제 알렸는지'와 '그 뒤 어떻게 됐는지'를 평가.
// 사용법: node pipeline/detect-backtest.js [--budget 240] [--surge 500] [--control 500] [--cost 1.0] [--out reports/detect-backtest.json] [--md reports/detect-backtest.md]
//  - 표본: 캐시의 그룹 일봉에서 '급등일'(장중 고가가 전일 종가 +20% 이상·거래량 3배 이상)과 '평범한 날'(그 밖의 날)을 무작위로 뽑음(고정 시드).
//    정밀도·하루 알림 건수는 실제 비율(전체 종목·일 중 급등일 비율)로 가중해 되돌림.
//  - 분봉: .cache/minute/<티커>/<날짜>.json (무료 요금제 분당 5회, 이어 받기). --budget = 이번 실행에서 새로 받는 데 쓸 최대 분.
//  - 기간: 표본 날짜를 시간 순으로 학습 50% · 검증 25% · 최종 평가 25%로 나눔. 임계값은 미리 정한 값 그대로(조정 없음).
//  - 체결: 알림이 난 분봉이 끝난 뒤 다음 분봉 시가에 매수, 각 시점 이후 첫 분봉 시가에 매도(거래정지 후 재개 가격 반영). 비용은 왕복 --cost %.
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const IX = require('../engine/intraday');
const OPS = (() => { const j = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'intraday.json'))); delete j._note; delete j.screen; delete j.freshness; return j; })(); // 운영 설정과 같은 값
const CACHE = process.env.SURGE_CACHE || path.join(__dirname, '..', '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const BUDGET = Number(arg('budget', 240)) * 60e3, NS = Number(arg('surge', 500)), NC = Number(arg('control', 500)), COST = Number(arg('cost', 1.0)) / 100, T0 = Date.now();
const H = [5, 15, 30, 60, 120];
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`, r4 = x => x == null ? null : Math.round(x * 1e4) / 1e4;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.error('[detect]', ...a);
let seed = 20261222; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

// ── 1) 일봉·표본 ─────────────────────────────────────────────
const U = JSON.parse(fs.readFileSync(path.join(CACHE, 'universe.json')));
let shares = {}; try { const j = JSON.parse(fs.readFileSync(path.join(CACHE, 'caps', 'nasdaq.json'))); shares = j.at && j.caps ? j.caps : j; } catch { }
const gdir = path.join(CACHE, 'grouped'), files = {};
for (const m of fs.readdirSync(gdir).sort()) for (const f of fs.readdirSync(path.join(gdir, m))) files[f.slice(0, 10)] = path.join(gdir, m, f);
const days = Object.keys(files).filter(d => cal.isTradingDay(d)).sort();
const inU = new Set(U.map(u => u.ticker)), bars = {};
for (const d of days) for (const [T, o, h, l, c, v, vw] of JSON.parse(fs.readFileSync(files[d]))) if (inU.has(T)) (bars[T] = bars[T] || []).push({ d, o, h, l, c, v, vw: vw ?? (h + l + c) / 3 });
const SMALL = 50e9 / 1450;
const pop = {}; const cand = { s: [], c: [] };
for (const [T, B] of Object.entries(bars)) for (let i = 21; i < B.length; i++) {
  const b = B[i], p = B[i - 1]; if (p.d !== cal.prevTradingDay(b.d)) continue;
  const P = B.slice(i - 20, i), av = mean(P.map(x => x.v)), adv = mean(P.map(x => x.vw * x.v));
  if (p.c < 0.5 || !av || adv < 3e5) continue;
  if (b.h / p.c > 6 || b.o / p.c < 1 / 3 || b.o / p.c > 4) continue; // 분할·자료 오류 의심
  const surge = b.h / p.c >= 1.2 && b.v >= 3 * av;
  const k = (pop[b.d] = pop[b.d] || { s: 0, c: 0 }); surge ? k.s++ : k.c++;
  const sh = shares[T] || null;
  const ctx = { T, date: b.d, prevClose: p.c, prevHigh: p.h, avgVol20: av, avgDv20: adv, shares: sh, small: sh ? p.c * sh <= SMALL : null, dayHigh: b.h, dayClose: b.c };
  (surge ? cand.s : cand.c).push(ctx);
}
const sampleF = path.join(CACHE, 'minute', '_detect-sample.json'); // 분봉 캐시와 함께 보존(같은 표본을 이어 받기)
let sample; try { sample = JSON.parse(fs.readFileSync(sampleF)); } catch { }
if (!sample || sample.ns !== NS || sample.nc !== NC) {
  const pick = (A, n) => { const a = [...A]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); };
  sample = { ns: NS, nc: NC, made: new Date().toISOString(), s: pick(cand.s, NS), c: pick(cand.c, NC) };
  fs.mkdirSync(path.dirname(sampleF), { recursive: true }); fs.writeFileSync(sampleF, JSON.stringify(sample));
}
log(`일봉 ${days[0]}~${days[days.length - 1]} · 급등일 ${cand.s.length} · 평범한 날 ${cand.c.length} · 표본 ${sample.s.length}+${sample.c.length}`);

// ── 2) 분봉 (기존 장중 연구와 같은 캐시) ───────────────────────
let last = 0; const gap = 60000 / Number(process.env.POLYGON_RATE_PER_MIN || 5) + 300; let fetched = 0, skipped = 0;
async function minutes(T, d) {
  const f = path.join(CACHE, 'minute', T, d + '.json');
  try { return JSON.parse(fs.readFileSync(f)); } catch { }
  if (Date.now() - T0 > BUDGET) { skipped++; return undefined; }
  const key = process.env.POLYGON_API_KEY; if (!key) { skipped++; return undefined; }
  for (let k = 0; k < 4; k++) {
    const w = last + gap - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    let r; try { r = await fetch(`https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(T)}/range/1/minute/${d}/${d}?adjusted=true&sort=asc&limit=50000&apiKey=${key}`); } catch { await sleep(3000); continue; }
    if (r.status === 429 || r.status >= 500) { await sleep(15000 * (k + 1)); continue; }
    let out = [];
    if (r.ok) out = ((await r.json()).results || []).map(b => [b.t, b.o, b.h, b.l, b.c, b.v, b.vw ?? (b.h + b.l + b.c) / 3]);
    else if (r.status !== 403 && r.status !== 404) throw new Error(`분봉 HTTP ${r.status}`);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out)); fetched++;
    if (fetched % 50 === 0) log(`분봉 ${fetched}건 새로 받음`);
    return out;
  }
  skipped++; return undefined;
}
const toBars = A => A.map(([t, o, h, l, c, v, vw]) => ({ t, m: IX.etMin(t), o, h, l, c, v, vw }));

(async () => {
  const all = [...sample.s.map(x => ({ ...x, cls: 's' })), ...sample.c.map(x => ({ ...x, cls: 'c' }))].sort((a, b) => a.date.localeCompare(b.date));
  // 실제 일정: 급등일을 먼저 받아 두지 않도록 번갈아 받기
  const order = []; const S = all.filter(x => x.cls === 's'), C = all.filter(x => x.cls === 'c'); for (let i = 0; i < Math.max(S.length, C.length); i++) { if (S[i]) order.push(S[i]); if (C[i]) order.push(C[i]); }
  for (const x of order) { const A = await minutes(x.T, x.date); if (A && A.length) x.bars = toBars(A); }
  const have = all.filter(x => x.bars && x.bars.some(b => b.m >= 570 && b.m < 960));
  log(`분봉 확보 ${have.length}/${all.length} (이번에 새로 ${fetched}, 예산 초과로 미수집 ${skipped})`);
  if (have.length < 60) { writeOut({ status: 'insufficient', have: have.length, need: all.length, fetched, skipped }); return; }
  // 기간 나누기 (표본 날짜 기준)
  const dates = [...new Set(have.map(x => x.date))].sort(), cut1 = dates[Math.floor(dates.length * 0.5)], cut2 = dates[Math.floor(dates.length * 0.75)];
  const split = d => d < cut1 ? 'train' : d < cut2 ? 'valid' : 'test';
  for (const x of have) x.split = split(x.date);
  // 시간대별 거래량 곡선: 학습 기간의 평범한 날만
  const curve = IX.buildCurve(have.filter(x => x.cls === 'c' && x.split === 'train').map(x => ({ bars: x.bars, avgVol: x.avgVol20 })));
  // 모집단 MAD (학습·평범한 날의 1분 로그비 퍼짐)
  const mads = []; for (const x of have.filter(x => x.cls === 'c' && x.split === 'train')) { const L = []; for (const b of x.bars) { if (b.m < 570 || b.m >= 960) continue; const k = b.m - 570, e = ((curve.reg[k] || 0) - (k ? curve.reg[k - 1] || 0 : 0)) * x.avgVol20; if (e > 0) L.push(Math.log((b.v + 1) / (e + 1))); } if (L.length > 30) { const md = med(L); mads.push(med(L.map(v => Math.abs(v - md)))); } }
  const popMad = med(mads) || 1;
  fs.mkdirSync(path.dirname(path.resolve(arg('out', 'reports/detect-backtest.json'))), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(arg('out', 'reports/detect-backtest.json')), 'intraday-curve.json'), JSON.stringify({ made: new Date().toISOString(), basis: `학습 기간 평범한 날 ${have.filter(x => x.cls === 'c' && x.split === 'train').length}건`, popMad, curve })); // 실시간 실행기가 같은 곡선 사용
  // 가중치: 기간별 실제 급등일·평범한 날 수 / 표본 수
  const W = {}; for (const sp of ['train', 'valid', 'test']) { const ds = Object.keys(pop).filter(d => split(d) === sp && d >= dates[0] && d <= dates[dates.length - 1]); const P = { s: ds.reduce((a, d) => a + pop[d].s, 0), c: ds.reduce((a, d) => a + pop[d].c, 0) }; const Sm = { s: have.filter(x => x.split === sp && x.cls === 's').length, c: have.filter(x => x.split === sp && x.cls === 'c').length }; W[sp] = { s: Sm.s ? P.s / Sm.s : 0, c: Sm.c ? P.c / Sm.c : 0, days: ds.length, popS: P.s, popC: P.c }; }

  // ── 3) 변형별 실행 ───────────────────────────────────────
  const variants = [
    { id: 'volume_only', name: '단순 거래량 감지(방향 무시)', method: 'cumrvol', alertStage: 1 },
    { id: 'cumrvol', name: '기준: 누적 시간대 RVOL + 가격 조건', method: 'cumrvol', alertStage: 2 },
    { id: 'rvol5', name: '5분 RVOL(가속도)', method: 'rvol5', alertStage: 2 },
    { id: 'robustz', name: 'Robust Z(MAD)', method: 'robustz', alertStage: 2 },
    { id: 'ewma', name: 'EWMA', method: 'ewma', alertStage: 2 },
    { id: 'cusum', name: 'CUSUM(변화점)', method: 'cusum', alertStage: 2 },
  ];
  const res = {};
  for (const V of variants) {
    const alerts = [], days_ = [];
    for (const x of have) {
      const d = new IX.Detector({ T: x.T, date: x.date, prevClose: x.prevClose, prevHigh: x.prevHigh, avgVol20: x.avgVol20, avgDv20: x.avgDv20, shares: x.shares, small: x.small, curve, popMad, newsChecked: false }, { ...OPS, method: V.method }); // 그날 결과(고가·종가)는 넘기지 않음
      const evs = []; for (const b of x.bars) { const e = d.push(b); if (e) evs.push(e); }
      const R = x.bars.filter(b => b.m >= 570 && b.m < 960);
      const firsts = evs.filter(e => e.to >= V.alertStage && e.to <= 3).filter((e, i, A) => A.findIndex(q => q.episode === e.episode) === i);
      // 급등 기준점: 정규장에서 처음 전일 종가 +10%에 닿은 분 / 최고가 분
      const sIdx = R.findIndex(b => b.h >= x.prevClose * 1.1), hiB = R.reduce((p, b) => b.h > p.h ? b : p, R[0]);
      const start = sIdx >= 0 ? R[sIdx].m : null;
      const lowB = sIdx > 0 ? R.slice(Math.max(0, sIdx - 30), sIdx + 1).reduce((p, b) => b.l < p.l ? b : p) : R[0];
      for (const e of firsts) {
        const i = x.bars.findIndex(b => b.t > e.t); if (i < 0) continue; // 다음 분봉이 없으면 체결 불가
        const entry = x.bars[i].o * (1 + COST / 2), a = { T: x.T, date: x.date, cls: x.cls, split: x.split, small: x.small, m: e.m, session: e.session, gainAtAlert: e.price / x.prevClose - 1, melt: e.ind.scores.melt, dir: e.ind.scores.direction };
        for (const h of H) {
          const W_ = x.bars.slice(i).filter(b => b.m < e.m + h), nx = x.bars.slice(i).find(b => b.m >= e.m + h);
          const exit = (nx ? nx.o : (W_.length ? W_[W_.length - 1].c : x.bars[i].o)) * (1 - COST / 2);
          a['r' + h] = exit / entry - 1; a['mfe' + h] = W_.length ? Math.max(...W_.map(b => b.h)) / entry - 1 : 0; a['mae' + h] = W_.length ? Math.min(...W_.map(b => b.l)) / entry - 1 : 0;
        }
        const W120 = x.bars.slice(i).filter(b => b.m < e.m + 120); a.hit10 = W120.some(b => b.h >= entry * 1.1); a.before = start != null ? e.m <= start : null;
        alerts.push(a);
      }
      if (x.cls === 's') {
        const f = firsts.filter(e => e.session !== 'post' && (!hiB || e.m <= hiB.m))[0];
        days_.push({ T: x.T, date: x.date, split: x.split, small: x.small, caught: !!f, early: !!(f && start != null && f.m <= start), lead: f && start != null ? f.m - start : null, latency: f && lowB ? f.m - lowB.m : null, gainAtAlert: f ? f.price / x.prevClose - 1 : null, dayGain: x.dayHigh / x.prevClose - 1, eodGain: x.dayClose / x.prevClose - 1 });
      }
    }
    res[V.id] = { name: V.name, method: V.method, alertStage: V.alertStage, alerts, days: days_ };
  }

  // ── 4) 지표 ──────────────────────────────────────────────
  const kpi = (A, D, sp, grp) => {
    const a = A.filter(x => (!sp || x.split === sp) && (grp == null || x.small === grp)), d = D.filter(x => (!sp || x.split === sp) && (grp == null || x.small === grp));
    const w = x => sp ? W[sp][x.cls] : W[x.split][x.cls];
    const wsum = a.reduce((s, x) => s + w(x), 0), whit = a.reduce((s, x) => s + (x.hit10 ? w(x) : 0), 0);
    const nDays = sp ? W[sp].days : W.train.days + W.valid.days + W.test.days;
    const o = { n: a.length, surgeDays: d.length, catch: d.length ? d.filter(x => x.caught).length / d.length : null, early: d.length ? d.filter(x => x.early).length / d.length : null,
      leadMed: med(d.filter(x => x.lead != null).map(x => x.lead)), latencyMed: med(d.filter(x => x.latency != null).map(x => x.latency)), gainAtAlertMed: med(a.map(x => x.gainAtAlert)),
      precision: wsum ? whit / wsum : null, falseRate: wsum ? 1 - whit / wsum : null, alertsPerDay: nDays ? wsum / nDays : null, before: a.filter(x => x.before != null).length ? a.filter(x => x.before).length / a.filter(x => x.before != null).length : null };
    for (const h of H) { const r = a.map(x => x['r' + h]); o['r' + h] = { mean: mean(r), med: med(r), win: r.length ? r.filter(v => v > 0).length / r.length : null }; o['mfe' + h] = med(a.map(x => x['mfe' + h])); o['mae' + h] = med(a.map(x => x['mae' + h])); }
    return o;
  };
  const table = {}; for (const [id, R] of Object.entries(res)) { table[id] = { name: R.name }; for (const sp of ['train', 'valid', 'test', null]) table[id][sp || 'all'] = kpi(R.alerts, R.days, sp, null); table[id].small = kpi(R.alerts, R.days, null, true); table[id].other = kpi(R.alerts, R.days, null, false); }
  // 기법 채택: 학습·검증 모두에서 기준(cumrvol)보다 정밀도가 높고 조기 포착률이 2%p 넘게 낮지 않을 때만 → 최종 평가 기간 결과 함께 보고
  const base = table.cumrvol, adopt = {};
  for (const id of ['rvol5', 'robustz', 'ewma', 'cusum']) { const ok = sp => table[id][sp].precision != null && base[sp].precision != null && table[id][sp].precision > base[sp].precision && (table[id][sp].early ?? 0) >= (base[sp].early ?? 0) - 0.02; adopt[id] = { train: ok('train'), valid: ok('valid'), test: ok('test'), adopted: ok('train') && ok('valid') }; }
  // 급락 위험 점수 분류 성능: 알림 뒤 60분 안에 −10% 이하 손실
  const mr = res.cumrvol.alerts, band = s => s >= 50 ? '높음(50+)' : s >= 25 ? '보통(25~49)' : '낮음(0~24)', meltTab = {};
  for (const a of mr) { const k = band(a.melt), t = meltTab[k] = meltTab[k] || { n: 0, dd: 0, front: { n: 0, dd: 0 }, back: { n: 0, dd: 0 } }; const dd = a.mae60 <= -0.1; t.n++; t.dd += dd; const h = a.split === 'train' ? t.front : t.back; h.n++; h.dd += dd; }
  // 기존 시스템(일봉, 장 마감 뒤 판단) 비교: 급등일에 장 마감 뒤에야 알 수 있음
  const sd = res.cumrvol.days, daily = { lead: '장 마감 뒤(16:00 ET 이후)', gainAtAlertMed: med(sd.map(x => x.eodGain)), catch: 1 };
  writeOut({ status: 'ok', generatedAt: new Date().toISOString(), version: IX.VERSION, config: OPS, cost: COST, sample: { have: have.length, total: all.length, surge: have.filter(x => x.cls === 's').length, control: have.filter(x => x.cls === 'c').length, small: have.filter(x => x.small).length, fetched, skipped }, periods: { train: [dates[0], cut1], valid: [cut1, cut2], test: [cut2, dates[dates.length - 1]] }, weights: W, popMad, table, adopt, meltTab, daily });
})().catch(e => { console.error(e); process.exit(1); });

function writeOut(o) {
  const out = arg('out', 'reports/detect-backtest.json'), md = arg('md', 'reports/detect-backtest.md');
  fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(o, null, 1));
  const L = ['# 장중 급등 초입 감지 — 백테스트·성능 검증', ''];
  if (o.status !== 'ok') { L.push(`> **검증 불가 — 분봉 표본 부족** (${o.have}/${o.need}건 확보, 이번 실행 새로 받음 ${o.fetched}건). 다음 실행에서 이어 받습니다. 이 상태에서는 어떤 감지 기법도 채택하지 않습니다.`); fs.writeFileSync(md, L.join('\n') + '\n'); log('표본 부족'); return; }
  const T = o.table, f = x => x == null ? '—' : `${(x * 100).toFixed(0)}%`, mn = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${x}분`;
  L.push(`생성 ${o.generatedAt.slice(0, 16)} UTC · 엔진 ${o.version} · 왕복 비용 ${(o.cost * 100).toFixed(1)}% · 표본 ${o.sample.have}건(급등일 ${o.sample.surge} · 평범한 날 ${o.sample.control} · 소형주 ${o.sample.small})`, '',
    `기간: 학습 ${o.periods.train[0]}~${o.periods.train[1]} · 검증 ${o.periods.valid[0]}~${o.periods.valid[1]} · 최종 평가 ${o.periods.test[0]}~${o.periods.test[1]}. 임계값은 실행 전에 정한 값 그대로이며 결과를 보고 바꾸지 않았습니다.`, '',
    '**정의.** 급등일 = 장중 고가가 전일 종가 +20% 이상이고 거래량이 20일 평균 3배 이상. 급등 시작 = 정규장에서 처음 +10%에 닿은 분. 조기 포착 = 그 분 이전(또는 같은 분)에 알림. 정밀도 = 알림 뒤 120분 안에 매수가 대비 +10% 이상 고가가 나온 비율(실제 급등일 비율로 가중). 매수 = 알림 분봉이 끝난 뒤 다음 분봉 시가, 매도 = 각 시점 이후 첫 분봉 시가.', '',
    '## 1. 기법 비교 (전체 기간)', '', '| 기법 | 알림 | 급등일 포착률 | 조기 포착률 | 감지 시점(급등 시작 대비, 중앙값) | 감지 소요(출발점부터) | 감지 시점 상승률 | 정밀도 | 오감지율 | 하루 알림(전체 종목 환산) |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const [id, r] of Object.entries(T)) { const a = r.all; L.push(`| ${r.name} | ${a.n} | ${f(a.catch)} | ${f(a.early)} | ${mn(a.leadMed)} | ${a.latencyMed == null ? '—' : a.latencyMed + '분'} | ${pct(a.gainAtAlertMed)} | ${f(a.precision)} | ${f(a.falseRate)} | ${a.alertsPerDay == null ? '—' : a.alertsPerDay.toFixed(0)}건 |`); }
  L.push(`| 기존 시스템(일봉, 장 마감 뒤) | — | 100% | 0% | ${o.daily.lead} | — | ${pct(o.daily.gainAtAlertMed)} (종가) | — | — | — |`, '');
  L.push('## 2. 알림 뒤 결과 (기준 모델 · 기간별)', '', '| 기간 | 알림 | 5분 | 15분 | 30분 | 60분 | 120분 | 120분 최고(MFE) | 120분 최저(MAE) | 정밀도 |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const sp of ['train', 'valid', 'test', 'all']) { const a = T.cumrvol[sp]; L.push(`| ${{ train: '학습', valid: '검증', test: '최종 평가', all: '전체' }[sp]} | ${a.n} | ${H.map(h => `${pct(a['r' + h].mean)} / ${pct(a['r' + h].med)}`).join(' | ')} | ${pct(a.mfe120)} | ${pct(a.mae120)} | ${f(a.precision)} |`); }
  L.push('', '_각 칸: 평균 / 중앙값 수익률(비용 차감)._', '', '## 3. 소형주(시총 500억원 이하)와 그 밖', '', '| 구분 | 알림 | 조기 포착률 | 정밀도 | 30분 평균/중앙값 | 60분 평균/중앙값 | 60분 MAE |', '|---|---|---|---|---|---|---|');
  for (const [k, nm] of [['small', '소형주'], ['other', '그 밖']]) { const a = T.cumrvol[k]; L.push(`| ${nm} | ${a.n} | ${f(a.early)} | ${f(a.precision)} | ${pct(a.r30.mean)} / ${pct(a.r30.med)} | ${pct(a.r60.mean)} / ${pct(a.r60.med)} | ${pct(a.mae60)} |`); }
  L.push('', '## 4. 통계 기법 채택 여부', '', '규칙: 학습·검증 두 기간 모두 기준 모델보다 정밀도가 높고 조기 포착률이 2%p 넘게 낮지 않을 때만 채택. 최종 평가 기간은 확인용.', '', '| 기법 | 학습 | 검증 | 최종 평가 | 판정 |', '|---|---|---|---|---|');
  for (const [id, a] of Object.entries(o.adopt)) L.push(`| ${T[id].name} | ${a.train ? '나음' : '아님'} | ${a.valid ? '나음' : '아님'} | ${a.test ? '나음' : '아님'} | ${a.adopted ? (a.test ? '**채택 후보**' : '채택 보류(최종 평가 불일치)') : '채택 안 함'} |`);
  L.push('', '## 5. 급락 위험 점수 분류 (기준 모델 알림 뒤 60분 안 −10% 이하 손실 비율)', '', '| 위험 점수 | 알림 | 손실 발생 | 학습 | 검증+최종 |', '|---|---|---|---|---|');
  for (const k of ['낮음(0~24)', '보통(25~49)', '높음(50+)']) { const t = o.meltTab[k]; if (!t) continue; L.push(`| ${k} | ${t.n} | ${f(t.dd / t.n)} | ${t.front.n ? f(t.front.dd / t.front.n) : '—'} (${t.front.n}) | ${t.back.n ? f(t.back.dd / t.back.n) : '—'} (${t.back.n}) |`); }
  L.push('', '## 한계', '', '- 생존 편향: 감시 종목 목록이 현재 상장 종목 기준이라 그 사이 상장폐지된 종목은 빠져 있습니다.', '- 호가 스프레드·거래정지 정보가 무료 요금제에 없어 비용은 왕복 고정값으로 넣었고, 분봉이 비는 구간은 재개 후 첫 가격으로 체결했습니다.', '- 뉴스·공시 시각은 과거 표본에 대해 수집하지 않아 이 검증에는 들어가지 않았습니다(데이터 신뢰도 점수에서 감점).', '- 시가총액은 현재 발행주식수 기준이라 과거 시점의 시총과 다를 수 있습니다.', '- 데이터 지연시간은 실시간 운영에서만 측정할 수 있어 여기서는 다루지 않습니다.');
  fs.writeFileSync(md, L.join('\n') + '\n'); log('완료');
}
