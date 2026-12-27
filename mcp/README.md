# NAIP 로컬 MCP

NAIP를 PC의 AI 클라이언트(Claude Code, Codex 등)에 연결합니다. 0.21.0부터 앱의 설정 → AI 연결(MCP)에 연결 메뉴가 있습니다. PC에서는 아래 브라우저 시험판을, 휴대폰은 USB 경로를 씁니다. 압축 패키지(START.cmd)로 받았다면 패키지의 README-KO.txt를 따르세요.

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

읽기(R)는 연결 중 승인 없이, 쓰기(W)는 앱에 뜨는 창에서 44초 안에 승인해야 바뀝니다. 승인 창이 떠 있는 동안 같은 내용을 앱에서 고치면 덮어쓰지 않고 실패합니다. 생성·복원 중이거나 대기열이 있으면 대부분의 쓰기는 거절합니다. 바뀐 뒤에는 앱에 되돌리기 알림이 뜹니다(지우기 제외). NovelAI 토큰, 썸네일, 저장 경로는 보내지 않습니다. 이미지는 `naip_preview`로 승인한 한 장만 보냅니다.

| 영역 | 도구 |
| --- | --- |
| 상태·계정 | `status`(R: 진행, 대기열 이름, 마지막 MCP 생성의 결과 id), `get_account`(R: 등급·Anlas·V5 게이지), `search_tags`(R), `estimate`(R: 메인·씬 예약분·다시 생성 한 장) |
| 생성 | `generate`(W: 메인 count장, 씬 예약분 sceneIds, 결과 다시 생성 regenerateId·재추첨 redraw), `stop`(W) |
| 메인 프롬프트·생성 설정 | `get_prompt`(R), `set_prompt`(W: 네 칸, 장수, 시드, 모델·크기·steps·CFG·rescale·샘플러·노이즈·퀄리티·UC 프리셋·variety·배경 투명), `get_options`(R: 고를 수 있는 값·모델별 기본값·해상도 목록), `preview_send`(R: 다음 한 장에 실제로 보낼 프롬프트·캐릭터 캡션·위치) |
| 캐릭터·출연 | `list_characters`·`get_character`(R), `save_characters`(W: 고정·가변·디테일·네거티브, 변형 그룹), `get_cast`(R), `set_cast`(W: 슬롯 순서·고정/뽑기·위치·뽑기 설정, 없는 이름은 새 캐릭터), `list_cast_sets`(R), `save_cast_set`·`load_cast_set`·`reset_sequence`(W) |
| 씬 | `list_scenes`·`get_scene`(R), `add_scene`·`update_scene`·`delete_scene`·`duplicate_scene`·`set_scene_reserves`·`add_scene_folder`(W) |
| 레퍼런스·원본 | `list_references`(R), `set_references`(W: 캐릭터 레퍼런스·바이브 켜기·세기·정보 추출), `set_source`(W: i2i·인페인트 세기·노이즈, 마스크 빼기, 비우기) |
| 프리셋·조각 | `list_presets`(R), `apply_preset`·`save_preset`·`undo_prompt`(W), `list_fragments`(R), `save_fragment`·`delete_fragment`(W), `list_recent_prompts`·`count_tokens`(R) |
| 결과 기록 | `list_results`·`get_result`(R), `preview`(승인 후 JPEG 한 장), `set_favorite`(W), `apply_result`(W: 그 그림의 설정 적용) |

- 모델을 V4.5와 V5 사이로 바꾸면 앱처럼 steps·CFG·샘플러를 그 모델 기본값(V5 23·7·Euler a, V4.5 28·5·Euler a)으로 맞춘 뒤, 같은 요청에서 준 값을 씁니다. V5 Full (Medium)은 steps 14·Euler a·UC Heavy·rescale이 고정이고 네거티브(캐릭터 네거티브 포함)를 보내지 않으며, V5는 variety와 karras 외 노이즈를 받지 않습니다.
- 캐릭터 캡션은 고정 + 고른 변형 + 가변 + 디테일입니다. `source#동작`·`target#동작`·`mutual#동작`은 각 캐릭터 칸에 그대로 넣고, `get_cast`·`set_cast`가 짝이 없는 태그를 알려 줍니다. `preview_send`로 보낼 문장을 확인하세요.
- 토큰 수는 무작위 선택의 첫 후보 기준입니다. 프롬프트·캐릭터 이름 등 앱 데이터는 AI에 공유되니 데이터로만 다루게 하세요.
- `naip_disconnect` 또는 앱 설정에서 끊습니다. 이미 시작한 생성은 앱에서 별도로 멈춰야 합니다. 한 번에 AI 세션 하나, 요청 하나씩 사용하세요. 일반 편집 요청은 45초, AI 승인 창은 최대 2분 동안 유효합니다.

## 1.2 · 자리를 비울 때

`naip_generate`로 요청하면 PC와 AI 클라이언트, 서버, NAIP 탭을 켜 둔 동안 생성합니다. 브라우저 탭 절전과 PC 절전이 작동하면 지연되거나 멈출 수 있습니다. Claude Code 또는 Codex의 MCP 양식으로 유료 생성을 승인합니다. 기존 수동 생성 흐름은 그대로입니다.

