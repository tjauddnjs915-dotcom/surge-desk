// Muse용 일일 요약: 자바스크립트 없이 읽히는 정적 HTML (텍스트 + 표)
'use strict';
// 매집 의심은 대형 유니버스에서 많이 나올 수 있어 신호 강도 상위만 표시
const ACC_MAX = 15;
const accNote = (A, md) => { const t = `박스권에서 거래량·자금 흐름이 매수 쪽으로 기운 흔적(6개 중 4개 이상). 박스 상단 돌파 + 거래량 확인 시 초기 신호로 넘어감.${A.length > ACC_MAX ? ` 전체 ${A.length}종목 중 상위 ${ACC_MAX}개만 표시.` : ''}`; return md ? `_${t}_\n\n` : `<p class="note">${t}</p>`; };
const D = require('../engine/decide');
// 소형주 표: 시총 상한 이하 중 포착된 종목(진입 검토·관망·제외 포함). 진입 검토 → 관망 → 제외, 같은 그룹은 신호 강도 순
const { meltRisk } = require('../engine/meltrisk');
const { pumpSuspect } = require('../engine/pumpwatch');
// 단타 연구 결과(reports/daytrade.json)의 단계별 '녹는 날' 비율 — 없으면 비율 없이 단계만
let MELT = null; try { MELT = require('../reports/daytrade.json').byLevel; } catch { }
const melt = f => { const x = f.meltx || {}; return meltRisk({ ret: f.ret1, fade: f.fadeFromHigh, vwapPos: f.vwapPos, turnover: f.marketCap ? f.dollarVol / f.marketCap : null, rvol: f.rvol, sharesRatio: x.sharesRatio, ahUp: x.ah && x.ah.up, ahNews: x.ah && x.ah.news }); };
const DIL = (() => { try { const r = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'reports', 'dilution.json'))).rows.find(x => x.band === '+20% 이상' && x.name === '50% 이상'); return r && r.all.n ? r.all : null; } catch { return null; } })();
const meltTxt = f => { const m = melt(f); if (!m) return ''; const r = m.ahPump ? ' (시간외 펌핑 모양 — 여러 건 검증 전 신호)' : m.dil && DIL ? ` (주식수 +50% 이상 급등일 과거 ${DIL.n}건 중 다음 날 녹음 ${Math.round(DIL.dump * 100)}%)` : MELT && MELT[m.level] && MELT[m.level].all.n ? ` (과거 ${MELT[m.level].all.n}건 중 다음 날 녹음 ${Math.round(MELT[m.level].all.dump)}%)` : ''; return ` · 녹을 위험 ${m.level}${r}${m.flags.length ? ': ' + m.flags.join(', ') : ''}`; };
const capTxt = (f, k) => (f.marketCap == null ? '시총 미확인' : `시총 $${(f.marketCap / 1e6).toFixed(1)}M (약 ${Math.round(f.marketCap * k / 1e8).toLocaleString('en-US')}억원)`) + meltTxt(f);
// 작업 의심: 소형주 중 펌핑 모양 2개 이상(초소형만으로는 해당 안 됨). 점수 → 녹을 위험 낮은 순
function pumpRows(snap, vis) {
  if (!snap.config.smallcap || !snap.config.smallcap.enabled) return null;
  const ord = { 낮음: 0, 보통: 1, 높음: 2 };
  return vis.filter(r => !r.held && D.isSmall(r.f, snap.config) && pumpSuspect(r.f).suspect).sort((a, b) => pumpSuspect(b.f).reddit - pumpSuspect(a.f).reddit || pumpSuspect(b.f).score - pumpSuspect(a.f).score || (ord[(melt(a.f) || {}).level] ?? 1) - (ord[(melt(b.f) || {}).level] ?? 1));
}
const pumpTxt = f => { const p = pumpSuspect(f); return `작업 의심 ${p.score}/6: ${p.items.map(x => x.t).join(', ')}`; };
const pumpNote = (snap, n, md) => { const m = snap.meta; const t = `세력·홍보성 펌핑에서 흔한 모양(레딧 언급 급증 · 재료 없는 급등 · 반복 급등 · 박스권 매집 흔적 · 보도자료 몰림 · 초소형) 중 2개 이상인 소형주. 레딧 언급: ${m.socialSource || '수집 실패 — 레딧 항목 제외'}. 매수 신호가 아니라 감시 표시예요. 펌핑은 대개 급락(덤핑)으로 끝나니 '녹을 위험'과 함께 보세요. 레딧 항목은 과거 이력이 없어 아직 검증 전이에요.${n > 15 ? ` 전체 ${n}종목 중 15개만 표시.` : ''}`; return md ? `_${t}_\n\n` : `<p class="note">${t}</p>`; };
function smallRows(snap, vis) {
  const S = snap.config.smallcap; if (!S || !S.enabled) return null;
  const g = r => r.e.verdict === '진입 검토' ? 0 : r.e.excluded || r.e.verdict === '판단 보류' ? 2 : 1;
  return vis.filter(r => (r.e.category || (melt(r.f) || {}).ahPump) && !r.held && D.isSmall(r.f, snap.config)).sort((a, b) => g(a) - g(b) || b.e.strength - a.e.strength);
}
const smallNote = (snap, n, md) => { const S = snap.config.smallcap, m = snap.meta; const t = `시총 ${Math.round(S.maxMcapKrw / 1e8).toLocaleString('en-US')}억원(약 $${(S.maxMcapKrw / S.krwPerUsd / 1e6).toFixed(0)}M, 환율 ${S.krwPerUsd}원 가정) 이하에서 오늘 포착된 종목. 소형주 기준: 주가 $${S.minPrice} 이상 · 평균 거래대금 $${(S.minDollarVol / 1e6).toFixed(1)}M 이상. 시총 출처: ${m.capsSource || '미확보'}. 소형주는 유상증자·ATM 희석과 상장폐지 위험이 커서 '희석' 위험을 먼저 보세요. '녹을 위험'은 오늘 +20% 이상·거래량 3배 이상 급등한 종목에만 붙는 다음 날 급락(갭 −15% 이하 또는 −25% 이하) 가능성 3단계예요. 여기에 두 신호를 더 봐요: 급등일에 60거래일 새 발행주식수가 +50% 이상이면 '높음', 급등일이 아니어도 장 마감 뒤 시간외에서 뉴스 없이 +30% 이상 뛰었으면 '높음'(시간외 펌핑 모양 — 아직 여러 건 검증 전). 낮음이어도 다음 날 하루 거래 수익은 검증되지 않았어요.${n > S.maxShow ? ` 전체 ${n}종목 중 ${S.maxShow}개만 표시.` : ''}`; return md ? `_${t}_\n\n` : `<p class="note">${t}</p>`; };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RISK_ORDER = ['거래정지', '희석', '추격 위험', '임박한 실적', '근거 충돌', '재료 신뢰도', '유지력', '손익비', '데이터 부족'];

