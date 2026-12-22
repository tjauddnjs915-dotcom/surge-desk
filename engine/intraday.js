// 장중 급등 초입 감지 엔진 (실시간 운영·백테스트 공용)
// - 확정된(끝난) 분봉만 한 개씩 넣는다: push(bar). 아직 진행 중인 분봉은 넣지 않는다(미래 값 사용 금지).
// - 거래량은 '평소 같은 시각까지의 누적 거래량'과 비교한다(장 초반 누적을 하루 전체 평균과 직접 비교하지 않음).
// - 점수 4개(0~100)는 보정되지 않은 순위 점수이며 확률이 아니다.
'use strict';
const VERSION = 'intraday-1.0.0';

const DEFAULTS = {
  method: 'cumrvol',          // 1단계 거래량 이상 기준. 기준 모델 = cumrvol(평소 같은 시각까지 누적 대비). 다른 기법(rvol5·robustz·ewma·cusum)은 백테스트에서 기준보다 나을 때만 채택
  s1: { minBars: 3, cumOnly: 3, rvol5: 5, cumRvol: 2, robustZ: 3.5, ewma: 1.6, cusumK: 0.7, cusumH: 4 },
  s2: { minRet: 0.05, minDv5: 50000, boxMin: 30 },        // 전일 종가 대비 +5%, 최근 5분 거래대금 $5만, 직전 30분 고점 돌파
  s3: { holdMin: 10, volX: 2, maxDrawdown: 0.10 },
  s4: { breakBelow: 0.02, vwapBars: 3, dumpRet: -0.03, dumpRvol1: 5, overext: 0.30 },
  cooldownMin: 30,
  sessions: { pre: [240, 570], reg: [570, 960], post: [960, 1200] },
};

const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const etMin = t => { const [h, m] = fmt.format(new Date(t)).split(':').map(Number); return h * 60 + m; };
const hm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const clamp = (x, a = 0, b = 100) => Math.max(a, Math.min(b, x));
const sessionOf = (m, S) => m >= S.reg[0] && m < S.reg[1] ? 'reg' : m >= S.pre[0] && m < S.pre[1] ? 'pre' : m >= S.post[0] && m < S.post[1] ? 'post' : null;
const STAGE = { 0: '없음', 1: '이상징후', 2: '급등 초기 후보', 3: '상승 지속 확인', 4: '위험·무효화' };

// 평소 시간대별 거래량 곡선: curve[session][k] = 그 세션 시작부터 k분까지 누적 거래량 / 하루 정규장 평균 거래량
// buildCurve: 평범한 날(급등일 제외) 분봉들로 추정. 중앙값 사용.
function buildCurve(days, S = DEFAULTS.sessions) {
  const out = {};
  for (const [s, [a, b]] of Object.entries(S)) {
    const n = b - a, cols = Array.from({ length: n }, () => []);
    for (const { bars, avgVol } of days) {
      if (!avgVol) continue; let cum = 0, k = 0; const v = new Array(n).fill(0);
      for (const x of bars) { const m = x.m ?? etMin(x.t); if (m >= a && m < b) v[m - a] += x.v; }
      for (k = 0; k < n; k++) { cum += v[k]; cols[k].push(cum / avgVol); }
    }
    out[s] = cols.map(c => { if (!c.length) return null; const z = [...c].sort((p, q) => p - q); return z[z.length >> 1]; });
    for (let k = 1; k < n; k++) if (out[s][k] == null || out[s][k] < out[s][k - 1]) out[s][k] = out[s][k - 1] ?? 0; // 단조 증가
  }
  return out;
}

