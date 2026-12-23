# 공개/개인 데이터 분리 구조

저장소와 Actions 실행 기록·캐시·산출물은 공개이므로, 공개 경로에서는 보유·관심 종목을 **아예 받지 않는다**.
개인 포트폴리오 판단은 로컬(또는 별도 비공개 환경)에서만 실행한다.

## 1. 데이터 흐름 (변경 전 → 후)

**변경 전**
```
Secret PORTFOLIO_JSON ─┐
                       ├─> run.js --adapter live ──> adapters/live.js (보유·관심 종목 우선 조회·항상 포함)
config/portfolio.json ─┘          │
                                  ├─> snapshot.js (보유·관심 행 포함, 보유 기준 판정) ──> data.json (portfolio 포함)
                                  │       └─> .cache/history/<날짜>.json  (전체 스냅샷, portfolio 포함) ──> 캐시 surge-<번호> 저장
                                  ├─> briefing-public.md (보유 행을 빼고 '보유 N종목 평가 완료' 표기) ──> reports/latest.md 커밋
                                  └─> picks.js (db/, r.held 행만 제외) ──> git add reports db
```
보유 종목이 시장 조건으로 잡혀도 공개본에서는 빠졌다(빠진 사실 자체가 단서). 다른 workflow는 `restore-keys: surge-`로 같은 캐시를 받았다.

**변경 후**
```
[공개 — GitHub Actions]
run.js --adapter live --public   (Secret 주입 없음. Secret·로컬 파일이 있어도 읽지 않고 빈 포트폴리오로 강제)
   ├─> adapters/live.js collect(publicMode)  : 우선 조회 대상 = 빈 집합, 포트폴리오가 오면 즉시 중단
   ├─> snapshot.js build(publicMode)         : visibility='public', portfolio 빈 값, 보유 기준 판정 없음
   ├─> write()                               : 공개 검증 실패 시 저장 안 하고 종료(3). 공개본 파일만 생성
   ├─> .cache/public/history/<날짜>.json     : 수집 실패 때는 공개 검증을 통과한 저장본만 재사용
   ├─> picks.js (db/public)                  : 입력 스냅샷 공개 검증 → 위반이면 DB 저장·보고 발행 없이 종료(3)
   ├─> privacy-check.js                      : 공개 산출물·DB·캐시 점검 → 실패면 캐시 저장·커밋·artifact 업로드 안 함
   └─> 명시 목록만 커밋: reports/latest.md, reports/<날짜>.md, reports/report.md(.json), reports/performance.md, db/public/*.json(l)
   캐시 키: surge-pub-v1-<번호> (모든 workflow의 restore-keys도 surge-pub-v1- — 예전 surge-<번호>는 자동 복원 안 됨)

[개인 — 로컬 PC 또는 비공개 환경]
PORTFOLIO_JSON 또는 config/portfolio.json(.gitignore)
run.js --adapter live --private  → out/private/*, .cache/private/history  (GitHub Actions에서는 실행 거부)
picks.js --private               → db/private (.gitignore), out/private/report.md
```

같은 시장 데이터면 포트폴리오가 무엇이든 공개 후보·브리핑·보고·DB가 바이트 단위로 같다(테스트 1).

## 2. 개인 분석 실행(로컬)

```bash
export POLYGON_API_KEY=...   # 터미널에서만, 파일로 저장하지 않기
export SEC_USER_AGENT="이름 이메일"
node pipeline/run.js --adapter live --private          # config/portfolio.json 또는 PORTFOLIO_JSON 사용
node pipeline/picks.js --private --snap out/private/data.json
```
결과는 `out/private/`, `db/private/` — 둘 다 커밋되지 않는다. 비공개 저장소의 Actions에서 돌리려면 `SURGE_ALLOW_PRIVATE_CI=1`을 명시해야 한다.

## 3. 기존 DB·캐시 이관

- 기존 `db/`(루트) 파일은 그대로 둔다(수정·삭제 없음). 신규 공개 DB는 `db/public/`.
- `pipeline/migrate-db.js`: 기록이 만들어진 거래일의 저장본을 만든 일일 실행이 **모두** 로그상 `PORTFOLIO_JSON` 빈 값이면 '검증됨'으로 이관(출처 표시), 아니면 `db/public/migration/review.jsonl`에 '검토 필요'로만 남긴다(공개 DB·통계 제외). 근거: `db/public/migration/evidence.json`.
- 예전 캐시(`surge-<번호>`)는 자동 복원하지 않는다. 일일 실행을 수동으로 돌릴 때 `seed_market_cache=true`를 고르면 예전 캐시에서 **시장 전체 공용 파일**(그룹 일봉·종목 목록·Nasdaq 시총·ETF·SEC 티커표)만 골라 옮기고 나머지(판정 저장본·업종 조회 결과·소셜·분봉)는 러너 안에서 버린다. 고르지 않으면 첫 실행에서 일봉을 다시 받는다(무료 요금제 약 1시간, Nasdaq 시총은 GitHub 접속 거부로 못 받아 소형주 판별이 줄어듦).

## 4. 남은 위험

- 공개 Actions 실행 기록(로그)은 저장소 설정의 보존 기간 동안 누구나 볼 수 있다. 수동 입력을 받는 workflow(사후 분석 `postmortem`)의 입력 티커도 로그에 남는다. 개인 관심 종목은 수동 입력 workflow에 넣지 말 것. `trend`는 공개 저장소에서 동작하지 않게 막았다.
- 개인 종목을 판정에서 뺐어도, 개인이 무엇을 보는지는 공개 산출물이 아니라 **사용자의 행동**(어떤 사후 분석을 요청했는지 등)으로 드러날 수 있다.
- `privacy-check.js`는 구조(포트폴리오·보유/관심 표시)와 이메일·전화번호 형태만 기계적으로 찾는다. 공개 Actions에는 비공개 대조 목록이 없으므로, 개인 종목명 자체를 문자열로 찾지는 못한다 — 구조상 들어갈 경로를 막는 방식이다.