function strongest(e) {
  if (e.category === '매집 의심') return e.triggers.slice(1, 3).join(' · ') || e.triggers[0];
  const ks = ['price', 'fund', 'market', 'risk'].filter(k => e.pillars[k].s != null && e.pillars[k].s > 0).sort((a, b) => e.pillars[b].s - e.pillars[a].s);
  if (!ks.length) return e.triggers[0] || '뚜렷한 우호 근거 없음';
  return `${D.PLABEL[ks[0]]} +${e.pillars[ks[0]].s}: ${e.pillars[ks[0]].why.split(' · ')[0]}`;
}
function biggestRisk(e) {
  if (e.conflict) return e.reason.replace(/^근거 충돌 — /, '근거 충돌: ');
  if (e.excluded) return `제외: ${e.excluded}`;
  if (e.held && e.verdict !== '보유') return e.reason;
  const c = [...e.contra].filter(x => e.category !== '매집 의심' || !['손익비', '추격 위험', '유지력'].includes(x.k)).sort((a, b) => RISK_ORDER.indexOf(a.k) - RISK_ORDER.indexOf(b.k))[0];
  if (e.held && !c) return e.reason;
  return c ? `${c.k}: ${c.t}` : e.category === '매집 의심' ? '돌파 실패·박스 하단 이탈 가능 (일봉 흔적만으로는 매수 주체 확인 불가)' : '특이 위험 없음';
}
function nextCheck(e) {
  const g = k => (e.next.find(x => x.k === k) || {}).t;
  if (e.held) return e.verdict === '보유' ? `축소 전환: ${g('비중 축소 검토로 전환')}` : `매도 전환: ${g('매도 검토로 전환')} / 유지 조건: ${g('보유 유지')}`;
  if (e.category === '매집 의심' && !e.excluded) return `${g('초기 신호 전환')} → 초기 신호 / 무효화: ${g('매집 판단 무효화')}`;
  if (e.verdict === '진입 검토') return `진입 ${g('진입 검토 가격대')} · 무효화 ${g('판단 무효화')}`;
  if (e.excluded) return '거래 재개·유동성 기준 충족 여부';
  if (e.verdict === '판단 보류') return e.missing.length ? '누락 데이터 수집 후 재평가' : '충돌 근거(공시·희석) 수동 확인';
  return g('진입 검토 가격대') ? `${g('진입 검토 가격대')} 재확인 시 재평가` : '포착 조건 충족 여부';
}
function source(r, meta) {
  const c = (r.f.catalysts || [])[0];
  return `${meta.source}${c ? ` · ${c.source} ${c.form} ${c.ts.slice(0, 16).replace('T', ' ')} ET` : ''}`;
}
function row(r, meta, k, pump) {
  const e = r.e;
  return `<tr><td><b>${esc(r.t)}</b>${k ? `<br><small>${esc(capTxt(r.f, k))}</small>` : ''}${pump ? `<br><small>${esc(pumpTxt(r.f))}</small>` : ''}</td><td>${esc(e.prevVerdict || '없음')} → <b>${esc(e.verdict)}</b></td><td>${esc(strongest(e))}</td><td>${esc(biggestRisk(e))}</td><td>${esc(nextCheck(e))}</td><td>${esc(source(r, meta))}</td></tr>`;
}
const HEAD = '<thead><tr><th>티커</th><th>전일 판단 → 오늘 판단</th><th>가장 강한 근거</th><th>가장 큰 위험</th><th>다음 확인 조건</th><th>출처</th></tr></thead>';
const table = (rows, meta, empty, k, pump) => rows.length ? `<table>${HEAD}<tbody>${rows.map(r => row(r, meta, k, pump)).join('')}</tbody></table>` : `<p class="empty">${esc(empty)}</p>`;