class Detector {
  // ctx: { T, date, prevClose, prevHigh, avgVol20, avgDv20, shares, small, sharesRatio60, news:[ms], curve, popMad }
  constructor(ctx, cfg = {}) {
    this.c = { ...DEFAULTS, ...cfg, s1: { ...DEFAULTS.s1, ...(cfg.s1 || {}) }, s2: { ...DEFAULTS.s2, ...(cfg.s2 || {}) }, s3: { ...DEFAULTS.s3, ...(cfg.s3 || {}) }, s4: { ...DEFAULTS.s4, ...(cfg.s4 || {}) } };
    this.x = ctx; this.bars = []; this.stage = 0; this.events = []; this.episode = 0;
    this.sess = {}; // 세션별 누적: vol, dv, pv(가격×거래량), high, low, open
    this.lr = [];   // 1분 거래량 로그비(실제/평소) — robust z용
    this.ew = null; this.cus = 0; this.lastEnd = -1e9; this.brk = null; this.s2at = null; this.hiSince = null; this.belowVwap = 0;
  }
  exp(s, m0, m1) { const C = this.x.curve && this.x.curve[s], a = this.c.sessions[s][0]; if (!C || !this.x.avgVol20) return null; const g = k => k < 0 ? 0 : C[Math.min(k, C.length - 1)] ?? 0; return Math.max((g(m1 - a) - g(m0 - a - 1)), 0.0005 * (m1 - m0 + 1)) * this.x.avgVol20; } // 바닥값: 분당 하루 평균의 0.05% (곡선이 비는 구간에서 RVOL 폭주 방지)
  push(b) {
    const c = this.c, m = b.m ?? etMin(b.t), s = sessionOf(m, c.sessions); if (!s) return null;
    b = { ...b, m, s }; this.bars.push(b);
    const S = this.sess[s] = this.sess[s] || { vol: 0, dv: 0, pv: 0, high: -Infinity, low: Infinity, open: b.o, first: m };
    S.vol += b.v; S.dv += (b.vw || b.c) * b.v; S.pv += (b.vw || b.c) * b.v; S.high = Math.max(S.high, b.h); S.low = Math.min(S.low, b.l);
    const vwap = S.vol ? S.pv / S.vol : b.c;
    const B = this.bars.filter(x => x.s === s), last5 = B.slice(-5), last10 = B.slice(-10);
    const v5 = last5.reduce((a, x) => a + x.v, 0), dv5 = last5.reduce((a, x) => a + (x.vw || x.c) * x.v, 0);
    const e1 = this.exp(s, m, m), e5 = this.exp(s, m - 4, m), eCum = this.exp(s, S.first, m), e10 = this.exp(s, m - 9, m);
    const rvol1 = e1 ? b.v / Math.max(e1, 1) : null, rvol5 = e5 ? v5 / Math.max(e5, 1) : null, cumRvol = eCum ? S.vol / Math.max(eCum, 1) : null;
    const rvol10 = e10 ? last10.reduce((a, x) => a + x.v, 0) / Math.max(e10, 1) : null;
    // 통계 기법들 (1분 거래량 로그비 기준)
    const lr = rvol1 != null ? Math.log((b.v + 1) / (Math.max(e1, 1) + 1)) : null;
    let robustZ = null; if (lr != null) { const H = this.lr.slice(-60); const ref = H.length >= 15 ? H : null; const med = ref ? [...ref].sort((p, q) => p - q)[ref.length >> 1] : 0; const mad = ref ? [...ref.map(v => Math.abs(v - med))].sort((p, q) => p - q)[ref.length >> 1] : null; const sc = 1.4826 * (mad || this.x.popMad || 1); robustZ = (lr - med) / sc; this.lr.push(lr); }
    if (lr != null) { this.ew = this.ew == null ? lr : 0.2 * lr + 0.8 * this.ew; this.cus = Math.max(0, this.cus + lr - c.s1.cusumK); }
    const pc = this.x.prevClose, ret = pc ? b.c / pc - 1 : null;
    const boxHigh = (() => { const P = this.bars.slice(0, -1).filter(x => x.m >= m - c.s2.boxMin && x.m < m); return P.length >= 5 ? Math.max(...P.map(x => x.h)) : null; })();
    const dayHigh = Math.max(...this.bars.map(x => x.h));
    const turnover = this.x.shares ? this.bars.reduce((a, x) => a + x.v, 0) / this.x.shares : null;
    const I = { m, t: b.t, s, price: b.c, ret, vwap, vwapGap: vwap ? b.c / vwap - 1 : null, rvol1, rvol5, rvol10, cumRvol, robustZ, ewma: this.ew, cusum: this.cus, dv5, boxHigh, prevHigh: this.x.prevHigh, dayHigh, turnover, speed5: last5.length >= 2 ? b.c / last5[0].o - 1 : null };
    // 1단계 판정용 거래량 이상
    const volAnom = { rvol5: rvol5 >= c.s1.rvol5 && cumRvol >= c.s1.cumRvol, cumrvol: cumRvol >= c.s1.cumOnly, robustz: robustZ >= c.s1.robustZ && cumRvol >= c.s1.cumRvol, ewma: this.ew >= c.s1.ewma, cusum: this.cus >= c.s1.cusumH }[c.method];
    I.scores = this.scores(I, b);
    const prev = this.stage; let next = prev, why = null;
    const canNew = m - this.lastEnd >= c.cooldownMin && (!this.endHigh || b.h > this.endHigh);
    if (prev === 0 || prev === 4) {
      // 세션 첫 몇 분(시가 단일가 체결 직후)은 1단계 판정에서 제외: s1.minBars
      if (canNew && volAnom && B.length >= (c.s1.minBars ?? 3)) { next = 1; why = `거래량 이상(${c.method}): 5분 RVOL ${f1(rvol5)}배 · 누적 RVOL ${f1(cumRvol)}배`; }
    }
    if ((next === 1 || prev === 1) && prev < 2) {
      const up = ret != null && ret >= c.s2.minRet && b.c > vwap && dv5 >= c.s2.minDv5;
      const brk = [boxHigh && b.c > boxHigh ? `직전 ${c.s2.boxMin}분 고점 $${p(boxHigh)} 돌파` : null, this.x.prevHigh && b.c > this.x.prevHigh && !this.bars.slice(0, -1).some(x => x.c > this.x.prevHigh) ? `전일 고점 $${p(this.x.prevHigh)} 돌파` : null].filter(Boolean);
      if (up && brk.length) { next = 2; why = (why ? why + ' → ' : '') + `${brk.join(' · ')} · 전일 종가 대비 ${pc1(ret)} · VWAP 위 · 5분 거래대금 $${(dv5 / 1e3).toFixed(0)}K`; this.brk = Math.max(boxHigh || 0, brk.some(x => x.startsWith('전일')) ? this.x.prevHigh : 0); this.s2at = m; this.hiSince = b.h; }
    }
    if (prev >= 2 && prev < 4) {
      this.hiSince = Math.max(this.hiSince, b.h); this.belowVwap = b.c < vwap ? this.belowVwap + 1 : 0;
      const dd = b.c / this.hiSince - 1, risk = [];
      if (b.c < this.brk * (1 - c.s4.breakBelow)) risk.push(`돌파 가격 $${p(this.brk)} 재이탈`);
      if (this.belowVwap >= c.s4.vwapBars) risk.push(`VWAP 아래 ${this.belowVwap}분 연속`);
      if (b.c / b.o - 1 <= c.s4.dumpRet && rvol1 >= c.s4.dumpRvol1) risk.push(`거래량 급증 동반 하락(1분 ${pc1(b.c / b.o - 1)}, ${f1(rvol1)}배)`);
      if (I.vwapGap >= c.s4.overext) risk.push(`VWAP 대비 ${pc1(I.vwapGap)} 과도한 이격`);
      if (risk.length) { next = 4; why = risk.join(' · '); }
      else if (prev === 2 && m - this.s2at >= c.s3.holdMin && b.c >= this.brk && rvol10 >= c.s3.volX && dd >= -c.s3.maxDrawdown) { next = 3; why = `돌파 후 ${m - this.s2at}분 유지 · 10분 RVOL ${f1(rvol10)}배 · 고점 대비 ${pc1(dd)}`; }
    }
    if (prev === 1 && next === 1 && m - this.events[this.events.length - 1].m > 60) { next = 0; why = '이상징후 후 60분 동안 상승 전환 없음'; }
    if (next !== prev) {
      if (next >= 1 && next <= 3 && (prev === 0 || prev === 4)) this.episode++;
      if (next === 4 || next === 0) { this.lastEnd = m; this.endHigh = dayHigh; }
      const ev = { episode: this.episode, from: prev, to: next, fromName: STAGE[prev], toName: STAGE[next], t: b.t, m, time: hm(m), session: s, price: b.c, why, ind: slim(I) };
      this.events.push(ev); this.stage = next; return ev;
    }
    return null;
  }
  scores(I, b) {
    const x = this.x, lg = v => v > 0 ? Math.log10(v) : 0;
    const anomaly = Math.round(clamp(Math.max(lg(I.rvol5) / lg(20), lg(I.cumRvol) / lg(10), (I.robustZ || 0) / 6) * 100));
    let d = 0; if (I.ret != null) d += clamp(I.ret / 0.15 * 30, -30, 30); if (I.vwapGap != null) d += I.vwapGap > 0 ? 20 : -20; if (I.speed5 != null) d += clamp(I.speed5 / 0.05 * 20, -20, 20);
    if (I.boxHigh && I.price > I.boxHigh) d += 15; if (I.prevHigh && I.price > I.prevHigh) d += 15;
    const direction = Math.round(clamp(50 + d / 2));
    // 급락 위험: 일봉 연구에서 다음 날 녹는 비율과 관계가 확인된 항목(검증) + 장중 참고 항목(미검증)
    const fade = I.dayHigh ? I.price / I.dayHigh - 1 : 0, tov = x.shares && I.price ? (this.bars.reduce((a, q) => a + (q.vw || q.c) * q.v, 0)) / (x.shares * I.price) : null;
    const v = []; const r = [];
    if (I.ret >= 0.5) v.push(['하루 +50% 이상', 25]); if (fade <= -0.22) v.push(['고점 대비 22% 이상 밀림', 25]); if (I.vwapGap <= -0.08) v.push(['VWAP보다 8% 이상 아래', 20]); if (tov >= 10) v.push(['거래대금이 시총의 10배 이상', 20]); if (x.sharesRatio60 >= 1.5) v.push(['60거래일 주식수 +50% 이상', 30]);
    if (x.small && x.shares && I.price * x.shares < 15e6) r.push(['초소형(시총 $15M 미만)', 10]); if (I.vwapGap >= 0.3) r.push(['VWAP 대비 30% 이상 이격', 10]); if (x.spreadPct == null) r.push(['호가 스프레드 미확인', 5]);
    const melt = Math.round(clamp([...v, ...r].reduce((a, q) => a + q[1], 0)));
    let rel = 100; const miss = [];
    if (!x.shares) { rel -= 20; miss.push('발행주식수 없음'); } if (!x.newsChecked) { rel -= 15; miss.push('뉴스·공시 미확인'); } if (x.spreadPct == null) { rel -= 10; miss.push('호가 미확보'); }
    if (!x.prevClose || !x.avgVol20) { rel -= 30; miss.push('전일·평균 거래량 없음'); } if (!x.curve) { rel -= 20; miss.push('시간대별 거래량 곡선 없음'); }
    if (x.lagSec != null && x.lagSec > 120) { rel -= 50; miss.push(`데이터 지연 ${Math.round(x.lagSec)}초`); }
    return { anomaly, direction, melt, meltVerified: v.map(q => q[0]), meltReference: r.map(q => q[0]), reliability: clamp(rel), missing: miss };
  }
  summary() { return { T: this.x.T, date: this.x.date, version: VERSION, method: this.c.method, stage: this.stage, stageName: STAGE[this.stage], episodes: this.episode, events: this.events }; }
}
const f1 = x => x == null ? '—' : x.toFixed(1), p = x => x == null ? '—' : x < 1 ? x.toFixed(4) : x.toFixed(2), pc1 = x => x == null ? '—' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const slim = I => { const o = {}; for (const [k, v] of Object.entries(I)) o[k] = typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v; return o; };
module.exports = { Detector, buildCurve, DEFAULTS, VERSION, STAGE, etMin, hm };
