// 실데이터 어댑터 (Polygon 호환 REST + SEC EDGAR). 이 저장소의 작성 환경에서는 해당 호스트가 차단돼 실행 검증하지 못했다.
// 필요 환경변수: POLYGON_API_KEY, SEC_USER_AGENT("회사명 연락처" 형식 — SEC 요구사항), EARNINGS_API_KEY(선택)
// 반환 형식은 adapters/demo.js 와 같다: { meta, days, tickers{t:{ticker,meta,bars,filings,quotes,earnings,dilution,sessions}}, index, sector, sectorEtf }
'use strict';
const cal = require('../engine/calendar');
const POLY = 'https://api.polygon.io', SEC = 'https://data.sec.gov';
const SECTOR_ETF = { '기술': 'XLK', '헬스케어': 'XLV', '에너지': 'XLE', '산업재': 'XLI', '금융': 'XLF', '경기소비재': 'XLY', '필수소비재': 'XLP', '유틸리티': 'XLU', '소재': 'XLB', '부동산': 'XLRE', '통신': 'XLC' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, headers = {}, tries = 4) {
  for (let k = 0; k < tries; k++) {
    const r = await fetch(url, { headers }); if (r.ok) return r.json();
    if (r.status === 429 || r.status >= 500) { await sleep(1000 * 2 ** k); continue; }
    throw new Error(`${new URL(url).host} HTTP ${r.status}`);
  }
  throw new Error(`${new URL(url).host} 재시도 실패`);
}
const pk = () => { const k = process.env.POLYGON_API_KEY; if (!k) throw new Error('POLYGON_API_KEY 없음'); return k; };

// 1) 감시 대상: 활성 보통주(CS), 주요 거래소. ETF·ADR·우선주·워런트·유닛·권리는 type 으로 제외
async function universe() {
  let url = `${POLY}/v3/reference/tickers?market=stocks&type=CS&active=true&limit=1000&apiKey=${pk()}`, out = [];
  while (url) { const j = await get(url); out.push(...j.results.filter(x => ['XNYS', 'XNAS', 'XASE', 'ARCX', 'BATS'].includes(x.primary_exchange))); url = j.next_url ? `${j.next_url}&apiKey=${pk()}` : null; }
  return out;
}
// 2) 일봉: 거래일별 전 종목 그룹 일봉(1회 호출/일). 수정주가(adjusted=true)
async function grouped(day) { const j = await get(`${POLY}/v2/aggs/grouped/locale/us/market/stocks/${day}?adjusted=true&apiKey=${pk()}`); return j.results || []; }
// 3) EDGAR 공시: acceptanceDateTime = 최초 공개 시각
async function filings(cik) {
  const ua = process.env.SEC_USER_AGENT; if (!ua) throw new Error('SEC_USER_AGENT 없음');
  const j = await get(`${SEC}/submissions/CIK${String(cik).padStart(10, '0')}.json`, { 'User-Agent': ua });
  const r = j.filings.recent, out = [];
  for (let i = 0; i < r.form.length; i++) {
    const form = r.form[i], items = r.items?.[i] || '';
    const category = form === '8-K' ? (items.includes('2.02') ? 'earnings_beat_or_miss' : items.includes('1.01') ? 'contract' : items.includes('3.01') ? 'delisting_notice' : items.includes('3.03') && /split/i.test(r.primaryDocDescription?.[i] || '') ? 'reverse_split' : 'other')
      : /^S-3|^S-1|^F-3/.test(form) ? 'shelf' : /^424B/.test(form) ? 'offering' : 'other';
    out.push({ form, category, items, ts: r.acceptanceDateTime[i], title: r.primaryDocDescription?.[i] || form, source: 'SEC EDGAR', url: `https://www.sec.gov/Archives/edgar/data/${cik}/${r.accessionNumber[i].replace(/-/g, '')}/${r.primaryDocument[i]}` });
  }
  // 8-K Item 2.02 의 실적 상회/하회·가이던스 변화는 본문 분류가 필요 — 미분류 시 polarity 0(재료 확인 필요)로 남긴다
  return out.map(x => x.category === 'earnings_beat_or_miss' ? { ...x, category: 'other', label: '실적 발표(내용 확인 필요)' } : x);
}
// 4) 호가 스프레드: 마지막 NBBO (플랜에 따라 미제공 → null = '미확인')
async function spread(t) { try { const j = await get(`${POLY}/v2/last/nbbo/${t}?apiKey=${pk()}`); const q = j.results; return q && q.P && q.p ? Math.round((q.P - q.p) / ((q.P + q.p) / 2) * 1e4) / 100 : null; } catch { return null; } }

