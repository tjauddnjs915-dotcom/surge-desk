// NYSE 거래일 달력 (2025–2027). 매년 NYSE 공지로 갱신 필요.
'use strict';
const HOLIDAYS = new Set([
  '2025-01-01','2025-01-09','2025-01-20','2025-02-17','2025-04-18','2025-05-26','2025-06-19','2025-07-04','2025-09-01','2025-11-27','2025-12-25',
  '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
  '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24']);
const EARLY_CLOSE = new Set(['2025-07-03','2025-11-28','2025-12-24','2026-11-27','2026-12-24','2027-11-26']);
const HOLIDAY_NAME = {'11-26':'추수감사절','11-27':'추수감사절','12-25':'크리스마스','01-01':'신정','07-03':'독립기념일(대체)','07-04':'독립기념일'};
const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = s => new Date(s + 'T00:00:00Z');
function isTradingDay(s) { const w = parse(s).getUTCDay(); return w !== 0 && w !== 6 && !HOLIDAYS.has(s); }
function addDays(s, n) { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return fmt(d); }
function prevTradingDay(s) { let d = addDays(s, -1); while (!isTradingDay(d)) d = addDays(d, -1); return d; }
function nextTradingDay(s) { let d = addDays(s, 1); while (!isTradingDay(d)) d = addDays(d, 1); return d; }
function tradingDaysBack(end, n) { const out = []; let d = isTradingDay(end) ? end : prevTradingDay(end); while (out.length < n) { out.unshift(d); d = prevTradingDay(d); } return out; }
function tradingDaysBetween(a, b) { let n = 0, d = a; while (d < b) { d = nextTradingDay(d); n++; } return n; }
// 미국 동부시간 오프셋 (DST: 3월 둘째 일요일 ~ 11월 첫째 일요일)
function etOffsetHours(s) {
  const y = +s.slice(0, 4);
  const nthSun = (m, k) => { const d = new Date(Date.UTC(y, m, 1)); const first = (7 - d.getUTCDay()) % 7 + 1; return fmt(new Date(Date.UTC(y, m, first + 7 * (k - 1)))); };
  return (s >= nthSun(2, 2) && s < nthSun(10, 1)) ? -4 : -5;
}
function sessionOf(hhmm) { // 동부시간 'HH:MM'
  if (hhmm < '04:00') return '휴장 시간';
  if (hhmm < '09:30') return '프리마켓';
  if (hhmm < '16:00') return '정규장';
  if (hhmm < '20:00') return '시간외';
  return '장 마감 후';
}
function holidayName(s) { return HOLIDAY_NAME[s.slice(5)] || '거래소 휴장일'; }
module.exports = { isTradingDay, prevTradingDay, nextTradingDay, tradingDaysBack, tradingDaysBetween, addDays, etOffsetHours, sessionOf, holidayName, EARLY_CLOSE, HOLIDAYS };
