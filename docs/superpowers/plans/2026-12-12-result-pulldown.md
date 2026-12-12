# 프롬프트 화면에서 결과 끌어내려 보기 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 생성해도 프롬프트 화면에 머물고, 위에서 결과를 끌어내려 결과 탭 크기로 보고 밀어 올려 돌아오며, 결과 탭에는 안 본 그림 수를 붙인다. 도구 패널은 캐릭터 하나로 되돌린다.

**Architecture:** "본 그림" 기준(`seenId`)을 작은 zustand 저장소에 두고, 결과 줄·결과 탭 배지·자동 표시가 함께 본다. 결과 화면은 기존 `PreviewPane`을 그대로 프롬프트 화면 위 덮개 안에 그린다. 끌기 계산은 `lib/drawer.ts`의 순수 함수를 재사용한다.

**Tech Stack:** React 19, zustand 5, Tailwind 4, vitest (renderToString).

**Spec:** `docs/superpowers/specs/2026-12-12-result-pulldown-design.md`

## Global Constraints
- 좁은 화면(`(min-width: 900px)` 아님)에서만 바뀐다. 넓은 화면은 그대로.
- 결과 줄은 생성 중이거나 안 본 그림이 있을 때만 보인다 (송유일 님 결정).
- 씬 탭에서 생성하면 지금처럼 결과 탭으로 간다.
- 결과 덮개는 머리 줄 아래부터 생성 줄 위까지 — 생성 줄은 늘 보인다.
- 버전 0.16.0 그대로, `[release]` 없이.

## Review Focus
1. 앱을 막 연 직후: 예전 히스토리 그림을 "안 본 그림"으로 세지 않는다 → Task 2 시험.
2. 결과 덮개를 연 채로 새 그림이 나오면 그것도 본 것으로 친다 (배지·줄이 다시 뜨지 않음) → Task 3 시험.
3. 안드로이드 뒤로가기는 결과 덮개를 먼저 닫는다 → Task 3 (BackCloses).
4. 그림을 지워 recent가 비어도 배지가 음수·남은 숫자를 보이지 않는다 → Task 2 시험.
5. 글을 치는 동안(키보드) 결과 줄은 숨긴다 (`typing-hide`) → Task 3.

---

### Task 1: 도구 패널을 캐릭터 패널로 되돌리기
**Files:** Modify `src/components/ToolDrawer.tsx` → rename `src/components/CastDrawer.tsx`, `src/lib/drawer.ts`, `src/App.tsx`, `src/components/PromptPanel.tsx`, `src/components/ui.tsx`, `src/components/{SourceSheet,RefSheets,ParamsSheet,FragmentSheet}.tsx`, `src/index.css`; Test `tests/tool-drawer.test.tsx` → `tests/cast-drawer.test.tsx`
**Interfaces:** Produces `CastDrawer(props: { openAdvanced: () => void })`, `openCastDrawer(): void`, `DrawerState = { open: boolean; height: number }`; `dragDrawer`, `settleDrawer`, `toggleDrawer`, `clampDrawer`, `drawerMax`, `DRAWER_MIN_PX` 그대로.
- [ ] 시험: 손잡이 줄에 도구 단추가 없고 "캐릭터"만, 열면 `CastPanel`; `parseDrawer`는 `tool` 키를 무시.
- [ ] `Sheet`의 `inline`과 각 창의 `inline` 인자 제거, `DRAWER_TOOLS`·`pickDrawerTool`·`openDrawerTool` 제거.
- [ ] `PromptPanel`에 캐릭터·이미지·바이브·레퍼런스·조각 단추 복원 — 캐릭터 단추는 `openCastDrawer()`; App의 `open`은 다시 `setSheet`.
- [ ] 전체 시험 통과 후 커밋.

### Task 2: 본 그림 기준과 안 본 그림 수
**Files:** Create `src/stores/resultSeen.ts`; Test `tests/result-seen.test.ts`
**Interfaces:** Produces `useResultSeen` (zustand: `seenId: number`, `markSeen(newestId: number | undefined): void`), `unseenCount(recent: readonly { id: number }[], seenId: number): number`, `useUnseenCount(): number`, `useMarkSeenWhile(visible: boolean): void`.
- [ ] 시험: 처음 `seenId`는 앱을 연 시각(`Date.now()`) → 그 전 id는 0장; `markSeen`은 줄어들지 않음; recent가 비면 0.
- [ ] 구현 후 커밋.

### Task 3: 결과 줄과 끌어내리는 결과 덮개
**Files:** Create `src/components/ResultPull.tsx`; Modify `src/App.tsx`, `src/components/Panes.tsx`(필요하면 `PreviewPane`에 영향 없음); Test `tests/result-pull.test.tsx`
**Interfaces:** Consumes Task 2, `dragDrawer`/`DRAWER_DRAG_SLOP_PX`. Produces `ResultPull(props: { children: ReactNode })` — 자식(프롬프트 스크롤 + 캐릭터 패널)을 감싸 위에 결과 줄, 그 위로 덮개.
- [ ] 시험: 생성 중도 아니고 안 본 그림도 없으면 결과 줄이 없음; 안 본 그림이 있으면 "새 결과 N장"; 생성 중이면 "k/n 생성 중"; 덮개가 열려 있으면 `PreviewPane`의 내용과 "위로 밀어 프롬프트로".
- [ ] 끌기: 줄을 끌어내리면 덮개 높이가 손가락을 따라가고, 놓은 거리 ≥ 120px 또는 누르기면 열림. 덮개 아래 손잡이는 반대. 열린 동안 `useBackClose`, `useMarkSeenWhile(true)`.
- [ ] 전체 시험 통과 후 커밋.

### Task 4: 자동 이동 없애기와 결과 탭 배지
**Files:** Modify `src/App.tsx`; Test `tests/result-pull.test.tsx`
- [ ] `running`이 켜질 때: 프롬프트 탭이면 그대로, 씬 탭이면 결과 탭.
- [ ] 아래 탭의 결과에 `useUnseenCount()` 배지(0이면 없음); 결과 탭이 보이는 동안 `useMarkSeenWhile`. 넓은 화면은 늘 본 것으로.
- [ ] CHANGELOG·USAGE 고치고, 브라우저(390px)에서 생성 흉내 → 줄 → 끌어내리기 → 밀어 올리기 확인, 커밋·푸시, PR 설명 갱신.
