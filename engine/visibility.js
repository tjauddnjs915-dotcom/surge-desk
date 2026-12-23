// 공개/개인 데이터 분리 규칙 (한 곳에서 관리)
//  - 공개 모드(--public): 보유·관심 종목은 어떤 경로로 들어와도 빈 값으로 강제한다.
//  - 공개 산출물(스냅샷·DB·보고)은 visibility === 'public' 표시와 빈 포트폴리오를 갖춰야 하며, 아니면 저장·발행하지 않는다.
'use strict';
const PUBLIC = 'public', PRIVATE = 'private';
const emptyPortfolio = () => ({ holdings: [], watchlist: [] });
const isEmptyPortfolio = p => !p || ((!p.holdings || p.holdings.length === 0) && (!p.watchlist || p.watchlist.length === 0));
// 데이터 수집 단계의 우선 조회 대상. 공개 모드에서는 포트폴리오가 무엇이든 빈 집합.
function priorityTickers(portfolio, { publicMode } = {}) {
  if (publicMode) return new Set();
  return new Set([...((portfolio && portfolio.holdings) || []).map(h => h.ticker), ...((portfolio && portfolio.watchlist) || [])]);
}
// 공개 스냅샷 검증: 위반 사항 목록(비어 있으면 통과). 위반 내용에는 종목명을 넣지 않는다(로그 공개 대비).
function publicViolations(snap) {
  const v = [];
  if (!snap || typeof snap !== 'object') return ['스냅샷 없음'];
  if (snap.visibility !== PUBLIC) v.push(`공개용 표시 없음(visibility=${snap.visibility === undefined ? '없음' : JSON.stringify(snap.visibility)})`);
  if (!isEmptyPortfolio(snap.portfolio)) v.push('포트폴리오가 비어 있지 않음');
  const rows = snap.rows || [];
  const h = rows.filter(r => r.held).length, w = rows.filter(r => r.watch).length;
  if (h) v.push(`보유 표시 행 ${h}개`);
  if (w) v.push(`관심 표시 행 ${w}개`);
  const HELD_ONLY = new Set(['보유', '비중 축소 검토', '매도 검토']);
  const hv = rows.filter(r => r.e && HELD_ONLY.has(r.e.verdict)).length;
  if (hv) v.push(`보유 전용 판정 행 ${hv}개`);
  return v;
}
module.exports = { PUBLIC, PRIVATE, emptyPortfolio, isEmptyPortfolio, priorityTickers, publicViolations };
