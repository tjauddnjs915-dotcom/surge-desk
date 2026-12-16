// '작업 의심' 표시(소형주): 세력·홍보성 펌핑에서 흔한 모양을 일봉·뉴스·레딧 언급으로 점검. 매수 신호가 아니라 감시 표시.
// 검증 상태: 가격 쪽 항목은 reports/daytrade.md, 레딧 항목은 기록을 쌓는 중(과거 이력 없음).
'use strict';
function pumpSuspect(f) {
  const items = [], s = f.social;
  // ① 레딧 언급 급증: 10건 이상이면서 24시간 전의 3배 이상(또는 새로 등장)
  if (s && s.mentions >= 10 && (s.mentions24 == null || s.mentions >= 3 * Math.max(1, s.mentions24))) items.push({ k: 'reddit', t: `레딧 언급 ${s.mentions}건 (24시간 전 ${s.mentions24 ?? 0}건)` });
  // ② 재료 없는 급등: +15% 이상·거래량 3배 이상인데 최근 3거래일 뉴스·공시 없음(수집 성공한 경우만)
  if (f.ret1 >= 0.15 && f.rvol >= 3 && f.filingsOk !== false && !(f.catalysts || []).length) items.push({ k: 'nonews', t: `재료 없는 급등 (+${Math.round(f.ret1 * 100)}%, 거래량 ${f.rvol}배, 최근 뉴스 없음)` });
  // ③ 반복 급등: 직전 20거래일 안에 +20% 이상 급등이 또 있었음
  if (f.spikes20 >= 1) items.push({ k: 'repeat', t: `20일 안에 +20% 급등 ${f.spikes20}번 더` });
  // ④ 박스권 매집 흔적 4/6 이상
  if (f.accum && f.accum.flat && f.accum.score >= 4) items.push({ k: 'accum', t: `박스권 매집 흔적 ${f.accum.score}/6` });
  // ⑤ 보도자료 몰림: 최근 3거래일 보도 3건 이상(홍보성 보도 반복)
  if ((f.catalysts || []).length >= 3) items.push({ k: 'pr', t: `최근 3거래일 보도 ${f.catalysts.length}건` });
  // ⑥ 초소형: 시총 $15M(약 220억원) 이하 — 적은 돈으로 가격이 움직임
  if (f.marketCap != null && f.marketCap <= 15e6) items.push({ k: 'tiny', t: `초소형 (시총 $${(f.marketCap / 1e6).toFixed(1)}M)` });
  // 오늘 나타난 신호(레딧 급증·재료 없는 급등·매집 흔적·보도 몰림)가 1개 이상 + 전체 2개 이상. 반복 급등·초소형만으로는 해당 안 됨(검증에서 차이 없음)
  const today = items.filter(x => ['reddit', 'nonews', 'accum', 'pr'].includes(x.k)).length;
  return { score: items.length, items, suspect: today >= 1 && items.length >= 2, reddit: items.some(x => x.k === 'reddit') };
}
module.exports = { pumpSuspect };
