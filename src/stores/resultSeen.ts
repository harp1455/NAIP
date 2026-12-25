import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { Project } from '../project/types'
import { useProjects } from '../project/store'
import { useHistory } from './history'

/**
 * 결과를 어디까지 봤나 — 결과 줄(ResultPull)과 아래 결과 탭의 숫자가 "아직 안 본 그림"을 센다.
 * 그림 id는 만든 시각(lib/util uid)이라, 이 id보다 큰 그림이 안 본 그림이다.
 * 처음 값은 앱을 연 시각: 예전 히스토리 그림은 세지 않는다. 기억하지 않는다 (앱을 다시 열면 모두 본 것으로).
 * viewed는 기준보다 새 그림 중 크게 보기(히스토리·결과)에서 이미 본 장 — 그 장만 빼고 센다
 */
export const useResultSeen = create<{
  seenId: number
  viewed: ReadonlySet<number>
  markSeen: (newestId: number | undefined) => void
  /** 크게 보기로 본 한 장 — 그보다 오래된 다른 장은 그대로 안 본 것으로 둔다 */
  markViewed: (id: number) => void
}>()((set) => ({
  seenId: Date.now(),
  viewed: new Set<number>(),
  markSeen: (newestId) =>
    set((s) => {
      if (newestId === undefined || newestId <= s.seenId) return s
      // 기준 아래로 내려간 장은 더 기억할 까닭이 없다
      return { seenId: newestId, viewed: new Set([...s.viewed].filter((id) => id > newestId)) }
    }),
  markViewed: (id) => set((s) => (id <= s.seenId || s.viewed.has(id) ? s : { viewed: new Set(s.viewed).add(id) }))
}))

/** 안 본 그림 수 — skip이 true인 그림(다른 곳에서 본 그림, 프로젝트 그림)은 세지 않는다 */
export function unseenCount<T extends { id: number }>(recent: readonly T[], seenId: number, skip?: (m: T) => boolean): number {
  let n = 0
  for (const m of recent) if (m.id > seenId && !skip?.(m)) n++
  return n
}

/**
 * 프로젝트에 든 그림 id — 프로젝트로 생성한 그림(조합)과 정리 프로젝트에 넣은 그림(파일에서 넣은 것 포함).
 * 이런 그림은 프로젝트의 행렬·선별에서 보므로 결과의 "새 결과"로 세지 않는다
 * (프로젝트 위주로 쓰면 배지와 "새 결과 N장" 줄이 다 본 뒤에도 늘 켜져 있었다)
 */
export function projectImageIdSet(projects: readonly Project[]): Set<number> {
  const ids = new Set<number>()
  for (const p of projects) {
    for (const it of Object.values(p.items)) for (const img of it.images) ids.add(img.id)
    for (const x of Array.isArray(p.picks) ? p.picks : []) if (x && typeof x.id === 'number') ids.add(x.id)
  }
  return ids
}

export function useUnseenCount(): number {
  const recent = useHistory((h) => h.recent)
  const seenId = useResultSeen((s) => s.seenId)
  const viewed = useResultSeen((s) => s.viewed)
  const projects = useProjects((s) => s.projects)
  // 새 그림이 있을 때만 프로젝트 그림을 모은다 (생성 중에는 프로젝트가 자주 바뀐다)
  const fresh = recent.length > 0 && recent[0].id > seenId
  const inProject = useMemo(() => (fresh ? projectImageIdSet(projects) : null), [fresh, projects])
  // 프로젝트로 생성한 그림은 조합에 들어가기 전(분류 표시만 있을 때)에도 세지 않는다
  return unseenCount(recent, seenId, (m) => viewed.has(m.id) || !!m.project || !!inProject?.has(m.id))
}

/** 결과가 보이는 동안(결과 탭, 끌어내린 결과, 넓은 화면) 나오는 그림을 모두 본 것으로 친다 */
export function useMarkSeenWhile(visible: boolean): void {
  const newest = useHistory((h) => h.recent[0]?.id)
  useEffect(() => {
    if (visible) useResultSeen.getState().markSeen(newest)
  }, [visible, newest])
}
