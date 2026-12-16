// 소형주 몇 시간 단타 연구: 급등 다음 날(D1) 1분봉으로 장중 규칙을 실제 시간 순서대로 검증.
// 사용법: node pipeline/intraday.js --events .cache/daytrade-events.json [--budget 200] [--cost 1.0] [--out reports/intraday.json] [--md reports/intraday.md]
//   분봉은 Massive(구 Polygon) 1분 집계(무료 요금제: 분당 5회). .cache/minute/<티커>/<날짜>.json 에 저장해 다음 실행부터 재사용.
//   --budget: 이번 실행에서 새로 받는 데 쓸 최대 분(시간 초과 시 받은 것까지만 분석).
'use strict';
const fs = require('fs'), path = require('path');
const CACHE = process.env.SURGE_CACHE || path.join(__dirname, '..', '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const COST = Number(arg('cost', 1.0)) / 100, BUDGET = Number(arg('budget', 200)) * 60e3, T0 = Date.now();
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.error('[intraday]', ...a);

// 미국 동부 시각(분): 9:30 = 570, 16:00 = 960
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etMin = t => { const [h, m] = fmt.format(new Date(t)).split(':').map(Number); return h * 60 + m; };

let last = 0; const gap = 60000 / Number(process.env.POLYGON_RATE_PER_MIN || 5) + 300;
async function minutes(T, d) {
  const f = path.join(CACHE, 'minute', T, d + '.json');
  try { return JSON.parse(fs.readFileSync(f)); } catch { }
  if (Date.now() - T0 > BUDGET) return undefined; // 시간 예산 초과: 이번엔 건너뜀
  const key = process.env.POLYGON_API_KEY; if (!key) throw new Error('POLYGON_API_KEY 없음');
  for (let k = 0; k < 4; k++) {
    const w = last + gap - Date.now(); if (w > 0) await sleep(w); last = Date.now();
    let r; try { r = await fetch(`https://api.polygon.io/v2/aggs/ticker/${encodeURIComponent(T)}/range/1/minute/${d}/${d}?adjusted=true&sort=asc&limit=50000&apiKey=${key}`); } catch { await sleep(3000); continue; }
    if (r.status === 429 || r.status >= 500) { await sleep(15000 * (k + 1)); continue; }
    let out = [];
    if (r.ok) out = ((await r.json()).results || []).map(b => [b.t, b.o, b.h, b.l, b.c, b.v, b.vw ?? (b.h + b.l + b.c) / 3]);
    else if (r.status !== 403 && r.status !== 404) throw new Error(`분봉 HTTP ${r.status}`);
    fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out)); return out;
  }
  return undefined;
}