async function collect({ end, cfg, portfolio }) {
  const days = cal.tradingDaysBack(end, 300);
  const U = await universe(); const want = new Set(U.map(x => x.ticker));
  const bars = {};
  for (const d of days) { const g = await grouped(d); if (d === end && !g.length) throw new Error(`${d} 최종 일봉 미도착`); for (const b of g) if (want.has(b.T)) (bars[b.T] = bars[b.T] || []).push({ d, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v, vw: b.vw }); }
  // 유동성 1차 필터 후 상세 데이터는 후보·보유·관심 종목에만 요청
  const must = new Set([...(portfolio.holdings || []).map(h => h.ticker), ...(portfolio.watchlist || [])]);
  const tickers = {};
  for (const u of U) {
    const B = bars[u.ticker]; if (!B || !B.length) continue;
    const last = B[B.length - 1]; const avgDV = B.slice(-21, -1).reduce((s, b) => s + b.vw * b.v, 0) / Math.max(1, Math.min(20, B.length - 1));
    const prevV = B.slice(-21, -1).reduce((s, b) => s + b.v, 0) / 20;
    const hot = last.v >= cfg.detect.rvolMin * 0.75 * prevV || must.has(u.ticker);
    if (last.c < cfg.universe.minPrice && !must.has(u.ticker)) continue;
    tickers[u.ticker] = { ticker: u.ticker, meta: { name: u.name, sector: u.sic_description || '미분류', exchange: u.primary_exchange, type: u.type, sharesOut: u.share_class_shares_outstanding || null }, bars: B, filings: [], quotes: {}, earnings: { dates: [], history: [] }, dilution: null, sessions: {}, filingsOk: true };
    if (hot) {
      try { tickers[u.ticker].filings = u.cik ? await filings(u.cik) : []; } catch (e) { tickers[u.ticker].filingsOk = false; }
      tickers[u.ticker].quotes[end] = { spreadPct: await spread(u.ticker), halted: false };
    }
  }
  // 업종 분류: SIC 설명을 11개 업종으로 매핑하는 표(config/sector-map.json)를 두고 사용. 지수·업종 ETF 일봉도 grouped 에서 가져온다.
  const etf = async t => { const j = await get(`${POLY}/v2/aggs/ticker/${t}/range/1/day/${days[0]}/${end}?adjusted=true&apiKey=${pk()}`); return j.results.map(b => ({ d: new Date(b.t).toISOString().slice(0, 10), c: b.c })); };
  const toIdx = arr => { const o = {}; arr.forEach((b, i) => { if (i) { const ma = arr.slice(Math.max(0, i - 49), i + 1).reduce((s, x) => s + x.c, 0) / Math.min(50, i + 1); o[b.d] = { ret: b.c / arr[i - 1].c - 1, aboveMA50: b.c > ma }; } }); return o; };
  const sector = {}; for (const [k, t] of Object.entries(SECTOR_ETF)) sector[k] = toIdx(await etf(t));
  return { meta: { source: 'Polygon 집계 API · SEC EDGAR', delay: '종가 기준(EOD)', providerNote: null, filingSource: 'SEC EDGAR' }, days, tickers, index: toIdx(await etf('SPY')), indexName: 'SPY', sector, sectorEtf: SECTOR_ETF };
}
module.exports = { collect };
