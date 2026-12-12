/**
 * 프롬프트 화면 아래의 끌어올리는 캐릭터 패널 — 높이 계산과 기억.
 * 손잡이를 위로 끌면 열리고 아래로 끌면 닫힌다. 연 높이는 이 기기에 기억한다 (화면 설정이라 백업에 넣지 않는다).
 * 끌기 계산(dragDrawer·settleDrawer)은 위에서 끌어내리는 결과 화면(ResultPull)도 쓴다.
 */
import { useSyncExternalStore } from 'react'

export const DRAWER_KEY = 'naip-cast-drawer'
/** 손잡이 줄 높이 — 닫혀 있어도 늘 보인다 */
export const DRAWER_HANDLE_PX = 52
/** 열린 패널 내용의 가장 낮은 높이 — 이보다 낮게 놓으면 가까운 쪽(닫힘·이 높이)으로 붙는다 */
export const DRAWER_MIN_PX = 160
/** 패널을 끝까지 올려도 위에 남기는 프롬프트 칸 높이 */
export const DRAWER_KEEP_ABOVE_PX = 96
/** 이만큼 움직여야 끌기로 본다 (그보다 적으면 누르기) */
export const DRAWER_DRAG_SLOP_PX = 6

export interface DrawerState {
  open: boolean
  /** 열렸을 때 내용 높이(px) — 닫혀 있어도 다음에 열 높이로 기억한다. 0이면 아직 정한 적 없음 */
  height: number
}

/** 패널 내용이 가질 수 있는 가장 큰 높이 (프롬프트 화면 높이에서 손잡이와 위에 남길 칸을 뺀 것) */
export function drawerMax(containerHeight: number): number {
  return Math.max(DRAWER_MIN_PX, Math.floor(containerHeight) - DRAWER_HANDLE_PX - DRAWER_KEEP_ABOVE_PX)
}

/** 처음 열 때의 높이 — 화면의 절반쯤 */
export function drawerDefault(containerHeight: number): number {
  return clampDrawer(Math.round(containerHeight * 0.5), containerHeight)
}

export function clampDrawer(height: number, containerHeight: number): number {
  return Math.min(drawerMax(containerHeight), Math.max(DRAWER_MIN_PX, Math.round(height)))
}

/** 끄는 동안의 높이 — 0(닫힘)부터 가장 큰 높이까지 손가락을 그대로 따라간다 */
export function dragDrawer(startHeight: number, dy: number, containerHeight: number): number {
  return Math.min(drawerMax(containerHeight), Math.max(0, Math.round(startHeight - dy)))
}

/**
 * 손을 뗐을 때 — 가장 낮은 높이의 절반보다 아래면 닫고, 아니면 그 높이로 연다.
 * 닫을 때는 끌기 전의 높이를 기억해 두어, 다시 누르면 같은 높이로 열린다
 */
export function settleDrawer(dragged: number, before: DrawerState, containerHeight: number): DrawerState {
  if (dragged < DRAWER_MIN_PX / 2) return { ...before, open: false }
  return { ...before, open: true, height: clampDrawer(dragged, containerHeight) }
}

/** 손잡이를 눌렀을 때 — 열고 닫기 (연 적이 없으면 화면의 절반) */
export function toggleDrawer(before: DrawerState, containerHeight: number): DrawerState {
  if (before.open) return { ...before, open: false }
  return {
    ...before,
    open: true,
    height: before.height > 0 ? clampDrawer(before.height, containerHeight) : drawerDefault(containerHeight)
  }
}

export function parseDrawer(raw: string | null | undefined): DrawerState {
  try {
    const v: unknown = JSON.parse(raw ?? 'null')
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const r = v as Record<string, unknown>
      const height = typeof r.height === 'number' && Number.isFinite(r.height) && r.height > 0 ? Math.round(r.height) : 0
      return { open: r.open === true, height }
    }
  } catch {
    // 깨졌으면 기본값
  }
  return { open: false, height: 0 }
}

export function readDrawer(): DrawerState {
  try {
    return parseDrawer(typeof localStorage === 'undefined' ? null : localStorage.getItem(DRAWER_KEY))
  } catch {
    return { open: false, height: 0 }
  }
}

export function writeDrawer(state: DrawerState): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(DRAWER_KEY, JSON.stringify(state))
  } catch {
    // 기억하지 못해도 이번 실행 동안은 열고 닫을 수 있다
  }
}

// ── 지금 상태 (패널과, 밖에서 패널을 여는 곳이 함께 본다) ─────────────────────

let current: DrawerState | null = null
const listeners = new Set<() => void>()

export function drawerState(): DrawerState {
  current ??= readDrawer()
  return current
}

export function setDrawer(next: DrawerState): void {
  current = next
  writeDrawer(next)
  for (const l of [...listeners]) l()
}

/** 프롬프트 화면의 "캐릭터" 단추 — 패널을 연다. 높이를 정한 적이 없으면 0으로 두고, 패널이 그릴 때 화면의 절반으로 잡는다 */
export function openCastDrawer(): void {
  setDrawer({ ...drawerState(), open: true })
}

/** 시험용: 기억한 것을 다시 읽게 한다 */
export function reloadDrawer(): void {
  current = null
  for (const l of [...listeners]) l()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useDrawer(): DrawerState {
  return useSyncExternalStore(subscribe, drawerState, drawerState)
}
