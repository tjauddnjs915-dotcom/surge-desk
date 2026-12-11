#!/usr/bin/env bash
# 모든 상태 스냅샷·검증을 만들고 web/ 에 대시보드 파일을 모은다.
set -euo pipefail
cd "$(dirname "$0")/.."
node pipeline/run.js --now 2026-12-10T20:10:00-05:00 --out out/normal
node pipeline/run.js --now 2026-12-10T20:10:00-05:00 --calm --out out/zero
node pipeline/run.js --now 2026-12-10T19:20:00-05:00 --simulate delay --out out/delay
node pipeline/run.js --now 2026-12-10T20:30:00-05:00 --simulate failure --out out/failure
node pipeline/run.js --now 2026-11-26T19:00:00-05:00 --out out/holiday
[ -f out/validation.json ] || node pipeline/backtest.js
mkdir -p web/data web/briefing
cp engine/decide.js web/decide.js
cp out/validation.json web/data/validation.json
for s in normal zero delay failure holiday; do
  cp out/$s/data.json web/data/$s.json
  cp out/$s/briefing.html web/briefing/$s.html
  cp out/$s/briefing-public.html web/briefing/$s-public.html
done
