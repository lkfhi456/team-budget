# CLAUDE.md — 팀 예산관리

구글 시트를 DB로 쓰고, Apps Script 웹앱이 읽기·쓰기를 맡고, GitHub Pages 정적 페이지가 화면을 맡는 팀 예산관리 도구.

## 작업 규칙 (반드시 지킬 것)

1. **작업을 시작하면 먼저 읽는다**: `prd.md` → `plan.md` → `status.md` 순서로 읽고, 지금 어느 단계인지 확인한 뒤 시작한다.
2. **구현 전에 plan 확인받기**: 단계를 구현하기 전에 그 단계에서 할 일(바꿀 파일, 추가할 함수, 사용자가 직접 할 일)을 요약해서 보여주고 사용자 확인을 받는다. 확인 없이 코드를 쓰지 않는다.
3. **단계가 끝나면 status 갱신**: 단계를 마치면 `status.md` 의 단계표, 작업 로그, 다음 할 일을 갱신한다. 사용자가 직접 할 일이 남았으면 "사용자 대기"로 표시한다.
4. **가상 데이터만**: 시트와 코드, 문서에는 지어낸 데이터만 넣는다. 실제 부서명·사람 이름·금액·거래처를 넣지 않는다. 사용자가 실제 데이터를 주면 넣기 전에 보안 한계(`prd.md` 7절)를 다시 알리고 멈춘다.
5. **비밀값을 파일에 쓰지 않기**: 비밀번호, API 키, 토큰, 개인 이메일, 스프레드시트 ID 등을 코드나 문서에 쓰지 않는다. (`.clasp.json` 은 시트 ID 가 있어 git 제외) 웹앱 주소는 `docs/config.js` 한 곳에만 두며, 이 주소는 공개된다는 전제로 다룬다(비밀값이 아님을 문서에 명시).
6. **모르면 묻기**: 요구사항이 모호하거나, 문서끼리 맞지 않거나, 사용자 환경(구글 계정, 배포 상태, 저장소 이름)을 알 수 없으면 추측하지 말고 묻는다.

## 파일 구조 (목표)

```
prd.md               요구사항
plan.md              단계별 구현 계획 (사용자 직접 할 일 표시)
status.md            진행 상태와 작업 로그
CLAUDE.md            이 파일
apps-script/Code.gs  Apps Script 웹앱 (시트 초기화 + API)
docs/index.html      화면
docs/app.js          화면 로직 (API 호출, 렌더링)
docs/config.js       웹앱 주소 (WEBAPP_URL) 한 줄
```

## 기술 약속

- 화면 → Apps Script 요청은 `fetch(WEBAPP_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action, token, payload }) })`. 사용자 정의 헤더를 넣지 않는다(CORS 사전 요청이 생기면 Apps Script 가 받지 못한다). 토큰도 헤더가 아니라 본문에 넣는다.
- 응답은 항상 JSON: `{ ok: true, data, warnings? }` 또는 `{ ok: false, error, code? }` (`code: 'AUTH'` = 로그인 필요).
- 쓰기 작업(등록·수정·삭제)은 `LockService.getScriptLock()` 안에서 처리하고, 같은 잠금 안에서 변경이력을 남긴다.
- 삭제는 행을 지우지 않고 `상태`를 `삭제`로 바꾼다.
- 로그인: `login` 외 모든 action 은 서버에서 세션 토큰을 검사한다(`doPost`). 새 action 을 추가하면 `ACTIONS` 에 넣고, 로그인 없이 열어야 할 이유가 없다면 `PUBLIC_ACTIONS` 에 넣지 않는다. 작성자·작업자는 클라이언트 값이 아니라 세션 이름을 쓴다.
- 비밀번호 원문은 시트·코드·문서·git 어디에도 저장하지 않는다(솔트+해시만). 초기 사용자 해시는 git 제외 파일 `apps-script/Seed.gs` 로 한 번 넣고 지운다.
- 외부 라이브러리·빌드 도구 없이 순수 HTML/JS/CSS 로 만든다.
- 사용자에게 보이는 문구와 시트 이름·열 이름은 한국어.

## 사용자가 직접 해야 하는 일

Claude 는 구글 계정과 GitHub 설정에 접근하지 않는다. 다음은 사용자가 한다: Apps Script 편집기에 코드 붙여 넣기, 함수 실행·권한 승인, 배포 버튼 누르기, 웹앱 주소 복사, GitHub 저장소 푸시와 Pages 설정. 각 단계의 해당 작업은 `plan.md` 에 **👤 내가 할 일**로 표시돼 있다.
