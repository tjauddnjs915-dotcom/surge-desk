// 급등 직전 패턴 역분석 (가정 없이 데이터로 찾기)
// 실제 급등(시작일 전일 종가 → 4거래일 뒤 종가 +20% 이상) 직전 k일 시점의 지표를, 같은 날짜·비슷한 거래대금의 '급등하지 않은' 종목과 비교.
// 같은 지표가 급락(−20%) 직전에도 똑같이 다르면 '방향'이 아니라 '변동성' 신호로 본다.
// 사용법: node pipeline/presurge.js [--adapter cache|demo] [--md reports/presurge.md] [--out reports/presurge.json]
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const LAGS = [1, 3, 5, 10, 20], H = 4, MOVE = 0.2, CTRL = 5, MINI = 70;
const mean = a => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(x => (x - m) ** 2))); };
const med = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

// j일 종가까지의 정보만 사용
const FEATURES = {
  '당일 거래량 배수(20일 평균 대비)': (B, j) => B[j].v / mean(B.slice(j - 20, j).map(x => x.v)),
  '최근 5일 거래량 / 이전 20일': (B, j) => mean(B.slice(j - 4, j + 1).map(x => x.v)) / mean(B.slice(j - 25, j - 5).map(x => x.v)),
  '최근 10일 거래량 / 이전 50일': (B, j) => mean(B.slice(j - 9, j + 1).map(x => x.v)) / mean(B.slice(j - 60, j - 10).map(x => x.v)),
  '1일 수익률': (B, j) => B[j].c / B[j - 1].c - 1,
  '5일 수익률': (B, j) => B[j].c / B[j - 5].c - 1,
  '20일 수익률': (B, j) => B[j].c / B[j - 20].c - 1,
  '60일 수익률': (B, j) => B[j].c / B[j - 60].c - 1,
  '20일 변동성(일간 수익률 표준편차)': (B, j) => sd(B.slice(j - 19, j + 1).map((x, k) => x.c / B[j - 20 + k].c - 1)),
  '평균 일중 범위 / 종가 (14일)': (B, j) => mean(B.slice(j - 13, j + 1).map(x => (x.h - x.l) / x.c)),
  '변동성 축소(10일 범위 / 이전 50일 범위)': (B, j) => { const r = s => (Math.max(...s.map(x => x.h)) - Math.min(...s.map(x => x.l))); return r(B.slice(j - 9, j + 1)) / (r(B.slice(j - 59, j - 9)) || 1); },
  '종가 위치 평균(5일, 0=저가 1=고가)': (B, j) => mean(B.slice(j - 4, j + 1).map(x => x.h > x.l ? (x.c - x.l) / (x.h - x.l) : 0.5)),
  '상승일/하락일 거래량 비(20일)': (B, j) => { let u = 0, d = 0; for (let k = j - 19; k <= j; k++) { if (B[k].c > B[k - 1].c) u += B[k].v; else if (B[k].c < B[k - 1].c) d += B[k].v; } return u / (d || 1); },
  '자금 흐름 CMF(20일)': (B, j) => { let m = 0, v = 0; for (let k = j - 19; k <= j; k++) { const x = B[k], r = x.h - x.l; m += (r > 0 ? (2 * (x.c - x.l) / r - 1) : 0) * x.v; v += x.v; } return m / (v || 1); },
  '20일 고가 대비 거리': (B, j) => B[j].c / Math.max(...B.slice(j - 19, j + 1).map(x => x.h)) - 1,
  '기간 최고가 대비 거리(최대 250일)': (B, j) => B[j].c / Math.max(...B.slice(Math.max(0, j - 249), j + 1).map(x => x.h)) - 1,
  '50일선 대비 이격': (B, j) => B[j].c / mean(B.slice(j - 49, j + 1).map(x => x.c)) - 1,
  '최근 20일 최대 1일 상승률': (B, j) => Math.max(...B.slice(j - 19, j + 1).map((x, k) => x.c / B[j - 20 + k].c - 1)),
  '최근 20일 갭(±3%) 횟수': (B, j) => B.slice(j - 19, j + 1).filter((x, k) => Math.abs(x.o / B[j - 20 + k].c - 1) >= 0.03).length,
  '주가(로그)': (B, j) => Math.log10(B[j].c),
  '평균 거래대금(로그, 20일)': (B, j) => Math.log10(mean(B.slice(j - 19, j + 1).map(x => x.c * x.v))),
};
const FN = Object.keys(FEATURES);

