// 사용법
//   데모:  node pipeline/run.js --now 2026-12-10T20:10:00-05:00 [--simulate failure|delay] [--calm] [--out out/normal]
//   실데이터: node pipeline/run.js --adapter live [--out out/today]   (POLYGON_API_KEY, SEC_USER_AGENT 필요)
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const { build, etNow } = require('./snapshot');
const { renderBriefing, renderMarkdown } = require('./briefing');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d; };
const root = path.join(__dirname, '..');
const cfg = { ...JSON.parse(fs.readFileSync(path.join(root, 'config/default.json'))), schedule: { finalDataDueET: '18:00' } };
// 보유·관심 종목: 실데이터는 Secret PORTFOLIO_JSON(공개 저장소에 두지 않음) → 로컬 config/portfolio.json(.gitignore) → 없음
function loadPortfolio(isDemo) {
  if (process.env.PORTFOLIO_JSON) { try { return JSON.parse(process.env.PORTFOLIO_JSON); } catch { console.error('PORTFOLIO_JSON 형식 오류 — 보유 종목 없이 진행'); } }
  const local = path.join(root, 'config/portfolio.json'), demo = path.join(root, 'config/portfolio.demo.json');
  if (!isDemo && fs.existsSync(local)) return JSON.parse(fs.readFileSync(local));
  if (isDemo) return JSON.parse(fs.readFileSync(demo));
  return { holdings: [], watchlist: [] };
}
const nowIso = arg('now', new Date().toISOString());
const outDir = path.resolve(root, arg('out', 'out/normal'));
const adapter = arg('adapter', 'demo');
const portfolio = loadPortfolio(adapter !== 'live');
const now = etNow(nowIso);
const expected = cal.isTradingDay(now.date) && now.hm >= '16:00' ? now.date : cal.prevTradingDay(now.date);

function write(snap) {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify(snap));
  fs.writeFileSync(path.join(outDir, 'briefing.html'), renderBriefing(snap, { redactHoldings: false }));
  fs.writeFileSync(path.join(outDir, 'briefing-public.html'), renderBriefing(snap, { redactHoldings: true }));
  fs.writeFileSync(path.join(outDir, 'briefing.md'), renderMarkdown(snap, { redactHoldings: false }));
  fs.writeFileSync(path.join(outDir, 'briefing-public.md'), renderMarkdown(snap, { redactHoldings: true }));
  fs.writeFileSync(path.join(outDir, 'status.txt'), `${snap.status.code} ${snap.tradingDay}\n`);
  const det = snap.rows.filter(r => r.e.category);
  console.log(`[${snap.status.label}] ${snap.tradingDay} 감지 ${det.length} · 진입검토 ${snap.rows.filter(r => r.e.verdict === '진입 검토').length} — ${snap.status.message}`);
  const quiet = adapter === 'live'; // 공개 저장소 실행 기록에 보유·관심 종목이 남지 않도록
  for (const r of snap.rows.filter(r => quiet ? (r.e.category && !r.held && !r.watch) : (r.e.category || r.held || r.watch)).slice(0, 40)) console.log(`${r.t.padEnd(6)} ${String(r.e.category || '-').padEnd(8)} ${String(r.e.prevVerdict).padEnd(8)}→ ${r.e.verdict.padEnd(8)} S${r.e.strength} | ${r.e.summary}`);
}

async function live() {
  const L = require('../adapters/live');
  const hist = path.join(L.CACHE, 'history');
  let data, dataDay = expected, fetchError = null;
  const miss = ['POLYGON_API_KEY', 'SEC_USER_AGENT'].filter(k => !process.env[k]);
  if (miss.length) fetchError = `설정 누락: ${miss.join(', ')} (GitHub Settings → Secrets and variables → Actions → Repository secrets에 같은 이름으로 등록 필요)`;
  else if (/[^\x20-\x7e]/.test(process.env.SEC_USER_AGENT)) fetchError = 'SEC_USER_AGENT에 한글 등 비영문 문자가 있음 — 영문 이름과 이메일로 다시 등록 필요';
  else { const ua = process.env.SEC_USER_AGENT.trim(); console.error(`[live] SEC_USER_AGENT 점검: 단어 ${ua.split(/\s+/).length}개, 이메일 ${/\S+@\S+\.\S+/.test(ua) ? '있음' : '없음 — SEC가 거부할 수 있음'}, 따옴표 ${/["']/.test(ua) ? '있음 — 빼고 다시 등록' : '없음'}`); }
  if (!fetchError) try { data = await L.collect({ end: expected, cfg, portfolio }); }
  catch (e) {
    if (e.code === 'DELAYED') { dataDay = cal.prevTradingDay(expected); try { data = await L.collect({ end: dataDay, cfg, portfolio }); } catch (e2) { fetchError = e2.message; } }
    else fetchError = e.message;
  }
  if (fetchError) {
    // 수집 실패: 직전 성공 거래일 저장본을 '수집 실패' 상태로 다시 게시
    const files = fs.existsSync(hist) ? fs.readdirSync(hist).filter(f => f.endsWith('.json')).sort() : [];
    const snap = files.length ? JSON.parse(fs.readFileSync(path.join(hist, files[files.length - 1]))) : { tradingDay: '없음', prevTradingDay: null, meta: { source: 'Massive · SEC EDGAR', delay: '—', dataAsOf: '—', universeN: 0, sessions: '' }, config: cfg, portfolio, rows: [] };
    snap.generatedAt = `${now.date} ${now.hm} ET`;
    snap.status = { code: 'failed', label: '수집 실패', now: snap.generatedAt, session: cal.sessionOf(now.hm), expectedDay: expected, message: `${now.hm} ET 수집 실패 — ${fetchError}. ${files.length ? `직전 성공 거래일 ${snap.tradingDay} 결과를 표시합니다.` : '표시할 직전 결과가 없습니다.'}` };
    write(snap); return;
  }
  const snap = build({ data, cfg, portfolio, day: dataDay, nowIso, fetchError: null, dataDay });
  write(snap);
  if (snap.status.code === 'ok' || snap.status.code === 'zero') { fs.mkdirSync(hist, { recursive: true }); fs.writeFileSync(path.join(hist, `${snap.tradingDay}.json`), JSON.stringify(snap)); }
}

function demo() {
  const load = () => require('../adapters/demo').generate({ end: '2026-12-10', calm: !!arg('calm') }); // 데모 데이터는 2026-12-10까지 고정, 평가는 dataDay 시점 정보만 사용
  let dataDay = expected, fetchError = null; const sim = arg('simulate');
  if (sim === 'failure') { fetchError = '가격 API 응답 오류 (HTTP 503, 5회 재시도 실패)'; dataDay = cal.prevTradingDay(expected); }
  if (sim === 'delay') dataDay = cal.prevTradingDay(expected);
  write(build({ data: load(), cfg, portfolio, day: dataDay, nowIso, fetchError, dataDay }));
}

(adapter === 'live' ? live() : Promise.resolve(demo())).catch(e => { console.error(e); process.exit(1); });
