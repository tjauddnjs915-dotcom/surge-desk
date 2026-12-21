// 소형주 '녹을 위험' 표시: 급등일(+20% 이상·거래량 3배 이상) 장 마감 정보만으로 다음 날 녹는 날(갭 −15% 이하 또는 −25% 이하) 가능성을 3단계로.
// 기준은 reports/daytrade.md 연구에서 앞·뒤 기간 모두 같은 방향으로 갈린 특징(임계값은 반올림한 고정값).
'use strict';
// 보조 신호 2개 (선택 입력):
//  - sharesRatio: 60거래일 새 발행주식수 배율. 급등일에 1.5배 이상이면 '높음' (reports/dilution.md: 앞·뒤 기간 모두 녹는 비율이 나머지의 약 2배)
//  - ahUp/ahNews: 장 마감 뒤 시간외 고점의 종가 대비 상승률과 그 사이 뉴스 유무. 뉴스 없이 +30% 이상이면 급등일이 아니어도 '높음'
//    (NXL 2026-12-16 사후 분석에서 나온 모양 — 아직 여러 건으로 검증 전)
function meltRisk({ ret, fade, vwapPos, turnover, rvol, sharesRatio, ahUp, ahNews }, { minRet = 0.2 } = {}) {
  const surge = !(ret == null || ret < minRet || (rvol != null && rvol < 3));
  const ahPump = ahUp != null && ahUp >= 0.3 && !ahNews;
  if (!surge && !ahPump) return null; // 급등일도 시간외 급등도 아니면 해당 없음
  const dil = surge && sharesRatio != null && sharesRatio >= 1.5;
  const flags = [];
  if (surge && ret >= 0.5) flags.push('하루 +50% 이상');
  if (surge && fade != null && fade <= -0.22) flags.push('고가 대비 22% 이상 밀려 마감');
  if (surge && vwapPos != null && vwapPos <= -0.08) flags.push('종가가 VWAP보다 8% 이상 아래');
  if (surge && turnover != null && turnover >= 10) flags.push('거래대금이 시총의 10배 이상');
  if (dil) flags.push(`60거래일 새 주식수 +${Math.round((sharesRatio - 1) * 100)}%`);
  if (ahPump) flags.push(`장 마감 뒤 시간외 +${Math.round(ahUp * 100)}% 급등 (뉴스 없음)`);
  if (!surge) return { level: '높음', flags, surge, dil, ahPump };
  const safe0 = ret <= 0.35 && fade != null && fade >= -0.12 && vwapPos != null && vwapPos >= 0 && turnover != null && turnover <= 5, safe = safe0 && !dil && !ahPump;
  const base = [ret >= 0.5, fade != null && fade <= -0.22, vwapPos != null && vwapPos <= -0.08, turnover != null && turnover >= 10].filter(Boolean).length;
  return { level: base >= 2 || dil || ahPump ? '높음' : safe ? '낮음' : '보통', flags, surge, dil, ahPump, base: base >= 2 ? '높음' : safe0 ? '낮음' : '보통' };
}
module.exports = { meltRisk };
