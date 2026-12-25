/**
 * 미루어 두는 저장 — 칸에 글자를 칠 때마다 저장(스토어 갱신 + localStorage에 라이브러리 전체 직렬화)하지 않고,
 * 잠깐 멈추거나(delay) 칸을 떠날 때(flush) 마지막 글자만 한 번 저장한다.
 */
export interface DraftSaver<T> {
  /** 새 글자 — delay 동안 더 바뀌지 않으면 저장한다 */
  set: (v: T) => void
  /** 미뤄 둔 것이 있으면 지금 저장한다 (칸을 떠날 때·화면을 닫을 때·앱이 가려질 때) */
  flush: () => void
  /** 미뤄 둔 것을 버린다 */
  cancel: () => void
  /** 아직 저장하지 않은 글자가 있는가 */
  pending: () => boolean
}

export function createDraftSaver<T>(commit: (v: T) => void, delay: number): DraftSaver<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let waiting: { v: T } | null = null
  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    if (!waiting) return
    const { v } = waiting
    waiting = null
    commit(v)
  }
  return {
    set: (v) => {
      waiting = { v }
      clearTimeout(timer)
      timer = setTimeout(flush, delay)
    },
    flush,
    cancel: () => {
      clearTimeout(timer)
      timer = undefined
      waiting = null
    },
    pending: () => waiting !== null
  }
}
