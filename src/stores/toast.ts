import { create } from 'zustand'

/** 알림 옆에 붙는 버튼 하나 (예: 되돌리기) */
export interface ToastAction {
  label: string
  run: () => void
}

/** 화면 아래에 잠깐 뜨는 알림 한 줄 (복사·공유 결과 등) */
interface ToastState {
  text: string | null
  error: boolean
  /** 버튼이 있으면 누를 틈을 주려고 조금 더 오래 띄운다 */
  action: ToastAction | null
  /** 같은 문구가 이어서 떠도 다시 보이도록 매번 바뀌는 값 */
  seq: number
  show: (text: string, error?: boolean, action?: ToastAction) => void
  hide: () => void
}

export const useToast = create<ToastState>()((set) => ({
  text: null,
  error: false,
  action: null,
  seq: 0,
  show: (text, error = false, action) => set((s) => ({ text, error, action: action ?? null, seq: s.seq + 1 })),
  hide: () => set({ text: null, action: null })
}))

export function toast(text: string, error = false, action?: ToastAction): void {
  useToast.getState().show(text, error, action)
}

/** 이보다 긴 알림은 읽을 틈을 더 준다 (크게 보기의 알림 줄과 같은 기준) */
const LONG_TOAST = 30

/**
 * 알림을 띄워 두는 시간 (ms) — 버튼이 있으면 누를 틈을 6초, 오류는 3.5초, 그 밖은 2초.
 * 긴 알림(보관 한도 안내 등 두 줄)은 4초 — 2초로는 다 읽기 전에 사라졌다. 크게 보기에서 같은 말은 4초 떠 있었다
 */
export function toastMs(text: string, error: boolean, hasAction: boolean): number {
  if (hasAction) return 6000
  const base = error ? 3500 : 2000
  return text.length > LONG_TOAST ? Math.max(base, 4000) : base
}

/**
 * 알림의 버튼을 누르기 직전에 부른다 — 열려 있는 물음이 버튼 전 상태로 만든 것을 들고 있으면 그만두게 한다
 * (예: 토큰 한도 물음 — 되돌리기 전 시드로 만든 배치). 알릴 말이 있으면 돌려준다
 */
type ToastActionListener = () => string | null | undefined | void
const actionListeners = new Set<ToastActionListener>()

export function onToastAction(listener: ToastActionListener): () => void {
  actionListeners.add(listener)
  return () => void actionListeners.delete(listener)
}

/**
 * 알림의 버튼(되돌리기 등)을 누른 것 — 알림을 닫고, 열린 물음을 그만두게 한 뒤 버튼의 일을 한다.
 * 그만둔 물음이 있는데 버튼이 새 알림을 띄우지 않았으면 그 사실을 알린다 (물음 창이 말없이 사라지지 않게)
 */
export function runToastAction(action: ToastAction): void {
  useToast.getState().hide()
  const notes: string[] = []
  for (const listener of [...actionListeners]) {
    const note = listener()
    if (note) notes.push(note)
  }
  const seq = useToast.getState().seq
  action.run()
  if (notes.length && useToast.getState().seq === seq) toast([...new Set(notes)].join(' · '))
}

const unloaded = new Set<string>()

/**
 * 저장된 것을 불러오지 못한 스토어를 알린다 — 그 스토어는 이번 실행 동안 저장하지 않는다.
 * 저장소를 열지 못하면 여러 스토어가 한꺼번에 실패하므로 한 줄로 모은다
 */
export function toastLoadFailed(label: string): void {
  unloaded.add(label)
  toast(`${[...unloaded].join('·')}을(를) 불러오지 못했습니다 — 이번에 바꾼 것은 저장하지 않습니다 (앱을 다시 시작하면 다시 불러옵니다)`, true)
}
