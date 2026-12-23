// 실데이터 어댑터: Massive(구 Polygon.io) REST + SEC EDGAR.
// 환경변수: POLYGON_API_KEY(필수), SEC_USER_AGENT(필수, "영문이름 이메일"), POLYGON_RATE_PER_MIN(기본 5 = 무료 요금제),
//          POLYGON_NBBO=1(호가 스프레드 사용 — 상위 요금제에서만), SURGE_CACHE(기본 .cache)
// 무료 요금제: 첫 실행은 과거 일봉 수집에 약 1시간, 이후 매일 20회 안팎 호출(캐시 사용).
'use strict';
const fs = require('fs'), path = require('path');
const NEWS = require('./news');
const SOCIAL = require('./social');
const cal = require('../engine/calendar');
const POLY = 'https://api.polygon.io', SEC = 'https://data.sec.gov', SECW = 'https://www.sec.gov';
const VIS = require('../engine/visibility');
const CACHE = process.env.SURGE_CACHE || path.join(__dirname, '..', '.cache');
const SECTOR_ETF = { '기술': 'XLK', '헬스케어': 'XLV', '에너지': 'XLE', '산업재': 'XLI', '금융': 'XLF', '경기소비재': 'XLY', '필수소비재': 'XLP', '유틸리티': 'XLU', '소재': 'XLB', '부동산': 'XLRE', '통신': 'XLC' };
const HISTORY_DAYS = 280;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.error('[live]', ...a);
class DelayError extends Error { constructor(m) { super(m); this.code = 'DELAYED'; } }

const cfile = p => path.join(CACHE, p);
const cget = (p, maxAgeDays) => { try { const f = cfile(p); if (maxAgeDays != null && (Date.now() - fs.statSync(f).mtimeMs) / 864e5 > maxAgeDays) return null; return JSON.parse(fs.readFileSync(f)); } catch { return null; } };
const cput = (p, v) => { fs.mkdirSync(path.dirname(cfile(p)), { recursive: true }); fs.writeFileSync(cfile(p), JSON.stringify(v)); };

// 호출 간격 제한(분당 N회)
let lastPoly = 0; const gap = 60000 / Number(process.env.POLYGON_RATE_PER_MIN || 5) + 300;
async function http(url, headers, label) {
  for (let k = 0; k < 5; k++) {
    let r; try { r = await fetch(url, { headers }); } catch (e) { await sleep(2000 * 2 ** k); continue; }
    if (r.ok) return r.json();
    if (r.status === 429 || r.status >= 500) { await sleep(Math.max(gap, 3000) * (k + 1)); continue; }
    const body = await r.text().catch(() => '');
    const err = new Error(`${label} HTTP ${r.status}${r.status === 401 || r.status === 403 ? (label === 'SEC EDGAR' ? ' (SEC_USER_AGENT 형식 또는 접속 차단 확인)' : ' (키 또는 요금제 권한 확인)') : ''} ${body.slice(0, 120)}`); err.status = r.status; throw err;
  }
  throw new Error(`${label} 재시도 5회 실패`);
}
async function poly(p) {
  const key = process.env.POLYGON_API_KEY; if (!key) throw new Error('POLYGON_API_KEY 없음');
  const wait = lastPoly + gap - Date.now(); if (wait > 0) await sleep(wait); lastPoly = Date.now();
  return http(`${POLY}${p}${p.includes('?') ? '&' : '?'}apiKey=${key}`, {}, 'Massive/Polygon');
}
let lastSec = 0;
async function sec(url) {
  const ua = process.env.SEC_USER_AGENT; if (!ua) throw new Error('SEC_USER_AGENT 없음');
  const wait = lastSec + 130 - Date.now(); if (wait > 0) await sleep(wait); lastSec = Date.now(); // SEC 공정 이용: 초당 10회 미만
  return http(url, { 'User-Agent': ua, 'Accept-Encoding': 'gzip, deflate' }, 'SEC EDGAR');
}

