import { useEffect } from 'react'
import { create } from 'zustand'
import { useHistory } from './history'

/**
 * 결과를 어디까지 봤나 — 결과 줄(ResultPull)과 아래 결과 탭의 숫자가 "아직 안 본 그림"을 센다.
 * 그림 id는 만든 시각(lib/util uid)이라, 이 id보다 큰 그림이 안 본 그림이다.
 * 처음 값은 앱을 연 시각: 예전 히스토리 그림은 세지 않는다. 기억하지 않는다 (앱을 다시 열면 모두 본 것으로).
 */
export const useResultSeen = create<{ seenId: number; markSeen: (newestId: number | undefined) => void }>()((set) => ({
  seenId: Date.now(),
  markSeen: (newestId) => set((s) => (newestId !== undefined && newestId > s.seenId ? { seenId: newestId } : s))
}))

export function unseenCount(recent: readonly { id: number }[], seenId: number): number {
  let n = 0
  for (const m of recent) if (m.id > seenId) n++
  return n
}

export function useUnseenCount(): number {
  const recent = useHistory((h) => h.recent)
  const seenId = useResultSeen((s) => s.seenId)
  return unseenCount(recent, seenId)
}

/** 결과가 보이는 동안(결과 탭, 끌어내린 결과, 넓은 화면) 나오는 그림을 모두 본 것으로 친다 */
export function useMarkSeenWhile(visible: boolean): void {
  const newest = useHistory((h) => h.recent[0]?.id)
  useEffect(() => {
    if (visible) useResultSeen.getState().markSeen(newest)
  }, [visible, newest])
}
