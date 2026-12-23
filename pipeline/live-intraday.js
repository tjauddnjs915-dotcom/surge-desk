// 장중 급등 초입 실시간 실행기 (모의 운영 전용 — 자동 주문 없음)
// 사용법
//   재생(과거 분봉으로 실제 시간 순서 흉내): node pipeline/live-intraday.js --replay 2026-12-15 [--tickers A,B,C] [--out out/live]
//   실시간(유료 요금제 필요):             node pipeline/live-intraday.js --live [--out out/live] [--until 16:00]
// 구조: 1차 = 전 종목 스냅샷(호출 1회)으로 거래량·등락 선별 → 2차 = 후보만 분봉으로 집중 감시. 판단은 engine/intraday.js(백테스트와 같은 엔진·설정).
// 데이터 지연이 기준(config/intraday.json freshness)을 넘거나 수집에 실패하면 감지 결과를 '실시간'으로 표시하지 않는다.
// 알림: ALERT_NTFY_TOPIC(ntfy.sh 주제) 또는 ALERT_WEBHOOK_URL(JSON POST)이 있으면 단계 전환마다 1회 발송(같은 사건·같은 단계 반복 안 함).
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const IX = require('../engine/intraday');
const root = path.join(__dirname, '..');
const CACHE = process.env.SURGE_CACHE || path.join(root, '.cache');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d; };
const OUT = path.resolve(root, arg('out', 'out/live')), DB = path.resolve(root, arg('db', 'db/public'));
const CFG = JSON.parse(fs.readFileSync(path.join(root, 'config', 'intraday.json'))); const ENGINE_CFG = { ...CFG }; delete ENGINE_CFG._note; delete ENGINE_CFG.screen; delete ENGINE_CFG.freshness;
const log = (...a) => console.error('[live]', ...a);
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(DB, { recursive: true });

// ── 공통: 전일까지의 일봉 문맥(평균 거래량·전일 종가·고가·발행주식수) ──
function dailyContext(day) {
  const gdir = path.join(CACHE, 'grouped'), files = {};
  for (const m of fs.readdirSync(gdir).sort()) for (const f of fs.readdirSync(path.join(gdir, m))) files[f.slice(0, 10)] = path.join(gdir, m, f);
  const prevDays = Object.keys(files).filter(d => d < day && cal.isTradingDay(d)).sort().slice(-21);
  const B = {}; for (const d of prevDays) for (const [T, o, h, l, c, v, vw] of JSON.parse(fs.readFileSync(files[d]))) (B[T] = B[T] || []).push({ d, h, c, v, vw: vw ?? c });
  let shares = {}; try { const j = JSON.parse(fs.readFileSync(path.join(CACHE, 'caps', 'nasdaq.json'))); shares = j.at && j.caps ? j.caps : j; } catch { }
  const ctx = {}, last = prevDays[prevDays.length - 1];
  for (const [T, b] of Object.entries(B)) { const p = b[b.length - 1]; if (p.d !== last || b.length < 6) continue; const P = b.slice(0, -1).slice(-20); const av = P.reduce((a, x) => a + x.v, 0) / P.length, adv = P.reduce((a, x) => a + x.vw * x.v, 0) / P.length; if (p.c < CFG.screen.minPrice || adv < CFG.screen.minAvgDv20) continue; ctx[T] = { T, date: day, prevClose: p.c, prevHigh: p.h, avgVol20: av, avgDv20: adv, shares: shares[T] || null, small: shares[T] ? p.c * shares[T] <= 50e9 / 1450 : null }; }
  return { ctx, prevDay: last };
}
function curveFile() { try { return JSON.parse(fs.readFileSync(path.resolve(root, String(arg('curve', 'reports/intraday-curve.json'))))); } catch { return null; } }