// 1) 감시 대상: 활성 보통주(CS), 주요 거래소 (주 1회 갱신)
async function universe() {
  const c = cget('universe.json', 7); if (c) return c;
  let next = '/v3/reference/tickers?market=stocks&type=CS&active=true&limit=1000', out = [];
  while (next) {
    const j = await poly(next);
    out.push(...(j.results || []).filter(x => ['XNYS', 'XNAS', 'XASE', 'ARCX', 'BATS'].includes(x.primary_exchange)).map(x => ({ ticker: x.ticker, name: x.name, exchange: x.primary_exchange, cik: x.cik || null })));
    next = j.next_url ? j.next_url.replace(POLY, '').replace(/[?&]apiKey=[^&]*/, '') : null;
  }
  log(`보통주 ${out.length}종목`); cput('universe.json', out); return out;
}
// 2) 그룹 일봉(하루 1회 호출로 전 종목). 월 단위로 캐시를 새로 받아 분할·병합 수정치를 반영
async function grouped(day) {
  const key = `grouped/${new Date().toISOString().slice(0, 7)}/${day}.json`; const c = cget(key); if (c) return c;
  let j;
  // 무료 요금제는 미국 동부 날짜 기준 '오늘' 일봉을 거부(403 NOT_AUTHORIZED) → 아직 제공 전으로 보고 지연 처리
  try { j = await poly(`/v2/aggs/grouped/locale/us/market/stocks/${day}?adjusted=true`); }
  catch (e) { if (e.status === 403 && /today/i.test(e.message)) return []; throw e; }
  const rows = (j.results || []).map(b => [b.T, b.o, b.h, b.l, b.c, b.v, b.vw ?? null]);
  if (rows.length) cput(key, rows); return rows;
}
// 3) 업종: SEC 제출 정보의 SIC 코드 → 11개 업종 (30일 캐시)
function sicSector(s) {
  s = +s; if (!s) return '미분류';
  if ((s >= 1300 && s < 1400) || (s >= 2900 && s < 3000) || [4610, 4612, 4613, 4619, 4922, 4923, 5171, 5172].includes(s)) return '에너지';
  if ((s >= 2830 && s <= 2836) || (s >= 3841 && s <= 3851) || (s >= 8000 && s < 8100) || s === 8731 || s === 5122 || s === 6324) return '헬스케어';
  if ((s >= 3570 && s < 3580) || (s >= 3600 && s < 3700) || (s >= 7370 && s < 7380) || (s >= 3820 && s < 3830)) return '기술';
  if (s >= 4800 && s < 4900) return '통신';
  if (s >= 4900 && s < 5000) return '유틸리티';
  if (s === 6798 || (s >= 6500 && s < 6600)) return '부동산';
  if (s >= 6000 && s < 6800) return '금융';
  if ((s >= 2000 && s < 2200) || (s >= 5400 && s < 5500) || (s >= 2840 && s <= 2844) || s === 5141) return '필수소비재';
  if ((s >= 2200 && s < 2400) || (s >= 2500 && s < 2600) || (s >= 3710 && s <= 3716) || (s >= 3940 && s < 3950) || (s >= 5000 && s < 6000) || (s >= 7000 && s < 8000)) return '경기소비재';
  if ((s >= 1000 && s < 1500) || (s >= 2400 && s < 2500) || (s >= 2600 && s < 2700) || (s >= 2800 && s < 2900) || (s >= 3000 && s < 3400)) return '소재';
  return '산업재';
}
let secDown = null; // SEC가 거부하면 이후 SEC 호출은 건너뛰고 가격 기반 판단만 진행
async function cikMap() {
  const c = cget('sec-tickers.json', 30); if (c) return c;
  const old = cget('sec-tickers.json');
  try { return await cikMapFetch(); } catch (e) { secDown = e.message.slice(0, 160); log(`SEC 접근 실패 — 공시·업종 없이 진행: ${secDown}`); return old || {}; }
}
async function cikMapFetch() {
  const j = await sec(`${SECW}/files/company_tickers.json`); const m = {};
  for (const v of Object.values(j)) m[v.ticker.toUpperCase()] = v.cik_str;
  cput('sec-tickers.json', m); return m;
}
async function submissions(cik) { return sec(`${SEC}/submissions/CIK${String(cik).padStart(10, '0')}.json`); }
async function sectors(U, ciks) {
  const c = cget('sectors.json') || {}; let n = 0;
  for (const u of U) { const cik = u.cik || ciks[u.ticker]; if (!cik || c[u.ticker]) continue; if (secDown) break; try { const j = await submissions(cik); c[u.ticker] = { sic: j.sic, sector: sicSector(j.sic) }; } catch (e) { if (e.status === 403 || e.status === 401) { secDown = e.message.slice(0, 160); log(`SEC 접근 실패 — 업종 분류 중단: ${secDown}`); break; } c[u.ticker] = { sic: null, sector: '미분류' }; } if (++n % 200 === 0) { cput('sectors.json', c); log(`업종 분류 ${n}건`); } }
  cput('sectors.json', c); return c;
}
// 4) 공시: acceptanceDateTime = 최초 공개 시각. 8-K 항목으로 재료 유형 분류
function filingsFrom(j, cik) {
  const r = j.filings.recent, out = [];
  for (let i = 0; i < r.form.length && i < 200; i++) {
    const form = r.form[i], items = r.items?.[i] || '';
    let category = 'other', label = null;
    if (form === '8-K' || form === '6-K') {
      if (items.includes('2.02')) { category = 'other'; label = '실적 발표(상회·하회 본문 확인 필요)'; }
      else if (items.includes('1.01')) category = 'contract';
      else if (items.includes('3.01')) category = 'delisting_notice';
      else if (items.includes('3.02')) category = 'offering';
    } else if (/^(S-3|S-1|F-3|F-1)/.test(form)) category = 'shelf';
    else if (/^424B/.test(form)) category = 'offering';
    out.push({ form, category, label, items, ts: r.acceptanceDateTime[i], title: `${form}${items ? ` Item ${items}` : ''} ${r.primaryDocDescription?.[i] || ''}`.trim(), source: 'SEC EDGAR', url: `https://www.sec.gov/Archives/edgar/data/${cik}/${r.accessionNumber[i].replace(/-/g, '')}/${r.primaryDocument[i]}` });
  }
  return out.reverse();
}
// 5) 지수·업종 ETF 일봉
async function etfBars(t, from, to) { const j = await poly(`/v2/aggs/ticker/${t}/range/1/day/${from}/${to}?adjusted=true&limit=500`); return (j.results || []).map(b => ({ d: new Date(b.t + 12 * 3600e3).toISOString().slice(0, 10), c: b.c })); }
const toIdx = arr => { const o = {}; arr.forEach((b, i) => { if (i) { const ma = arr.slice(Math.max(0, i - 49), i + 1).reduce((s, x) => s + x.c, 0) / Math.min(50, i + 1); o[b.d] = { ret: Math.round((b.c / arr[i - 1].c - 1) * 1e4) / 1e4, aboveMA50: b.c > ma }; } }); return o; };

