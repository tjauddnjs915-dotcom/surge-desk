// 소형주 '녹을 위험' 표시: 급등일(+20% 이상·거래량 3배 이상) 장 마감 정보만으로 다음 날 녹는 날(갭 −15% 이하 또는 −25% 이하) 가능성을 3단계로.
// 기준은 reports/daytrade.md 연구에서 앞·뒤 기간 모두 같은 방향으로 갈린 특징(임계값은 반올림한 고정값).
'use strict';
function meltRisk({ ret, fade, vwapPos, turnover, rvol }, { minRet = 0.2 } = {}) {
  if (ret == null || ret < minRet || (rvol != null && rvol < 3)) return null; // 급등일이 아니면 해당 없음
  const flags = [];
  if (ret >= 0.5) flags.push('하루 +50% 이상');
  if (fade != null && fade <= -0.22) flags.push('고가 대비 22% 이상 밀려 마감');
  if (vwapPos != null && vwapPos <= -0.08) flags.push('종가가 VWAP보다 8% 이상 아래');
  if (turnover != null && turnover >= 10) flags.push('거래대금이 시총의 10배 이상');
  const safe = ret <= 0.35 && fade != null && fade >= -0.12 && vwapPos != null && vwapPos >= 0 && turnover != null && turnover <= 5;
  return { level: flags.length >= 2 ? '높음' : safe ? '낮음' : '보통', flags };
}
module.exports = { meltRisk };
