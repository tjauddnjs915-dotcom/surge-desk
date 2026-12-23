// 매수 검토(진입 검토) 종목 누적 데이터베이스 + 추적 + 성과 페이지 + AI 보고용 요약
// 사용법(공개, 기본): node pipeline/picks.js --snap out/today/data.json [--db db/public] [--perf reports/performance.md] [--report reports/report.md]
// 사용법(개인, 로컬 전용): node pipeline/picks.js --private --snap out/private/data.json  → db/private, out/private/*.md
//  공개 모드는 입력 스냅샷이 공개용 표시(visibility=public)와 빈 포트폴리오를 갖췄는지 먼저 검증하고, 위반이면 아무것도 저장·발행하지 않고 끝낸다.
//  - db/public/detections.jsonl : 최초 감지 기록(추가만, 수정·삭제 안 함)
//  - db/public/changes.jsonl    : 판정 변경 이력(추가만)
//  - db/public/state.json       : 사건별 마지막 판정·마지막 진입 검토일(다음 실행의 비교 기준)
//  - db/public/tracking.json    : 감지 뒤 가격 추적(매 실행 다시 계산 — 원본 기록은 바꾸지 않음)
//  - db/public/splits.json      : 주식분할·병합 기록(비교 가격 조정용)
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const { meltRisk } = require('../engine/meltrisk');
const root = path.join(__dirname, '..');
const CACHE = process.env.SURGE_CACHE || path.join(root, '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const VIS = require('../engine/visibility');
const PRIVATE = process.argv.includes('--private');
if (PRIVATE && process.env.GITHUB_ACTIONS === 'true' && process.env.SURGE_ALLOW_PRIVATE_CI !== '1') { console.error('[picks] 개인 모드는 GitHub Actions에서 실행하지 않음'); process.exit(2); }
const DB = path.resolve(root, arg('db', PRIVATE ? 'db/private' : 'db/public')), SNAP = arg('snap'), PERF = path.resolve(root, arg('perf', PRIVATE ? 'out/private/performance.md' : 'reports/performance.md')), REPORT = path.resolve(root, arg('report', PRIVATE ? 'out/private/report.md' : 'reports/report.md'));
const HIST = path.join(CACHE, PRIVATE ? 'private' : 'public', 'history'); // 예전 .cache/history 는 출처 미검증이라 소급에 쓰지 않음
// 공개 입력 검증: 저장·발행 전에 끝낸다(위반 내용에 종목명은 넣지 않음)
let SNAP0 = null, SNAP_ERR = null;
try { SNAP0 = SNAP ? JSON.parse(fs.readFileSync(SNAP)) : null; } catch (e) { SNAP_ERR = e.message; }
if (!PRIVATE && SNAP0) { const v = VIS.publicViolations(SNAP0); if (v.length) { console.error(`[picks] 공개 스냅샷 검증 실패 — DB 저장·보고 발행 중단: ${v.join('; ')}`); process.exit(3); } }
const ENGINE_VER = 'decide@' + require('crypto').createHash('sha1').update(fs.readFileSync(path.join(root, 'engine/decide.js'))).update(fs.readFileSync(path.join(root, 'config/default.json'))).digest('hex').slice(0, 8); // 판단 엔진·설정이 바뀌면 버전이 바뀜
const DB_VERSION = 'picks-1.0.0', EPISODE_GAP = 10, TRACK_DAYS = 60, HZ = [1, 3, 5, 10, 20, 60];
const log = (...a) => console.error('[picks]', ...a);
const mean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;
const med = a => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pct = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`, px = x => x == null ? '—' : `$${x < 1 ? x.toFixed(4) : x.toFixed(2)}`, r4 = x => x == null ? null : Math.round(x * 1e4) / 1e4;
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(DB, { recursive: true }); fs.mkdirSync(path.dirname(PERF), { recursive: true }); fs.mkdirSync(path.dirname(REPORT), { recursive: true });
const rdL = f => { try { return fs.readFileSync(path.join(DB, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const rdJ = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DB, f))); } catch { return d; } };
const addL = (f, o) => fs.appendFileSync(path.join(DB, f), JSON.stringify(o) + '\n');
const wrJ = (f, o) => fs.writeFileSync(path.join(DB, f), JSON.stringify(o, null, 1));
const detections = rdL('detections.jsonl'), changes = rdL('changes.jsonl');
const state = rdJ('state.json', { lastDay: null, ep: {}, open: {} }); // ep[id] = { label, lastEntryDay, invalidated }, open[T] = id
const melt = f => { const x = f.meltx || {}; return meltRisk({ ret: f.ret1, fade: f.fadeFromHigh, vwapPos: f.vwapPos, turnover: f.marketCap ? f.dollarVol / f.marketCap : null, rvol: f.rvol, sharesRatio: x.sharesRatio, ahUp: x.ah && x.ah.up, ahNews: x.ah && x.ah.news }); };
const tdBetween = (a, b) => { if (a >= b) return 0; let n = 0, d = a; while (d < b && n < 400) { d = cal.nextTradingDay ? cal.nextTradingDay(d) : nextTD(d); n++; } return n; };
function nextTD(d) { let t = Date.parse(d + 'T12:00:00Z'); do { t += 864e5; } while (!cal.isTradingDay(new Date(t).toISOString().slice(0, 10))); return new Date(t).toISOString().slice(0, 10); }

// ── 1) 스냅샷 반영 ───────────────────────────────────────────
function ingest(snap, { backfill = false } = {}) {
  const day = snap.tradingDay; if (!day || (state.lastDay && day <= state.lastDay)) return 0;
  if (!['ok', 'zero'].includes(snap.status?.code)) return 0; // 지연·실패 데이터는 반영하지 않음
  const byT = Object.fromEntries((snap.rows || []).map(r => [r.t, r])); let added = 0;
  for (const r of snap.rows || []) {
    if (r.held || r.e.verdict !== '진입 검토') continue;
    const oid = state.open[r.t], ep = oid && state.ep[oid];
    if (ep && !ep.invalidated && tdBetween(ep.lastEntryDay, day) <= EPISODE_GAP) { ep.lastEntryDay = day; continue; } // 같은 사건의 연속 신호
    const n = detections.filter(d => d.T === r.t && d.date === day).length + 1, f = r.f, e = r.e, m = melt(f);
    const rec = {
      id: `D-${day}-${r.t}-${n}`, kind: 'daily-entry', T: r.t, name: r.name, sector: r.sector, exchange: r.exchange,
      marketCap: f.marketCap ?? null, small: f.marketCap != null ? f.marketCap <= snap.config.smallcap.maxMcapKrw / snap.config.smallcap.krwPerUsd : null,
      date: day, detectedAt: `${day}T16:00 ET (정규장 종가 기준, 다음 실행에서 판정)`, judgedAt: snap.generatedAt, price: f.close,
      type: e.category, stage: e.verdict, rvol: f.rvol, dvMult: f.dvMult ?? (f.avgDollarVol20 ? f.dollarVol / f.avgDollarVol20 : null), dollarVol: f.dollarVol, ret1: f.ret1,
      reasons: { verdict: e.reason, triggers: e.triggers, strength: e.strength, total: e.total, threshold: e.threshold, pillars: Object.fromEntries(Object.entries(e.pillars || {}).map(([k, v]) => [k, { s: v.s, why: v.why }])) },
      direction: { total: e.total, threshold: e.threshold }, levels: e.levels, contra: e.contra,
      melt: m ? { level: m.level, flags: m.flags } : null, dilution: f.dilution || [],
      news: (f.catalysts || []).map(x => ({ ts: x.ts, title: x.title, label: x.label, polarity: x.polarity, rumor: !!x.rumor })),
      engine: { decide: ENGINE_VER, db: DB_VERSION, thresholds: { entry: snap.config.entry, decision: snap.config.decision, detect: snap.config.detect } },
      source: backfill ? '저장된 당시 스냅샷에서 소급 기록' : '당일 실행', dataStatus: snap.status.code, visibility: snap.visibility || null,
    };
    detections.push(rec); addL('detections.jsonl', rec); added++;
    state.ep[rec.id] = { T: r.t, label: '매수 검토', lastEntryDay: day, invalidated: false, first: f.close, date: day };
    state.open[r.t] = rec.id;
  }
  // 추적 중인 사건의 판정 변경
  for (const [id, ep] of Object.entries(state.ep)) {
    if (ep.done || ep.date === day || ep.invalidated) continue; // 무효화 뒤에는 가격 추적만(판정 변경 기록 안 함)
    if (tdBetween(ep.date, day) > TRACK_DAYS) { ep.done = true; continue; }
    const r = byT[ep.T], rec = detections.find(d => d.id === id); let label, reason;
    const close = r ? r.f.close : null;
    if (!r) { label = '감시 범위 밖'; reason = '오늘 후보군(거래량·등락 조건)에 들지 않아 판정을 계산하지 않음 — 가격 추적은 계속'; }
    else if (!ep.invalidated && rec.levels?.invalid && close < rec.levels.invalid) { label = '신호 무효화'; reason = `종가 ${px(close)} < 최초 무효화 가격 ${px(rec.levels.invalid)}`; }
    else if (r.e.verdict === '진입 검토') { label = '매수 검토'; reason = r.e.reason; }
    else { const m = melt(r.f); label = m && m.level === '높음' ? '위험 증가' : r.e.verdict; reason = m && m.level === '높음' ? `녹을 위험 높음: ${m.flags.join(', ')}` : r.e.reason; }
    if (label !== ep.label) { const c = { id, T: ep.T, date: day, from: ep.label, to: label, price: close, reason, vsFirst: close && ep.first ? r4(close / ep.first - 1) : null, source: backfill ? '소급' : '당일' }; changes.push(c); addL('changes.jsonl', c); ep.label = label; }
    if (label === '신호 무효화') { ep.invalidated = true; if (state.open[ep.T] === id) delete state.open[ep.T]; }
  }
  state.lastDay = day; return added;
}

// ── 2) 가격 추적 (그룹 일봉 캐시) ─────────────────────────────
function loadBars(tickers, from) {
  const gdir = path.join(CACHE, 'grouped'), files = {}, out = {};
  if (!fs.existsSync(gdir)) return { out, days: [] };
  for (const m of fs.readdirSync(gdir).sort()) for (const f of fs.readdirSync(path.join(gdir, m))) files[f.slice(0, 10)] = path.join(gdir, m, f);
  const days = Object.keys(files).filter(d => d >= from && cal.isTradingDay(d)).sort();
  for (const d of days) for (const [T, o, h, l, c, v] of JSON.parse(fs.readFileSync(files[d]))) if (tickers.has(T)) (out[T] = out[T] || []).push({ d, o, h, l, c, v });
  return { out, days };
}
async function polyJ(p) {
  const key = process.env.POLYGON_API_KEY; if (!key) return null;
  for (let k = 0; k < 3; k++) { await sleep(12500); try { const r = await fetch(`https://api.polygon.io${p}${p.includes('?') ? '&' : '?'}apiKey=${key}`); if (r.ok) return r.json(); if (r.status === 429) { await sleep(20000); continue; } return null; } catch { } }
  return null;
}
async function splits(from) {
  const S = rdJ('splits.json', { checked: null, list: [] }); const today = new Date().toISOString().slice(0, 10);
  if (S.checked === today || !process.env.POLYGON_API_KEY) return S.list;
  const j = await polyJ(`/v3/reference/splits?execution_date.gte=${from}&limit=1000&order=asc`);
  if (j && j.results) { S.list = j.results.map(x => ({ T: x.ticker, d: x.execution_date, from: x.split_from, to: x.split_to })); S.checked = today; wrJ('splits.json', S); }
  return S.list;
}
async function minuteD1(T, d) {
  const f = path.join(CACHE, 'minute', T, d + '.json'); try { return JSON.parse(fs.readFileSync(f)); } catch { }
  const j = await polyJ(`/v2/aggs/ticker/${encodeURIComponent(T)}/range/1/minute/${d}/${d}?adjusted=true&sort=asc&limit=50000`); if (!j) return null;
  const out = (j.results || []).map(b => [b.t, b.o, b.h, b.l, b.c, b.v, b.vw ?? b.c]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(out)); return out;
}
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etMin = t => { const [h, m] = fmt.format(new Date(t)).split(':').map(Number); return h * 60 + m; };