function renderBriefing(snap, { redactHoldings }) {
  const { status: st, meta } = snap; let rows = snap.rows;
  const heldT = new Set(rows.filter(r => r.held).map(r => r.t));
  const vis = redactHoldings ? rows.filter(r => !heldT.has(r.t) && !(r.watch && !r.e.category)) : rows;
  const holdChanged = rows.filter(r => r.held && r.e.changed), holdSame = rows.filter(r => r.held && !r.e.changed);
  const entry = vis.filter(r => r.e.verdict === '진입 검토' && !r.held);
  const det = vis.filter(r => r.e.category && !r.e.excluded && r.e.verdict !== '진입 검토' && !(r.e.verdict === '판단 보류'));
  const cat = k => det.filter(r => r.e.category === k).sort((a, b) => b.e.strength - a.e.strength);
  const excl = vis.filter(r => r.e.category && (r.e.excluded || r.e.verdict === '판단 보류') && !r.held);
  const stale = st.code !== 'ok' && st.code !== 'zero';
  const SM = smallRows(snap, vis), N = k => SM ? k + 1 : k, PM = pumpRows(snap, vis), M = k => N(k) + (PM ? 1 : 0);
  const plain = [
    `상태: ${st.label}`, `미국 거래일: ${snap.tradingDay}`, `보유 판단 변경 ${redactHoldings ? '비공개' : holdChanged.length + '건'}`, `신규 진입 검토 ${entry.length}건`, ...(SM ? [`소형주 포착 ${SM.length}건`] : []), ...(PM ? [`작업 의심 ${PM.length}건`] : []),
    `매집 의심 ${cat('매집 의심').length} · 초기 신호 ${cat('초기 신호').length} · 당일 급등 ${cat('당일 급등').length} · 후속 강세 ${cat('후속 강세 후보').length} · 제외 ${excl.length}`];
  return `<!DOCTYPE html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Surge Desk 일일 브리핑</title>
<meta name="claude:search" content="미국 주식 급등주·거래량 이상감지 일일 요약 페이지. 보유 종목 판단 변경, 신규 진입 검토, 포착 종목, 제외 종목을 표로 정리하며 자바스크립트 없이 읽힌다. 장 마감 브리핑, 스캐너 리포트.">
<meta name="surge:status" content="${esc(st.code)}"><meta name="surge:trading-day" content="${esc(snap.tradingDay)}">
<style>
/* VOICE 업무용 장 마감 보고 · IDEA 거래소 마감 게시판 · PICTURE 상태 띠와 표 · COLOUR 흰 바탕, 짙은 녹색, 산호색 경고 · TYPE 시스템 산세리프 · LAYOUT 한 열 */
:root{color-scheme:light dark;--bg:light-dark(#fff,#0f1714);--ink:light-dark(#10201b,#e9f2ee);--mut:light-dark(#4b5d57,#a8bab3);--rule:light-dark(#d6e0dc,#2a3a34);--g:#00463c;--warn:#c2412f}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 "Inter",system-ui,-apple-system,"Apple SD Gothic Neo","Noto Sans KR",sans-serif}
main{max-width:1180px;margin:0 auto;padding:24px max(4vw,16px) 48px}
h1{font-size:30px;line-height:1.15;margin:0 0 6px}h2{font-size:20px;margin:32px 0 8px;padding-top:12px;border-top:2px solid var(--g)}
.st{padding:12px 16px;border-radius:6px;background:var(--g);color:#fff;margin:12px 0}.st.bad{background:var(--warn)}.st b{font-size:18px}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;vertical-align:top;padding:7px 8px;border-bottom:1px solid var(--rule)}th{color:var(--mut);font-weight:600}
.wrap{overflow-x:auto}.empty{color:var(--mut);padding:8px 0;margin:0}.meta td:first-child{color:var(--mut);white-space:nowrap;width:11em}
.note{font-size:13px;color:var(--mut)}
</style></head><body><main>
<h1>Surge Desk 일일 브리핑 — ${esc(snap.tradingDay)}</h1>
<p class="note">${redactHoldings ? '공개본: 보유 종목 정보는 제외됨.' : '전체본: 보유 종목 포함 — 외부 공개 금지.'} 시장 데이터는 ${esc(meta.providerNote || meta.source)}.</p>
<div class="st${stale ? ' bad' : ''}" id="status" data-status="${esc(st.code)}"><b>상태: ${esc(st.label)}</b> — ${esc(st.message)}</div>
<div class="wrap"><table class="meta"><tbody>
<tr><td>미국 거래일</td><td>${esc(snap.tradingDay)}${stale ? ` (직전 거래일 결과 · 기대 거래일 ${esc(st.expectedDay)})` : ''}</td></tr>
<tr><td>데이터 기준 시각</td><td>${esc(meta.dataAsOf)}</td></tr>
<tr><td>지연 여부</td><td>${esc(meta.delay)} — 실시간 아님. 프리마켓·시간외 값은 별도 표기.</td></tr>
<tr><td>출처</td><td>${esc(meta.source)} · 공시: ${esc(meta.filingSource || 'EDGAR 형식(합성)')}</td></tr>
<tr><td>생성 시각</td><td>${esc(snap.generatedAt)} (${esc(st.session)})</td></tr>
<tr><td>감시 범위</td><td>미국 거래소 보통주 ${esc(meta.universeN)}종목 (ETF·ETN·ADR·우선주·워런트·OTC 제외, 주가 $${esc(snap.config.universe.minPrice)} 미만 제외)</td></tr>
</tbody></table></div>
<h2>요약</h2><p>${plain.map(esc).join('<br>')}</p>
<h2>1. 보유 종목 중 판단 변경</h2>
${redactHoldings ? (snap.visibility === 'public' ? `<p class="empty">공개본은 보유·관심 종목 없이 시장 조건만으로 생성됩니다. 개인 포트폴리오 판단은 로컬에서 따로 실행합니다.</p>` : `<p class="empty">공개본에서는 보유 종목을 표시하지 않습니다.</p>`) : table(holdChanged, meta, '판단이 바뀐 보유 종목 없음') + (holdSame.length ? `<p class="note">판단 유지: ${holdSame.map(r => esc(`${r.t} ${r.e.verdict}`)).join(' · ')}</p>` : '')}
<h2>2. 신규 진입 검토</h2>
${table(entry, meta, '오늘 진입 검토 후보 없음')}
${SM ? `<h2>3. 소형주 (시총 ${Math.round(snap.config.smallcap.maxMcapKrw / 1e8).toLocaleString('en-US')}억원 이하)</h2>${smallNote(snap, SM.length)}${table(SM.slice(0, snap.config.smallcap.maxShow), meta, '오늘 포착된 소형주 없음', snap.config.smallcap.krwPerUsd)}` : ''}
${PM ? `<h2>${N(3)}. 작업 의심 (소형주)</h2>${pumpNote(snap, PM.length)}${table(PM.slice(0, 15), meta, '오늘 작업 의심 소형주 없음', snap.config.smallcap.krwPerUsd, true)}` : ''}
<h2>${M(3)}. 매집 의심 (돌파 전 — 진입 신호 아님)</h2>${accNote(cat('매집 의심'))}${table(cat('매집 의심').slice(0, ACC_MAX), meta, '매집 의심 없음')}
<h2>${M(4)}. 초기 신호</h2>${table(cat('초기 신호'), meta, '초기 신호 없음')}
<h2>${M(5)}. 당일 급등</h2>${table(cat('당일 급등'), meta, '당일 급등 없음')}
<h2>${M(6)}. 후속 강세 후보</h2>${table(cat('후속 강세 후보'), meta, '후속 강세 후보 없음')}
<h2>${M(7)}. 주요 제외 종목</h2>${table(excl, meta, '제외 종목 없음')}
<p class="note">판정은 매수·매도 권유가 아니라 사전에 정한 조건의 점검 결과입니다. 기준값과 검증 결과는 대시보드 설정·검증 화면에서 확인합니다.</p>
</main></body></html>`;
}
module.exports = { renderBriefing };