// ── 상태·기록·알림 ─────────────────────────────────────────
const VER = `${IX.VERSION}+${require('crypto').createHash('sha1').update(JSON.stringify(ENGINE_CFG)).digest('hex').slice(0, 8)}`;
const runState = { version: VER, mode: null, startedAt: new Date().toISOString(), status: 'starting', lagSec: null, polls: 0, fails: 0, candidates: 0, tickers: {} };
const dets = new Map();
async function notify(ev, d) {
  const txt = `[Surge Desk ${runState.mode === 'replay' ? '재생' : '장중'}] ${d.x.T} ${ev.time} ET ${ev.fromName}→${ev.toName} · $${ev.price < 1 ? ev.price.toFixed(4) : ev.price.toFixed(2)} (전일 대비 ${(ev.ind.ret * 100).toFixed(1)}%) · ${ev.why} · 방향 ${ev.ind.scores.direction} · 급락위험 ${ev.ind.scores.melt} · 신뢰도 ${ev.ind.scores.reliability}${runState.status !== 'ok' ? ' · [데이터 지연 — 실시간 아님]' : ''}`;
  fs.appendFileSync(path.join(OUT, 'alerts.log'), txt + '\n');
  if (runState.mode !== 'live' || runState.status !== 'ok') return; // 재생·지연 중에는 외부 발송 안 함
  try { if (process.env.ALERT_NTFY_TOPIC) await fetch(`https://ntfy.sh/${process.env.ALERT_NTFY_TOPIC}`, { method: 'POST', body: txt }); if (process.env.ALERT_WEBHOOK_URL) await fetch(process.env.ALERT_WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: txt, event: ev, ticker: d.x.T }) }); } catch (e) { log('알림 실패', e.message); }
}
function record(ev, d) {
  const key = `${d.x.T}-${d.x.date}-${ev.episode}`;
  if (ev.to === 2 && !dets.has(key)) { const rec = { id: `I-${d.x.date}-${d.x.T}-${ev.episode}`, kind: 'intraday', mode: runState.mode, T: d.x.T, date: d.x.date, detectedAt: new Date(ev.t + 60e3).toISOString(), time: ev.time, session: ev.session, price: ev.price, stage: ev.toName, why: ev.why, ind: ev.ind, scores: ev.ind.scores, lagSec: runState.lagSec, dataStatus: runState.status, version: VER, thresholds: ENGINE_CFG, ctx: { prevClose: d.x.prevClose, avgVol20: d.x.avgVol20, shares: d.x.shares, small: d.x.small } }; dets.set(key, rec); if (runState.mode === 'live' && runState.status === 'ok') fs.appendFileSync(path.join(DB, 'intraday-detections.jsonl'), JSON.stringify(rec) + '\n'); else fs.appendFileSync(path.join(OUT, 'intraday-detections.jsonl'), JSON.stringify(rec) + '\n'); }
  if (dets.has(key) && ev.to !== 2) { const c = { id: dets.get(key).id, T: d.x.T, time: ev.time, from: ev.fromName, to: ev.toName, price: ev.price, why: ev.why, vsFirst: Math.round((ev.price / dets.get(key).price - 1) * 1e4) / 1e4 }; fs.appendFileSync(path.join(runState.mode === 'live' && runState.status === 'ok' ? DB : OUT, 'intraday-changes.jsonl'), JSON.stringify(c) + '\n'); }
}
function saveState(D) { runState.tickers = Object.fromEntries([...D.values()].filter(d => d.stage > 0 || d.events.length).map(d => [d.x.T, { stage: d.stage, stageName: IX.STAGE[d.stage], events: d.events.map(e => ({ time: e.time, from: e.fromName, to: e.toName, price: e.price, why: e.why, scores: e.ind.scores })), last: d.bars.length ? d.bars[d.bars.length - 1].c : null }])); runState.updatedAt = new Date().toISOString(); fs.writeFileSync(path.join(OUT, 'state.json'), JSON.stringify(runState, null, 1)); fs.writeFileSync(path.join(OUT, 'status.md'), statusMd(D)); }
// 장중 현황 페이지(스크립트 없이 읽히는 문서). 일봉 브리핑과 별개.
function statusMd(D) {
  const st = { ok: '정상', delayed: '[지연 — 실시간 아님]', failed: '[수집 실패]', plan: '[요금제 미지원 — 감지 중단]', holiday: '휴장', starting: '시작 중' }[runState.status] || runState.status;
  const P = x => x == null ? '—' : x.toFixed(x < 1 ? 4 : 2);
  const L = [`# 장중 급등 초입 감지 현황 (${runState.mode === 'replay' ? '재생 — 과거 분봉' : '실시간 모의 운영'})`, '', `> 상태: **${st}** · 데이터 지연 ${runState.lagSec == null ? '—' : Math.round(runState.lagSec) + '초'} · 갱신 ${runState.updatedAt} · 엔진 ${VER} · 조회 ${runState.polls}회(실패 ${runState.fails})${runState.lastError ? ` · 오류: ${runState.lastError}` : ''}`, '', '일봉 브리핑(reports/latest.md)과 별개입니다. 점수는 보정되지 않은 순위 점수이며 확률이 아닙니다. 자동 주문 없음.', ''];
  const rows = [...D.values()].filter(d => d.events.some(e => e.to >= 1));
  const first = d => d.events.find(e => e.to === 2) || d.events.find(e => e.to >= 1);
  L.push(`## 감지 종목 (${rows.length})`, '', '| 티커 | 단계 | 최초 감지 | 감지 가격 | 현재 | 감지 뒤 | 방향 | 급락 위험 | 신뢰도 | 최근 사유 |', '|---|---|---|---|---|---|---|---|---|---|');
  for (const d of rows.sort((a, b) => b.stage - a.stage)) { const f = first(d), l = d.events[d.events.length - 1], cur = d.bars.length ? d.bars[d.bars.length - 1].c : null, sc = l.ind.scores; L.push(`| ${d.x.T}${d.x.small ? ' (소형)' : ''} | ${IX.STAGE[d.stage]} | ${f.time}${f.session === 'pre' ? ' 프리' : f.session === 'post' ? ' 애프터' : ''} | ${P(f.price)} | ${P(cur)} | ${cur == null ? '—' : ((cur / f.price - 1) * 100).toFixed(1) + '%'} | ${sc.direction} | ${sc.melt} | ${sc.reliability} | ${String(l.why).slice(0, 80)} |`); }
  L.push('', '## 단계 전환 이력', '');
  for (const d of rows) L.push(`- **${d.x.T}**: ` + d.events.map(e => `${e.time} ${e.fromName}→${e.toName} ${P(e.price)}`).join(' · '));
  return L.join('\n') + '\n';
}