async function track() {
  if (!detections.length) return {};
  const from = detections.map(d => d.date).sort()[0], T = new Set(detections.map(d => d.T));
  const { out: bars, days } = loadBars(T, from); const lastDay = days[days.length - 1];
  const SP = await splits(from); const prev = rdJ('tracking.json', {}); const res = {}; let mCalls = 0;
  for (const d of detections) {
    const B = (bars[d.T] || []).filter(b => b.d > d.date);
    // 분할·병합: 감지일 이후 실행일의 비율로 감지 가격을 같은 기준으로 조정 (캐시 일봉은 받은 시점 기준이므로 실행일 이전 봉도 함께 조정)
    const sp = SP.filter(s => s.T === d.T && s.d > d.date); let ref = d.price; const adj = [];
    for (const s of sp) { const k = s.from / s.to; ref *= k; for (const b of B) if (b.d < s.d) { b.o *= k; b.h *= k; b.l *= k; b.c *= k; } adj.push(`${s.d} ${s.from}→${s.to}`); }
    const t = { id: d.id, T: d.T, date: d.date, ref, splitAdj: adj, n: B.length };
    for (const h of HZ) { const b = B[h - 1]; t['d' + h] = b ? { date: b.d, close: b.c, ret: r4(b.c / ref - 1) } : null; }
    const L = B[B.length - 1]; t.last = L ? { date: L.d, close: L.c, ret: r4(L.c / ref - 1) } : null;
    const W = B.slice(0, TRACK_DAYS);
    if (W.length) { let hi = -Infinity, hiI = 0, peak = ref, mdd = 0; for (let i = 0; i < W.length; i++) { if (W[i].h > hi) { hi = W[i].h; hiI = i; } peak = Math.max(peak, W[i].h); mdd = Math.min(mdd, W[i].l / peak - 1); } t.mfe = r4(hi / ref - 1); t.mae = r4(Math.min(...W.map(b => b.l)) / ref - 1); t.daysToMax = hiI + 1; t.maxDrawdown = r4(mdd); }
    const gapDays = L ? tdBetween(L.d, lastDay) : (lastDay ? tdBetween(d.date, lastDay) : 0);
    t.status = !lastDay || lastDay <= d.date ? '대기(다음 거래일 전)' : gapDays >= 5 ? '수집 불가(상장폐지·거래정지·티커 변경 의심)' : B.length >= TRACK_DAYS ? '추적 완료(D+60)' : '추적 중';
    // D+1 장중: 다음 정규장 시가부터 5·15·30·60분, 종가 (분봉 1회 호출, 실행당 최대 10건)
    const d1 = t.d1 && t.d1.date; const old = prev[d.id] && prev[d.id].intraday;
    if (old) t.intraday = old; else if (d1 && mCalls < 10) {
      mCalls++; const A = await minuteD1(d.T, d1);
      if (A && A.length) { const R = A.map(([tt, o, h, l, c]) => ({ m: etMin(tt), o, h, l, c })).filter(b => b.m >= 570 && b.m < 960); if (R.length) { const k = sp.some(s => s.d > d1) ? sp.filter(s => s.d > d1).reduce((a, s) => a * s.from / s.to, 1) : 1; const at = mm => { const b = R.filter(x => x.m < 570 + mm).pop(); return b ? r4(b.c * k / ref - 1) : null; }; t.intraday = { basis: 'D+1 정규장 시가부터', open: r4(R[0].o * k / ref - 1), m5: at(5), m15: at(15), m30: at(30), m60: at(60), close: r4(R[R.length - 1].c * k / ref - 1) }; } }
    }
    res[d.id] = t;
  }
  wrJ('tracking.json', res); return res;
}

