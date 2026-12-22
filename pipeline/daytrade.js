// 소형주 단타 연구: 급등일(D0) 장 마감 정보만으로 다음 날(D1) 하루 거래가 되는지, 다음 날 '녹는'(유상증자·ATM 덤핑 모양) 종목을 미리 가를 수 있는지.
// 사용법: node pipeline/daytrade.js [--out reports/daytrade.json] [--md reports/daytrade.md] [--cap 34] [--cost 1.0]
//   캐시(.cache)의 그룹 일봉 + caps/nasdaq.json(현재 발행주식수)만 사용. 알림이 D0 다음 날 한국 15시에 오므로 D1 시가 이후 거래만 평가.
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const { meltRisk } = require('../engine/meltrisk');
const CACHE = process.env.SURGE_CACHE || path.join(__dirname, '..', '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const MINRET = Number(arg('minret', 0.2)), MAXRET = Number(arg('maxret', 5));
const CAP = Number(arg('cap', 34)) * 1e6, COST = Number(arg('cost', 1.0)) / 100; // 왕복 비용(스프레드·슬리피지·수수료) 기본 1%
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const r2 = x => x == null ? null : Math.round(x * 100) / 100, pct = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

// 1) 데이터
const U = JSON.parse(fs.readFileSync(path.join(CACHE, 'universe.json')));
const shares = (j => j.at && j.caps ? j.caps : j)(JSON.parse(fs.readFileSync(path.join(CACHE, 'caps', 'nasdaq.json')))); // {at, caps} 또는 예전 형식
const gdir = path.join(CACHE, 'grouped'), files = {};
for (const m of fs.readdirSync(gdir).sort()) for (const f of fs.readdirSync(path.join(gdir, m))) files[f.slice(0, 10)] = path.join(gdir, m, f);
const days = Object.keys(files).filter(d => cal.isTradingDay(d)).sort();
const inU = new Set(U.map(u => u.ticker)), bars = {};
for (const d of days) for (const [T, o, h, l, c, v, vw] of JSON.parse(fs.readFileSync(files[d]))) if (inU.has(T) && shares[T]) (bars[T] = bars[T] || []).push({ d, o, h, l, c, v, vw: vw ?? (h + l + c) / 3 });
console.error(`[daytrade] ${days[0]}~${days[days.length - 1]} ${days.length}일 · 발행주식수 확보 ${Object.keys(bars).length}종목`);

// 2) 사건: 시총 상한 이하 · 주가 $0.5 이상 · D0 +20% 이상 · 거래량 20일 평균 3배 이상 · D0 거래대금 $1M 이상
const ev = [];
for (const [T, B] of Object.entries(bars)) {
  const sh = shares[T];
  for (let i = 61; i < B.length - 1; i++) {
    const b = B[i], p = B[i - 1], n = B[i + 1];
    const mc = b.c * sh, ret = b.c / p.c - 1; if (mc > CAP || b.c < 0.5 || ret < MINRET || ret >= MAXRET) continue;
    const P = B.slice(i - 20, i), av = mean(P.map(x => x.v)); if (!av || b.v < 3 * av) continue;
    const dv = b.vw * b.v; if (dv < 1e6) continue;
    if (n.o / b.c > 3 || n.o / b.c < 1 / 3 || ret > 5) continue; // 분할·자료 오류 의심 제외
    const H60 = Math.max(...B.slice(i - 60, i).map(x => x.h)), L20 = Math.min(...P.map(x => x.l));
    let up = 0; for (let k = i - 1; k > i - 6 && B[k].c > B[k - 1].c; k--) up++;
    let prevSpike = false; for (let k = i - 10; k < i; k++) if (B[k].c / B[k - 1].c - 1 >= 0.2) prevSpike = true;
    let spikes20 = 0; for (let k = i - 20; k < i; k++) if (B[k].c / B[k - 1].c - 1 >= 0.2) spikes20++;
    const f = {
      ret0: ret, gap0: b.o / p.c - 1, clv0: b.h > b.l ? (b.c - b.l) / (b.h - b.l) : 0.5, fade0: b.c / b.h - 1,
      rvol0: b.v / av, turnover: dv / mc, mcap: mc / 1e6, price: b.c, ret20: p.c / B[i - 21].c - 1,
      dd60: p.c / H60 - 1, fromLow20: b.c / L20 - 1, upDays: up, prevSpike: prevSpike ? 1 : 0, dv: dv / 1e6, vwapPos: b.c / b.vw - 1, spikes20,
    };
    // D1 거래(진입은 D1 시가 이후만)
    const g1 = n.o / b.c - 1;
    const oc = n.c / n.o - 1 - COST;                                      // T1 시가 매수 → 종가 매도
    const tp = n.l <= n.o * 0.93 ? -0.07 - COST : n.h >= n.o * 1.10 ? 0.10 - COST : oc; // T2 시가 매수, 손절 −7% 먼저 가정, 목표 +10%
    const hb = n.h > b.h ? n.c / Math.max(n.o, b.h) - 1 - COST : null;    // T3 전일 고가 돌파 시 매수 → 종가
    const dump = g1 <= -0.15 || n.c / b.c - 1 <= -0.25;                   // 녹는 날: 갭 −15% 이하 또는 전일 종가 대비 −25% 이하
    ev.push({ T, d: b.d, d1: n.d, h0: b.h, c0: b.c, o1: n.o, c1: n.c, f, g1, oc, tp, hb, dump, n1h: n.h / n.o - 1, n1l: n.l / n.o - 1 });
  }
}
ev.sort((a, b) => a.d.localeCompare(b.d));
const cut = ev.length ? ev[Math.floor(ev.length / 2)].d : null;
const A = ev.filter(e => e.d < cut), Bk = ev.filter(e => e.d >= cut);
console.error(`[daytrade] 사건 ${ev.length}건 (앞 ${A.length} / 뒤 ${Bk.length}, 분할 ${cut})`);

const stat = L => { const hb = L.filter(e => e.hb != null); return { n: L.length, gap1: r2(mean(L.map(e => e.g1)) * 100), oc: r2(mean(L.map(e => e.oc)) * 100), ocMed: r2(med(L.map(e => e.oc)) * 100), ocWin: r2(L.filter(e => e.oc > 0).length / (L.length || 1) * 100), tp: r2(mean(L.map(e => e.tp)) * 100), tpWin: r2(L.filter(e => e.tp > 0).length / (L.length || 1) * 100), hbN: hb.length, hb: r2(mean(hb.map(e => e.hb)) * 100), dump: r2(L.filter(e => e.dump).length / (L.length || 1) * 100), hi: r2(med(L.map(e => e.n1h)) * 100) }; };

// 3) 특징별 구간: 앞·뒤 기간 각각 하위 1/3 vs 상위 1/3의 T2 손익·녹는 비율
const FEATS = { ret0: 'D0 상승률', gap0: 'D0 시가 갭', clv0: 'D0 종가 위치(0 저가~1 고가)', fade0: 'D0 고가 대비 종가', rvol0: 'D0 거래량 배수', turnover: '거래대금/시총(회전율)', mcap: '시총($M)', price: '주가', ret20: '직전 20일 수익률', dd60: '60일 고점 대비', fromLow20: '20일 저점 대비', upDays: '직전 연속 상승일', prevSpike: '직전 10일 내 +20% 급등 있었음', dv: 'D0 거래대금($M)', vwapPos: 'D0 종가/VWAP' };
const terc = (L, k) => { const s = L.map(e => e.f[k]).sort((a, b) => a - b); return [s[Math.floor(s.length / 3)], s[Math.floor(2 * s.length / 3)]]; };
const feat = {};
for (const k of Object.keys(FEATS)) {
  const [lo, hi] = terc(ev, k); const part = L => ({ low: stat(L.filter(e => e.f[k] <= lo)), high: stat(L.filter(e => e.f[k] >= hi)) });
  const a = part(A), b = part(Bk);
  const consistTp = a.low.n >= 20 && b.low.n >= 20 && Math.sign(a.high.tp - a.low.tp) === Math.sign(b.high.tp - b.low.tp) && Math.abs(a.high.tp - a.low.tp) >= 1 && Math.abs(b.high.tp - b.low.tp) >= 1;
  const consistDump = a.low.n >= 20 && b.low.n >= 20 && Math.sign(a.high.dump - a.low.dump) === Math.sign(b.high.dump - b.low.dump) && Math.abs(a.high.dump - a.low.dump) >= 3 && Math.abs(b.high.dump - b.low.dump) >= 3;
  feat[k] = { label: FEATS[k], lo: r2(lo), hi: r2(hi), front: a, back: b, consistTp, consistDump };
}

// 4) 규칙 찾기: 앞 기간에서만 고르고(조건 최대 2개, 각 특징의 하위/상위 1/3), 뒤 기간에서 그대로 검증
const pass = (e, cs) => cs.every(c => c.op === '≤' ? e.f[c.k] <= c.v : e.f[c.k] >= c.v);
const conds = []; for (const k of Object.keys(FEATS)) { const [lo, hi] = terc(A, k); for (const c of [{ k, op: '≤', v: lo, t: `${FEATS[k]} ≤ ${r2(lo)}` }, { k, op: '≥', v: hi, t: `${FEATS[k]} ≥ ${r2(hi)}` }]) { const share = A.filter(e => pass(e, [c])).length / (A.length || 1); if (share >= 0.05 && share <= 0.8) conds.push(c); } } // 거의 전부·거의 없음인 조건(이진 특징 등)은 제외
const cand = [];
for (let i = 0; i < conds.length; i++) for (let j = i; j < conds.length; j++) {
  const cs = i === j ? [conds[i]] : [conds[i], conds[j]]; if (cs.length === 2 && cs[0].k === cs[1].k) continue;
  const L = A.filter(e => pass(e, cs)); if (L.length < 40) continue;
  cand.push({ cs, train: stat(L) });
}
const pick = key => cand.sort((x, y) => y.train[key] - x.train[key]).slice(0, 5).map(c => ({ rule: c.cs.map(x => x.t).join(' & '), train: c.train, test: stat(Bk.filter(e => pass(e, c.cs))) }));
const pickDump = () => cand.sort((x, y) => x.train.dump - y.train.dump).slice(0, 5).map(c => ({ rule: c.cs.map(x => x.t).join(' & '), train: c.train, test: stat(Bk.filter(e => pass(e, c.cs))) }));
const dumpHi = () => cand.sort((x, y) => y.train.dump - x.train.dump).slice(0, 5).map(c => ({ rule: c.cs.map(x => x.t).join(' & '), train: c.train, test: stat(Bk.filter(e => pass(e, c.cs))) }));

// 앞·뒤 모두 '녹는 비율'이 낮은 쪽으로 일관된 특징을 묶은 고정 필터(임계값은 반올림한 값, 다시 고르지 않음)
const SAFE = e => e.f.ret0 <= 0.35 && e.f.fade0 >= -0.12 && e.f.vwapPos >= 0 && e.f.turnover <= 5;
const lvl = e => meltRisk({ ret: e.f.ret0, fade: e.f.fade0, vwapPos: e.f.vwapPos, turnover: e.f.turnover, rvol: e.f.rvol0 }, { minRet: MINRET }).level;
const byLevel = {}; for (const L of ['낮음', '보통', '높음']) byLevel[L] = { all: stat(ev.filter(e => lvl(e) === L)), front: stat(A.filter(e => lvl(e) === L)), back: stat(Bk.filter(e => lvl(e) === L)) };
const safe = { rule: 'D0 상승률 ≤ 35% & 고가 대비 종가 ≥ −12% & 종가 ≥ VWAP & 회전율 ≤ 5배', all: stat(ev.filter(SAFE)), front: stat(A.filter(SAFE)), back: stat(Bk.filter(SAFE)), rest: stat(ev.filter(e => !SAFE(e))) };
// 작업 의심(가격 쪽 항목만): 반복 급등 · 초소형
const pump = { repeat: { yes: stat(ev.filter(e => e.f.spikes20 >= 1)), no: stat(ev.filter(e => e.f.spikes20 === 0)), yesF: stat(A.filter(e => e.f.spikes20 >= 1)), yesB: stat(Bk.filter(e => e.f.spikes20 >= 1)) }, tiny: { yes: stat(ev.filter(e => e.f.mcap <= 15)), no: stat(ev.filter(e => e.f.mcap > 15)), yesF: stat(A.filter(e => e.f.mcap <= 15)), yesB: stat(Bk.filter(e => e.f.mcap <= 15)) } };
const out = { pump, safe, byLevel, generatedAt: new Date().toISOString(), period: [days[0], days[days.length - 1]], capUsd: CAP, costPct: COST * 100, split: cut, n: ev.length,
  all: stat(ev), front: stat(A), back: stat(Bk), feat, rulesTp: pick('tp'), rulesOc: pick('oc'), rulesSafe: pickDump(), rulesDanger: dumpHi(),
  notes: ['시총 = 현재 발행주식수 × 과거 종가 — 희석으로 주식수가 늘어난 종목은 과거 시총이 실제보다 크게 계산됨(일부 누락).', '상장폐지 종목 미포함(생존 편향) — 실제보다 결과가 좋게 나올 수 있음.', 'T2는 하루 안에 손절과 목표가 모두 닿으면 손절이 먼저라고 가정(보수적). 분봉이 없어 몇 시간 단위 순서는 모름.', `왕복 비용 ${COST * 100}% 가정 — 소형주 호가 간격이 넓으면 더 클 수 있음.`] };
// 분봉 연구(pipeline/intraday.js)용 사건 목록 — 캐시에만 저장(공개 저장소에 올리지 않음)
const evOut = arg('events'); if (evOut) fs.writeFileSync(evOut, JSON.stringify(ev.map(e => ({ T: e.T, d: e.d, d1: e.d1, h0: e.h0, c0: e.c0, o1: e.o1, c1: e.c1, level: lvl(e), dump: e.dump }))));
const o = arg('out', 'reports/daytrade.json'); fs.mkdirSync(path.dirname(o), { recursive: true }); fs.writeFileSync(o, JSON.stringify(out, null, 1));

// 5) Markdown
const md = arg('md'); if (md) {
  const row = (name, s) => `| ${name} | ${s.n} | ${pct(s.gap1 / 100)} | ${pct(s.oc / 100)} (${s.ocWin}%) | ${pct(s.tp / 100)} (${s.tpWin}%) | ${s.hbN ? pct(s.hb / 100) + ` (${s.hbN}건)` : '—'} | ${s.dump}% |`;
  const H = '| 구분 | 건수 | D1 시가 갭 | ① 시가→종가 (승률) | ② 시가, +10%/−7% (승률) | ③ 전일 고가 돌파→종가 | 녹는 날 비율 |\n|---|---|---|---|---|---|---|';
  const rules = (title, R) => `### ${title}\n| 규칙(앞 기간에서 고름) | 앞: 건수 · ② 손익 · 녹는 비율 | 뒤(검증): 건수 · ① 손익 · ② 손익 · 녹는 비율 |\n|---|---|---|\n${R.map(r => `| ${r.rule} | ${r.train.n} · ${pct(r.train.tp / 100)} · ${r.train.dump}% | ${r.test.n} · ${pct(r.test.oc / 100)} · ${pct(r.test.tp / 100)} · ${r.test.dump}% |`).join('\n')}\n`;
  const F = Object.entries(feat).filter(([, x]) => x.consistTp || x.consistDump).map(([k, x]) => `| ${x.label} | ≤ ${x.lo} / ≥ ${x.hi} | ${pct(x.front.low.tp / 100)} → ${pct(x.front.high.tp / 100)} | ${pct(x.back.low.tp / 100)} → ${pct(x.back.high.tp / 100)} | ${x.front.low.dump}% → ${x.front.high.dump}% | ${x.back.low.dump}% → ${x.back.high.dump}% | ${[x.consistTp ? '손익' : '', x.consistDump ? '녹는 비율' : ''].filter(Boolean).join('·')} |`);
  fs.writeFileSync(md, `# 소형주 단타 연구 — 급등 다음 날 하루 거래

기간 ${days[0]} ~ ${days[days.length - 1]} · 시총 $${CAP / 1e6}M 이하 · D0 +${Math.round(MINRET * 100)}%${MAXRET < 5 ? `~${Math.round(MAXRET * 100)}%` : ' 이상'} & 거래량 3배 이상 & 거래대금 $1M 이상 · 왕복 비용 ${COST * 100}% · 앞/뒤 분할 ${cut}

알림은 D0 장 마감 뒤(한국 15시)에 오므로 D1 시가 이후 거래만 평가. '녹는 날' = D1 시가 갭 −15% 이하 또는 D0 종가 대비 −25% 이하(유상증자·ATM 덤핑에서 흔한 모양).

## 전체
${H}
${row('전체', out.all)}
${row('앞 기간', out.front)}
${row('뒤 기간', out.back)}

## 녹는 날 줄이는 고정 필터: ${safe.rule}
${H}
${row('필터 통과 전체', safe.all)}
${row('통과 · 앞 기간', safe.front)}
${row('통과 · 뒤 기간', safe.back)}
${row('필터 탈락', safe.rest)}

### 알림의 '녹을 위험' 3단계 (높음 = 위험 신호 2개 이상: 하루 +50% 이상 · 고가 대비 −22% 이상 밀림 · 종가가 VWAP −8% 아래 · 회전율 10배 이상)
${H}
${['낮음', '보통', '높음'].map(L => [row(`${L} · 전체`, byLevel[L].all), row(`${L} · 앞`, byLevel[L].front), row(`${L} · 뒤`, byLevel[L].back)].join('\n')).join('\n')}

### 작업 의심 — 가격 쪽 항목 (레딧·재료 없음 항목은 과거 이력이 없어 기록 중)
${H}
${row('20일 안에 +20% 급등 또 있음', pump.repeat.yes)}
${row('  └ 앞 기간', pump.repeat.yesF)}
${row('  └ 뒤 기간', pump.repeat.yesB)}
${row('첫 급등', pump.repeat.no)}
${row('초소형(시총 $15M 이하)', pump.tiny.yes)}
${row('  └ 앞 기간', pump.tiny.yesF)}
${row('  └ 뒤 기간', pump.tiny.yesB)}
${row('$15M 초과', pump.tiny.no)}

① 중앙값: 전체 ${pct(out.all.ocMed / 100)} · 필터 통과 ${pct(safe.all.ocMed / 100)}

## 앞·뒤 기간 모두 같은 방향으로 갈린 특징 (하위 1/3 → 상위 1/3)
| 특징 | 기준 | 앞: ② 손익 | 뒤: ② 손익 | 앞: 녹는 비율 | 뒤: 녹는 비율 | 일관된 것 |
|---|---|---|---|---|---|---|
${F.join('\n') || '| 없음 | | | | | | |'}

${rules('② 손익이 가장 좋았던 규칙', out.rulesTp)}
${rules('① 손익이 가장 좋았던 규칙', out.rulesOc)}
${rules('녹는 비율이 가장 낮았던 규칙 (덜 위험한 쪽)', out.rulesSafe)}
${rules('녹는 비율이 가장 높았던 규칙 (피해야 할 쪽)', out.rulesDanger)}
## 한계
${out.notes.map(x => `- ${x}`).join('\n')}
`);
}
console.error(`[daytrade] 전체 ① ${out.all.oc}% ② ${out.all.tp}% 녹는 날 ${out.all.dump}%`);
