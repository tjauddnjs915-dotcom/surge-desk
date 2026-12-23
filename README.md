# Surge Desk — 미국 주식 급등주 탐색·거래량 이상감지·매매 판단·Muse 브리핑

```
engine/   calendar.js(NYSE 달력) · features.js(지표, 시점 분리) · decide.js(판정, Node·브라우저 공용)
adapters/ demo.js(합성 데이터, 상태 재현) · live.js(Massive 일봉 + SEC EDGAR, 캐시 로더) · news.js(뉴스·보도자료 → 재료 분류)
pipeline/ run.js(수집→판정→요약 HTML) · backtest.js(지표 효과 검증) · briefing.js(JS 없는 요약) · build-web.sh
config/   default.json(임계값) · portfolio.demo.json(데모용 가상 종목)
          실제 보유·관심 종목은 저장소에 두지 않고 GitHub Secret PORTFOLIO_JSON 에 넣는다(공개 저장소)
web/      대시보드(index.html + decide.js + data/*.json + briefing/*.html)
```

## 실행
- 데모 전체 빌드: `./pipeline/build-web.sh` (정상·감지 0건·지연·실패·휴장 5개 상태 생성)
- 실데이터: `POLYGON_API_KEY=... SEC_USER_AGENT="이름 연락처" node pipeline/run.js --adapter live`
- 검증(합성): `node pipeline/backtest.js` · 검증(실데이터 캐시): `node pipeline/backtest.js --adapter cache --md reports/validation.md` — GitHub에서는 `surge-desk-validate` 워크플로가 매주 토요일 실행 (실데이터에서 `--apply` 시 개선 없는 지표를 기본 판정에서 제거. 합성 데이터에서는 반영 거부)
- 매일 갱신: `.github/workflows/daily.yml` (18:40 ET 이후 실행, 공개본만 `reports/latest.md`에 커밋)

## 포착 유형
- **매집 의심**(돌파 전): 직전 20거래일 박스권(등락 ±12% 이내)에서 아래 6개 흔적 중 4개 이상. 진입 신호가 아니라 감시 대상이며 박스 상단 돌파 + 거래량 확인 시 초기 신호로 넘어간다.
  상승일 거래량 우위(1.4배) · 자금 흐름 CMF ≥ 0.1 · OBV 선행 신고점 · 물량 흡수일(거래량 1.5배·등락 ±2.5% 이내·종가 상단) 2일 이상 · 저점 상승 · 거래대금 바닥 1.3배 상승
- **초기 신호**: 20일 저항 돌파 + 거래량(변동성 축소 또는 매집 흔적이 있으면 기준의 75%) · **당일 급등** · **후속 강세 후보**
- **소형주**(시총 500억원 이하, `config.smallcap`): 시총 = 발행주식수 × 종가(근사). 발행주식수는 Nasdaq 종목 스크리너(키 불필요) → 실패 시 Massive 종목 정보(실행당 30건, 60일 캐시). 소형주는 주가 $0.5·평균 거래대금 $0.3M 기준을 따로 쓰고, 브리핑 3번 표에 시총과 함께 모은다. 판정 규칙(추격·손익비·희석)은 같다.
- **녹을 위험**(소형주 급등일에만): 다음 날 갭 −15% 이하·−25% 이하 급락 가능성 3단계(`engine/meltrisk.js`). 보조 신호 2개: 급등일의 60거래일 발행주식수 +50% 이상(`reports/dilution.md`에서 앞·뒤 기간 모두 녹는 비율 약 2배) → 높음, 장 마감 뒤 시간외 뉴스 없는 +30% 이상 급등(검증 전) → 높음. 일일 실행에서 소형주 일부만 조회(`MELT_SHARE_LOOKUPS` 기본 8, `MELT_AH_LOOKUPS` 기본 12). 근거는 `reports/daytrade.md`(일봉 연구)와 `reports/intraday.md`(1분봉 장중 규칙 연구, `surge-desk-intraday` 워크플로).
- **작업 의심**(소형주): 레딧 언급 급증(ApeWisdom, 키 불필요) · 재료 없는 급등 · 20일 내 반복 급등 · 박스권 매집 흔적 · 보도자료 몰림 · 초소형 중 2개 이상(`engine/pumpwatch.js`). 감시 표시이며 매수 신호가 아니다. 레딧 언급은 매일 `.cache/social/<날짜>.json`에 쌓아 나중에 검증한다.
- 일봉만 쓰므로 실제 매수 주체(기관·세력)·블록딜·다크풀은 알 수 없다. "매집 흔적"은 그런 매수와 같은 모양의 거래 패턴이다.

## 장중 감지·누적 기록·보고 (2026-12-22 추가)

- 장중 급등 초입 감지 엔진 `engine/intraday.js`(4단계·점수 4종), 설정 `config/intraday.json` — 백테스트와 실시간 실행기가 같은 엔진·설정 사용.
- 감지 백테스트 `pipeline/detect-backtest.js` → `reports/detect-backtest.md` (워크플로 `surge-desk-detect`).
- 실시간 실행기 `pipeline/live-intraday.js`(재생 모드 포함) → `reports/live-status.md`. **현재 무료 요금제는 당일 데이터를 주지 않아 장중 운영 불가** — 요금제별 범위와 구조는 `docs/INTRADAY.md`.
- 매수 검토 누적 DB `db/public/`(추가만, 공개 전용), 추적·성과 `reports/performance.md`, AI 보고 자료 `reports/report.md` (`pipeline/picks.js`, 일일 실행에 포함).

## 한계
- 데모 화면·`out/validation.json`은 합성 데이터다. 실데이터 검증은 `reports/validation.md`.
- SEC EDGAR가 GitHub 서버 접속을 거부하는 경우 공시 대신 Massive 뉴스·보도자료로 재료를 판정한다(제목 기준 자동 분류).
- 실데이터 검증에 필요: 상장폐지 종목 포함 일봉(Polygon `active=false` 티커), 시점별 공시(EDGAR acceptanceDateTime), 과거 거래정지 이력, 과거 실적 일정, (선택) 과거 NBBO. 상장폐지 이력이 없으면 생존 편향이 있다고 결과에 표시해야 한다.
- 8-K Item 2.02(실적)의 상회/하회·가이던스 방향은 본문 분류가 필요하다. 미분류 시 '재료 확인 필요'(0점)로 둔다.
- 수집 실패 시 직전 성공일 결과는 out/history/<날짜>.json 저장본을 써야 한다(데모는 같은 합성 데이터로 재현).

## 공개 범위
- 저장소는 공개. 공개 Actions(일일 실행)는 `--public` 모드로만 돌고 보유·관심 종목을 받지 않는다 — 판정·브리핑·추적 DB는 시장 데이터만으로 만든다. 자세한 구조는 `docs/PRIVACY.md`.
- reports/latest.md 는 Muse가 로그인 없이 읽는다:
  https://raw.githubusercontent.com/tjauddnjs915-dotcom/surge-desk/main/reports/latest.md
- 개인 포트폴리오 판단은 로컬에서 `node pipeline/run.js --adapter live --private` (결과는 out/private, db/private — 커밋 안 됨).
- 커밋은 승인된 공개 산출물 목록만, 발행 전 `pipeline/privacy-check.js` 통과가 조건. API 키는 Secrets에만 있다.
