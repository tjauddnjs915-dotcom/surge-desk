// 기존 db/(출처 미검증) → 신규 공개 DB(db/public) 이관. 기존 파일은 읽기만 하고 수정·삭제하지 않는다.
// 사용법: node pipeline/migrate-db.js [--legacy db] [--to db/public] [--evidence db/public/migration/evidence.json] [--dry]
// 규칙: 기록이 만들어진 거래일의 저장본을 만든 일일 실행(정상·감지 0건)이 모두 'PORTFOLIO_JSON 빈 값'으로 확인되면 '검증됨' → 공개 DB에 이관(출처 표시).
//       근거가 없거나 하나라도 불확실하면 '검토 필요' → db/public/migration/review.jsonl 에만 기록(공개 DB·통계에 넣지 않음).
//       이미 공개 DB에 있는 ID는 건너뜀(여러 번 실행해도 같은 결과).
'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const LEG = path.resolve(root, arg('legacy', 'db')), TO = path.resolve(root, arg('to', 'db/public')), EV = path.resolve(root, arg('evidence', 'db/public/migration/evidence.json')), DRY = process.argv.includes('--dry');
const rdL = f => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const rdJ = (f, d) => { try { return JSON.parse(fs.readFileSync(f)); } catch { return d; } };
const ev = rdJ(EV, null); if (!ev) { console.error(`근거 파일 없음: ${EV}`); process.exit(2); }
// 거래일별 판정: 그날 저장본을 만들 수 있는 실행(정상·감지 0건) 전부가 빈 값이어야 검증됨
const byDay = {};
for (const r of ev.runs) if (r.tradingDay && ['정상', '감지 0건'].includes(r.status)) (byDay[r.tradingDay] = byDay[r.tradingDay] || []).push(r);
const dayOk = d => { const rs = byDay[d]; if (!rs || !rs.length) return { ok: false, why: `${d} 저장본을 만든 실행 기록 없음` }; const bad = rs.filter(r => r.portfolioEnv !== 'empty'); return bad.length ? { ok: false, why: `${d} 실행 ${bad.map(r => r.run).join(',')} 근거 불충분(${bad[0].portfolioEnv})` } : { ok: true, runs: rs.map(r => r.run) }; };
const legD = rdL(path.join(LEG, 'detections.jsonl')), legC = rdL(path.join(LEG, 'changes.jsonl')), legS = rdJ(path.join(LEG, 'state.json'), { ep: {}, open: {} });
const curD = rdL(path.join(TO, 'detections.jsonl')), curC = rdL(path.join(TO, 'changes.jsonl'));
const have = new Set(curD.map(d => d.id)), haveC = new Set(curC.map(c => `${c.id}|${c.date}|${c.to}`));
const prevReview = new Set(rdL(path.join(TO, 'migration', 'review.jsonl')).map(x => x.key));
const out = { verified: [], review: [], changes: [], changesReview: [] }, verifiedIds = new Set();
for (const d of legD) {
  if (have.has(d.id)) { verifiedIds.add(d.id); continue; }
  const k = dayOk(d.date);
  if (k.ok) { out.verified.push({ ...d, visibility: 'public', provenance: { migratedFrom: 'db/detections.jsonl', basis: `거래일 ${d.date} 저장본을 만든 일일 실행 ${k.runs.join(', ')}의 로그에서 PORTFOLIO_JSON 빈 값 확인`, evidence: 'db/public/migration/evidence.json' } }); verifiedIds.add(d.id); }
  else out.review.push({ key: `D|${d.id}`, id: d.id, T: d.T, date: d.date, why: k.why });
}
for (const c of legC) {
  const key = `${c.id}|${c.date}|${c.to}`; if (haveC.has(key)) continue;
  const k = dayOk(c.date);
  if (verifiedIds.has(c.id) && k.ok) out.changes.push({ ...c, provenance: { migratedFrom: 'db/changes.jsonl', basis: `거래일 ${c.date} 실행 ${k.runs.join(', ')} 빈 값 확인` } });
  else out.changesReview.push({ key: `C|${key}`, id: c.id, T: c.T, date: c.date, why: verifiedIds.has(c.id) ? k.why : '원 기록이 검증되지 않음' });
}
console.log(`검증됨 ${out.verified.length}건 · 검토 필요 ${out.review.length}건 · 변경 이력 이관 ${out.changes.length}건 · 변경 이력 검토 필요 ${out.changesReview.length}건${DRY ? ' (시험 실행 — 저장 안 함)' : ''}`);
if (DRY) process.exit(0);
fs.mkdirSync(path.join(TO, 'migration'), { recursive: true });
for (const r of out.verified) fs.appendFileSync(path.join(TO, 'detections.jsonl'), JSON.stringify(r) + '\n');
for (const r of out.changes) fs.appendFileSync(path.join(TO, 'changes.jsonl'), JSON.stringify(r) + '\n');
for (const r of [...out.review, ...out.changesReview]) if (!prevReview.has(r.key)) fs.appendFileSync(path.join(TO, 'migration', 'review.jsonl'), JSON.stringify(r) + '\n');
// 상태(사건 연결·마지막 판정): 검증된 사건만 가져옴. 공개 DB에 상태가 이미 있으면 덮지 않음.
const sf = path.join(TO, 'state.json');
if (!fs.existsSync(sf) && out.verified.length) {
  const st = { lastDay: legS.lastDay, ep: {}, open: {} };
  for (const [id, e] of Object.entries(legS.ep || {})) if (verifiedIds.has(id)) st.ep[id] = e;
  for (const [T, id] of Object.entries(legS.open || {})) if (verifiedIds.has(id)) st.open[T] = id;
  fs.writeFileSync(sf, JSON.stringify(st, null, 1));
  fs.writeFileSync(path.join(TO, 'open-tickers.json'), JSON.stringify(Object.keys(st.open), null, 1));
}
const sp = path.join(LEG, 'splits.json'), spTo = path.join(TO, 'splits.json'); if (fs.existsSync(sp) && !fs.existsSync(spTo)) fs.copyFileSync(sp, spTo); // 시장 공용 자료(분할 기록)
fs.writeFileSync(path.join(TO, 'migration', 'summary.json'), JSON.stringify({ at: new Date().toISOString(), legacy: path.relative(root, LEG), verified: [...verifiedIds], review: out.review.map(r => r.id), changesMigrated: out.changes.length, changesReview: out.changesReview.length, note: '기존 db/ 파일은 그대로 둠(삭제·수정 안 함). 검토 필요 항목은 공개 DB·통계에 포함하지 않음.' }, null, 1));