// ── 3) 성과 페이지 ───────────────────────────────────────────
function perf(trk) {
  const rows = detections.map(d => ({ d, t: trk[d.id] || {} }));
  const L = ['# Surge Desk 성과 분석 (Performance Analysis)', '', `갱신 ${new Date().toISOString().slice(0, 16)} UTC · 기록 ${DB_VERSION}. 매수 검토로 판정된 모든 종목을 지우지 않고 누적합니다. 기준 가격 = 판정한 날 종가(분할·병합 조정). 수익률은 비용 차감 전이며 실제 체결 가능 가격과 다를 수 있습니다. 예측 성능이 입증됐다는 뜻이 아닙니다.`, ''];
  const active = rows.filter(x => x.t.status === '추적 중').length;
  L.push(`- 누적 매수 검토 ${rows.length}건 · 추적 중 ${active}건 · 추적 완료 ${rows.filter(x => /완료/.test(x.t.status || '')).length}건 · 수집 불가 ${rows.filter(x => /수집 불가/.test(x.t.status || '')).length}건`, `- 판정 변경 기록 ${changes.length}건 · 소급 기록 ${rows.filter(x => /소급/.test(x.d.source)).length}건`, '');
  if (!rows.length) { L.push('_아직 매수 검토 기록이 없습니다._'); fs.writeFileSync(PERF, L.join('\n') + '\n'); return {}; }
  const stat = (sel, key) => { const v = sel.map(x => x.t[key] && x.t[key].ret).filter(x => x != null); return { n: v.length, up: v.length ? v.filter(x => x > 0).length / v.length : null, mean: mean(v), med: med(v) }; };
  L.push('## 기간별 결과', '', '| 시점 | 표본 | 상승 비율 | 평균 | 중앙값 |', '|---|---|---|---|---|');
  const S = {}; for (const h of HZ) { const s = stat(rows, 'd' + h); S['d' + h] = s; L.push(`| D+${h} | ${s.n} | ${s.up == null ? '—' : Math.round(s.up * 100) + '%'} | ${pct(s.mean)} | ${pct(s.med)} |`); }
  const sl = stat(rows, 'last'); L.push(`| 현재 | ${sl.n} | ${sl.up == null ? '—' : Math.round(sl.up * 100) + '%'} | ${pct(sl.mean)} | ${pct(sl.med)} |`, '');
  const mf = rows.map(x => x.t.mfe).filter(x => x != null), ma = rows.map(x => x.t.mae).filter(x => x != null);
  L.push('## 감지 뒤 최고 상승(MFE)·최대 하락(MAE) (60거래일 안)', '', `| 기준 | 비율 |`, '|---|---|');
  for (const k of [0.1, 0.2, 0.5, 1]) L.push(`| 최고 +${k * 100}% 이상 | ${mf.length ? Math.round(mf.filter(x => x >= k).length / mf.length * 100) : '—'}% (${mf.filter(x => x >= k).length}/${mf.length}) |`);
  L.push(`| 최고 상승 중앙값 / 최대 | ${pct(med(mf))} / ${pct(mf.length ? Math.max(...mf) : null)} |`, `| 최대 하락 중앙값 / 최악 | ${pct(med(ma))} / ${pct(ma.length ? Math.min(...ma) : null)} |`, '');
  const grp = (nm, keyf) => { const g = {}; for (const x of rows) { const k = keyf(x) ?? '미확인'; (g[k] = g[k] || []).push(x); } L.push(`## ${nm}별 성과`, '', '| 구분 | 건수 | D+5 평균/중앙값 | D+20 평균/중앙값 | MFE 중앙값 | MAE 중앙값 |', '|---|---|---|---|---|---|'); for (const [k, a] of Object.entries(g)) { const s5 = stat(a, 'd5'), s20 = stat(a, 'd20'); L.push(`| ${k} | ${a.length} | ${pct(s5.mean)} / ${pct(s5.med)} | ${pct(s20.mean)} / ${pct(s20.med)} | ${pct(med(a.map(x => x.t.mfe).filter(v => v != null)))} | ${pct(med(a.map(x => x.t.mae).filter(v => v != null)))} |`); } L.push(''); };
  grp('감지 유형', x => x.d.type); grp('위험등급(녹을 위험)', x => x.d.melt ? x.d.melt.level : '해당 없음(급등일 아님)'); grp('알고리즘 버전', x => x.d.engine && x.d.engine.decide); grp('시가총액', x => x.d.marketCap == null ? '미확인' : x.d.marketCap <= 34.5e6 ? '500억원 이하' : x.d.marketCap <= 300e6 ? '$34.5M~$300M' : x.d.marketCap <= 2e9 ? '$300M~$2B' : '$2B 초과');
  // 월별 건수 차트 (GitHub에서 그려짐)
  const mon = {}; for (const x of rows) mon[x.d.date.slice(0, 7)] = (mon[x.d.date.slice(0, 7)] || 0) + 1; const ks = Object.keys(mon).sort();
  if (ks.length) L.push('## 월별 매수 검토 건수', '', '```mermaid', 'xychart-beta', '  title "월별 매수 검토 건수"', `  x-axis [${ks.map(k => `"${k}"`).join(', ')}]`, `  y-axis "건수" 0 --> ${Math.max(...Object.values(mon)) + 1}`, `  bar [${ks.map(k => mon[k]).join(', ')}]`, '```', '');
  L.push('## 전체 기록', '', '| ID | 티커 | 판정일 | 기준가 | 유형 | 녹을 위험 | D+1 | D+5 | D+20 | 현재 | MFE | MAE | 상태 | 마지막 판정 |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { d, t } of [...rows].reverse()) L.push(`| ${d.id} | ${d.T} | ${d.date} | ${px(t.ref ?? d.price)} | ${d.type || '—'} | ${d.melt ? d.melt.level : '—'} | ${pct(t.d1 && t.d1.ret)} | ${pct(t.d5 && t.d5.ret)} | ${pct(t.d20 && t.d20.ret)} | ${pct(t.last && t.last.ret)} | ${pct(t.mfe)} | ${pct(t.mae)} | ${t.status || '—'} | ${(state.ep[d.id] || {}).label || '—'} |`);
  fs.writeFileSync(PERF, L.join('\n') + '\n'); return S;
}

// ── 4) AI 보고용 요약 ────────────────────────────────────────
function report(snap, trk, newIds, S, jobErrors) {
  const day = snap ? snap.tradingDay : null, st = snap ? snap.status : { code: 'failed', label: '스냅샷 없음' };
  const ok = snap && ['ok', 'zero'].includes(st.code) && !jobErrors.length;
  const L = [`# Surge Desk 보고 자료 — ${day || '—'} 장 기준`, '', `> **보고 상태: ${ok ? '정상' : '[확인 필요]'}** — 브리핑 ${st.label}${st.message ? ` (${st.message})` : ''}${jobErrors.length ? ` · 오류: ${jobErrors.join('; ')}` : ''}`, '', '이 파일은 프로그램이 만든 수치입니다. Claude는 이 내용을 요약·해석만 합니다.', ''];
  const nw = detections.filter(d => newIds.includes(d.id));
  L.push('## 1. 신규 매수 검토', ''); if (!nw.length) L.push('- 특이사항 없음'); for (const d of nw) L.push(`- **${d.T}** ${d.name || ''} · 종가 ${px(d.price)} · 진입 ${px(d.levels?.entryLo)}–${px(d.levels?.entryHi)} · 무효화 ${px(d.levels?.invalid)} · 다음 저항 ${px(d.levels?.nextRes)} · 손익비 ${d.levels?.rr != null ? d.levels.rr.toFixed(1) : '—'}:1 · 거래량 ${d.rvol != null ? d.rvol.toFixed(1) : '—'}배 · 근거: ${d.reasons.verdict} · 녹을 위험 ${d.melt ? d.melt.level : '해당 없음'} · 위험: ${(d.contra || []).slice(0, 2).map(c => c.t).join(' / ') || '—'}`);
  const act = detections.filter(d => trk[d.id] && trk[d.id].status === '추적 중' && !newIds.includes(d.id));
  L.push('', `## 2. 기존 매수 검토 종목 (추적 중 ${act.length}건, 최초 판정 가격 대비)`, ''); if (!act.length) L.push('- 특이사항 없음');
  for (const d of act.sort((a, b) => Math.abs((trk[b.id].last || {}).ret || 0) - Math.abs((trk[a.id].last || {}).ret || 0)).slice(0, 15)) { const t = trk[d.id]; L.push(`- ${d.T} (${d.date} ${px(t.ref)}) → ${t.last ? `${t.last.date} ${px(t.last.close)} ${pct(t.last.ret)}` : '아직 다음 거래일 없음'} · 최고 ${pct(t.mfe)} · 최저 ${pct(t.mae)} · 현재 판정 ${(state.ep[d.id] || {}).label || '—'}`); }
  const ch = changes.filter(c => c.date === day && c.source === '당일');
  L.push('', '## 3. 판정 변경', ''); if (!ch.length) L.push('- 특이사항 없음'); for (const c of ch) L.push(`- ${c.T}: ${c.from} → **${c.to}** · 종가 ${px(c.price)} (최초 대비 ${pct(c.vsFirst)}) · ${c.reason}`);
  L.push('', '## 4. 신규 급락·희석·유동성 위험', '');
  const risk = []; if (snap) for (const r of snap.rows) { if (r.held) continue; const m = melt(r.f); const tracked = state.open[r.t]; if (m && m.level === '높음' && (tracked || (r.f.marketCap != null && r.f.marketCap <= 34.5e6))) risk.push(`${r.t}${tracked ? '(추적 중)' : ''}: 녹을 위험 높음 — ${m.flags.join(', ')}`); if (tracked && (r.f.dilution || []).some(x => x.sev <= -1)) risk.push(`${r.t}(추적 중): 희석 — ${(r.f.dilution || []).map(x => x.stage).join(', ')}`); if (tracked && r.e.excluded) risk.push(`${r.t}(추적 중): ${r.e.excluded}`); }
  if (!risk.length) L.push('- 특이사항 없음'); for (const x of risk.slice(0, 12)) L.push(`- ${x}`);
  L.push('', '## 5. 누적 성과', '', `- 누적 매수 검토 ${detections.length}건 · 추적 중 ${detections.filter(d => trk[d.id] && trk[d.id].status === '추적 중').length}건`);
  for (const h of [1, 5, 20]) { const s = S && S['d' + h]; if (s && s.n) L.push(`- D+${h}: ${s.n}건 · 상승 ${Math.round(s.up * 100)}% · 평균 ${pct(s.mean)} · 중앙값 ${pct(s.med)}`); }
  L.push('- 표본이 적을 때는 우연의 영향이 큽니다. 예측 성능이 입증됐다는 뜻이 아닙니다.', '', '## 6. 데이터·시스템 상태', '');
  if (snap) { const m = snap.meta || {}; L.push(`- 브리핑: ${st.label} · 데이터 ${snap.tradingDay} · 생성 ${snap.generatedAt}`, `- 시총 출처: ${m.capsSource || '—'}${m.capsError ? ` (오류: ${m.capsError})` : ''}`, `- 레딧 언급: ${m.socialSource || '수집 실패'}${m.socialError ? ` (${m.socialError})` : ''}`, `- 공시: ${m.filingSource || '—'}${m.newsError ? ` · 뉴스 오류: ${m.newsError}` : ''}`); }
  for (const f of ['detect-backtest.json', 'intraday.json']) { try { const j = JSON.parse(fs.readFileSync(path.join(root, 'reports', f))); L.push(`- ${f}: ${j.status || '완료'}${j.generatedAt ? ` (${j.generatedAt.slice(0, 10)})` : ''}`); } catch { } }
  L.push('- 장중 실시간 감시: 비활성 — 현재 요금제(무료)는 당일 데이터를 주지 않음 (docs/INTRADAY.md)');
  fs.writeFileSync(REPORT, L.join('\n') + '\n');
  fs.writeFileSync(REPORT.replace(/\.md$/, '.json'), JSON.stringify({ day, ok, status: st, newIds, changesToday: ch, risk, jobErrors }, null, 1));
}

(async () => {
  const jobErrors = []; let snap = null;
  snap = SNAP0; if (SNAP_ERR) jobErrors.push(`스냅샷 읽기 실패: ${SNAP_ERR}`);
  // 처음 실행: 저장된 과거 스냅샷으로 소급 기록
  const hist = HIST; let back = 0, skipped = 0;
  if (!detections.length && !state.lastDay && fs.existsSync(hist)) for (const f of fs.readdirSync(hist).filter(f => f.endsWith('.json')).sort()) { if (snap && f.startsWith(snap.tradingDay)) continue; try { const h = JSON.parse(fs.readFileSync(path.join(hist, f))); if (!PRIVATE && VIS.publicViolations(h).length) { skipped++; continue; } back += ingest(h, { backfill: true }); } catch { } }
  if (skipped) log(`공개 검증을 통과하지 못한 저장본 ${skipped}개는 소급하지 않음`);
  const before = new Set(detections.map(d => d.id));
  if (snap) ingest(snap);
  const newIds = detections.filter(d => !before.has(d.id)).map(d => d.id);
  wrJ('state.json', state);
  let trk = {}; try { trk = await track(); } catch (e) { jobErrors.push(`추적 실패: ${e.message.slice(0, 120)}`); trk = rdJ('tracking.json', {}); }
  const S = perf(trk); report(snap, trk, newIds, S, jobErrors);
  wrJ('open-tickers.json', Object.keys(state.open));
  log(`소급 ${back}건 · 신규 ${newIds.length}건 · 누적 ${detections.length}건 · 변경 기록 ${changes.length}건${jobErrors.length ? ' · 오류 ' + jobErrors.join('; ') : ''}`);
})().catch(e => { console.error(e); process.exit(1); });