// AUC(Mann–Whitney): 0.5 = 차이 없음, >0.5 = 사건 쪽 값이 큼
function auc(E, C) {
  const all = E.map(v => [v, 1]).concat(C.map(v => [v, 0])).sort((a, b) => a[0] - b[0]);
  let r = 0, i = 0; while (i < all.length) { let k = i; while (k + 1 < all.length && all[k + 1][0] === all[i][0]) k++; const rank = (i + k) / 2 + 1; for (let m = i; m <= k; m++) if (all[m][1]) r += rank; i = k + 1; }
  const n1 = E.length, n0 = C.length; if (!n1 || !n0) return null;
  return (r - n1 * (n1 + 1) / 2) / (n1 * n0);
}
const aucSE = (a, n1, n0) => { const q1 = a / (2 - a), q2 = 2 * a * a / (1 + a); return Math.sqrt((a * (1 - a) + (n1 - 1) * (q1 - a * a) + (n0 - 1) * (q2 - a * a)) / (n1 * n0)); };

(async () => {
  const ADAPTER = arg('adapter', 'cache');
  const data = ADAPTER === 'cache' ? await require('../adapters/live').loadCached() : require('../adapters/demo').generate({ end: '2026-12-10' });
  const T = Object.values(data.tickers), days = data.days, dIdx = Object.fromEntries(days.map((d, i) => [d, i]));
  // 1) 사건 찾기: 급등(+20%)과 급락(−20%), 같은 종목 20일 내 중복 제외
  const moveAt = (B, s) => B[s + H - 1] ? B[s + H - 1].c / B[s - 1].c - 1 : null;
  const evts = { up: [], down: [] }, bigMove = new Map();
  for (const tk of T) {
    const B = tk.bars, flags = new Array(B.length).fill(0); let lu = -99, ld = -99;
    for (let s = MINI; s < B.length - H; s++) {
      const m = moveAt(B, s); if (m == null) continue;
      if (Math.abs(m) >= MOVE) flags[s] = 1;
      if (m >= MOVE && s - lu > 20) { evts.up.push({ t: tk.ticker, s, d: B[s].d }); lu = s; }
      if (m <= -MOVE && s - ld > 20) { evts.down.push({ t: tk.ticker, s, d: B[s].d }); ld = s; }
    }
    bigMove.set(tk.ticker, flags);
  }
  // 2) 비교군: 같은 날짜, 같은 거래대금 5분위, 이후 24일 동안 ±20% 움직임 없음
  const byT = Object.fromEntries(T.map(t => [t.ticker, t]));
  const dvAt = (B, j) => mean(B.slice(j - 19, j + 1).map(x => x.c * x.v));
  const pools = {}; // 날짜별 후보 [ticker, idx, dv]
  for (const tk of T) { const B = tk.bars, F = bigMove.get(tk.ticker); for (let j = MINI; j < B.length - 24; j++) { if (F.slice(j, j + 25).some(Boolean)) continue; (pools[B[j].d] = pools[B[j].d] || []).push([tk.ticker, j, dvAt(B, j)]); } }
  let seed = 11; const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const cc = new Map();
  function controls(ev) {
    const key = ev.t + ':' + ev.s; if (cc.has(key)) return cc.get(key);
    const B = byT[ev.t].bars, dv = dvAt(B, ev.s), P = (pools[ev.d] || []).filter(x => x[0] !== ev.t);
    if (P.length < CTRL) { cc.set(key, []); return []; }
    const sorted = [...P].sort((a, b) => Math.abs(Math.log(a[2] / dv)) - Math.abs(Math.log(b[2] / dv))).slice(0, Math.max(50, CTRL * 6));
    const out = []; for (let k = 0; k < CTRL; k++) out.push(sorted[Math.floor(rnd() * sorted.length)]); cc.set(key, out); return out;
  }
  // 3) 지표 계산 (사건 k일 전, 비교군도 같은 k일 전)
  const half = days[Math.floor((MINI + days.length - H) / 2)];
  function study(list) {
    const res = {};
    for (const lag of LAGS) {
      const E = { a: {}, b: {} }, C = { a: {}, b: {} };
      for (const fn of FN) for (const p of ['a', 'b']) { E[p][fn] = []; C[p][fn] = []; }
      let ne = { a: 0, b: 0 }, nc = { a: 0, b: 0 };
      for (const ev of list) {
        const j = ev.s - lag; if (j < MINI) continue; const p = ev.d < half ? 'a' : 'b';
        const B = byT[ev.t].bars; ne[p]++;
        for (const fn of FN) { const v = FEATURES[fn](B, j); if (Number.isFinite(v)) E[p][fn].push(v); }
        for (const [ct, ci] of controls(ev)) { const cj = ci - lag; if (cj < MINI) continue; const CB = byT[ct].bars; nc[p]++; for (const fn of FN) { const v = FEATURES[fn](CB, cj); if (Number.isFinite(v)) C[p][fn].push(v); } }
      }
      res[lag] = { n: { 앞: ne.a, 뒤: ne.b, 비교앞: nc.a, 비교뒤: nc.b }, f: {} };
      for (const fn of FN) {
        const r = p => { const a = auc(E[p][fn], C[p][fn]); return a == null ? null : { auc: a, se: aucSE(a, E[p][fn].length, C[p][fn].length), medE: med(E[p][fn]), medC: med(C[p][fn]) }; };
        res[lag].f[fn] = { 앞: r('a'), 뒤: r('b') };
      }
    }
    return res;
  }
  const up = study(evts.up), down = study(evts.down);
  // 4) 판정: 앞·뒤 기간 모두 같은 방향으로 |AUC−0.5| ≥ 0.05이고 95% 구간이 0.5를 벗어나면 '일관된 차이'.
  //    급락 직전에도 같은 방향으로 비슷하면 '변동성 신호'(방향 예측 아님)
  const sig = x => x && Math.abs(x.auc - 0.5) >= 0.05 && Math.abs(x.auc - 0.5) > 1.96 * x.se;
  const rows = [];
  for (const lag of LAGS) for (const fn of FN) {
    const u = up[lag].f[fn], d = down[lag].f[fn];
    if (!(sig(u.앞) && sig(u.뒤) && Math.sign(u.앞.auc - 0.5) === Math.sign(u.뒤.auc - 0.5))) continue;
    const uAvg = (u.앞.auc + u.뒤.auc) / 2, dAvg = d.앞 && d.뒤 ? (d.앞.auc + d.뒤.auc) / 2 : null;
    const kind = dAvg != null && Math.sign(dAvg - 0.5) === Math.sign(uAvg - 0.5) && Math.abs(dAvg - 0.5) >= Math.abs(uAvg - 0.5) * 0.6 ? '변동성(급락 직전에도 같음)' : '상승 쪽에만 나타남';
    rows.push({ dir: uAvg > 0.5 ? '높음' : '낮음', lag, fn, upA: u.앞.auc, upB: u.뒤.auc, down: dAvg, medE: u.뒤.medE, medC: u.뒤.medC, kind });
  }
  rows.sort((a, b) => Math.abs((b.upA + b.upB) / 2 - 0.5) - Math.abs((a.upA + a.upB) / 2 - 0.5));
  const out = { dataset: data.meta.source, tickers: T.length, days: [days[0], days[days.length - 1]], split: half, events: { up: evts.up.length, down: evts.down.length }, def: `급등 = 시작일 전일 종가 → ${H}거래일 뒤 종가 +${MOVE * 100}% 이상(급락은 −${MOVE * 100}%). 비교군 = 같은 날짜·비슷한 20일 평균 거래대금, 이후 25일간 ±20% 움직임 없는 종목 ${CTRL}개씩.`, consistent: rows, up, down };
  fs.mkdirSync(path.dirname(path.join(root, arg('out', 'out/presurge.json'))), { recursive: true });
  fs.writeFileSync(path.join(root, arg('out', 'out/presurge.json')), JSON.stringify(out));
  // 5) 사람이 읽는 요약
  const f3 = x => x == null ? '—' : x.toFixed(3), fv = x => x == null ? '—' : Math.abs(x) < 10 ? x.toFixed(3) : x.toFixed(1);
  const dirOnly = rows.filter(r => r.kind === '상승 쪽에만 나타남');
  const L = ['# 급등 직전 패턴 역분석', '', `- 데이터: ${data.meta.source}`, `- 종목 ${T.length} · 급등 ${evts.up.length}건 · 급락 ${evts.down.length}건 · 기간을 ${half} 기준으로 앞/뒤로 나눠 따로 계산`, `- ${out.def}`, '',
    '## 읽는 법', '', '- AUC 0.5 = 급등 종목과 비교군이 구분되지 않음. 0.6 이상(또는 0.4 이하)이면 약하게나마 구분됨. 0.7 이상이면 꽤 강함.', '- 앞·뒤 두 기간 모두 같은 방향으로 유의할 때만 아래 표에 올림(한 기간에서만 나온 차이는 우연일 가능성).', '- "변동성"으로 표시된 지표는 급락 직전에도 같은 방향으로 나타남 → 오를지 내릴지가 아니라 크게 움직일 종목을 고른 것.', '',
    `## 결론`, '', dirOnly.length ? `상승 쪽에만 일관되게 나타난 차이 ${dirOnly.length}개 (가장 강한 것: ${dirOnly[0].lag}일 전 ${dirOnly[0].fn}이 급등 종목 쪽에서 더 ${dirOnly[0].dir}, AUC ${f3((dirOnly[0].upA + dirOnly[0].upB) / 2)}).` : '상승 쪽에만 일관되게 나타나는 급등 직전 패턴은 찾지 못함 — 일봉 가격·거래량으로 급등 방향을 미리 구분하기 어렵다는 뜻.', rows.length - dirOnly.length ? `변동성 신호 ${rows.length - dirOnly.length}개: 이 종목들은 오를 가능성과 내릴 가능성이 같이 큼.` : '', '',
    '## 일관된 차이 목록', '', '| 시점 | 지표 | 급등 종목 쪽 | AUC 앞 기간 | AUC 뒤 기간 | 급락 쪽 AUC | 급등 종목 중앙값 | 비교군 중앙값 | 성격 |', '|---|---|---|---|---|---|---|---|---|',
    ...rows.slice(0, 40).map(r => `| ${r.lag}일 전 | ${r.fn} | 더 ${r.dir} | ${f3(r.upA)} | ${f3(r.upB)} | ${f3(r.down)} | ${fv(r.medE)} | ${fv(r.medC)} | ${r.kind} |`), '',
    '## 시점별 표본 수', '', ...LAGS.map(l => `- ${l}일 전: 급등 ${up[l].n.앞 + up[l].n.뒤}건, 비교군 ${up[l].n.비교앞 + up[l].n.비교뒤}건`), '',
    '## 한계', '', '- 일봉만 사용(장중·호가·공매도·옵션·다크풀 없음). 상장폐지 종목 미포함(생존 편향). 기간이 짧아(약 1년) 시장 국면이 바뀌면 달라질 수 있음.', '- 여기서 찾은 차이는 후보일 뿐이며, 신호로 쓰려면 다시 시간순 분할 백테스트로 확인해야 함.'];
  if (arg('md')) fs.writeFileSync(path.join(root, arg('md')), L.join('\n') + '\n');
  console.log(`급등 ${evts.up.length} · 급락 ${evts.down.length} · 일관된 차이 ${rows.length} (상승 쪽만 ${dirOnly.length})`);
  for (const r of rows.slice(0, 15)) console.log(`${String(r.lag).padStart(2)}일 전 ${r.fn.padEnd(28)} ${r.dir} AUC ${f3(r.upA)}/${f3(r.upB)} 급락 ${f3(r.down)} ${r.kind}`);
})().catch(e => { console.error(e); process.exit(1); });
