import { useSyncExternalStore } from 'react'

/**
 * 도구 줄(강조·약화·끄기·붙여넣기·비우기)을 보일 칸 — 화면마다 마지막으로 누른 프롬프트 칸 하나.
 * 포커스가 빠져도 그대로 둔다: 입력 칸에서 도구 단추로 손가락을 옮기는 사이(칸의 포커스가 빠지는 순간) 줄이 사라지면
 * 단추를 누를 수 없다. 다른 칸을 눌러야 그 칸 아래로 옮겨 간다. 앱을 다시 열면 가변 칸부터 (기억하지 않는다).
 * group: 프롬프트 화면('prompt')과 캐릭터 패널('cast')은 따로 — 패널을 반쯤 올려도 각자 한 줄씩
 */
export type PromptFieldKey = 'base' | 'additional' | 'detail' | 'negative'

/** 아무 칸도 누르지 않았을 때 — 가장 자주 고치는 가변 칸 */
export const FIRST_ACTIVE_FIELD: PromptFieldKey = 'additional'

const active = new Map<string, PromptFieldKey>()
const listeners = new Set<() => void>()

function emit(): void {
  for (const l of [...listeners]) l()
}

export function activeField(group: string): PromptFieldKey {
  return active.get(group) ?? FIRST_ACTIVE_FIELD
}

export function setActiveField(group: string, key: PromptFieldKey): void {
  if (activeField(group) === key) return
  active.set(group, key)
  emit()
}

/** 그 칸을 접었다 — 도구 줄이 그 칸에 있었으면 가변 칸으로 돌려놓는다 (접은 칸 아래에는 줄이 없으니) */
export function releaseActiveField(group: string, key: PromptFieldKey): void {
  if (activeField(group) === key) setActiveField(group, FIRST_ACTIVE_FIELD)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** 지금 도구 줄을 보일 칸 (같은 group을 쓰는 곳은 함께 바뀐다) */
export function useActiveField(group: string): PromptFieldKey {
  const read = (): PromptFieldKey => activeField(group)
  // 세 번째 인자는 서버 렌더(시험의 renderToString)용
  return useSyncExternalStore(subscribe, read, read)
}

/** 시험용: 누른 칸을 모두 잊는다 (앱을 새로 연 것처럼) */
export function resetActiveFields(): void {
  active.clear()
  emit()
}
