// 사용법: node pipeline/run.js --now 2026-12-10T20:10:00-05:00 [--simulate failure|delay] [--calm] [--out out/normal]
'use strict';
const fs = require('fs'), path = require('path');
const cal = require('../engine/calendar');
const { build, etNow } = require('./snapshot');
const { renderBriefing } = require('./briefing');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true) : d; };
const root = path.join(__dirname, '..');
const cfg = { ...JSON.parse(fs.readFileSync(path.join(root, 'config/default.json'))), schedule: { finalDataDueET: '18:00' } };
const portfolio = JSON.parse(fs.readFileSync(path.join(root, 'config/portfolio.json')));
const nowIso = arg('now', new Date().toISOString());
const outDir = path.join(root, arg('out', 'out/normal'));
const adapter = arg('adapter', 'demo');
const now = etNow(nowIso);

function load(endDay) {
  if (adapter === 'demo') return require('../adapters/demo').generate({ end: '2026-12-10', calm: !!arg('calm') }); // 데모 데이터는 2026-12-10까지 고정 생성, 평가는 dataDay 시점 정보만 사용
  return require('../adapters/live').collect({ end: endDay, cfg, portfolio });
}

let expected = cal.isTradingDay(now.date) && now.hm >= '16:00' ? now.date : cal.prevTradingDay(now.date);
let data, fetchError = null, dataDay = expected;
const sim = arg('simulate');
try {
  if (sim === 'failure') throw new Error('가격 API 응답 오류 (HTTP 503, 3회 재시도 실패)');
  if (sim === 'delay') { dataDay = cal.prevTradingDay(expected); }
  data = load(dataDay);
  if (adapter !== 'demo') dataDay = data.days[data.days.length - 1];
} catch (err) {
  fetchError = err.message; dataDay = cal.prevTradingDay(expected);
  data = load(dataDay); // 실데이터에서는 out/history/<직전 성공일>.json 을 불러온다
}
const snap = build({ data, cfg, portfolio, day: dataDay, nowIso, fetchError, dataDay });
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify(snap));
fs.writeFileSync(path.join(outDir, 'briefing.html'), renderBriefing(snap, { redactHoldings: false }));
fs.writeFileSync(path.join(outDir, 'briefing-public.html'), renderBriefing(snap, { redactHoldings: true }));
const det = snap.rows.filter(r => r.e.category);
console.log(`[${snap.status.label}] ${snap.tradingDay} 감지 ${det.length} · 진입검토 ${snap.rows.filter(r => r.e.verdict === '진입 검토').length}`);
for (const r of snap.rows.filter(r => r.e.category || r.held || r.watch)) console.log(`${r.t.padEnd(6)} ${String(r.e.category || '-').padEnd(8)} ${String(r.e.prevVerdict).padEnd(8)}→ ${r.e.verdict.padEnd(8)} S${r.e.strength} | ${r.e.summary}`);
