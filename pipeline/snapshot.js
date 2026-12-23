'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const { computeAt } = require('../engine/features');
const Decide = require('../engine/decide');
const L = require('./lib');
const VIS = require('../engine/visibility');

function etNow(iso) { const t = new Date(iso); const off = cal.etOffsetHours(new Date(t.getTime() - 5 * 3600e3).toISOString().slice(0, 10)); const e = new Date(t.getTime() + off * 3600e3); return { date: e.toISOString().slice(0, 10), hm: e.toISOString().slice(11, 16), off }; }

function slimF(f) { const o = { ...f }; return o; }

function build({ data, cfg, portfolio, day, nowIso, fetchError, dataDay, publicMode = false, dbDir }) {
  if (publicMode) { if (!VIS.isEmptyPortfolio(portfolio)) throw new Error('공개 모드인데 포트폴리오가 비어 있지 않음 — 중단'); portfolio = VIS.emptyPortfolio(); }
  const now = etNow(nowIso);
  const status = { now: `${now.date} ${now.hm} ET`, session: cal.sessionOf(now.hm) };
  const isTD = cal.isTradingDay(now.date);
  const expected = isTD && now.hm >= '16:00' ? now.date : (isTD ? cal.prevTradingDay(now.date) : cal.prevTradingDay(now.date));
  status.expectedDay = expected;
  if (!isTD) { status.code = 'holiday'; status.label = '휴장'; status.message = `오늘(${now.date})은 NYSE 휴장일(${cal.holidayName(now.date)})입니다. 직전 거래일 ${expected} 결과를 표시합니다.`; }
  if (fetchError) { status.code = 'failed'; status.label = '수집 실패'; status.message = `${now.hm} ET 수집 실패 — ${fetchError}. 직전 성공 거래일 ${dataDay} 결과를 표시합니다.`; }
  else if (dataDay < expected) { status.code = 'delayed'; status.label = '데이터 갱신 지연'; status.message = `${expected} 정규장 최종 데이터가 아직 도착하지 않았습니다(예정 ${cfg.schedule?.finalDataDueET || '18:00'} ET). ${dataDay} 결과를 표시합니다.`; }
  const evalDay = dataDay;
  const ctx = { ...L.buildContext(data), day: evalDay };
  const prevDay = cal.prevTradingDay(evalDay);
  const held = Object.fromEntries((portfolio.holdings || []).map(h => [h.ticker, h]));
  const watch = new Set(portfolio.watchlist || []);
  const big = Object.keys(data.tickers).length > 400;
  let track = new Set(); try { track = new Set(JSON.parse(require('fs').readFileSync(dbDir ? require('path').join(dbDir, 'open-tickers.json') : require('path').join(__dirname, '..', 'db', 'public', 'open-tickers.json')))); } catch { } // 매수 검토 추적 중인 종목은 판정 변경을 기록하도록 항상 계산
  const feats = L.allFeatures(data, ctx, cfg, { light: true });
  const db = L.eventDB(data, feats, cfg, evalDay);
  const rows = [];
  for (const tk of Object.values(data.tickers)) {
    let i = tk._idx[evalDay]; let stale = false;
    if (i == null) { if (!held[tk.ticker] && !watch.has(tk.ticker)) continue; const last = tk.bars.findLastIndex(b => b.d < evalDay); if (last < 0) continue; i = last; stale = true; }
    const f = computeAt(tk, i, { ...ctx, day: evalDay }, cfg); f.stale = stale;
    const ip = tk._idx[prevDay]; const fp = ip != null ? computeAt(tk, ip, { ...ctx, day: prevDay }, cfg) : null;
    // 대형 유니버스: 브라우저 재계산용 후보군만 저장(거래량 1.2배 이상 또는 ±4% 이상, 보유·관심)
    if (big && !held[tk.ticker] && !watch.has(tk.ticker) && !track.has(tk.ticker) && !(f.rvol >= 1.2 || Math.abs(f.ret1 || 0) >= 0.04 || (fp && (fp.rvol >= 1.2 || Math.abs(fp.ret1 || 0) >= 0.04)) || (f.accum && f.accum.flat && f.accum.score >= 3) || (f.social && f.social.mentions >= 10) || (f.meltx && f.meltx.ah && f.meltx.ah.up >= 0.3))) continue;
    const e = Decide.run(f, fp, cfg, held[tk.ticker] || null);
    const an = L.analogs(f, e.category, db, cfg);
    rows.push({ t: tk.ticker, name: tk.meta.name, sector: tk.meta.sector, exchange: tk.meta.exchange, held: held[tk.ticker] || null, watch: watch.has(tk.ticker), f, fp, analog: an, chart: tk.bars.slice(Math.max(0, i - 19), i + 1).map(b => [b.d, b.o, b.h, b.l, b.c, b.v]), e });
  }
  const det = rows.filter(r => r.e.category);
  if (!status.code) { status.code = det.length ? 'ok' : 'zero'; status.label = det.length ? '정상' : '감지 0건'; status.message = det.length ? `${evalDay} 정규장 최종 데이터 반영 완료.` : `${evalDay} 기준 포착 조건을 충족한 종목이 없습니다(정상 결과).`; if (data.meta?.secError) { status.label += ' · 공시 누락'; status.message += ' 단, SEC 공시와 뉴스 모두 수집 실패 — 가격·거래량만 반영, 재료 확인이 필요한 종목은 판단 보류.'; } }
  return {
    generatedAt: status.now, tradingDay: evalDay, prevTradingDay: prevDay, status,
    meta: { ...data.meta, indexName: data.indexName, sectorEtf: data.sectorEtf, universeN: Object.keys(data.tickers).length, eventsInAnalogDB: db.length, rowsNote: big ? '대형 유니버스: 후보군(거래량 1.2배 또는 ±4%, 매집 흔적 3점 이상)과 보유·관심 종목만 저장 — 브라우저 재계산도 이 범위 안' : null, limits: data.meta.limits || null, dataAsOf: `${evalDay} 16:00 ET 정규장 종가`, sessions: '프리마켓 04:00–09:30 · 정규장 09:30–16:00 · 시간외 16:00–20:00 (ET)' },
    visibility: publicMode ? VIS.PUBLIC : VIS.PRIVATE, config: cfg, portfolio, rows
  };
}

module.exports = { build, etNow };
