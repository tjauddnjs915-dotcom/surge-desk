// 사용법
//   데모:  node pipeline/run.js --now 2026-12-10T20:10:00-05:00 [--simulate failure|delay] [--calm] [--out out/normal]
//   공개 실데이터(GitHub Actions): node pipeline/run.js --adapter live --public [--out out/today]   (POLYGON_API_KEY, SEC_USER_AGENT 필요)
//   개인 분석(로컬·비공개 환경 전용): node pipeline/run.js --adapter live --private [--out out/private]
//     공개 모드는 Secret·로컬 portfolio.json이 있어도 보유·관심 종목을 빈 값으로 강제하고, 캐시도 .cache/public/history 만 쓴다.
//     개인 모드는 .cache/private/history 에만 저장하며, GitHub Actions(공개 저장소)에서는 실행을 거부한다.
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const { build, etNow } = require('./snapshot');
const { renderBriefing, renderMarkdown } = require('./briefing');
const VIS = require('../engine/visibility');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d; };
const root = path.join(__dirname, '..');
const cfg = { ...JSON.parse(fs.readFileSync(path.join(root, 'config/default.json'))), schedule: { finalDataDueET: '18:00' } };
// 보유·관심 종목(개인 모드 전용): 환경변수 PORTFOLIO_JSON → 로컬 config/portfolio.json(.gitignore) → 없음. 공개 모드에서는 읽지 않는다.
function loadPortfolio(isDemo) {
  if (process.env.PORTFOLIO_JSON) { try { return JSON.parse(process.env.PORTFOLIO_JSON); } catch { console.error('PORTFOLIO_JSON 형식 오류 — 보유 종목 없이 진행'); } }
  const local = path.join(root, 'config/portfolio.json'), demo = path.join(root, 'config/portfolio.demo.json');
  if (!isDemo && fs.existsSync(local)) return JSON.parse(fs.readFileSync(local));
  if (isDemo) return JSON.parse(fs.readFileSync(demo));
  return { holdings: [], watchlist: [] };
}
const nowIso = arg('now', new Date().toISOString());
const adapter = arg('adapter', 'demo');
// 실데이터는 --public 또는 --private 중 하나를 반드시 명시(기본값으로 개인 데이터가 공개 경로에 섞이지 않도록)
const publicMode = !!arg('public', false), privateMode = !!arg('private', false);
if (publicMode && privateMode) { console.error('--public 과 --private 는 함께 쓸 수 없음'); process.exit(2); }
if (adapter === 'live' && !publicMode && !privateMode) { console.error('실데이터 실행은 --public(공개 산출물) 또는 --private(로컬 개인 분석)를 명시해야 함'); process.exit(2); }
if (privateMode && process.env.GITHUB_ACTIONS === 'true' && process.env.SURGE_ALLOW_PRIVATE_CI !== '1') { console.error('개인 분석(--private)은 GitHub Actions에서 실행하지 않음 — 로컬 또는 별도 비공개 환경에서 실행'); process.exit(2); }
const visibility = publicMode ? VIS.PUBLIC : VIS.PRIVATE;
const outDir = path.resolve(root, arg('out', privateMode ? 'out/private' : 'out/normal'));
const dbDir = typeof arg('db') === 'string' ? path.resolve(root, arg('db')) : path.join(root, publicMode ? 'db/public' : 'db/private'); // 추적 중 종목 목록 위치
let portfolio;
if (publicMode) {
  // 어떤 입력이 있어도 읽지 않는다. 존재 여부만 알리고 내용은 로그에 남기지 않음.
  const ignored = [process.env.PORTFOLIO_JSON ? '환경변수 PORTFOLIO_JSON' : null, fs.existsSync(path.join(root, 'config/portfolio.json')) ? 'config/portfolio.json' : null].filter(Boolean);
  if (ignored.length) console.error(`[public] 개인 포트폴리오 입력 무시: ${ignored.join(', ')} (공개 모드는 보유·관심 종목 없이 실행)`);
  portfolio = VIS.emptyPortfolio();
} else portfolio = loadPortfolio(adapter !== 'live');
const now = etNow(nowIso);
const expected = cal.isTradingDay(now.date) && now.hm >= '16:00' ? now.date : cal.prevTradingDay(now.date);

