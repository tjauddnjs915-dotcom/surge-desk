// 지표 효과 검증: 시간순 분할(설정 기간 → 검증 기간), 신호 다음 체결 가능 시점(익일 시가) 진입,
// 거래비용·슬리피지·갭·거래정지·상장폐지 반영. 사용법: node pipeline/backtest.js [--adapter demo]
'use strict';
const fs = require('fs'), path = require('path');
const Decide = require('../engine/decide');
const L = require('./lib');
const root = path.join(__dirname, '..');
const base = JSON.parse(fs.readFileSync(path.join(root, 'config/default.json')));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const ADAPTER = arg('adapter', 'demo');
(async () => {
const data = ADAPTER === 'cache' ? await require('../adapters/live').loadCached() : require('../adapters/demo').generate({ end: '2026-12-10' });
const REAL = ADAPTER === 'cache';
if (REAL) { base.features.catalyst = false; console.error(`[검증] 실데이터 ${Object.keys(data.tickers).length}종목 · ${data.days.length}거래일`); }
const ctx = L.buildContext(data);
const feats = L.allFeatures(data, ctx, base, REAL ? { light: true, pivots: true } : {});
const days = data.days, WARM = REAL ? 65 : 70, LAST = days.length - 6, SPLIT = Math.floor(WARM + (LAST - WARM) * 0.6);
const trainRange = [days[WARM], days[SPLIT - 1]], testRange = [days[SPLIT], days[LAST]];
const FEATS = ['sectorRS', 'squeeze', 'accumulation', 'holdQuality', 'catalyst', 'riskFilter', 'chaseFilter'].filter(k => !(REAL && k === 'catalyst')); // 실데이터 캐시엔 공시·뉴스가 없어 재료 지표는 검증 불가
const MANDATORY = new Set(['riskFilter', 'chaseFilter']); // 요구사항상 필수 규칙: 효과는 측정·표시하되 제거 대상 아님
const clone = o => JSON.parse(JSON.stringify(o));
const quant = L.quant, mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;

// 실제 급등 구간(정답 표본, 사후 정의): 시작일 s 전일 종가 대비 s+4 종가 +20% 이상. 같은 종목 10일 내 중복 제외.
// 포착 시차 = s − 최초 포착일 (양수: 급등 시작 전 포착, 0: 시작일 당일, 음수: 시작 후 뒤늦게 포착)
const episodes = [];
for (const tk of Object.values(data.tickers)) { const B = tk.bars; let last = -99; for (let s = 25; s < B.length - 5; s++) { if (B[s + 4].c / B[s - 1].c - 1 >= 0.2 && s - last > 10) { episodes.push({ t: tk.ticker, i: s, d: B[s].d }); last = s; } } }

function simulate(cfg, range) {
  const alerts = [], trades = [], caught = new Map();
  const costBps = f => cfg.costs.commissionBps + (f.avgDollarVol20 < cfg.costs.illiquidDollarVol ? cfg.costs.slippageBpsIlliquid : cfg.costs.slippageBpsLiquid);
  for (const tk of Object.values(data.tickers)) {
    const F = feats[tk.ticker], B = tk.bars;
    for (let i = 25; i < B.length; i++) {
      const d = B[i].d; if (d < range[0] || d > range[1]) continue;
      const f = F[i], e = Decide.evaluate(f, cfg, null);
      if (!e.category) continue;
      // 다음 체결 가능 시점: 거래정지일은 건너뜀
      let j = i + 1; while (j < B.length && (tk.quotes[B[j].d] || {}).halted) j++;
      if (j >= B.length) { alerts.push({ cat: e.category, delisted: true, valid: false, r: [null, null, null], mae: null }); continue; }
      const entry = B[j].o, win = B.slice(j, j + 5);
      let valid = false; for (const b of win) { if (b.l <= entry * 0.93) break; if (b.h >= entry * 1.10) { valid = true; break; } }
      const fr = k => B[j + k - 1] ? B[j + k - 1].c / entry - 1 : null;
      alerts.push({ cat: e.category, t: tk.ticker, i, valid, r: [fr(1), fr(3), fr(5)], mae: Math.min(...win.map(b => b.l)) / entry - 1, fwdMax: Math.max(...win.map(b => b.h)) / entry - 1 });
      if (!caught.has(tk.ticker + i)) caught.set(tk.ticker + ':' + i, true);
      if (e.verdict === '진입 검토' && e.levels.invalid && e.levels.nextRes) {
        const c = costBps(f) / 1e4, stop = e.levels.invalid, tgt = e.levels.nextRes; let exit = null, how = '';
        let k = j, mae = 0, held = 0;
        if (entry <= stop) { exit = entry; how = '시가 갭 무효화'; }
        for (; !exit && k < B.length; k++) {
          const b = B[k]; if ((tk.quotes[b.d] || {}).halted) continue; held++;
          mae = Math.min(mae, b.l / entry - 1);
          if (k > j && b.o <= stop) { exit = b.o; how = '갭 하락 손절'; }
          else if (b.l <= stop) { exit = stop; how = '무효화'; }
          else if (b.h >= tgt) { exit = Math.max(tgt, b.o); how = '저항 도달'; }
          else if (held >= 5) { exit = b.c; how = '5일 경과'; }
        }
        if (!exit) { exit = B[B.length - 1].c * 0.9; how = '상장폐지·데이터 종료(종가 -10% 가정)'; }
        trades.push({ t: tk.ticker, d: B[j].d, exitD: B[Math.min(k, B.length - 1)].d, pnl: (exit * (1 - c)) / (entry * (1 + c)) - 1, mae, how });
      }
    }
  }
  // 조기 포착: 급등일 이전 5거래일~당일 사이 최초 포착 시차
  const eps = episodes.filter(x => x.d >= range[0] && x.d <= range[1]);
  const al = new Set(alerts.filter(a => a.t).map(a => a.t + ':' + a.i));
  let cov = 0, early = 0, leads = [];
  for (const ep of eps) { for (let k = 5; k >= -3; k--) if (al.has(ep.t + ':' + (ep.i - k))) { cov++; if (k >= 0) early++; leads.push(k); break; } }
  trades.sort((a, b) => a.exitD < b.exitD ? -1 : 1); let eq = 1, pk = 1, mdd = 0; for (const t of trades) { eq *= 1 + 0.1 * t.pnl; pk = Math.max(pk, eq); mdd = Math.min(mdd, eq / pk - 1); }
  const summ = A => ({ n: A.length, validRate: A.length ? A.filter(a => a.valid).length / A.length : null, r1: quant(A.map(a => a.r[0]).filter(x => x != null), 0.5), r3: quant(A.map(a => a.r[1]).filter(x => x != null), 0.5), r5: quant(A.map(a => a.r[2]).filter(x => x != null), 0.5), mae: quant(A.map(a => a.mae).filter(x => x != null), 0.5), mae10: quant(A.map(a => a.mae).filter(x => x != null), 0.1) });
  return {
    detect: { ...summ(alerts), episodes: eps.length, coverage: eps.length ? cov / eps.length : null, earlyRate: eps.length ? early / eps.length : null, meanLead: mean(leads) },
    byCat: Object.fromEntries(['매집 의심', '초기 신호', '당일 급등', '후속 강세 후보'].map(k => [k, summ(alerts.filter(a => a.cat === k))])),
    trade: { n: trades.length, avg: mean(trades.map(t => t.pnl)), win: trades.length ? trades.filter(t => t.pnl > 0).length / trades.length : null, mdd, maeAvg: mean(trades.map(t => t.mae)), maeWorst: trades.length ? Math.min(...trades.map(t => t.mae)) : null, exits: trades.reduce((o, t) => (o[t.how] = (o[t.how] || 0) + 1, o), {}) }
  };
}

const variant = (feat, mods = {}) => { const c = clone(base); for (const k of Object.keys(c.features)) c.features[k] = !!feat[k]; Object.assign(c.detect, mods.detect || {}); Object.assign(c.entry, mods.entry || {}); return c; };
const allOn = Object.fromEntries(FEATS.map(k => [k, true]));
// 1) 설정 기간에서만 임계값 선택
let best = null; const grid = [];
for (const rv of [1.5, 2, 2.5, 3]) for (const ext of [4, 6, 8]) {
  const r = simulate(variant(allOn, { detect: { rvolMin: rv }, entry: { maxExtensionPct: ext } }), trainRange);
  grid.push({ rvolMin: rv, maxExtensionPct: ext, trades: r.trade.n, avg: r.trade.avg, validRate: r.detect.validRate });
  const score = r.trade.n >= 15 ? r.trade.avg : -1; if (!best || score > best.score) best = { score, rv, ext };
}
const tuned = { detect: { rvolMin: best.rv }, entry: { maxExtensionPct: best.ext } };
// 2) 검증 기간: 비교 기준 → 하나씩 추가 / 전체 → 하나씩 제거
const V = [];
const add = (name, feat, kind) => V.push({ name, kind, feat, test: simulate(variant(feat, tuned), testRange), train: simulate(variant(feat, tuned), trainRange) });
add('비교 기준: 거래량 2배+ & 20일 돌파', {}, 'base');
for (const k of FEATS) add(`기준 + ${k}`, { [k]: true }, 'add');
add('전체 지표', allOn, 'full');
for (const k of FEATS) add(`전체 − ${k}`, { ...allOn, [k]: false }, 'drop');
add('전체 + Z-score(보조 후보)', { ...allOn, zscore: true }, 'z');
// 3) 채택 규칙: 전체 대비 제거 시 나빠지는 지표만 유지
const full = V.find(v => v.kind === 'full').test; const keep = {}, why = {};
for (const k of FEATS) {
  const d = V.find(v => v.name === `전체 − ${k}`).test;
  const gains = [];
  if (full.detect.validRate - d.detect.validRate >= 0.01) gains.push(`유효 포착 비중 +${((full.detect.validRate - d.detect.validRate) * 100).toFixed(1)}%p`);
  if ((full.trade.avg ?? 0) - (d.trade.avg ?? 0) >= 0.001) gains.push(`평균 손익 +${(((full.trade.avg ?? 0) - (d.trade.avg ?? 0)) * 100).toFixed(2)}%p`);
  if (full.trade.mdd - d.trade.mdd >= 0.005) gains.push(`최대 낙폭 ${((full.trade.mdd - d.trade.mdd) * 100).toFixed(1)}%p 개선`);
  if ((full.trade.maeAvg ?? 0) - (d.trade.maeAvg ?? 0) >= 0.003) gains.push(`평균 불리 움직임 ${(((full.trade.maeAvg ?? 0) - (d.trade.maeAvg ?? 0)) * 100).toFixed(1)}%p 개선`);
  if (full.detect.coverage - d.detect.coverage >= 0.02) gains.push(`급등 포착률 +${((full.detect.coverage - d.detect.coverage) * 100).toFixed(0)}%p`);
  const worse = (d.trade.avg ?? 0) - (full.trade.avg ?? 0) > 0.001;
  keep[k] = MANDATORY.has(k) || (gains.length > 0 && !worse); why[k] = (gains.length ? gains.join(', ') : '검증 기간 개선 없음') + (MANDATORY.has(k) ? ' (필수 규칙 — 유지)' : '');
}
const z = V.find(v => v.kind === 'z').test;
keep.zscore = z.detect.coverage - full.detect.coverage >= 0.02 && z.detect.validRate >= full.detect.validRate - 0.01;
why.zscore = keep.zscore ? `다른 지표가 놓친 급등 포착 +${((z.detect.coverage - full.detect.coverage) * 100).toFixed(0)}%p` : `추가 포착 ${((z.detect.coverage - full.detect.coverage) * 100).toFixed(1)}%p · 유효 비중 ${((z.detect.validRate - full.detect.validRate) * 100).toFixed(1)}%p — 기본 감지에서 제외 유지`;
// 4) 매집 선행성: '매집 의심' 이후 H거래일 안에 급등(+20%/4일) 구간이 시작되는 비율 vs 같은 박스권 전체 · 전체 표본
const epAt = {}; for (const ep of episodes) (epAt[ep.t] = epAt[ep.t] || []).push(ep.i);
function accumStudy(range) {
  const H = [10, 20], g = { 매집의심: [], 박스권전체: [], 전체: [] }, byScore = {};
  for (const tk of Object.values(data.tickers)) {
    const F = feats[tk.ticker], B = tk.bars, E = epAt[tk.ticker] || [];
    for (let i = 65; i < B.length - 20; i++) {
      const d = B[i].d; if (d < range[0] || d > range[1]) continue;
      const f = F[i]; if (!f || f.insufficient || !f.accum || f.avgDollarVol20 < base.liquidity.minDollarVol) continue;
      const hit = H.map(h => E.some(s => s > i && s <= i + h));
      const fwd = Math.max(...B.slice(i + 1, i + 21).map(b => b.h)) / B[i].c - 1, dd = Math.min(...B.slice(i + 1, i + 21).map(b => b.l)) / B[i].c - 1;
      const row = { hit, fwd, dd, t: tk.ticker };
      g.전체.push(row);
      if (f.accum.flat && !f.breakout) { g.박스권전체.push(row); (byScore[f.accum.score] = byScore[f.accum.score] || []).push(row); }
      const e = Decide.classify(f, variant(allOn, tuned)); if (e.category === '매집 의심') g.매집의심.push(row);
    }
  }
  const sm = A => ({ n: A.length, tickers: new Set(A.map(a => a.t)).size, surge10: A.length ? A.filter(a => a.hit[0]).length / A.length : null, surge20: A.length ? A.filter(a => a.hit[1]).length / A.length : null, fwdMax20Med: quant(A.map(a => a.fwd), 0.5), dd20Med: quant(A.map(a => a.dd), 0.5) });
  const res = Object.fromEntries(Object.entries(g).map(([k, A]) => [k, sm(A)]));
  res.lift20 = res.박스권전체.surge20 ? res.매집의심.surge20 / res.박스권전체.surge20 : null;
  res.byScore = Object.fromEntries(Object.keys(byScore).sort().map(k => [k, sm(byScore[k])]));
  return res;
}
const accum = { train: accumStudy(trainRange), test: accumStudy(testRange), def: "급등 = 시작일 전일 종가 대비 4거래일 뒤 +20% 이상. '매집 의심' 다음 날부터 10·20거래일 안에 급등이 시작된 비율을, 같은 기간 박스권(돌파 전) 종목 전체와 비교. 상승 배수(lift) > 1이면 매집 흔적이 급등을 앞서는 경향" };
const out = {
  accumulation: accum, real: REAL,
  dataset: data.meta.source, universe: Object.keys(data.tickers).length, delistedIncluded: Object.values(data.tickers).filter(t => t.meta.delisted).length,
  train: trainRange, test: testRange, tuned: { rvolMin: best.rv, maxExtensionPct: best.ext }, grid, episodes: episodes.length,
  mandatory: [...MANDATORY],
  episodeDef: '정답 표본: 시작일 전일 종가 대비 4거래일 뒤 종가 +20% 이상인 구간(사후 정의, 판정에는 사용하지 않음)',
  rules: { entry: '신호일 종가 확정 → 다음 거래 가능일 시가 체결(거래정지일 건너뜀)', exit: '무효화 가격(갭 하락 시 시가) · 다음 저항 · 5거래일 경과 중 먼저 발생, 같은 날 손절·목표 동시 도달 시 손절로 처리', valid: '진입 후 5거래일 안에 -7% 도달 전 +10% 도달', costs: `수수료 ${base.costs.commissionBps}bp + 슬리피지 ${base.costs.slippageBpsLiquid}bp(유동) / ${base.costs.slippageBpsIlliquid}bp(평균 거래대금 $${base.costs.illiquidDollarVol / 1e6}M 미만), 편도`, sizing: '최대 낙폭은 거래당 자본 10% 배분, 청산일 순 복리 기준' },
  variants: V.map(v => ({ name: v.name, kind: v.kind, test: v.test, train: { detect: { n: v.train.detect.n, validRate: v.train.detect.validRate }, trade: { n: v.train.trade.n, avg: v.train.trade.avg } } })),
  keep, why,
  caveat: '합성 데이터는 생성기에 심어 둔 패턴(변동성 축소 돌파의 후속 상승, 펌프 후 소멸 등)을 포함하므로 이 결과는 계산 경로·시점 분리·비용 반영이 올바른지 확인하는 용도일 뿐, 실제 시장에서의 지표 효과를 뜻하지 않는다. 실데이터로 같은 스크립트를 다시 돌려 채택 여부를 결정해야 한다.'
};
fs.mkdirSync(path.join(root, 'out'), { recursive: true }); fs.mkdirSync(path.dirname(path.join(root, arg('out', 'out/validation.json'))), { recursive: true });
fs.writeFileSync(path.join(root, arg('out', 'out/validation.json')), JSON.stringify(out, null, 1));
// --apply: 실데이터 검증일 때만 기본 판정에 반영 (합성 데이터에서는 거부)
if (process.argv.includes('--apply')) { if (/합성/.test(data.meta.source)) console.log('합성 데이터 결과는 기본 설정에 반영하지 않음'); else { const c = JSON.parse(fs.readFileSync(path.join(root, 'config/default.json'))); c.features = keep; fs.writeFileSync(path.join(root, 'config/default.json'), JSON.stringify(c, null, 2)); } }
// 사람이 읽는 요약(Markdown)
if (arg('md')) {
  const P = x => x == null ? '—' : (x * 100).toFixed(1) + '%';
  const A = accum.test, T = accum.train;
  const L = [`# Surge Desk 검증 결과`, '', `- 데이터: ${data.meta.source}`, `- 종목 수: ${Object.keys(data.tickers).length} · 설정 기간 ${trainRange.join('~')} · 검증 기간 ${testRange.join('~')}`, `- 진입 규칙: ${out.rules.entry}`, '',
    '## 1. 매집 흔적이 급등을 앞서는가', '', accum.def, '',
    '| 구분 | 표본(종목·일) | 종목 수 | 10일 내 급등 | 20일 내 급등 | 20일 최고 수익 중앙값 | 20일 최저 하락 중앙값 |', '|---|---|---|---|---|---|---|',
    ...['매집의심', '박스권전체', '전체'].map(k => `| ${k} (검증) | ${A[k].n} | ${A[k].tickers} | ${P(A[k].surge10)} | ${P(A[k].surge20)} | ${P(A[k].fwdMax20Med)} | ${P(A[k].dd20Med)} |`),
    `| 매집의심 (설정) | ${T.매집의심.n} | ${T.매집의심.tickers} | ${P(T.매집의심.surge10)} | ${P(T.매집의심.surge20)} | ${P(T.매집의심.fwdMax20Med)} | ${P(T.매집의심.dd20Med)} |`, '',
    `**상승 배수(20일, 검증 기간): ${A.lift20 == null ? '—' : A.lift20.toFixed(2) + '배'}** — 1보다 크면 매집 흔적이 있는 종목이 같은 박스권 종목보다 급등이 더 자주 나왔다는 뜻.`, '',
    '흔적 점수별 20일 내 급등 비율(검증 기간, 박스권·돌파 전): ' + Object.entries(A.byScore).map(([k, v]) => `${k}점 ${P(v.surge20)} (n=${v.n})`).join(' · '), '',
    '## 2. 지표 추가·제거 비교 (검증 기간)', '', '| 구성 | 알림 | 유효 비중 | 5일 수익 중앙값 | 급등 포착률 | 거래 | 평균 손익 | 최대 낙폭 |', '|---|---|---|---|---|---|---|---|',
    ...V.map(v => { const t = v.test; return `| ${v.name} | ${t.detect.n} | ${P(t.detect.validRate)} | ${P(t.detect.r5)} | ${P(t.detect.coverage)} | ${t.trade.n} | ${P(t.trade.avg)} | ${P(t.trade.mdd)} |`; }), '',
    '## 3. 기본값 채택 판단', '', ...Object.keys(keep).map(k => `- ${k}: ${keep[k] ? '유지' : '제외'} — ${why[k]}`), '',
    '## 한계', '', `- ${data.meta.limits || ''}`, '- 일봉만 사용: 실제 매수 주체(기관·세력), 장중 체결·블록딜·다크풀은 확인할 수 없음. "매집 흔적"은 그런 매수와 같은 모양의 거래 패턴일 뿐임.', `- 기간이 ${data.days.length}거래일로 짧아 표본이 적은 칸은 우연일 수 있음 — 표본 수(n)를 함께 볼 것.`, REAL ? '- 공시·뉴스 이력이 캐시에 없어 재료 지표는 이 검증에서 빠짐.' : '- 합성 데이터: 계산 경로 점검용이며 실제 효과를 뜻하지 않음.'];
  fs.writeFileSync(path.join(root, arg('md')), L.join('\n') + '\n');
}
const p = x => x == null ? '   —  ' : ((x * 100).toFixed(1) + '%').padStart(6);
console.log(`train ${trainRange.join('~')} test ${testRange.join('~')} tuned rvol ${best.rv} ext ${best.ext} episodes ${episodes.length}`);
for (const v of V) { const t = v.test; console.log(`${v.name.padEnd(26)} 알림${String(t.detect.n).padStart(5)} 유효${p(t.detect.validRate)} 5d${p(t.detect.r5)} MAE${p(t.detect.mae)} 포착${p(t.detect.coverage)} 조기${p(t.detect.earlyRate)} | 거래${String(t.trade.n).padStart(4)} 평균${p(t.trade.avg)} 승률${p(t.trade.win)} MDD${p(t.trade.mdd)} MAE${p(t.trade.maeAvg)}`); }
console.log(keep, why);
const A = accum.test; console.log('매집 선행성(검증 기간):', JSON.stringify({ 매집의심: A.매집의심, 박스권전체: A.박스권전체, lift20: A.lift20 }));
console.log('흔적 점수별 20일 내 급등 비율:', Object.entries(A.byScore).map(([k, v]) => `${k}점 ${v.surge20 == null ? '—' : (v.surge20 * 100).toFixed(1) + '%'}(n=${v.n})`).join(' · '));
})().catch(e => { console.error(e); process.exit(1); });