// 6) 뉴스·보도자료 (Massive /v2/reference/news): UTC 날짜 단위로 받아 지난 날짜는 캐시
async function newsDay(d, todayUtc) {
  const key = `news/${d}.json`; if (d < todayUtc) { const c = cget(key); if (c) return c; }
  const nd = new Date(Date.parse(d + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  let next = `/v2/reference/news?published_utc.gte=${d}T00:00:00Z&published_utc.lt=${nd}T00:00:00Z&order=asc&sort=published_utc&limit=1000`, out = [];
  for (let page = 0; next && page < 10; page++) {
    const j = await poly(next);
    out.push(...(j.results || []).map(a => ({ title: a.title, description: (a.description || '').slice(0, 400), published_utc: a.published_utc, tickers: a.tickers, publisher: { name: a.publisher?.name }, article_url: a.article_url })));
    next = j.next_url ? j.next_url.replace(POLY, '').replace(/[?&]apiKey=[^&]*/, '') : null;
  }
  if (d < todayUtc) cput(key, out); return out;
}
async function newsCatalysts(end) {
  const first = cal.tradingDaysBack(end, 4)[0], todayUtc = new Date().toISOString().slice(0, 10), arts = [];
  for (let t = Date.parse(first + 'T00:00:00Z') - 864e5; t <= Date.parse(todayUtc + 'T00:00:00Z'); t += 864e5) arts.push(...await newsDay(new Date(t).toISOString().slice(0, 10), todayUtc));
  log(`뉴스 ${arts.length}건 수집`); return NEWS.toCatalysts(arts);
}
// 7) 업종 대체 경로: SEC를 못 쓰면 종목 상세(sic_code)를 실행당 일부씩 받아 누적
async function detailSector(t) { const j = await poly(`/v3/reference/tickers/${encodeURIComponent(t)}`); const r = j.results || {}, sic = r.sic_code; return { sic: sic || null, sector: sicSector(sic), via: 'massive', shares: r.weighted_shares_outstanding || r.share_class_shares_outstanding || null, sharesAt: new Date().toISOString().slice(0, 10) }; }
// 시가총액: Nasdaq 종목 스크리너(키 불필요, 1회 호출로 전 종목) → 실패 시 Massive 종목 정보의 발행주식수로 보충
// 녹을 위험 보조 신호용: 특정 날짜 기준 발행주식수(영구 캐시), 장 마감 뒤 시간외(16:00–20:00 ET) 1분봉 요약
const ETF = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etMin = t => { const [h, m] = ETF.format(new Date(t)).split(':').map(Number); return h * 60 + m; };
async function sharesAt(T, d) {
  const k = `melt/shares/${T}/${d}.json`, c = cget(k); if (c) return c.shares;
  const r = (await poly(`/v3/reference/tickers/${encodeURIComponent(T)}?date=${d}`)).results || {};
  const s = r.weighted_shares_outstanding || r.share_class_shares_outstanding || null; cput(k, { shares: s }); return s;
}
async function afterHours(T, d) {
  const j = await poly(`/v2/aggs/ticker/${encodeURIComponent(T)}/range/1/minute/${d}/${d}?adjusted=true&sort=asc&limit=50000`);
  const A = (j.results || []).filter(b => { const m = etMin(b.t); return m >= 960 && m < 1200; });
  if (!A.length) return { n: 0 };
  const hi = A.reduce((p, x) => x.h > p.h ? x : p);
  return { n: A.length, high: hi.h, at: ETF.format(new Date(hi.t)), vol: A.reduce((s, x) => s + x.v, 0), last: A[A.length - 1].c };
}
async function meltExtras({ end, tickers, small, newsBy }) {
  let tClose = Date.parse(end + 'T20:00:00Z'); if (etMin(tClose) !== 960) tClose += 3600e3; // 16:00 ET (서머타임 보정)
  const day = T => { const B = tickers[T].bars, L = B[B.length - 1], P = B.slice(-21, -1), av = P.length ? P.reduce((a, b) => a + b.v, 0) / P.length : 0; return L.d === end && B.length > 1 ? { L, ret: L.c / B[B.length - 2].c - 1, rvol: av ? L.v / av : null } : null; };
  const S = Object.keys(tickers).filter(small).map(T => [T, day(T)]).filter(x => x[1]);
  const hot = x => (x[1].rvol || 0) + Math.abs(x[1].ret) * 20;
  // (1) 급등일(+20%·거래량 3배): 60거래일 새 발행주식수 변화
  const old = cal.tradingDaysBack(end, 61)[0]; let ns = 0, na = 0;
  for (const [T, x] of S.filter(x => x[1].ret >= 0.2 && (x[1].rvol == null || x[1].rvol >= 3)).sort((a, b) => b[1].ret - a[1].ret).slice(0, Number(process.env.MELT_SHARE_LOOKUPS || 8))) {
    try { const a = await sharesAt(T, old), b = await sharesAt(T, end); const m = tickers[T].meta.melt = tickers[T].meta.melt || {}; m.sharesOld = a; m.sharesNow = b; m.sharesRatio = a && b ? b / a : null; ns++; } catch (e) { if (e.status === 401 || e.status === 403) break; }
  }
  // (2) 오늘 움직인 소형주: 장 마감 뒤 시간외 급등 여부
  for (const [T, x] of S.filter(x => x[1].ret >= 0.05 || (x[1].rvol || 0) >= 2).sort((a, b) => hot(b) - hot(a)).slice(0, Number(process.env.MELT_AH_LOOKUPS || 12))) {
    try {
      const a = await afterHours(T, end); if (!a.n) continue;
      const news = (newsBy[T] || []).some(n => Date.parse(n.ts) >= tClose);
      const m = tickers[T].meta.melt = tickers[T].meta.melt || {};
      m.ah = { up: a.high / x.L.c - 1, high: a.high, at: a.at, last: a.last, vol: a.vol, volX: x.L.v ? a.vol / x.L.v : null, news }; na++;
    } catch (e) { if (e.status === 401 || e.status === 403) break; }
  }
  log(`녹을 위험 보조: 발행주식수 비교 ${ns}종목 · 시간외 확인 ${na}종목`);
}

// 시총(발행주식수) 출처: Nasdaq 스크리너. 전체 한 번에 받기 → 거래소별 나눠 받기 → 실패하면 7일 이내 캐시.
const NASDAQ_HDR = { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36', 'Accept': 'application/json, text/plain, */*', 'Accept-Language': 'en-US,en;q=0.9', 'Origin': 'https://www.nasdaq.com', 'Referer': 'https://www.nasdaq.com/' };
async function nasdaqRows(q, ms) {
  const r = await fetch(`https://api.nasdaq.com/api/screener/stocks?tableonly=true&download=true${q}`, { headers: NASDAQ_HDR, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return (await r.json())?.data?.rows || [];
}
function capsFrom(rows, out = {}) {
  for (const x of rows) { const cap = Number(String(x.marketCap || '').replace(/[,$]/g, '')), px = Number(String(x.lastsale || '').replace(/[,$]/g, '')); if (cap > 0 && px > 0) out[String(x.symbol).trim().replace('/', '.')] = Math.round(cap / px); }
  return out;
}
async function nasdaqCaps() {
  // 받은 시각을 파일 안에 저장 (캐시 복원 때 파일 수정 시각이 바뀌어 묵은 자료가 새것으로 보이는 문제 방지)
  const rd = () => { const j = cget('caps/nasdaq.json'); if (!j) return null; if (j.at && j.caps) return { caps: j.caps, age: (Date.now() - Date.parse(j.at)) / 864e5 }; return { caps: j, age: Math.max((Date.now() - fs.statSync(cfile('caps/nasdaq.json')).mtimeMs) / 864e5, Number(process.env.CAPS_LEGACY_AGE_DAYS || 6)) }; };
  const save = out => cput('caps/nasdaq.json', { at: new Date().toISOString(), caps: out });
  const c = rd(); if (c && c.age < 1) return { caps: c.caps, via: 'Nasdaq 스크리너', age: 0 };
  const errs = [], why = e => e.name === 'TimeoutError' ? '시간 초과' : e.message;
  try { const out = capsFrom(await nasdaqRows('', 60000)); if (Object.keys(out).length >= 1000) { save(out); return { caps: out, via: 'Nasdaq 스크리너', age: 0 }; } errs.push(`전체 응답 부족 ${Object.keys(out).length}종목`); }
  catch (e) { errs.push(`전체 ${why(e)}`); }
  const out = {}; let okEx = 0;
  for (const ex of ['nasdaq', 'nyse', 'amex']) { try { capsFrom(await nasdaqRows(`&exchange=${ex}`, 30000), out); okEx++; } catch (e) { errs.push(`${ex} ${why(e)}`); if (!okEx) break; } } // 첫 거래소부터 안 되면 나머지도 생략
  if (okEx === 3 && Object.keys(out).length >= 1000) { save(out); log(`시총 데이터: 거래소별로 나눠 받음 (${Object.keys(out).length}종목)`); return { caps: out, via: 'Nasdaq 스크리너', age: 0 }; }
  if (c && c.age <= Number(process.env.CAPS_MAX_AGE_DAYS || 30)) { const old = c.caps, age = Math.round(c.age); log(`시총 데이터 새로 받기 실패(${errs.join('; ')}) → ${age}일 전 캐시 사용`); return { caps: old, via: `Nasdaq 스크리너(${age}일 전 자료)`, age }; }
  throw new Error(`Nasdaq 스크리너 실패: ${errs.join('; ').slice(0, 200)}`);
}

async function collect({ end, cfg, portfolio, publicMode = false }) {
  // 공개 모드: 개인 종목을 우선 조회·포함하지 않는다(수집 단계부터 차단)
  if (publicMode && !VIS.isEmptyPortfolio(portfolio)) throw new Error('공개 모드 수집에 포트폴리오가 전달됨 — 중단');
  const days = cal.tradingDaysBack(end, HISTORY_DAYS);
  const U = await universe(); const byT = new Map(U.map(u => [u.ticker, u]));
  const bars = {}; let fetched = 0;
  for (const d of days) {
    const cached = !!cget(`grouped/${new Date().toISOString().slice(0, 7)}/${d}.json`);
    const g = await grouped(d); if (!cached) fetched++;
    if (d === end && !g.length) throw new DelayError(`${d} 정규장 최종 일봉이 아직 제공되지 않음`);
    for (const [T, o, h, l, c, v, vw] of g) if (byT.has(T)) (bars[T] = bars[T] || []).push({ d, o, h, l, c, v, vw: vw ?? (h + l + c) / 3 });
    if (!cached && fetched % 20 === 0) log(`일봉 ${fetched}일 수집 (${d})`);
  }
  const ciks = await cikMap(); const sec_ = await sectors(U.filter(u => bars[u.ticker]), ciks);
  const must = VIS.priorityTickers(portfolio, { publicMode });
  let newsBy = {}, newsDown = null;
  try { newsBy = await newsCatalysts(end); } catch (e) { newsDown = e.message.slice(0, 160); log(`뉴스 수집 실패: ${newsDown}`); }
  let social = {}, socialErr = null;
  try { social = await SOCIAL.apeWisdom(); cput(`social/${end}.json`, social); log(`레딧 언급 ${Object.keys(social).length}종목 (ApeWisdom)`); } catch (e) { socialErr = e.message.slice(0, 120); log(`레딧 언급 수집 실패: ${socialErr}`); }
  // 업종 미분류 보충: 보유·관심 → 오늘 거래량·등락 큰 순으로, 실행당 SECTOR_LOOKUPS(기본 40)건
  const isHot = T => { const B = bars[T]; if (!B || B[B.length - 1].d !== end) return 0; const L = B[B.length - 1], P = B.slice(-21, -1); const av = P.length ? P.reduce((a, b) => a + b.v, 0) / P.length : 0; return (must.has(T) ? 1e6 : 0) + (av ? L.v / av : 0) + Math.abs(B.length > 1 ? L.c / B[B.length - 2].c - 1 : 0) * 20; };
  const need = U.map(u => u.ticker).filter(T => bars[T] && (!sec_[T] || sec_[T].sector === '미분류' && !sec_[T].via)).map(T => [T, isHot(T)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.SECTOR_LOOKUPS || 40));
  let sx = 0; for (const [T] of need) { try { sec_[T] = await detailSector(T); sx++; } catch (e) { if (e.status === 401 || e.status === 403) break; } }
  // 소형주(시총 상한 이하): 발행주식수 확보 → 시총 = 종가 × 주식수
  const SC = cfg.smallcap && cfg.smallcap.enabled ? cfg.smallcap : null; const scMax = SC ? SC.maxMcapKrw / SC.krwPerUsd : 0;
  let caps = {}, capsVia = null, capsErr = null, capsAge = 0;
  if (SC) {
    try { ({ caps, via: capsVia, age: capsAge } = await nasdaqCaps()); } catch (e) { capsErr = e.message.slice(0, 120); log(`시총 데이터(Nasdaq) 실패: ${capsErr} → Massive 발행주식수로 보충`); }
    const fresh = T => sec_[T] && sec_[T].shares && sec_[T].sharesAt && (Date.now() - Date.parse(sec_[T].sharesAt)) / 864e5 < 60;
    // 시총이 작을 법한 종목(평균 거래대금 $5M 미만)부터, 오늘 움직인 순으로
    const dv20 = T => { const P = bars[T].slice(-21, -1); return P.length ? P.reduce((a, b) => a + (b.vw || b.c) * b.v, 0) / P.length : 0; };
    const want = U.map(u => u.ticker).filter(T => bars[T] && !caps[T] && !fresh(T) && bars[T][bars[T].length - 1].c >= SC.minPrice && dv20(T) < 5e6).map(T => [T, isHot(T)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.SMALLCAP_LOOKUPS || (capsVia ? 0 : 30)));
    let nx = 0; for (const [T] of want) { try { sec_[T] = await detailSector(T); nx++; sx++; } catch (e) { if (e.status === 401 || e.status === 403) break; } }
    if (nx) log(`발행주식수 보충 ${nx}건 (Massive 종목 정보)`);
    // 시총 자료가 2일 이상 묵었으면: 오늘 움직인 소형주 근처 종목(시총 상한 2배 이내)은 Massive 최신 주식수로 갱신 (희석으로 주식수가 늘었을 수 있음)
    if (capsVia && capsAge >= 2) {
      const recent = T => sec_[T] && sec_[T].shares && sec_[T].sharesAt && (Date.now() - Date.parse(sec_[T].sharesAt)) / 864e5 < 7;
      const near = U.map(u => u.ticker).filter(T => bars[T] && caps[T] && !recent(T) && bars[T][bars[T].length - 1].c * caps[T] <= 2 * scMax && bars[T][bars[T].length - 1].c >= SC.minPrice).map(T => [T, isHot(T)]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.SMALLCAP_REFRESH || 20));
      let rx = 0; for (const [T] of near) { try { sec_[T] = await detailSector(T); rx++; sx++; } catch (e) { if (e.status === 401 || e.status === 403) break; } }
      if (rx) log(`묵은 시총 자료 보정: 오늘 움직인 소형주 근처 ${rx}종목 주식수 갱신 (Massive)`);
    }
  }
  const recentM = T => sec_[T] && sec_[T].shares && sec_[T].sharesAt && (Date.now() - Date.parse(sec_[T].sharesAt)) / 864e5 < 7;
  const sharesOf = T => (capsAge >= 2 && recentM(T) ? sec_[T].shares : caps[T]) || (sec_[T] && sec_[T].shares) || null;
  if (sx) { cput('sectors.json', sec_); log(`업종 보충 ${sx}건 (Massive 종목 정보)`); }
  const tickers = {}; let hotN = 0, failN = 0, smallN = 0;
  for (const u of U) {
    const B = bars[u.ticker]; if (!B || !B.length) continue;
    const last = B[B.length - 1], sh = sharesOf(u.ticker), small = !!(SC && sh && last.c * sh <= scMax && last.c >= SC.minPrice);
    if (small) smallN++;
    if (last.c < cfg.universe.minPrice && !must.has(u.ticker) && !small) continue;
    const prev = B.slice(-21, -1), avgV = prev.length ? prev.reduce((s, b) => s + b.v, 0) / prev.length : 0;
    const ret = B.length > 1 ? last.c / B[B.length - 2].c - 1 : 0;
    // 상세 데이터(공시)는 후보·보유·관심 종목만: 거래량 1.5배 이상 또는 ±5% 이상
    const hot = must.has(u.ticker) || (last.d === end && (last.v >= 1.5 * avgV || Math.abs(ret) >= 0.05));
    const tk = { ticker: u.ticker, meta: { name: u.name, sector: sec_[u.ticker]?.sector || '미분류', exchange: u.exchange, type: 'CS', sharesOut: sh, social: social[u.ticker] || null }, bars: B, filings: [], quotes: {}, earnings: { dates: [], history: [], known: false }, dilution: null, sessions: {}, filingsOk: !hot ? true : undefined };
    if (hot) { hotN++; const cik = u.cik || ciks[u.ticker]; let secOk = false;
      if (!secDown && cik) try { tk.filings = filingsFrom(await submissions(cik), cik); secOk = true; } catch (e) { if (e.status === 403 || e.status === 401) secDown = e.message.slice(0, 160); }
      const nw = newsBy[u.ticker] || []; tk.filings = [...tk.filings, ...nw].sort((a, b) => a.ts.localeCompare(b.ts));
      tk.filingsOk = secOk || !newsDown; if (!tk.filingsOk) failN++; }
    if (hot && process.env.POLYGON_NBBO === '1') { try { const q = (await poly(`/v2/last/nbbo/${u.ticker}`)).results; if (q?.P && q?.p) tk.quotes[end] = { spreadPct: Math.round((q.P - q.p) / ((q.P + q.p) / 2) * 1e4) / 100 }; } catch { } }
    tickers[u.ticker] = tk;
  }
  if (SC) { try { await meltExtras({ end, tickers, newsBy, small: T => { const t = tickers[T], L = t.bars[t.bars.length - 1]; return t.meta.sharesOut && L.c * t.meta.sharesOut <= scMax && L.c >= SC.minPrice; } }); } catch (e) { log(`녹을 위험 보조 신호 실패: ${e.message.slice(0, 120)}`); } }
  log(`후보 ${hotN}종목 공시·뉴스 조회 (재료 미확보 ${failN})${SC ? ` · 소형주(시총 ≤ $${(scMax / 1e6).toFixed(0)}M) ${smallN}종목 — 시총 출처 ${capsVia || 'Massive 발행주식수(일부)'}` : ''}`);
  const from = days[0]; const sector = {};
  for (const [k, t] of Object.entries(SECTOR_ETF)) sector[k] = toIdx(await etfBars(t, from, end));
  const index = toIdx(await etfBars('SPY', from, end));
  cput('etf.json', { from, end, index, sector });
  return { meta: { source: `Massive(구 Polygon.io) 그룹 일봉 · ${secDown ? '' : 'SEC EDGAR · '}Massive 뉴스`, delay: '종가 기준(EOD) — 무료 요금제', providerNote: null, filingSource: secDown ? 'Massive 뉴스·보도자료 (published_utc)' : 'SEC EDGAR (acceptanceDateTime) + Massive 뉴스', limits: '실적 일정·거래정지·호가는 무료 요금제에서 미확보 → 미확인으로 표시. 상장폐지 종목 미포함(생존 편향). 뉴스 재료는 제목 기준 자동 분류 — 원문 확인 필요.' + (secDown && !newsDown ? ' 오늘 SEC 공시는 접속 거부로 미수집 → 뉴스·보도자료로 대체(증권신고서 원문 미확인).' : '') + (secDown && newsDown ? ' 오늘 SEC 공시와 뉴스 모두 수집 실패 → 재료 근거 미확인(해당 종목 판단 보류).' : '') + (SC ? ` 시가총액은 ${capsVia ? `${capsVia} 발행주식수 × 종가(근사)${capsAge >= 2 ? ' — 오늘 움직인 소형주 근처 종목은 Massive 최신 주식수로 갱신' : ''}` : 'Massive 발행주식수 × 종가 — 오늘 움직인 일부 종목만 확보, 소형주 누락 가능'}.` : ''), socialSource: socialErr ? null : 'ApeWisdom(레딧 주식 게시판 언급 집계)', socialError: socialErr, capsSource: SC ? (capsVia || 'Massive 발행주식수(일부 종목만)') : null, capsError: capsErr, smallN, secError: secDown && newsDown ? `${secDown} / 뉴스: ${newsDown}` : null, secNote: secDown, newsError: newsDown }, days, tickers, index, indexName: 'SPY', sector, sectorEtf: SECTOR_ETF };
}
// 검증용: 캐시에 쌓인 일봉만으로 데이터 구성(공시·뉴스 없음). 유동성 낮은 종목은 제외해 메모리 절약
async function loadCached({ minPrice = 2, minDollarVol = 1e6, minBars = 120 } = {}) {
  const U = cget('universe.json'); if (!U) throw new Error('캐시에 universe.json 없음 — 일일 실행을 먼저 한 번 완료해야 함');
  const gdir = cfile('grouped'); const months = fs.existsSync(gdir) ? fs.readdirSync(gdir).sort() : [];
  const files = {}; for (const m of months) for (const f of fs.readdirSync(path.join(gdir, m))) files[f.slice(0, 10)] = path.join(gdir, m, f); // 같은 날짜는 최신 월 캐시 우선
  const days = Object.keys(files).filter(d => cal.isTradingDay(d)).sort(); if (days.length < 150) throw new Error(`캐시 일봉 ${days.length}일 — 검증에 부족`);
  const byT = new Map(U.map(u => [u.ticker, u])), bars = {};
  for (const d of days) for (const [T, o, h, l, c, v, vw] of JSON.parse(fs.readFileSync(files[d]))) if (byT.has(T)) (bars[T] = bars[T] || []).push({ d, o, h, l, c, v, vw: vw ?? (h + l + c) / 3 });
  const sec_ = cget('sectors.json') || {}, tickers = {};
  for (const [T, B] of Object.entries(bars)) {
    if (B.length < minBars) continue; const L = B.slice(-60); const dv = L.reduce((a, b) => a + b.c * b.v, 0) / L.length;
    if (B[B.length - 1].c < minPrice || dv < minDollarVol) continue;
    tickers[T] = { ticker: T, meta: { name: byT.get(T).name, sector: sec_[T]?.sector || '미분류', exchange: byT.get(T).exchange, type: 'CS', sharesOut: null }, bars: B, filings: [], quotes: {}, earnings: { dates: [], history: [], known: false }, dilution: null, sessions: {} };
  }
  let etf = cget('etf.json'); const end = days[days.length - 1];
  if (!etf || etf.end < end || etf.from > days[0]) { const sector = {}; for (const [k, t] of Object.entries(SECTOR_ETF)) sector[k] = toIdx(await etfBars(t, days[0], end)); etf = { from: days[0], end, index: toIdx(await etfBars('SPY', days[0], end)), sector }; cput('etf.json', etf); }
  return { meta: { source: `실데이터 캐시: Massive 그룹 일봉 ${days[0]}~${end} (공시·뉴스 없음, 상장폐지 종목 미포함)`, limits: '생존 편향: 현재 상장 종목만 포함' }, days, tickers, index: etf.index, indexName: 'SPY', sector: etf.sector, sectorEtf: SECTOR_ETF };
}
module.exports = { loadCached, collect, DelayError, sicSector, CACHE };
