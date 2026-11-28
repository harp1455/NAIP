import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * 최근에 실제로 생성한 가변 프롬프트 (이 기기에만 — localStorage 'naip-recent-prompts', 백업에는 넣지 않는다).
 * 그림이 한 장이라도 나온 가변 프롬프트를 최근 것부터 RECENT_LIMIT개까지 기억한다 (같은 내용은 한 번만).
 */
export interface RecentPrompt {
  text: string
  /** 마지막으로 그 프롬프트로 그림이 나온 시각 */
  ts: number
}

export const RECENT_LIMIT = 20

/** 같은 프롬프트로 볼 열쇠 — 공백·줄바꿈과 쉼표 앞뒤 띄어쓰기만 다른 것은 같은 것 */
export function recentKey(text: string): string {
  return text.replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').trim()
}

/** 맨 앞에 넣고 같은 것은 빼고 한도로 자른다 (빈 프롬프트는 그대로) */
export function pushRecent(list: readonly RecentPrompt[], text: string, now: number, limit = RECENT_LIMIT): RecentPrompt[] {
  const t = text.trim()
  if (!t) return [...list]
  const key = recentKey(t)
  return [{ text: t, ts: now }, ...list.filter((r) => recentKey(r.text) !== key)].slice(0, limit)
}

/** 저장된 값에서 쓸 수 있는 항목만 (손상된 값·옛 형식은 버린다) */
export function cleanRecent(raw: unknown, limit = RECENT_LIMIT): RecentPrompt[] {
  if (!Array.isArray(raw)) return []
  const out: RecentPrompt[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const text = typeof (r as RecentPrompt).text === 'string' ? (r as RecentPrompt).text.trim() : ''
    const ts = Number((r as RecentPrompt).ts)
    const key = recentKey(text)
    if (!text || seen.has(key)) continue
    seen.add(key)
    out.push({ text, ts: Number.isFinite(ts) ? ts : 0 })
    if (out.length >= limit) break
  }
  return out
}

interface RecentPromptsState {
  additional: RecentPrompt[]
  /** 그림이 나온 가변 프롬프트를 기억한다 (이미 맨 앞이면 그대로) */
  remember: (text: string) => void
  remove: (text: string) => void
  clear: () => void
  /** 지우기 되돌리기 */
  restore: (list: RecentPrompt[]) => void
}

export const useRecentPrompts = create<RecentPromptsState>()(
  persist(
    (set, get) => ({
      additional: [],
      remember: (text) => {
        const list = get().additional
        const t = text.trim()
        if (!t || (list[0] && recentKey(list[0].text) === recentKey(t))) return
        set({ additional: pushRecent(list, t, Date.now()) })
      },
      remove: (text) => set((s) => ({ additional: s.additional.filter((r) => r.text !== text) })),
      clear: () => set({ additional: [] }),
      restore: (list) => set({ additional: cleanRecent(list) })
    }),
    {
      name: 'naip-recent-prompts',
      partialize: (s) => ({ additional: s.additional }),
      merge: (persisted, current) => ({
        ...current,
        additional: cleanRecent((persisted as { additional?: unknown } | undefined)?.additional)
      })
    }
  )
)

/** 생성 쪽에서 부른다 — 그림이 나온 장의 가변 프롬프트 */
export function rememberGeneratedAdditional(text: string | undefined): void {
  if (typeof text === 'string' && text.trim()) useRecentPrompts.getState().remember(text)
}