// 규칙: 진입·청산 가격(수익률)과 보유 분. 모두 장 마감(15:59 봉 종가)까지 청산
function rules(S, e) {
  const R = {}, N = S.length, close = S[N - 1].c, open = S[0].o;
  const done = (name, entry, exit, i0, i1) => { R[name] = { r: exit / entry - 1 - COST, hold: i1 - i0 }; };
  // 세션 VWAP
  let pv = 0, vv = 0; for (const b of S) { pv += b.vw * b.v; vv += b.v; b.vwap = vv ? pv / vv : b.c; }
  // ① 시가 매수 → 종가
  done('open_close', open, close, 0, N - 1);
  // ② 시가 매수 → 1시간 뒤(10:30) / 2시간 뒤(11:30) 매도
  for (const [nm, t] of [['open_1h', 630], ['open_2h', 690]]) { const i = S.findIndex(b => b.m >= t - 1); if (i > 0) done(nm, open, S[i].c, 0, i); }
  // ③ 시가 매수, 목표 +10% / 손절 −7% (같은 1분 봉에서 둘 다 닿으면 손절 먼저)
  { let x = null, j = N - 1; for (let i = 0; i < N; i++) { const b = S[i]; if (b.l <= open * 0.93) { x = open * 0.93; j = i; break; } if (b.h >= open * 1.1) { x = open * 1.1; j = i; break; } } done('bracket', open, x ?? close, 0, j); }
  // ④ 시가 매수, 9:45 이후 1분 종가가 VWAP 아래로 내려가면 매도
  { let j = N - 1; for (let i = 0; i < N; i++) if (S[i].m >= 585 && S[i].c < S[i].vwap) { j = i; break; } done('open_vwapexit', open, S[j].c, 0, j); }
  // ⑤ 시초 15·30분 고가 돌파 매수: 손절 = 시초 구간 저가(최대 −10%), 청산 = 손절 또는 종가 / 변형: VWAP 이탈 시 청산
  for (const [nm, len] of [['orb15', 15], ['orb30', 30]]) {
    const OR = S.filter(b => b.m < 570 + len); if (OR.length < Math.min(5, len / 3)) continue;
    const H = Math.max(...OR.map(b => b.h)), L = Math.min(...OR.map(b => b.l));
    const i = S.findIndex(b => b.m >= 570 + len && b.h > H); if (i < 0) continue;
    const entry = Math.max(S[i].o, H), stop = Math.max(L, entry * 0.9);
    let x = null, j = N - 1; for (let k = i + 1; k < N; k++) if (S[k].l <= stop) { x = stop; j = k; break; }
    done(nm, entry, x ?? close, i, j);
    let jv = N - 1; for (let k = i + 1; k < N; k++) if (S[k].c < S[k].vwap || S[k].l <= stop) { jv = k; break; }
    done(nm + '_vwap', entry, S[jv].l <= stop && S[jv].c >= S[jv].vwap ? stop : S[jv].c, i, jv);
  }
  // ⑥ 전일(D0) 고가 돌파 매수, 손절 −7%, 청산 = 손절 또는 종가
  { const i = S.findIndex(b => b.h > e.h0); if (i >= 0) { const entry = Math.max(S[i].o, e.h0); let x = null, j = N - 1; for (let k = i + 1; k < N; k++) if (S[k].l <= entry * 0.93) { x = entry * 0.93; j = k; break; } done('pdh', entry, x ?? close, i, j); } }
  // ⑦ VWAP 되찾기: 10:00 이후 VWAP 아래에 있다가 1분 종가가 VWAP 위로 → 매수, 다시 VWAP −1% 아래 종가면 매도
  { let below = false, i = -1; for (let k = 0; k < N; k++) { const b = S[k]; if (b.m < 600) continue; if (b.c < b.vwap) below = true; else if (below && b.c > b.vwap) { i = k; break; } }
    if (i >= 0 && i < N - 1) { let j = N - 1; for (let k = i + 1; k < N; k++) if (S[k].c < S[k].vwap * 0.99) { j = k; break; } done('vwap_reclaim', S[i].c, S[j].c, i, j); } }
  return R;
}
const NAMES = { open_close: '① 시가 매수 → 종가', open_1h: '② 시가 매수 → 1시간 뒤(10:30)', open_2h: '② 시가 매수 → 2시간 뒤(11:30)', bracket: '③ 시가 매수, +10% 익절 / −7% 손절', open_vwapexit: '④ 시가 매수, VWAP 이탈 시 매도(9:45~)', orb15: '⑤ 시초 15분 고가 돌파, 손절 = 15분 저가', orb15_vwap: '⑤ 시초 15분 고가 돌파, VWAP 이탈 시 매도', orb30: '⑤ 시초 30분 고가 돌파, 손절 = 30분 저가', orb30_vwap: '⑤ 시초 30분 고가 돌파, VWAP 이탈 시 매도', pdh: '⑥ 전일 고가 돌파, 손절 −7%', vwap_reclaim: '⑦ VWAP 되찾기(10시 이후), VWAP −1% 이탈 시 매도' };

