import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { onToastAction } from './toast'

/**
 * Anlas가 드는 생성을 묻는다 — 두 가지:
 * - press: 누른 배치의 예상 비용이 PAID_ASK_ANLAS를 넘을 때. "다시 묻지 않기"는 이 기기에만 기억한다 (localStorage naip-paid-ask)
 * - guard: 누를 때 무료였던 장이 생성 도중 유료가 됐을 때 (V5 게이지를 다 썼다 등) — 늘 묻고, 답할 때까지 보내지 않는다
 * 묻는 창(PaidAskDialog)이 화면에 없으면 생성 도중의 물음은 window.confirm으로 묻는다 (그것도 못 하면 보내지 않는다)
 */
export const PAID_ASK_ANLAS = 100

export interface PaidAsk {
  kind: 'press' | 'guard'
  title: string
  message: string
  /** 보내는 단추 */
  ok: string
  /** 그만두는 단추 */
  cancel: string
}

interface PaidAskState {
  /** true = 큰 유료 배치를 누를 때 묻지 않는다 (생성 도중 유료가 되는 것은 늘 묻는다) */
  off: boolean
  pending: (PaidAsk & { resolve: (go: boolean) => void }) | null
  setOff: (off: boolean) => void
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
      // 기억하지 못해도 이번 실행 동안은 묻지 않는다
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

export const usePaidAsk = create<PaidAskState>()(
  persist(
    (set) => ({
      off: false,
      pending: null,
      setOff: (off) => set({ off })
    }),
    {
      name: 'naip-paid-ask',
      storage: safeStorage,
      partialize: (s) => ({ off: s.off }),
      merge: (persisted, current) => ({ ...current, off: (persisted as { off?: unknown } | null)?.off === true })
    }
  )
)

/** 화면에 떠 있는 묻는 창 수 (없으면 window.confirm으로) */
let hosts = 0

export function registerPaidAskHost(): () => void {
  hosts++
  return () => {
    hosts--
    if (hosts === 0) answerPaidAsk(false, false)
  }
}

/** 묻고 답을 기다린다 — true = 보낸다. signal이 끊기면(중지) 창을 닫고 false */
export function askPaid(ask: PaidAsk, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  if (hosts === 0) {
    // 앱 화면에는 늘 창이 있다 — 없는 곳(화면 없이 도는 시험 등)에서 누를 때 묻는 것은 건너뛴다. 생성 도중의 물음은 confirm으로
    if (ask.kind === 'press') return Promise.resolve(true)
    try {
      return Promise.resolve(window.confirm(`${ask.title}\n\n${ask.message}`) === true)
    } catch {
      return Promise.resolve(false)
    }
  }
  return new Promise((resolve) => {
    // 앞의 물음이 남아 있으면 그만둔 것으로 (한 번에 하나만)
    usePaidAsk.getState().pending?.resolve(false)
    const entry = { ...ask, resolve }
    usePaidAsk.setState({ pending: entry })
    signal?.addEventListener(
      'abort',
      () => {
        if (usePaidAsk.getState().pending !== entry) return
        usePaidAsk.setState({ pending: null })
        resolve(false)
      },
      { once: true }
    )
  })
}

/** 묻는 창의 답 — 누를 때 묻는 것을 보내면서 "다시 묻지 않기"를 골랐으면 이 기기에서는 더 묻지 않는다 */
export function answerPaidAsk(go: boolean, dontAsk: boolean): void {
  const pending = usePaidAsk.getState().pending
  if (go && dontAsk && pending?.kind === 'press') usePaidAsk.getState().setOff(true)
  usePaidAsk.setState({ pending: null })
  pending?.resolve(go)
}

/**
 * 누를 때 묻는 동안 알림의 되돌리기 등을 누르면 그만둔다 (토큰 한도 물음과 같이 — 묻는 배치는 누르기 전 화면으로 이미 만들었다).
 * 생성 도중의 물음은 닫지 않는다
 */
onToastAction(() => {
  if (usePaidAsk.getState().pending?.kind !== 'press') return null
  answerPaidAsk(false, false)
  return '비용 물음을 닫았습니다 — 생성하려면 다시 눌러 주세요'
})