// ── 재생 모드 ──────────────────────────────────────────────
async function replay(day) {
  runState.mode = 'replay'; runState.status = 'ok'; runState.note = '과거 분봉 재생 — 실시간 아님';
  const { ctx } = dailyContext(day), C = curveFile(); if (!C) log('시간대별 거래량 곡선(reports/intraday-curve.json) 없음 — 데이터 신뢰도 감점');
  let T = arg('tickers'); T = typeof T === 'string' ? T.split(',') : fs.existsSync(path.join(CACHE, 'minute')) ? fs.readdirSync(path.join(CACHE, 'minute')).filter(t => fs.existsSync(path.join(CACHE, 'minute', t, day + '.json'))) : [];
  const D = new Map(), feed = [];
  for (const t of T) { if (!ctx[t]) continue; const A = JSON.parse(fs.readFileSync(path.join(CACHE, 'minute', t, day + '.json'))); D.set(t, new IX.Detector({ ...ctx[t], curve: C && C.curve, popMad: C && C.popMad, newsChecked: false }, ENGINE_CFG)); for (const [ts, o, h, l, c, v, vw] of A) feed.push({ T: t, b: { t: ts, o, h, l, c, v, vw } }); }
  feed.sort((a, b) => a.b.t - b.b.t); runState.candidates = D.size; log(`${day} 재생: ${D.size}종목 · 분봉 ${feed.length}개`);
  for (const { T: t, b } of feed) { const d = D.get(t), ev = d.push(b); if (ev) { record(ev, d); await notify(ev, d); } }
  saveState(D); log(`완료 — 단계 전환 ${[...D.values()].reduce((a, d) => a + d.events.length, 0)}건 · 알림 기록 ${path.join(OUT, 'alerts.log')}`);
}