// 같은 내용을 Markdown 표로: 저장소의 reports/latest.md (GitHub가 표로 보여줌, 로그인한 읽기 전용 계정용)
function renderMarkdown(snap, { redactHoldings }) {
  const { status: st, meta } = snap; const rows = snap.rows;
  const cell = s => String(s ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');
  const heldT = new Set(rows.filter(r => r.held).map(r => r.t));
  const vis = redactHoldings ? rows.filter(r => !heldT.has(r.t) && !(r.watch && !r.e.category)) : rows;
  const holdChanged = rows.filter(r => r.held && r.e.changed), holdSame = rows.filter(r => r.held && !r.e.changed);
  const entry = vis.filter(r => r.e.verdict === '진입 검토' && !r.held);
  const det = vis.filter(r => r.e.category && !r.e.excluded && r.e.verdict !== '진입 검토' && r.e.verdict !== '판단 보류');
  const cat = k => det.filter(r => r.e.category === k).sort((a, b) => b.e.strength - a.e.strength);
  const excl = vis.filter(r => r.e.category && (r.e.excluded || r.e.verdict === '판단 보류') && !r.held);
  const tbl = (list, empty, k, pump) => list.length ? ['| 티커 | 전일 판단 → 오늘 판단 | 가장 강한 근거 | 가장 큰 위험 | 다음 확인 조건 | 출처 |', '|---|---|---|---|---|---|',
    ...list.map(r => `| **${cell(r.t)}**${k ? `<br>${cell(capTxt(r.f, k))}` : ''}${pump ? `<br>${cell(pumpTxt(r.f))}` : ''} | ${cell(r.e.prevVerdict || '없음')} → **${cell(r.e.verdict)}** | ${cell(strongest(r.e))} | ${cell(biggestRisk(r.e))} | ${cell(nextCheck(r.e))} | ${cell(source(r, meta))} |`)].join('\n') : `_${empty}_`;
  const stale = st.code !== 'ok' && st.code !== 'zero';
  const SM = smallRows(snap, vis), N = k => SM ? k + 1 : k, SC = snap.config.smallcap, PM = pumpRows(snap, vis), M = k => N(k) + (PM ? 1 : 0);
  return `# Surge Desk 일일 브리핑 — ${snap.tradingDay}

> **상태: ${st.label}** — ${cell(st.message)}

| 항목 | 내용 |
|---|---|
| 미국 거래일 | ${snap.tradingDay}${stale ? ` (직전 거래일 결과 · 기대 거래일 ${st.expectedDay})` : ''} |
| 데이터 기준 시각 | ${cell(meta.dataAsOf)} |
| 지연 여부 | ${cell(meta.delay)} — 실시간 아님 |
| 출처 | ${cell(meta.source)} · 공시: ${cell(meta.filingSource || 'EDGAR')} |
| 생성 시각 | ${cell(snap.generatedAt)} |
| 감시 범위 | 미국 거래소 보통주 ${meta.universeN}종목 (ETF·ETN·ADR·우선주·워런트·OTC 제외) |
${meta.limits ? `| 데이터 한계 | ${cell(meta.limits)} |\n` : ''}
**요약:** 보유 판단 변경 ${redactHoldings ? '비공개' : holdChanged.length + '건'} · 신규 진입 검토 ${entry.length}건${SM ? ` · 소형주 포착 ${SM.length}` : ''}${PM ? ` · 작업 의심 ${PM.length}` : ''} · 매집 의심 ${cat('매집 의심').length} · 초기 신호 ${cat('초기 신호').length} · 당일 급등 ${cat('당일 급등').length} · 후속 강세 ${cat('후속 강세 후보').length} · 제외 ${excl.length}

## 1. 보유 종목 중 판단 변경
${redactHoldings ? (snap.visibility === 'public' ? `_공개본은 보유·관심 종목 없이 시장 조건만으로 생성됩니다. 개인 포트폴리오 판단은 로컬에서 따로 실행합니다._` : `_공개본에서는 보유 종목을 표시하지 않습니다._`) : tbl(holdChanged, '판단이 바뀐 보유 종목 없음') + (holdSame.length ? `\n\n판단 유지: ${holdSame.map(r => `${r.t} ${r.e.verdict}`).join(' · ')}` : '')}

## 2. 신규 진입 검토
${tbl(entry, '오늘 진입 검토 후보 없음')}

${SM ? `## 3. 소형주 (시총 ${Math.round(SC.maxMcapKrw / 1e8).toLocaleString('en-US')}억원 이하)
${smallNote(snap, SM.length, true)}${tbl(SM.slice(0, SC.maxShow), '오늘 포착된 소형주 없음', SC.krwPerUsd)}

` : ''}${PM ? `## ${N(3)}. 작업 의심 (소형주)
${pumpNote(snap, PM.length, true)}${tbl(PM.slice(0, 15), '오늘 작업 의심 소형주 없음', SC.krwPerUsd, true)}

` : ''}## ${M(3)}. 매집 의심 (돌파 전 — 진입 신호 아님)
${accNote(cat('매집 의심'), true)}${tbl(cat('매집 의심').slice(0, ACC_MAX), '매집 의심 없음')}

## ${M(4)}. 초기 신호
${tbl(cat('초기 신호'), '초기 신호 없음')}

## ${M(5)}. 당일 급등
${tbl(cat('당일 급등'), '당일 급등 없음')}

## ${M(6)}. 후속 강세 후보
${tbl(cat('후속 강세 후보'), '후속 강세 후보 없음')}

## ${M(7)}. 주요 제외 종목
${tbl(excl, '제외 종목 없음')}

---
판정은 매수·매도 권유가 아니라 사전에 정한 조건의 점검 결과입니다.
`;
}
module.exports.renderMarkdown = renderMarkdown;
