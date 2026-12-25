import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'

/**
 * 순차 조각(<*이름>)의 다음 줄 — 순차 슬롯·변형처럼 배치를 넘어 이어 간다 (1장씩 눌러 생성해도 다음 줄로).
 * 그림이 나온 장이 쓴 줄의 다음으로 앞으로만 넘기고(실패한 장 뒤에 그림이 나오면 그 장까지), "순서 처음부터"로 되돌린다.
 * 이 기기에만 둔다 (localStorage naip-fragment-seq — 백업에 넣지 않는다)
 */
interface FragmentSeqState {
  /** 조각 경로(소문자, fragments.ts normalizeFragmentPath) → 다음 줄 번호 (조각 줄 수로 나눈 나머지를 쓴다) */
  next: Record<string, number>
  /** 처음부터로 되돌린 세대 — 그 전에 시작한 배치의 그림으로는 넘기지 않는다 */
  epoch: number
  /** 그림이 나온 장을 뽑은 뒤의 카운터로 넘긴다 (epoch = 그 배치가 시작할 때의 세대) */
  commit: (after: readonly (readonly [string, number])[], epoch: number) => void
  reset: () => void
}

const safeStorage = createJSONStorage(() => ({
  getItem: (k: string) => {
    try {
      return localStorage.getItem(k)
    } catch {
      return null
    }
  },
  setItem: (k: string, v: string) => {
    try {
      localStorage.setItem(k, v)
    } catch {
      // 기억하지 못해도 이번 실행 동안은 이어 간다
    }
  },
  removeItem: (k: string) => {
    try {
      localStorage.removeItem(k)
    } catch {
      // 무시
    }
  }
}))

/** 저장된 값 중 쓸 수 있는 것만 (손상된 값은 버린다) */
function cleanNext(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.floor(v)
  }
  return out
}

export const useFragmentSeq = create<FragmentSeqState>()(
  persist(
    (set, get) => ({
      next: {},
      epoch: 0,
      commit: (after, epoch) => {
        if (epoch !== get().epoch) return
        let next: Record<string, number> | null = null
        for (const [path, v] of after) {
          if (typeof v !== 'number' || !Number.isFinite(v) || v <= (get().next[path] ?? 0)) continue
          next ??= { ...get().next }
          next[path] = Math.floor(v)
        }
        if (next) set({ next })
      },
      reset: () => set((s) => ({ next: {}, epoch: s.epoch + 1 }))
    }),
    {
      name: 'naip-fragment-seq',
      storage: safeStorage,
      partialize: (s) => ({ next: s.next, epoch: s.epoch }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as { next?: unknown; epoch?: unknown }
        const epoch = typeof p.epoch === 'number' && Number.isFinite(p.epoch) ? p.epoch : 0
        return { ...current, next: cleanNext(p.next), epoch }
      }
    }
  )
)

/** 다음 배치가 시작할 순차 조각 카운터 */
export function fragmentSeqStart(): [string, number][] {
  return Object.entries(useFragmentSeq.getState().next)
}