- 무료 조건을 충족하면 앱에서 다시 묻지 않습니다. 보내기 직전에 구독 상태와 V5 사용량을 새로 읽고 모델, 해상도, 스텝, 레퍼런스, 바이브 인코딩을 반영합니다. 원본 이미지를 쓰는 i2i와 인페인트는 유료로 간주합니다. 새 구독 조회가 실패하면 전송하지 않습니다.
- 유료 예상분은 MCP 승인 창에 모델, 크기, 스텝, 남은 장수, 예상 Anlas와 요청 번호를 보냅니다. 프롬프트, 결과 그림과 NovelAI 토큰은 보내지 않습니다. 2분 안에 승인한 해당 배치에만 적용됩니다. 거절·만료·연결 실패 시 해당 요청을 보내지 않습니다. 이미 보낸 장은 취소되지 않습니다.
- 생성 중 무료 혜택이 끝나면 남은 분량으로 다시 계산합니다. 승인 이후에도 전송 직전에 재확인합니다. 한도 초과 또는 승인 직후 가격 상승 시 중단합니다. 예상 비용에 대한 제한이며, 서비스의 실제 차감을 강제로 차단하는 기능은 아닙니다. 같은 계정을 여러 기기에서 동시에 쓰면 판정과 차감 사이에 잔량이 바뀔 수도 있습니다.
- `count`는 이번 요청의 장수(1~20), `additional`은 이번 배치에서만 바꿀 가변 프롬프트입니다. 생략하면 화면에 있는 가변 칸을 씁니다. `count` 대신 `sceneIds`(그 씬들의 예약 장수, 합 20장 이하) 또는 `regenerateId`(결과 한 장을 같은 설정·새 시드로, `redraw: true`면 같은 슬롯·변형 설정으로 다시 뽑기)를 줄 수 있습니다. 응답의 `imageIds`가 받은 결과 id입니다. `maxEstimatedAnlas`는 0이면 무료만, 양수면 그 추정 상한 내에서만 승인을 요청합니다. 생략 시 유료 승인을 요청할 수 있습니다. 상한을 높여도 승인이 생략되지 않습니다.
- 무료 전용 예시 `naip_generate({"count":3,"additional":"blue sky","maxEstimatedAnlas":0})`
- 유료 전환 허용 예시 `naip_generate({"count":3,"additional":"starry sky"})`
- 생성 호출은 그 요청의 배치가 끝날 때까지 유지됩니다(앱에서 뒤에 넣은 대기열은 기다리지 않음). 한 번에 도구 하나를 사용합니다. 500·502·504로 실패한 장은 과금됐을 수 있어 다시 보내지 않고 `failed`로 셉니다. 응답의 `completed`, `done`, `failed`, `billing`을 확인하세요. 거절은 denied, 취소는 cancelled, 만료는 expired, 지원 불가 또는 잘못된 응답은 unavailable, 한도 초과는 limit, 구독 조회 실패는 unknown입니다. 시간 초과 뒤에는 `naip_status`로 먼저 확인하고 자동 재시도하지 마세요.
- 영구적인 변경, 이미지 전송, 중지는 기존처럼 앱에서 확인합니다. MCP 생성은 토큰 한도를 넘거나 토큰 수를 셀 수 없거나 저장 공간 경고가 나면 보내지 않고, 응답의 `reason`에 앱이 그만둔 이유를 적습니다.

### AI에서 승인하기

1. `naip_check_approval`은 연결과 비용 없이 승인 창만 확인합니다. 실제 사용할 세션에서 직접 ‘테스트 승인’을 골라 approved가 반환되는지 확인하세요. 휴대폰이라면 해당 PC 세션에 원격 접속해 같은 테스트를 하세요. 클라이언트에 따라 모바일로 승인 창이 전달되지 않을 수 있습니다.
2. 생성 시 MCP 양식에서 요청 번호와 금액을 보고 선택하세요. 채팅 답변이나 도구 인수로는 승인할 수 없습니다. 서버는 클라이언트의 응답을 신뢰하므로 자동 응답 훅을 사용하지 마세요. 창이 표시되지 않으면 유료 작업에 쓰지 마세요.
3. 서버의 생성 제한은 10분입니다. Codex 기본 제한은 60초라 긴 작업은 `~/.codex/config.toml`의 기존 `[mcp_servers.naip]`에 `tool_timeout_sec = 620`을 설정하세요. 클라이언트의 도구 사용 허가는 NAIP의 비용 승인과 별개입니다.

## 안드로이드 USB 경로 (실기기 미검증)

PC 시험판과 휴대폰의 저장 내용은 별개입니다. 이 브랜치의 APK와 신뢰하는 PC에서만 이용하세요. USB 디버깅은 PC에 강한 권한을 줍니다. 같은 계정의 디버그 APK를 임의로 덮어쓰기 전에 앱 백업을 권장합니다. PC의 Android Platform Tools로 `adb reverse tcp:47832 tcp:47832`를 실행한 뒤 휴대폰에서 위 코드를 입력합니다. PC와 휴대폰의 시계를 자동으로 맞추고 앱을 전면에 둡니다. 끝나면 연결을 끊고 `adb reverse --remove tcp:47832`를 실행한 뒤 USB 디버깅을 끄세요. WebView 정책에 따라 연결이 차단될 수 있습니다. LAN 공개는 지원하지 않습니다.

## 검사

`mcp`에서 `npm test`를 실행합니다. 위 시험판 빌드 후 Vite 미리보기 서버를 중지하고 `npx playwright install chromium`, `node browser.cjs`로 앱 연동을 시험합니다. 기존 Chromium을 쓰려면 CHROMIUM 환경 변수에 실행 파일 경로를 지정하세요. 브라우저 검사는 모의 응답을 사용하며 실제 구독·생성 요청을 보내지 않습니다.
