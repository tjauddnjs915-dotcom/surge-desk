// 뉴스·보도자료 → 재료(카탈리스트) 변환. SEC 공시를 받지 못할 때의 대체 출처이자 보조 출처.
// 입력: Massive(구 Polygon) /v2/reference/news 기사 { title, description, published_utc, tickers, publisher:{name}, article_url }
// 원칙: 최초 공개 시각 = 같은 종목·같은 유형 기사 중 가장 이른 published_utc. 18시간 넘게 지나 다시 나온 같은 유형 기사는 재유통.
const RULES = [
  ['regulatory_reject', /complete response letter|\bCRL\b|(FDA|EMA|regulator)\S*.{0,40}\b(rejects?|declines?|refuses?|denies?)/i],
  ['regulatory_approval', /(FDA|EMA|regulator)\S*.{0,40}\b(approv|clear|grants?)|\b(receives?|wins?|granted|secures?)\b.{0,30}\b(FDA|EMA|CE mark)\b.{0,25}(approval|clearance)/i],
  ['atm', /at[- ]the[- ]market|\bATM (program|offering|facility)|equity distribution agreement/i],
  ['offering', /\b(pric(es|ed|ing)|announces?|launch(es)?|upsized?|closes?|closing of)\b.{0,60}\b(offering|placement)\b|registered direct|private placement|\bPIPE\b financing/i],
  ['shelf', /\b(mixed )?shelf\b|\bS-3\b|\bF-3\b/i],
  ['reverse_split', /reverse (stock |share )?split/i],
  ['delisting_notice', /\b(nasdaq|nyse)\b.{0,50}\b(notice|notification|deficiency|non-?compliance)|minimum bid|\bdelist/i],
  ['guidance_cut', /\b(cuts?|lowers?|slashes?|reduces?|trims?|withdraws?)\b.{0,35}\b(guidance|outlook|forecast)/i],
  ['guidance_raise', /\b(raises?|boosts?|lifts?|increases?|ups|hikes?)\b.{0,35}\b(guidance|outlook|forecast)/i],
  ['earnings_miss', /\b(miss(es|ed)?|falls? short|below|lags?)\b.{0,40}\b(estimates?|expectations|consensus)/i],
  ['earnings_beat', /\b(beats?|tops?|exceeds?|surpass(es)?|above)\b.{0,40}\b(estimates?|expectations|consensus)/i],
  ['contract', /\b(award(ed|s)?|wins?|won|secures?|signs?|lands?|receives?)\b.{0,50}\b(contract|order|agreement|deal|award)s?\b|purchase order|supply agreement|strategic partnership/i],
];
const RUMOR = /\breportedly\b|\bsources? (say|said|familiar)|people familiar|\bin talks\b|\bexploring (a )?sale|\bconsidering (a )?sale|\brumou?r|\bspeculat|takeover (interest|bid) report|\baccording to (a )?(report|bloomberg|reuters)/i;
const EARN = /\b(reports?|announces?|posts?)\b.{0,40}\b(results|earnings|quarter)\b|\bQ[1-4]\b.{0,20}(results|earnings)/i;

function classify(text) {
  for (const [cat, re] of RULES) if (re.test(text)) return cat;
  return EARN.test(text) ? 'earnings' : 'other';
}
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'for', 'and', 'in', 'on', 'with', 'its', 'inc', 'corp', 'co', 'ltd', 'announces', 'shares', 'stock']);
const words = t => new Set(t.toLowerCase().replace(/[^a-z0-9$ ]/g, ' ').split(/\s+/).filter(w => w.length > 1 && !STOP.has(w)));
const similar = (a, b) => { const A = words(a), B = words(b); let n = 0; for (const w of A) if (B.has(w)) n++; return n / Math.max(1, Math.min(A.size, B.size)); };
const LABEL = { contract: '계약 체결 보도', offering: '증자 보도', shelf: '발행 등록 보도', atm: 'ATM 프로그램 보도', regulatory_approval: '규제 승인 보도', regulatory_reject: '규제 불허 보도', guidance_raise: '가이던스 상향 보도', guidance_cut: '가이던스 하향 보도', earnings_beat: '실적 상회 보도', earnings_miss: '실적 하회 보도', reverse_split: '역분할 보도', delisting_notice: '상장유지 미달 통지 보도', other: '기타 보도' };
const FORM = { offering: 'NEWS', shelf: 'NEWS', atm: 'NEWS' };

// articles → { [ticker]: catalyst[] } (공시와 같은 모양)
function toCatalysts(articles, { maxTickers = 3 } = {}) {
  const by = {};
  const sorted = [...articles].filter(a => a && a.published_utc && a.title).sort((a, b) => a.published_utc.localeCompare(b.published_utc));
  for (const a of sorted) {
    const tks = (a.tickers || []).filter(t => /^[A-Z.]{1,6}$/.test(t));
    if (!tks.length || tks.length > maxTickers) continue; // 여러 종목을 묶은 시황 기사는 제외
    const text = `${a.title} ${a.description || ''}`.slice(0, 600);
    let cat = classify(a.title); if (cat === 'other') cat = classify(text);
    const rumor = RUMOR.test(a.title);
    for (const t of tks) {
      const list = by[t] = by[t] || [];
      const kind = cat === 'earnings' ? 'other' : cat;
      const prev = list.find(x => x.kind0 === cat && cat !== 'other' && similar(x.title0, a.title) >= ((Date.parse(a.published_utc) - Date.parse(x.ts)) / 3600e3 < 18 ? 0.35 : 0.5));
      const ts = a.published_utc.replace(/\.\d+Z$/, 'Z');
      if (prev) {
        const gapH = (Date.parse(ts) - Date.parse(prev.ts)) / 3600e3;
        if (gapH < 18) { prev.sources++; continue; } // 같은 소식의 동시 보도: 최초 공개 기사 하나만 유지
        list.push(mk(a, t, kind, cat, ts, rumor, true, prev.ts)); continue;
      }
      list.push(mk(a, t, kind, cat, ts, rumor, false, null));
    }
  }
  for (const t in by) by[t] = by[t].map(({ kind0, title0, sources, ...x }) => ({ ...x, title: sources > 1 ? `${x.title} (외 ${sources - 1}건 보도)` : x.title }));
  return by;
}
function mk(a, t, kind, cat, ts, rumor, recirculated, firstTs) {
  return { form: FORM[kind] || 'NEWS', category: kind, kind0: cat, title0: a.title, sources: 1, label: cat === 'earnings' ? '실적 발표 보도(상회·하회 본문 확인 필요)' : (LABEL[kind] || null),
    ts, firstTs, rumor, recirculated, title: a.title.slice(0, 160), source: `${a.publisher?.name || '뉴스'} (Massive 뉴스)`, url: a.article_url || null };
}
module.exports = { classify, toCatalysts, RUMOR };
