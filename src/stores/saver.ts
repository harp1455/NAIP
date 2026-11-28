import { create } from 'zustand'
import type { HistoryMeta } from '../lib/db'

/** "골라서 저장" 대화상자에 올려 둔 이미지들 */
interface SaverState {
  /** 미리 읽어 둔 그림 (앞쪽 몇 장일 수 있다 — 나머지는 저장 시트가 조금씩 읽는다). 열려 있으면 null이 아니다 */
  items: HistoryMeta[] | null
  /** 저장할 그림 id 전부 (저장할 순서) */
  ids: number[] | null
  /** 저장이 끝난 뒤 호출 (예: 히스토리의 선택 모드 해제) */
  onDone: (() => void) | null
  open: (items: HistoryMeta[], onDone?: () => void) => void
  /** 수천 장이어도 id만 넘긴다 — known은 이미 읽어 둔 것 (미리 보기용) */
  openIds: (ids: number[], known: HistoryMeta[], onDone?: () => void) => void
  close: () => void
}

export const useSaver = create<SaverState>()((set) => ({
  items: null,
  ids: null,
  onDone: null,
  open: (items, onDone) => set({ items, ids: items.map((m) => m.id), onDone: onDone ?? null }),
  openIds: (ids, known, onDone) => set({ items: known, ids, onDone: onDone ?? null }),
  close: () => set({ items: null, ids: null, onDone: null })
}))
