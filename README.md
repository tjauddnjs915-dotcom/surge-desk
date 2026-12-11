# Surge Desk — 미국 주식 급등주 탐색·거래량 이상감지·매매 판단·Muse 브리핑

```
engine/   calendar.js(NYSE 달력) · features.js(지표, 시점 분리) · decide.js(판정, Node·브라우저 공용)
adapters/ demo.js(합성 데이터, 상태 재현) · live.js(Polygon 호환 + SEC EDGAR, 미검증)
pipeline/ run.js(수집→판정→요약 HTML) · backtest.js(지표 효과 검증) · briefing.js(JS 없는 요약) · build-web.sh
config/   default.json(임계값) · portfolio.demo.json(데모용 가상 종목)
          실제 보유·관심 종목은 저장소에 두지 않고 GitHub Secret PORTFOLIO_JSON 에 넣는다(공개 저장소)
web/      대시보드(index.html + decide.js + data/*.json + briefing/*.html)
```

## 실행
- 데모 전체 빌드: `./pipeline/build-web.sh` (정상·감지 0건·지연·실패·휴장 5개 상태 생성)
- 실데이터: `POLYGON_API_KEY=... SEC_USER_AGENT="이름 연락처" node pipeline/run.js --adapter live`
- 검증: `node pipeline/backtest.js` (실데이터에서 `--apply` 시 개선 없는 지표를 기본 판정에서 제거. 합성 데이터에서는 반영 거부)
- 매일 갱신: `.github/workflows/daily.yml` (18:40 ET 이후 실행, 공개본만 Pages에 배포)

## 한계
- 작성 환경에서 시장 데이터 호스트가 차단돼 live.js는 실행 검증하지 못했다. 데모 화면·검증 수치는 모두 합성 데이터다.
- 실데이터 검증에 필요: 상장폐지 종목 포함 일봉(Polygon `active=false` 티커), 시점별 공시(EDGAR acceptanceDateTime), 과거 거래정지 이력, 과거 실적 일정, (선택) 과거 NBBO. 상장폐지 이력이 없으면 생존 편향이 있다고 결과에 표시해야 한다.
- 8-K Item 2.02(실적)의 상회/하회·가이던스 방향은 본문 분류가 필요하다. 미분류 시 '재료 확인 필요'(0점)로 둔다.
- 수집 실패 시 직전 성공일 결과는 out/history/<날짜>.json 저장본을 써야 한다(데모는 같은 합성 데이터로 재현).

## 공개 범위
- 저장소는 공개. reports/latest.md 는 보유·관심 종목을 뺀 공개본이며 Muse가 로그인 없이 읽는다:
  https://raw.githubusercontent.com/tjauddnjs915-dotcom/surge-desk/main/reports/latest.md
- 실행 기록과 산출물에도 보유 종목을 남기지 않는다. API 키는 Secrets에만 있다.