// ── 실시간 모드 (유료 요금제) ──────────────────────────────
async function poly(p) { const key = process.env.POLYGON_API_KEY; if (!key) throw Object.assign(new Error('POLYGON_API_KEY 없음'), { status: 0 }); const r = await fetch(`https://api.polygon.io${p}${p.includes('?') ? '&' : '?'}apiKey=${key}`); if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status }); return r.json(); }
async function live() {
  runState.mode = 'live'; const now = new Date(), day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(now);
  if (!cal.isTradingDay(day)) { runState.status = 'holiday'; saveState(new Map()); log(`${day} 휴장`); return; }
  const { ctx } = dailyContext(day), C = curveFile(), D = new Map(), lastMin = {}; const until = String(arg('until', '20:00'));
  const maxLag = process.env.MASSIVE_DELAYED === '1' ? CFG.freshness.delayedMaxLagSec : CFG.freshness.realtimeMaxLagSec;
  log(`${day} 실시간 시작 · 일봉 문맥 ${Object.keys(ctx).length}종목 · 지연 허용 ${maxLag}초`);
  for (;;) {
    const et = IX.hm(IX.etMin(Date.now())); if (et >= until) break;
    runState.polls++;
    try {
      const j = await poly('/v2/snapshot/locale/us/markets/stocks/tickers');
      const snaps = j.tickers || []; const newest = Math.max(...snaps.map(s => (s.updated || 0) / 1e6)); runState.lagSec = newest ? (Date.now() - newest) / 1000 : null;
      runState.status = runState.lagSec != null && runState.lagSec <= maxLag ? 'ok' : 'delayed';
      // 1차 선별: 평소 같은 시각까지 거래량 대비 / 등락률
      const m = IX.etMin(Date.now()), sess = m < 570 ? 'pre' : m < 960 ? 'reg' : 'post', Cs = C && C.curve[sess], a0 = IX.DEFAULTS.sessions[sess][0];
      const cand = snaps.filter(s => ctx[s.ticker]).map(s => { const x = ctx[s.ticker], exp = Cs ? (Cs[Math.min(m - a0, Cs.length - 1)] || 0) * x.avgVol20 : null; const vol = s.day && s.day.v || 0; return { s, x, score: (exp ? vol / Math.max(exp, 1) : 0) + Math.abs(s.todaysChangePerc || 0) / 100 * 10, cum: exp ? vol / Math.max(exp, 1) : null, chg: (s.todaysChangePerc || 0) / 100 }; })
        .filter(c => (c.cum != null && c.cum >= CFG.screen.cumRvolScreen) || Math.abs(c.chg) >= CFG.screen.absChangeScreen).sort((a, b) => b.score - a.score).slice(0, CFG.screen.maxCandidates);
      runState.candidates = cand.length;
      for (const { s, x } of cand) {
        let d = D.get(s.ticker);
        if (!d) { // 2차: 새 후보는 오늘 분봉을 처음부터 받아 엔진 상태를 맞춤
          d = new IX.Detector({ ...x, curve: C && C.curve, popMad: C && C.popMad, newsChecked: false, lagSec: runState.lagSec }, ENGINE_CFG); D.set(s.ticker, d);
          const A = await poly(`/v2/aggs/ticker/${encodeURIComponent(s.ticker)}/range/1/minute/${day}/${day}?adjusted=true&sort=asc&limit=50000`).catch(() => ({ results: [] }));
          for (const b of (A.results || []).slice(0, -1)) { const ev = d.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, vw: b.vw }); if (ev) record(ev, d); } // 마지막(진행 중일 수 있는) 분봉 제외
          lastMin[s.ticker] = (A.results || []).length > 1 ? A.results[A.results.length - 2].t : 0;
        }
        d.x.lagSec = runState.lagSec;
        const mb = s.min; if (mb && mb.t && mb.t > (lastMin[s.ticker] || 0) && mb.t + 60e3 <= Date.now()) { lastMin[s.ticker] = mb.t; const ev = d.push({ t: mb.t, o: mb.o, h: mb.h, l: mb.l, c: mb.c, v: mb.v, vw: mb.vw }); if (ev) { record(ev, d); await notify(ev, d); } }
      }
      runState.lastError = null;
    } catch (e) { runState.fails++; runState.status = e.status === 403 || e.status === 401 ? 'plan' : 'failed'; runState.lastError = e.status === 403 || e.status === 401 ? `요금제가 장중 스냅샷을 지원하지 않음 (${e.message}) — 감지 중단` : e.message; log(runState.lastError); saveState(D); if (runState.status === 'plan') return; }
    saveState(D); await sleep(60e3);
  }
  log('장 종료 — 실행 끝');
}

(async () => { if (arg('replay')) await replay(String(arg('replay'))); else if (arg('live')) await live(); else { console.error('--replay <날짜> 또는 --live'); process.exit(1); } })().catch(e => { console.error(e); process.exit(1); });
