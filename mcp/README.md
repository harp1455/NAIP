# NAIP 로컬 MCP

이 브랜치에서 빌드한 NAIP 0.20.0 기반 시험판을 PC의 AI 클라이언트에 연결합니다. 기존 APK에는 연결 메뉴가 없습니다.

## 시작

1. Node.js 24 LTS를 설치하고 저장소 루트에서 `npm ci`를 실행하세요. Windows PowerShell에서 아래 명령으로 PC 시험판을 열 수 있습니다. 이 모드에서는 새로고침 시 API 키가 지워집니다. 프롬프트와 결과는 이 브라우저에 저장됩니다.

```powershell
$env:VITE_MCP_PREVIEW="1"
npm run build
npx vite preview --host 127.0.0.1 --port 47842 --strictPort
```

2. 다른 터미널에서 `mcp` 폴더로 이동해 `npm ci --ignore-scripts`를 한 번 실행합니다. 실제 경로로 바꿔 사용하는 AI에 등록하세요.

```powershell
codex mcp add naip -- node "C:\NAIP\mcp\server.mjs"
claude mcp add --scope user --transport stdio naip -- node "C:\NAIP\mcp\server.mjs"
```

3. AI 클라이언트를 다시 열고 “naip_connect를 호출해서 일회용 코드를 보여줘”라고 요청합니다. 설정 → AI 연결(MCP)에 3분 안에 붙여넣습니다.
4. “단부루 사전에서 야구장 태그를 검색하고 가변 칸에 넣어 줘. 생성 전에 토큰과 예상 비용만 알려 줘.”처럼 요청합니다. NovelAI 토큰은 앱 계정 설정에만 입력합니다. 채팅에 붙여넣지 마세요.

## 도구와 승인

- `naip_status`, `naip_get_prompt`, `naip_list_scenes`, `naip_search_tags`, `naip_estimate`는 연결 중 읽을 수 있습니다. 메인 프롬프트 네 칸, 모델·크기, 씬 이름과 상태를 AI에 공유합니다. 토큰 수는 무작위 선택의 첫 후보 기준입니다.
- `naip_set_prompt`는 지정된 입력 칸, 장수, 해상도를 변경합니다. `naip_add_scene`은 예약 0장인 씬을 추가합니다. 각각 앱에서 승인합니다.
- `naip_generate`는 앱 화면의 메인 배치만 요청합니다. 현재 장수와 count가 동일하고 1~20장이며 추정치가 maxEstimatedAnlas 이하일 때 기기에서 승인할 수 있습니다. 실제 과금액은 달라질 수 있습니다. 앱의 토큰·저장공간·과금 확인이 추가로 나타날 수 있습니다. 요청 접수 후 status로 진행을 확인하세요. 응답이 끊겨도 자동으로 재요청하지 마세요.
- `naip_stop`은 승인 후 중지와 대기열 취소를 요청합니다. 이미 전송한 장은 과금될 수 있습니다. `naip_preview`는 승인한 결과 한 장을 최대 1024px JPEG로 전송합니다.
- `naip_disconnect` 또는 앱 설정에서 끊습니다. 이미 시작한 생성은 앱에서 별도로 멈춰야 합니다. 한 번에 AI 세션 하나를 사용하고 45초 안에 앱에서 응답하세요.

## 안드로이드 USB 경로 (실기기 미검증)

PC 시험판과 휴대폰의 저장 내용은 별개입니다. 이 브랜치의 APK와 신뢰하는 PC에서만 이용하세요. USB 디버깅은 PC에 강한 권한을 줍니다. 같은 계정의 디버그 APK를 임의로 덮어쓰기 전에 앱 백업을 권장합니다. PC의 Android Platform Tools로 `adb reverse tcp:47832 tcp:47832`를 실행한 뒤 휴대폰에서 위 코드를 입력합니다. PC와 휴대폰의 시계를 자동으로 맞추고 앱을 전면에 둡니다. 끝나면 연결을 끊고 `adb reverse --remove tcp:47832`를 실행한 뒤 USB 디버깅을 끄세요. WebView 정책에 따라 연결이 차단될 수 있습니다. LAN 공개는 지원하지 않습니다.

## 검사

`mcp`에서 `npm test`를 실행합니다. 위 시험판 빌드 후 Vite 미리보기 서버를 중지하고 `npx playwright install chromium`, `node browser.cjs`로 앱 연동을 시험합니다. 기존 Chromium을 쓰려면 CHROMIUM 환경 변수에 실행 파일 경로를 지정하세요. 브라우저 검사는 모의 응답을 사용하며 실제 구독·생성 요청을 보내지 않습니다.