(async () => {
  const ev = JSON.parse(fs.readFileSync(arg('events', path.join(CACHE, 'daytrade-events.json')))).sort((a, b) => b.d.localeCompare(a.d)); // 최근 사건부터
  let fetched = 0, skipped = 0, bad = 0, none = 0; const res = [];
  for (const e of ev) {
    const had = fs.existsSync(path.join(CACHE, 'minute', e.T, e.d1 + '.json'));
    const M = await minutes(e.T, e.d1); if (M === undefined) { skipped++; continue; } if (!had) fetched++;
    if (fetched && !had && fetched % 50 === 0) log(`분봉 ${fetched}건 수집 (${e.d1})`);
    const S = M.map(([t, o, h, l, c, v, vw]) => ({ m: etMin(t), o, h, l, c, v, vw })).filter(b => b.m >= 570 && b.m < 960);
    if (S.length < 30) { none++; continue; }
    if (Math.abs(S[0].o / e.o1 - 1) > 0.05 || Math.abs(S[S.length - 1].c / e.c1 - 1) > 0.05) { bad++; continue; } // 분할 조정·자료 불일치
    res.push({ d: e.d, level: e.level, dump: e.dump, R: rules(S, e) });
  }
  log(`분석 ${res.length}건 · 새로 받음 ${fetched} · 시간 예산으로 건너뜀 ${skipped} · 분봉 없음 ${none} · 일봉과 불일치 ${bad}`);
  res.sort((a, b) => a.d.localeCompare(b.d)); const cut = res.length ? res[Math.floor(res.length / 2)].d : null;
  const stat = (L, k) => { const x = L.map(e => e.R[k]).filter(Boolean); const r = x.map(y => y.r); return { n: x.length, mean: mean(r), med: med(r), win: x.length ? r.filter(v => v > 0).length / x.length : null, hold: med(x.map(y => y.hold)), p90: r.length ? [...r].sort((a, b) => a - b)[Math.floor(r.length * 0.9)] : null, p10: r.length ? [...r].sort((a, b) => a - b)[Math.floor(r.length * 0.1)] : null }; };
  const table = {};
  for (const k of Object.keys(NAMES)) table[k] = { label: NAMES[k], all: stat(res, k), front: stat(res.filter(e => e.d < cut), k), back: stat(res.filter(e => e.d >= cut), k), 낮음: stat(res.filter(e => e.level === '낮음'), k), 보통: stat(res.filter(e => e.level === '보통'), k), 높음: stat(res.filter(e => e.level === '높음'), k) };
  const ok = k => { const t = table[k]; return t.front.n >= 30 && t.back.n >= 30 && t.front.mean > 0 && t.back.mean > 0 && t.front.med > 0 && t.back.med > 0; };
  const out = { generatedAt: new Date().toISOString(), costPct: COST * 100, n: res.length, total: ev.length, skipped, bad, none, split: cut, table, passing: Object.keys(NAMES).filter(ok),
    notes: ['진입은 D1 정규장(9:30 ET = 한국 23:30, 서머타임 22:30) 이후만. 프리마켓 거래는 평가하지 않음.', `왕복 비용 ${COST * 100}% — 소형주 1분 봉 안의 호가 간격·체결 미끄러짐은 이보다 클 수 있음.`, '같은 1분 봉 안에서 손절과 목표가 모두 닿으면 손절이 먼저라고 가정.', '사건은 reports/daytrade.md와 같음(시총 = 현재 발행주식수 × 과거 종가, 상장폐지 종목 미포함).', "'통과' = 앞·뒤 기간 모두 평균과 중앙값이 비용 뒤 플러스이고 각 30건 이상."] };
  fs.mkdirSync('reports', { recursive: true }); fs.writeFileSync(arg('out', 'reports/intraday.json'), JSON.stringify(out, null, 1));
  const md = arg('md'); if (md) {
    const c = s => s.n ? `${s.n} · ${pct(s.mean)} · ${pct(s.med)} · ${Math.round(s.win * 100)}%` : '—';
    fs.writeFileSync(md, `# 소형주 몇 시간 단타 연구 — 급등 다음 날 1분봉

급등일(D0: 시총 $34M 이하 · +20% 이상 · 거래량 3배 이상) 다음 날 장중 규칙. 분석 ${res.length}건 / 사건 ${ev.length}건${skipped ? ` (분봉 미수집 ${skipped}건 — 다음 실행에서 이어 받음)` : ''} · 왕복 비용 ${COST * 100}% · 앞/뒤 분할 ${cut}

**앞·뒤 기간 모두 평균·중앙값이 플러스인 규칙: ${out.passing.length ? out.passing.map(k => NAMES[k]).join(', ') : '없음'}**

칸 = 건수 · 평균 · 중앙값 · 승률

| 규칙 | 전체 | 앞 기간 | 뒤 기간 | 보유(중앙, 분) | 하위 10% / 상위 10% |
|---|---|---|---|---|---|
${Object.keys(NAMES).map(k => { const t = table[k]; return `| ${t.label} | ${c(t.all)} | ${c(t.front)} | ${c(t.back)} | ${t.all.hold ?? '—'} | ${pct(t.all.p10)} / ${pct(t.all.p90)} |`; }).join('\n')}

## 녹을 위험 단계별 (전체 기간)
| 규칙 | 낮음 | 보통 | 높음 |
|---|---|---|---|
${Object.keys(NAMES).map(k => { const t = table[k]; return `| ${t.label} | ${c(t.낮음)} | ${c(t.보통)} | ${c(t.높음)} |`; }).join('\n')}

## 한계
${out.notes.map(x => `- ${x}`).join('\n')}
`);
  }
})().catch(e => { console.error(e); process.exit(1); });
