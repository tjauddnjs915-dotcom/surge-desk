// 공개 산출물 개인정보 점검. 발행·커밋 전에 실행하고, 문제가 있으면 종료 코드 1로 멈춘다.
// 사용법: node pipeline/privacy-check.js <파일 또는 폴더>...
//   - JSON 스냅샷(rows·portfolio 포함): 공개용 표시·빈 포트폴리오·보유/관심 표시 행 없음
//   - DB(.jsonl/.json): 개인 모드 기록(visibility=private)·보유 표시 없음
//   - 모든 텍스트: 이메일 주소·한국 휴대전화 번호 형태 없음, 포트폴리오 필드 흔적 없음
//   - 선택: PRIVACY_DENYLIST_FILE(한 줄에 하나, 로컬에서만 — 공개 저장소·Actions에 두지 않음)에 적힌 문자열이 없음
// 출력에는 걸린 파일과 항목 종류만 적고, 걸린 문자열 자체는 적지 않는다(로그 공개 대비).
'use strict';
const fs = require('fs'), path = require('path');
const VIS = require('../engine/visibility');
const targets = process.argv.slice(2);
if (!targets.length) { console.error('점검할 파일·폴더를 지정하세요'); process.exit(2); }
const deny = process.env.PRIVACY_DENYLIST_FILE ? fs.readFileSync(process.env.PRIVACY_DENYLIST_FILE, 'utf8').split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#')) : [];
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, PHONE = /(?<!\d)01[016789][-. ]?\d{3,4}[-. ]?\d{4}(?!\d)/;
const files = []; const walk = p => { if (!fs.existsSync(p)) return; const st = fs.statSync(p); if (st.isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f)); else files.push(p); };
targets.forEach(walk);
const problems = [];
const bad = (f, what) => problems.push(`${f}: ${what}`);
const scanObj = (f, o) => {
  if (o && typeof o === 'object' && Array.isArray(o.rows) && 'portfolio' in o) { for (const v of VIS.publicViolations(o)) bad(f, v); }
  // 레코드 단위(DB): 개인 표시가 붙은 기록·보유 필드
  const recs = Array.isArray(o) ? o : [o];
  for (const r of recs) if (r && typeof r === 'object') { if (r.visibility === VIS.PRIVATE) bad(f, '개인 모드 기록'); if (r.held) bad(f, '보유 표시'); if (r.holdings && r.holdings.length) bad(f, '보유 목록'); if (r.watchlist && r.watchlist.length) bad(f, '관심 목록'); }
};
for (const f of files) {
  let txt; try { txt = fs.readFileSync(f, 'utf8'); } catch { continue; }
  if (txt.includes('\u0000')) continue; // 바이너리
  if (EMAIL.test(txt)) bad(f, '이메일 주소 형태');
  if (PHONE.test(txt)) bad(f, '휴대전화 번호 형태');
  deny.forEach((d, i) => { if (txt.includes(d)) bad(f, `비공개 목록 ${i + 1}번 항목`); });
  if (f.endsWith('.json')) { try { scanObj(f, JSON.parse(txt)); } catch { } }
  if (f.endsWith('.jsonl')) txt.split('\n').filter(Boolean).forEach((l, i) => { try { scanObj(`${f}:${i + 1}`, JSON.parse(l)); } catch { bad(f, `${i + 1}행 형식 오류`); } });
}
if (problems.length) { console.error(`[privacy] 공개 산출물 점검 실패 ${problems.length}건 — 발행 중단`); problems.slice(0, 50).forEach(p => console.error(' - ' + p)); process.exit(1); }
console.log(`[privacy] 공개 산출물 ${files.length}개 점검 통과${deny.length ? ` (비공개 목록 ${deny.length}개 대조)` : ''}`);