function write(snap) {
  snap.visibility = visibility;
  if (publicMode) { snap.portfolio = VIS.emptyPortfolio(); const v = VIS.publicViolations(snap); if (v.length) { console.error(`[public] 공개 스냅샷 검증 실패 — 저장 안 함: ${v.join('; ')}`); process.exit(3); } }
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify(snap));
  if (publicMode) { // 공개 모드: 공개본만 만든다(전체본 파일 자체를 만들지 않음)
    fs.writeFileSync(path.join(outDir, 'briefing-public.html'), renderBriefing(snap, { redactHoldings: true }));
    fs.writeFileSync(path.join(outDir, 'briefing-public.md'), renderMarkdown(snap, { redactHoldings: true }));
    fs.writeFileSync(path.join(outDir, 'status.txt'), `${snap.status.code} ${snap.tradingDay}\n`);
    const det = snap.rows.filter(r => r.e.category);
    console.log(`[${snap.status.label}] ${snap.tradingDay} 감지 ${det.length} · 진입검토 ${snap.rows.filter(r => r.e.verdict === '진입 검토').length} — ${snap.status.message}`);
    for (const r of det.slice(0, 40)) console.log(`${r.t.padEnd(6)} ${String(r.e.category).padEnd(8)} ${String(r.e.prevVerdict).padEnd(8)}→ ${r.e.verdict.padEnd(8)} S${r.e.strength} | ${r.e.summary}`);
    return;
  }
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
  // 공개/개인 저장본을 분리된 경로에 둔다. 예전 .cache/history 는 출처 미검증이라 읽지도 쓰지도 않음.
  const hist = path.join(L.CACHE, publicMode ? 'public' : 'private', 'history');
  if (publicMode && fs.existsSync(path.join(L.CACHE, 'history'))) console.error('[public] 예전 캐시 경로(.cache/history) 발견 — 출처 미검증이라 사용하지 않음');
  let data, dataDay = expected, fetchError = null;
  const miss = ['POLYGON_API_KEY', 'SEC_USER_AGENT'].filter(k => !process.env[k]);
  if (miss.length) fetchError = `설정 누락: ${miss.join(', ')} (GitHub Settings → Secrets and variables → Actions → Repository secrets에 같은 이름으로 등록 필요)`;
  else if (/[^\x20-\x7e]/.test(process.env.SEC_USER_AGENT)) fetchError = 'SEC_USER_AGENT에 한글 등 비영문 문자가 있음 — 영문 이름과 이메일로 다시 등록 필요';
  else { const ua = process.env.SEC_USER_AGENT.trim(); console.error(`[live] SEC_USER_AGENT 점검: 단어 ${ua.split(/\s+/).length}개, 이메일 ${/\S+@\S+\.\S+/.test(ua) ? '있음' : '없음 — SEC가 거부할 수 있음'}, 따옴표 ${/["']/.test(ua) ? '있음 — 빼고 다시 등록' : '없음'}`); }
  if (!fetchError) try { data = await L.collect({ end: expected, cfg, portfolio, publicMode }); }
  catch (e) {
    if (e.code === 'DELAYED') { dataDay = cal.prevTradingDay(expected); try { data = await L.collect({ end: dataDay, cfg, portfolio, publicMode }); } catch (e2) { fetchError = e2.message; } }
    else fetchError = e.message;
  }
  if (fetchError) {
    // 수집 실패: 직전 성공 거래일 저장본을 '수집 실패' 상태로 다시 게시
    // 공개 모드: 공개 검증을 통과한 저장본만 재사용(가장 최근 것부터)
    const all = fs.existsSync(hist) ? fs.readdirSync(hist).filter(f => f.endsWith('.json')).sort().reverse() : [];
    let prev = null, rejected = 0;
    for (const f of all) { let s; try { s = JSON.parse(fs.readFileSync(path.join(hist, f))); } catch { rejected++; continue; } if (publicMode && VIS.publicViolations(s).length) { rejected++; continue; } prev = s; break; }
    if (rejected) console.error(`[live] 저장본 ${rejected}개는 공개 검증 실패 또는 손상으로 건너뜀`);
    const files = prev ? [1] : [];
    const snap = prev || { tradingDay: '없음', prevTradingDay: null, meta: { source: 'Massive · SEC EDGAR', delay: '—', dataAsOf: '—', universeN: 0, sessions: '' }, config: cfg, portfolio, rows: [] };
    snap.generatedAt = `${now.date} ${now.hm} ET`;
    snap.status = { code: 'failed', label: '수집 실패', now: snap.generatedAt, session: cal.sessionOf(now.hm), expectedDay: expected, message: `${now.hm} ET 수집 실패 — ${fetchError}. ${files.length ? `직전 성공 거래일 ${snap.tradingDay} 결과를 표시합니다.` : '표시할 직전 결과가 없습니다.'}` };
    write(snap); return;
  }
  const snap = build({ data, cfg, portfolio, day: dataDay, nowIso, fetchError: null, dataDay, publicMode, dbDir });
  write(snap);
  if (snap.status.code === 'ok' || snap.status.code === 'zero') { fs.mkdirSync(hist, { recursive: true }); fs.writeFileSync(path.join(hist, `${snap.tradingDay}.json`), JSON.stringify(snap)); }
}

function demo() {
  const load = () => require('../adapters/demo').generate({ end: '2026-12-10', calm: !!arg('calm') }); // 데모 데이터는 2026-12-10까지 고정, 평가는 dataDay 시점 정보만 사용
  let dataDay = expected, fetchError = null; const sim = arg('simulate');
  if (sim === 'failure') { fetchError = '가격 API 응답 오류 (HTTP 503, 5회 재시도 실패)'; dataDay = cal.prevTradingDay(expected); }
  if (sim === 'delay') dataDay = cal.prevTradingDay(expected);
  write(build({ data: load(), cfg, portfolio, day: dataDay, nowIso, fetchError, dataDay, publicMode, dbDir }));
}

(adapter === 'live' ? live() : Promise.resolve(demo())).catch(e => { console.error(e); process.exit(1); });
