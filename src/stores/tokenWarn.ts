import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { onToastAction } from './toast'

/**
 * 생성 전 토큰 한도 경고 — "다시 묻지 않기"는 이 기기에만 기억한다 (localStorage naip-token-warn, 백업에 넣지 않는 편의 설정).
 * 묻는 창(TokenLimitDialog)이 화면에 없으면 window.confirm으로 묻는다
 */
interface TokenWarnState {
  /** true = 묻지 않는다 */
  off: boolean
  /** 지금 묻는 중인 경고 */
  pending: { message: string; resolve: (go: boolean) => void } | null
  setOff: (off: boolean) => void
}

/** 저장소를 쓸 수 없는 환경(사생활 보호 창 등)에서도 앱이 멈추지 않게 */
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

export const useTokenWarn = create<TokenWarnState>()(
  persist(
    (set) => ({
      off: false,
      pending: null,
      setOff: (off) => set({ off })
    }),
    {
      name: 'naip-token-warn',
      storage: safeStorage,
      partialize: (s) => ({ off: s.off }),
      merge: (persisted, current) => ({ ...current, off: (persisted as { off?: unknown } | null)?.off === true })
    }
  )
)

/** 화면에 떠 있는 묻는 창 수 (없으면 window.confirm으로) */
let hosts = 0

export function registerTokenWarnHost(): () => void {
  hosts++
  return () => {
    hosts--
    // 창이 사라졌는데 묻는 중이면 그만둔 것으로
    if (hosts === 0) answerTokenWarn(false, false)
  }
}

/** 경고를 띄우고 사용자의 답을 기다린다 — true = 그래도 생성 */
export function askTokenLimit(message: string): Promise<boolean> {
  if (hosts === 0) {
    try {
      return Promise.resolve(window.confirm(message))
    } catch {
      return Promise.resolve(true)
    }
  }
  return new Promise((resolve) => {
    // 앞의 물음이 남아 있으면 그만둔 것으로 (한 번에 하나만)
    useTokenWarn.getState().pending?.resolve(false)
    useTokenWarn.setState({ pending: { message, resolve } })
  })
}

/** 묻는 창의 답 — 그래도 생성하면서 "다시 묻지 않기"를 골랐으면 이 기기에서는 더 묻지 않는다 */
export function answerTokenWarn(go: boolean, dontAsk: boolean): void {
  const pending = useTokenWarn.getState().pending
  if (go && dontAsk) useTokenWarn.getState().setOff(true)
  useTokenWarn.setState({ pending: null })
  pending?.resolve(go)
}

/**
 * 묻는 동안 알림의 되돌리기 등을 누르면 그만둔다 — 묻고 있는 배치는 누르기 전 상태(시드·슬롯·불러온 설정)로
 * 이미 만든 것이라, 그래도 생성을 누르면 화면과 다른 그림 한 장에 Anlas를 쓴다. 다시 생성을 누르면 바뀐 상태로 새로 만든다.
 * 알림 단추는 모두 그만두게 하고(최근 목록 되돌리기처럼 생성 내용을 바꾸지 않는 것도), 알릴 말은 물음을 닫았다는 것만 말한다
 */
onToastAction(() => {
  if (!useTokenWarn.getState().pending) return null
  answerTokenWarn(false, false)
  return '토큰 한도 물음을 닫았습니다 — 생성하려면 다시 눌러 주세요'
})
