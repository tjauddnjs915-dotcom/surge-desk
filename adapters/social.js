// 레딧 언급 수: ApeWisdom 공개 API(키 불필요). r/wallstreetbets·r/pennystocks·r/stocks 등 주식 게시판의 티커 언급을 24시간 단위로 집계.
// 반환: { 티커: { mentions, mentions24, rank, rank24, upvotes } }  (mentions24·rank24 = 24시간 전 값)
'use strict';
const URL = 'https://apewisdom.io/api/v1.0/filter/all-stocks/page/';
const num = x => x == null || x === '' ? null : Number(x);
async function apeWisdom({ maxPages = 10 } = {}) {
  const out = {};
  for (let p = 1; p <= maxPages; p++) {
    const r = await fetch(URL + p, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; surge-desk/1.0)', Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) { if (p === 1) throw new Error(`ApeWisdom HTTP ${r.status}`); break; }
    const j = await r.json();
    for (const x of j.results || []) out[String(x.ticker).toUpperCase()] = { mentions: num(x.mentions) || 0, mentions24: num(x.mentions_24h_ago), rank: num(x.rank), rank24: num(x.rank_24h_ago), upvotes: num(x.upvotes) };
    if (!j.pages || p >= j.pages) break;
    await new Promise(r => setTimeout(r, 800));
  }
  if (!Object.keys(out).length) throw new Error('ApeWisdom 응답 비어 있음');
  return out;
}
module.exports = { apeWisdom };
