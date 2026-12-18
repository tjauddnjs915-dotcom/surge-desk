// 판정 엔진: 특징(features) + 설정(cfg) + 보유 정보 → 포착 유형·신호 강도·4대 근거·판정·행동 조건.
// Node 파이프라인과 대시보드(브라우저)가 같은 파일을 사용한다.
(function (root, factory) { if (typeof module === 'object' && module.exports) module.exports = factory(); else root.Decide = factory(); })(this, function () {
  'use strict';
  const pct = (x, d = 1) => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}%`;
  const px = x => x == null ? '—' : `$${x >= 100 ? x.toFixed(1) : x.toFixed(2)}`;
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const P = ['market', 'price', 'fund', 'risk'];
  const PLABEL = { market: '시장·업종', price: '가격·거래', fund: '실적·공시', risk: '체결·위험' };

  function classify(f, c) {
    const D = c.detect, F = c.features, out = { category: null, triggers: [] };
    if (f.stale || f.ret1 == null) return out;
    if (f.insufficient) { if (f.ret1 >= D.surgeRetMin) { out.category = '당일 급등'; out.triggers.push(`등락률 ${pct(f.ret1)} — 거래 이력 ${f.history}일로 상대거래량 판정 보류`); } return out; }
    const volHit = f.rvol >= D.rvolMin || (F.zscore && f.volZ >= 3);
    // 업종 대비 강도 사용 시: 업종 전체가 같이 움직인 경우(고유 초과수익 ≤ 0)는 포착하지 않음
    const sectorWide = F.sectorRS && f.excessSec != null && f.excessSec <= 0 && f.ret1 > 0;
    if (f.rvol >= D.rvolMin) out.triggers.push(`거래량 ${f.rvol}배 (20일 평균 대비, 기준 ${D.rvolMin}배)`);
    else if (F.zscore && f.volZ >= 3) out.triggers.push(`거래량 Z ${f.volZ} (보조 지표)`);
    const accOk = !!(F.accumulation && f.accum && f.accum.flat && f.accum.score >= (D.accumMin || 4));
    const fading = F.holdQuality && f.clv < 0.3 && f.fadeFromHigh <= -0.08;
    if (volHit && f.ret1 >= D.surgeRetMin && fading) { out.faded = true; out.triggers.push(`급등 후 고점 대비 ${pct(f.fadeFromHigh)} 밀림 — 유지력 부족으로 포착 제외`); return out; }
    if (volHit && f.ret1 >= D.surgeRetMin && !sectorWide) { out.category = '당일 급등'; out.triggers.push(`등락률 ${pct(f.ret1)} (기준 ${pct(D.surgeRetMin, 0)})`); }
    else if (f.recentSurge && f.ret1 >= D.followRetMin && f.close >= f.recentSurge.level && (!F.holdQuality || f.pullback !== '거래량 증가 속 이탈')) {
      out.category = '후속 강세 후보'; out.triggers.push(`${f.recentSurge.daysAgo}거래일 전 급등(${pct(f.recentSurge.ret)}, ${f.recentSurge.rvol}배) 후 돌파 가격 ${px(f.recentSurge.level)} 유지`);
      if (f.pullback) out.triggers.push(`눌림 성격: ${f.pullback}`);
    } else if (!sectorWide && (volHit || ((F.squeeze && f.squeeze || accOk) && f.rvol >= D.rvolMin * 0.75)) && f.breakout && f.ret1 > 0 && f.ret1 < D.earlyRetMax) {
      // 변동성 축소 사용 시: 축소 후 돌파는 거래량 기준의 75%에서도 초기 신호로 포착(더 이른 포착 목적)
      if (volHit || f.dvMult >= D.breakoutDollarVolMult) {
        out.category = '초기 신호'; out.triggers.push(`20일 저항 ${px(f.resistance)} 돌파 (${pct(f.breakoutPct)})`);
        if (accOk) out.triggers.push(`매집 흔적 ${f.accum.score}/6 이후 박스 돌파 — ${f.accum.items.slice(0, 2).join(', ')}`);
        if (F.squeeze && f.squeeze) out.triggers.push(`변동성 축소 후 돌파 (범위 ${f.rangeRatio}배 · 거래량 ${f.volContraction}배)`);
        out.triggers.push(`거래대금 ${f.dvMult}배`);
      }
    }
    if (out.category === '당일 급등' && accOk) out.triggers.push(`매집 흔적 ${f.accum.score}/6 이후 급등`);
    // 매집 의심: 아직 돌파 전. 박스권 안에서 매집 흔적이 쌓인 상태 → 진입 신호가 아니라 '돌파 대기' 감시
    if (!out.category && accOk && !f.breakout && f.ret1 < D.earlyRetMax && f.close <= f.accum.baseHigh) {
      out.category = '매집 의심'; out.triggers.push(`최근 ${D.accumWindow || 20}거래일 박스권(${px(f.accum.baseLow)}–${px(f.accum.baseHigh)}, 등락 ${pct(f.accum.baseRet)})에서 매집 흔적 ${f.accum.score}/6`);
      out.triggers.push(...f.accum.items);
    }
    // 비교 기준(모든 보조 기능 끔): 20일 평균 대비 거래량 급증 + 가격 돌파
    const allOff = !Object.keys(F).some(k => F[k]);
    if (allOff) { out.category = volHit && f.breakout ? (f.ret1 >= D.surgeRetMin ? '당일 급등' : '초기 신호') : null; }
    return out;
  }

  function strength(f, c) {
    if (f.insufficient || f.ret1 == null) return { score: null, fam: {} };
    const n = (x, lo, hi) => x == null ? 0 : clamp((x - lo) / (hi - lo), 0, 1);
    // 같은 움직임에서 파생된 지표는 계열 안에서 최대값만 사용(중복 가산 방지)
    const vol = Math.max(n(f.rvol, 1, 5), n(f.rvolMed, 1, 6), c.features.zscore ? n(f.volZ, 1, 4) : 0, n(f.dvMult, 1, 5));
    const price = Math.max(n(f.ret1, 0, 0.2), f.breakout ? 0.5 + ((f.squeeze && c.features.squeeze) || (c.features.accumulation && f.accum?.flat && f.accum.score >= (c.detect.accumMin || 4)) ? 0.3 : 0) : 0, c.features.accumulation && f.accum?.flat ? n(f.accum.score, 2, 6) * 0.6 : 0, f.recentSurge?.heldLevel ? 0.5 : 0);
    const rs = c.features.sectorRS ? Math.max(n(f.excessSec, 0, 0.12), n(f.excessIdx, 0, 0.12), f.sectorRank && f.sectorN ? 1 - (f.sectorRank - 1) / f.sectorN : 0) : 0;
    const cat = c.features.catalyst ? (f.catalysts.some(x => x.polarity > 0 && !x.rumor && !x.recirculated) ? 1 : f.catalysts.length ? 0.3 : 0) : 0;
    const fam = { 거래량: vol, 가격: price, 상대강도: rs, 재료: cat };
    return { score: Math.round(100 * (0.35 * vol + 0.3 * price + 0.2 * rs + 0.15 * cat)), fam };
  }

  function pillars(f, c, held) {
    const F = c.features, out = {};
    // 시장·업종
    if (F.sectorRS) {
      if (f.idxRet == null) out.market = { s: null, why: '지수 ETF 데이터 없음' };
      else if (f.secRet == null) {
        // 업종 미분류: 업종 비교 없이 지수 추세와 지수 대비 초과수익만 반영
        let s = f.idxAboveMA50 ? 1 : -1; const w = [f.idxAboveMA50 ? '지수 50일선 위' : '지수 50일선 아래'];
        if (f.excessIdx >= 0.03) { s += 1; w.push(`지수 대비 ${pct(f.excessIdx)}`); } else if (f.excessIdx <= -0.03) { s -= 1; w.push(`지수 대비 ${pct(f.excessIdx)}`); }
        w.push(`업종 미분류(${f.sector || '—'}) — 업종 비교 생략`);
        out.market = { s: clamp(s, -2, 2), why: w.join(' · ') };
      } else {
        let s = 0, w = [];
        s += f.idxAboveMA50 ? 1 : -1; w.push(f.idxAboveMA50 ? '지수 50일선 위' : '지수 50일선 아래');
        if (f.secRet > 0 && f.breadth >= 0.5) { s += 1; w.push(`업종 ETF ${pct(f.secRet)}, 동반 상승 ${Math.round(f.breadth * 100)}%`); }
        else if (f.secRet < -0.01) { s -= 1; w.push(`업종 ETF ${pct(f.secRet)}`); }
        if (f.excessSec >= 0.02) { s += 1; w.push(`업종 대비 ${pct(f.excessSec)} (고유 움직임)`); } else if (f.excessSec <= -0.02) { s -= 1; w.push(`업종 대비 ${pct(f.excessSec)}`); }
        out.market = { s: clamp(s, -2, 2), why: w.join(' · ') };
      }
    } else out.market = { s: 0, why: '비활성' };
    // 가격·거래
    if (f.insufficient || f.stale) out.price = { s: null, why: f.stale ? `최신 일봉 없음(마지막 ${f.date})` : `거래 이력 ${f.history}일 — 20일 기준 미달` };
    else {
      let s = 0, w = [];
      const lvl = f.recentSurge?.level ?? (f.breakout ? f.resistance : null);
      if (f.breakout) { s += 1; w.push(`20일 저항 돌파`); }
      else if (f.recentSurge?.heldLevel) { s += 1; w.push(`돌파 가격 ${px(f.recentSurge.level)} 유지`); }
      const accB = F.accumulation && f.accum?.flat && f.accum.score >= (c.detect.accumMin || 4);
      if (f.breakout && ((F.squeeze && f.squeeze) || accB)) { s += 1; w.push(accB ? `매집 흔적 ${f.accum.score}/6 후 돌파` : '변동성 축소 후 돌파'); }
      if (F.holdQuality) {
        if (f.clv >= 0.7 && (f.vwapPos == null || f.vwapPos > 0)) { s += 1; w.push(`종가 위치 상단 ${Math.round(f.clv * 100)}%, VWAP 위`); }
        else if (f.clv <= 0.3 || f.fadeFromHigh <= -0.08) { s -= 1; w.push(`고점 대비 ${pct(f.fadeFromHigh)} 밀림, 종가 위치 ${Math.round(f.clv * 100)}%`); }
        if (f.pullback === '거래량 감소 속 지지') { s += 1; w.push('눌림 거래량 감소·지지'); }
        if (f.pullback === '거래량 증가 속 이탈') { s -= 2; w.push('거래량 증가 속 돌파 가격 이탈'); }
      }
      if (held && f.ma20 && f.close < f.ma20) { s -= 1; w.push(`20일선 ${px(f.ma20)} 하회`); }
      if (f.ret1 <= -0.05 && f.rvol >= 1.5) { s -= 1; w.push(`${pct(f.ret1)} 하락·거래량 ${f.rvol}배`); }
      out.price = { s: clamp(s, -2, 2), why: w.join(' · ') || '뚜렷한 가격 신호 없음', level: lvl };
    }
    // 실적·공시
    if (!F.catalyst) out.fund = { s: 0, why: '비활성' };
    else if (!f.filingsOk) out.fund = { s: null, why: '공시 수집 실패' };
    else {
      let s = 0, w = [];
      for (const x of f.catalysts) {
        if (x.rumor) { w.push(`출처 불명 루머: ${x.title}`); continue; }
        if (x.recirculated) { w.push(`기존 뉴스 재유통: ${x.title}`); continue; }
        if (x.polarity > 0) { s = Math.max(s, x.lagMin != null && x.lagMin >= 0 ? 2 : 1); w.push(`${x.label}${x.lagMin != null ? (x.lagMin >= 0 ? ` (공개 후 ${x.lagMin}분 반응)` : ` (공개 ${-x.lagMin}분 전 선반응)`) : ''}`); }
        if (x.polarity < 0) { s = Math.min(s, -2); w.push(x.label); }
      }
      if (f.lastEarnings && f.lastEarnings.guidance === 'cut' && f.date === f.lastEarnings.date) { s = Math.min(s, -2); w.push('가이던스 하향'); }
      if (!w.length) w.push('재료 미확인');
      out.fund = { s, why: w.join(' · ') };
    }
    // 체결·위험
    if (!F.riskFilter) out.risk = { s: 0, why: '비활성' };
    else {
      let s = 0, w = [];
      const dilWorst = Math.min(0, ...f.dilution.map(d => d.sev));
      if (dilWorst < 0) { s += dilWorst; w.push(f.dilution.filter(d => d.sev < 0).map(d => d.stage).join('·')); }
      if (f.earningsInDays != null && f.earningsInDays <= c.entry.earningsBlackoutDays) { s -= 1; w.push(`실적 발표 D-${f.earningsInDays}`); }
      if (!w.length && f.spreadPct != null && f.spreadPct <= c.liquidity.maxSpreadPct / 2 && f.avgDollarVol20 >= 4 * c.liquidity.minDollarVol) { s += 1; w.push('유동성 충분·희석 이슈 없음'); }
      if (f.spreadPct == null) w.push('호가 스프레드 미확인');
      out.risk = { s: clamp(s, -2, 2), why: w.join(' · ') || '특이 위험 없음' };
    }
    return out;
  }

  // 소형주: 시총이 상한(원 → 달러 환산) 이하. 유동성·최소 주가는 소형주 기준 적용
  function isSmall(f, c) { const S = c.smallcap; return !!(S && S.enabled && f.marketCap != null && f.marketCap <= S.maxMcapKrw / S.krwPerUsd); }
  function exclusion(f, c) {
    if (!c.features.riskFilter) return null;
    const r = [];
    if (isSmall(f, c)) c = Object.assign({}, c, { liquidity: Object.assign({}, c.liquidity, { minDollarVol: c.smallcap.minDollarVol }), universe: Object.assign({}, c.universe, { minPrice: c.smallcap.minPrice }) });
    if (f.halted) r.push(`거래정지${f.haltReason ? ` (${f.haltReason})` : ''}`);
    if (f.avgDollarVol20 != null && f.avgDollarVol20 < c.liquidity.minDollarVol) r.push(`평균 거래대금 $${(f.avgDollarVol20 / 1e6).toFixed(2)}M < 기준 $${(c.liquidity.minDollarVol / 1e6).toFixed(1)}M`);
    if (f.spreadPct != null && f.spreadPct > c.liquidity.maxSpreadPct) r.push(`호가 스프레드 ${f.spreadPct}% > 기준 ${c.liquidity.maxSpreadPct}%`);
    if (f.premarket && f.premarket.chg >= 0.1 && f.regularDollarVol < c.liquidity.minRegularDollarVolAfterPremarket) r.push('장전 급등 후 정규장 유동성 부족');
    if (f.close < c.universe.minPrice) r.push(`주가 $${f.close} < 최소 $${c.universe.minPrice}`);
    return r.length ? r.join(' · ') : null;
  }

  function levels(f, c, held) {
    const E = c.entry, lv = {};
    const base = f.recentSurge?.level ?? (f.breakout ? f.resistance : f.firstBreakout?.price ?? null);
    lv.base = base;
    if (base) { lv.entryLo = base; lv.entryHi = base * (1 + E.entryZonePct / 100); lv.ext = f.close / base - 1; }
    const inv = base ? base * (1 - E.invalidationBufferPct / 100) : f.swingLow5;
    lv.invalid = held?.stop ?? (held ? Math.min(inv ?? Infinity, f.swingLow10 ?? Infinity) : inv);
    if (!isFinite(lv.invalid)) lv.invalid = null;
    lv.nextRes = f.nextRes?.price ?? null; lv.resBasis = f.nextRes?.basis ?? null;
    if (lv.invalid && lv.nextRes && f.close > lv.invalid) lv.rr = (lv.nextRes - f.close) / (f.close - lv.invalid);
    // 진입 구간 상단에서 산 경우의 손익비(재진입 시 기대값)
    if (lv.entryHi && lv.invalid && lv.nextRes) lv.rrAtZone = (lv.nextRes - lv.entryHi) / (lv.entryHi - lv.invalid);
    if (held) { lv.ma20 = f.ma20; lv.swingLow = f.swingLow10; }
    return lv;
  }

  function maxAch(F) { return 1 + (F.sectorRS ? 3 : 0) + (F.squeeze || F.accumulation ? 1 : 0) + (F.holdQuality ? 2 : 0) + (F.catalyst ? 2 : 0) + (F.riskFilter ? 1 : 0); }

  function evaluate(f, c, held) {
    const cls = classify(f, c), st = strength(f, c), pl = pillars(f, c, held), ex = exclusion(f, c), lv = levels(f, c, held);
    const scores = P.map(k => pl[k].s), missing = P.filter(k => pl[k].s == null);
    const total = scores.reduce((s, x) => s + (x || 0), 0);
    const conflict = scores.some(x => x != null && x >= c.decision.conflictHigh) && scores.some(x => x != null && x <= c.decision.conflictLow);
    const contra = [];
    if (lv.ext != null && lv.ext * 100 > c.entry.maxExtensionPct) contra.push({ k: '추격 위험', t: `돌파 기준 ${px(lv.base)}에서 ${pct(lv.ext)} 이격 (허용 ${c.entry.maxExtensionPct}%)` });
    for (const d of f.dilution || []) if (d.sev < 0) contra.push({ k: '희석', t: `${d.stage} — ${d.text}` });
    if (f.earningsInDays != null && f.earningsInDays <= Math.max(c.entry.earningsBlackoutDays, c.holding.earningsWarnDays)) contra.push({ k: '임박한 실적', t: `${f.nextEarnings} 발표 (D-${f.earningsInDays})` });
    for (const k of missing) contra.push({ k: '데이터 부족', t: `${PLABEL[k]}: ${pl[k].why}` });
    if (f.earningsKnown === false) contra.push({ k: '데이터 부족', t: '다음 실적 발표일 미확보 — 일정 위험 미반영' });
    if (f.spreadPct == null) contra.push({ k: '데이터 부족', t: '호가 스프레드 미확인 (호가 데이터 미확보)' });
    for (const x of f.catalysts || []) { if (x.rumor) contra.push({ k: '재료 신뢰도', t: `출처 불명 루머 — ${x.title}` }); if (x.recirculated) contra.push({ k: '재료 신뢰도', t: `기존 뉴스 재유통 — ${x.title}` }); if (x.lagMin != null && x.lagMin < -15) contra.push({ k: '재료 신뢰도', t: `공시 ${-x.lagMin}분 전 가격 선반응` }); }
    if (f.clv <= 0.3 && cls.category) contra.push({ k: '유지력', t: `종가가 당일 범위 하단(${Math.round(f.clv * 100)}%)` });
    if (lv.rr != null && lv.rr < c.entry.minRewardRisk) contra.push({ k: '손익비', t: `현재가 기준 ${lv.rr.toFixed(1)} : 1 (기준 ${c.entry.minRewardRisk})` });
    if (f.halted) contra.push({ k: '거래정지', t: f.haltReason || '거래정지' });

    let verdict, reason;
    const thr = Math.max(1, Math.round(c.decision.minPillarScoreForEntry * maxAch(c.features) / 10));
    const blackout = c.features.riskFilter && f.earningsInDays != null && f.earningsInDays <= c.entry.earningsBlackoutDays;
    if (!held) {
      if (pl.price.s == null || missing.length > c.decision.maxMissingPillars) { verdict = '판단 보류'; reason = `핵심 데이터 부족 — ${missing.map(k => PLABEL[k]).join('·')}`; }
      else if (ex) { verdict = '관망'; reason = `매매 후보 제외 — ${ex}`; }
      else if (!cls.category) { verdict = '관망'; reason = '포착 조건 미충족'; }
      else if (cls.category === '매집 의심') { verdict = '관망'; reason = `돌파 전 — 기준가 ${px(f.accum.baseHigh)} 돌파와 거래량 확인 전까지 진입 아님`; }
      else if (conflict) { verdict = '판단 보류'; reason = `근거 충돌 — ${P.filter(k => pl[k].s >= 2).map(k => PLABEL[k]).join(', ')} 강세 vs ${P.filter(k => pl[k].s <= -2).map(k => PLABEL[k]).join(', ')} 약세`; }
      else if (lv.entryLo == null) { verdict = '관망'; reason = '돌파 기준 가격 없음 — 진입 가격대 산출 불가'; }
      else if (c.features.chaseFilter && lv.ext != null && lv.ext * 100 > c.entry.maxExtensionPct) { verdict = '관망'; reason = `현재가는 돌파 구간에서 ${pct(lv.ext)} 벌어져 손익비가 낮음`; }
      else if (c.features.chaseFilter && (lv.rr == null || lv.rr < c.entry.minRewardRisk)) { verdict = '관망'; reason = lv.rr == null ? '무효화·저항 가격 산출 불가' : `손익비 ${lv.rr.toFixed(1)} : 1로 기준 미달`; }
      else if (blackout) { verdict = '관망'; reason = `실적 발표 D-${f.earningsInDays} — 이벤트 후 재평가`; }
      else if (total < thr) { verdict = '관망'; reason = `근거 합계 ${total}점 < 기준 ${thr}점`; }
      else { verdict = '진입 검토'; reason = `근거 합계 ${total}점, 손익비 ${lv.rr ? lv.rr.toFixed(1) : '—'} : 1`; }
    } else {
      const H = c.holding;
      const negFiling = (f.catalysts || []).some(x => x.polarity < 0 && !x.rumor && !x.recirculated) || f.dilution.some(d => d.sev <= -2);
      if (pl.price.s == null || missing.length > c.decision.maxMissingPillars) { verdict = '판단 보류'; reason = `핵심 데이터 부족 — ${missing.map(k => PLABEL[k]).join('·')}: ${pl[missing[0]]?.why || ''}`; }
      else if (conflict) { verdict = '판단 보류'; reason = '근거 충돌 — 수동 확인 필요'; }
      else if (lv.invalid && f.close < lv.invalid) { verdict = '매도 검토'; reason = `종가 ${px(f.close)} < 무효화 가격 ${px(lv.invalid)}`; }
      else if (f.ma20 && f.close < f.ma20 && f.rvol >= H.sellBreakRvol && f.ret1 < 0) { verdict = '매도 검토'; reason = `거래량 ${f.rvol}배 동반 20일선 ${px(f.ma20)} 이탈`; }
      else if (negFiling && f.ret1 < 0) { verdict = '매도 검토'; reason = `악재 공시 후 하락 (${(f.catalysts.find(x => x.polarity < 0) || {}).label || '증자 실행'})`; }
      else if (f.earningsInDays != null && f.earningsInDays <= H.earningsWarnDays) { verdict = '비중 축소 검토'; reason = `실적 발표 D-${f.earningsInDays} 이벤트 위험`; }
      else if (f.extMA20 != null && f.extMA20 * 100 >= H.trimExtensionOverMA20Pct) { verdict = '비중 축소 검토'; reason = `20일선 대비 ${pct(f.extMA20)} 과열`; }
      else if (f.dilution.some(d => d.sev === -1 && /발행 등록/.test(d.stage)) && f.catalysts.some(x => /S-3|S-1/.test(x.form || ''))) { verdict = '비중 축소 검토'; reason = '신규 발행 등록 — 희석 가능성'; }
      else if (f.ma20 && f.close < f.ma20) { verdict = '비중 축소 검토'; reason = `20일선 ${px(f.ma20)} 하회 (거래량 ${f.rvol}배)`; }
      else { verdict = '보유'; reason = `추세 유지: 20일선 ${px(f.ma20)} 위, 무효화 ${px(lv.invalid)}까지 ${pct(lv.invalid ? lv.invalid / f.close - 1 : null)}`; }
    }
    return { ticker: f.ticker, category: cls.category, triggers: cls.triggers, strength: st.score, families: st.fam, pillars: pl, total, threshold: thr, conflict, missing, excluded: ex, levels: lv, contra, verdict, reason };
  }

  function nextConditions(e, f, c, held) {
    const lv = e.levels, out = [];
    if (!held && e.category === '매집 의심') {
      out.push({ k: '초기 신호 전환', t: `종가 > ${px(f.accum.baseHigh)} (박스 상단) + 거래량 ${(c.detect.rvolMin * 0.75).toFixed(1)}배 이상` });
      out.push({ k: '매집 판단 무효화', t: `종가 < ${px(f.accum.baseLow)} (박스 하단 이탈) 또는 큰 거래량 동반 하락` });
      out.push({ k: '흔적 유지 확인', t: `매일 흔적 점수 ${f.accum.score}/6 유지·상승 여부 (기준 ${c.detect.accumMin || 4})` });
      if (f.nextEarnings) out.push({ k: '다음 실적', t: `${f.nextEarnings} (D-${f.earningsInDays})` });
      return out;
    }
    if (!held) {
      if (lv.entryLo) out.push({ k: '진입 검토 가격대', t: `${px(lv.entryLo)} – ${px(lv.entryHi)} (돌파 가격 재확인)` });
      if (lv.invalid) out.push({ k: '판단 무효화', t: `종가 ${px(lv.invalid)} 하회 또는 거래량 증가 속 돌파 가격 이탈` });
      if (lv.nextRes) out.push({ k: '다음 저항', t: `${px(lv.nextRes)} (${lv.resBasis})` });
      if (lv.rr != null) out.push({ k: '예상 손익비', t: `현재가 ${lv.rr.toFixed(1)} : 1${lv.rrAtZone != null ? ` · 진입 구간 상단 ${lv.rrAtZone.toFixed(1)} : 1` : ''}` });
      if (f.nextEarnings) out.push({ k: '다음 실적', t: `${f.nextEarnings} (D-${f.earningsInDays})` });
    } else {
      out.push({ k: '보유 유지', t: `종가 ≥ 20일선 ${px(f.ma20)}${lv.invalid ? `, 무효화 ${px(lv.invalid)} 위` : ''}` });
      out.push({ k: '비중 축소 검토로 전환', t: `종가 < 20일선 ${px(f.ma20)} · 20일선 대비 +${c.holding.trimExtensionOverMA20Pct}% 초과(${px(f.ma20 * (1 + c.holding.trimExtensionOverMA20Pct / 100))}) · 실적 D-${c.holding.earningsWarnDays} 이내 · 신규 발행 등록` });
      out.push({ k: '매도 검토로 전환', t: `종가 < ${px(lv.invalid)} · 거래량 ${c.holding.sellBreakRvol}배 이상 동반 20일선 이탈 · 실제 증자·가이던스 하향 후 하락` });
      if (held.cost) out.push({ k: '평가 손익', t: `${pct(f.close / held.cost - 1)} (평단 ${px(held.cost)})` });
    }
    return out;
  }

  function summaryLine(e, f) {
    const fw = e.pillars.fund.why || '';
    const mat = fw && fw !== '재료 미확인' && fw !== '비활성' ? fw.split(' · ')[0].replace(/\s*\(.*?\)\s*$/, '').replace(/^(출처 불명 루머|기존 뉴스 재유통): .*/, '$1') + ', ' : '';
    const why = e.category === '매집 의심' ? `${mat}박스권 매집 흔적 ${f.accum.score}/6로 매집 의심 포착. ` : e.category ? `${mat}${f.rvol != null ? `거래량 ${f.rvol.toFixed(1)}배로` : `거래 이력 ${f.history}일 상태에서`} ${e.category} 포착. ` : '';
    const tail = e.excluded ? '거래 재개·유동성 확인 후 재평가.' : { '진입 검토': `${px(e.levels.entryLo)}–${px(e.levels.entryHi)} 구간, 무효화 ${px(e.levels.invalid)} 기준으로 검토.`, '관망': e.category === '매집 의심' ? `박스 상단 ${px(f.accum.baseHigh)} 돌파 시 재평가.` : e.category && e.levels.entryLo ? '돌파 구간 재확인 후 재평가.' : '포착 조건 충족 시 재평가.', '판단 보류': '데이터·근거 확인 후 재평가.', '보유': '조건 유지 시 보유.', '비중 축소 검토': '이벤트·과열 해소 여부 확인.', '매도 검토': '반등 시 무효화 가격 회복 여부 확인.' }[e.verdict];
    return `${e.verdict} — ${why}${e.reason}. ${tail}`;
  }

  function changeReasons(today, prev) {
    if (!prev) return ['전일 판단 없음(신규 등록 또는 이력 부족)'];
    const r = [];
    if (prev.verdict !== today.verdict) r.push(`판단 변경: ${prev.verdict} → ${today.verdict}`); else r.push(`판단 유지: ${today.verdict}`);
    for (const k of P) { const a = prev.pillars[k].s, b = today.pillars[k].s; if (a !== b) r.push(`${PLABEL[k]} ${a ?? '없음'} → ${b ?? '없음'}: ${today.pillars[k].why}`); }
    if ((prev.category || '') !== (today.category || '')) r.push(`포착 유형 ${prev.category || '없음'} → ${today.category || '없음'}`);
    return r;
  }

  function run(f, fp, c, held) {
    const e = evaluate(f, c, held), ep = fp ? evaluate(fp, c, held) : null;
    e.prevVerdict = ep ? ep.verdict : null; e.changed = !!ep && ep.verdict !== e.verdict;
    e.changes = changeReasons(e, ep); e.next = nextConditions(e, f, c, held); e.summary = summaryLine(e, f);
    e.held = !!held;
    return e;
  }

  return { run, evaluate, classify, strength, isSmall, PLABEL, pct, px };
});
