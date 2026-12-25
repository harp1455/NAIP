import { create } from 'zustand'
import type { HistoryMeta } from '../lib/db'
import { useHistory } from './history'
import { toast } from './toast'

/**
 * 받았는데(과금됐는데) 히스토리에 넣지 못한 그림 — 저장 공간이 가득 찼을 때 등. 버리지 않고 메모리에 들고 있다
 * (앱을 닫으면 사라진다). 공간을 비운 뒤 생성 막대의 "다시 저장"으로 히스토리에 넣는다
 */
interface Held {
  meta: HistoryMeta
  blob: Blob
  /** 히스토리에 들어간 뒤 할 일 (결과 화면 주소 준비·프로젝트 조합에 넣기) */
  landed?: () => void
}

export const useUnsaved = create<{ items: Held[] }>()(() => ({ items: [] }))

export function holdUnsaved(meta: HistoryMeta, blob: Blob, landed?: () => void): void {
  useUnsaved.setState((s) => ({ items: [...s.items, { meta, blob, ...(landed ? { landed } : {}) }] }))
}

/** 저장 공간이 모자라 난 오류로 보인다 (브라우저 저장 한도·SQLite·파일 쓰기) */
export function isStorageFull(e: unknown): boolean {
  const name = e instanceof Error || e instanceof DOMException ? e.name : ''
  const text = e instanceof Error ? e.message : String(e)
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /SQLITE_FULL|disk is full|no space|ENOSPC|quota/i.test(text)
  )
}

/** 생성 막대에 띄울 말 — 받은 그림을 저장하지 못해 생성을 멈췄다 */
export function unsavedMessage(e: unknown): string {
  if (isStorageFull(e)) return '저장 공간이 부족해 받은 그림 1장을 저장하지 못하고 멈췄습니다 — 공간을 비운 뒤 "다시 저장"을 누르세요'
  return `받은 그림 1장을 저장하지 못하고 멈췄습니다 (${e instanceof Error ? e.message : String(e)}) — "다시 저장"으로 다시 넣을 수 있습니다`
}

let saving = false

/** 들고 있는 그림을 히스토리에 다시 넣는다 — 넣은 장수. 실패하면 그 장부터는 그대로 들고 있는다 (두 번 눌러도 한 번만) */
export async function saveUnsaved(): Promise<number> {
  if (saving) return 0
  saving = true
  try {
    return await saveHeld()
  } finally {
    saving = false
  }
}

async function saveHeld(): Promise<number> {
  let saved = 0
  for (const held of useUnsaved.getState().items) {
    try {
      await useHistory.getState().add(held.meta, held.blob)
    } catch (e) {
      toast(
        isStorageFull(e)
          ? '아직 저장 공간이 부족합니다 — 공간을 비운 뒤 다시 눌러 주세요'
          : `저장하지 못했습니다 (${e instanceof Error ? e.message : String(e)})`,
        true
      )
      break
    }
    useUnsaved.setState((s) => ({ items: s.items.filter((x) => x !== held) }))
    held.landed?.()
    saved++
  }
  if (saved) toast(`받은 그림 ${saved}장을 저장했습니다`)
  return saved
}
