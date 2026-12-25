import type { ReactNode } from 'react'
import { saveUnsaved, useUnsaved } from '../stores/unsaved'

/** 받았는데 저장하지 못해 메모리에만 있는 그림 — 공간을 비운 뒤 다시 저장한다 (없으면 아무것도 그리지 않는다) */
export function UnsavedImages(): ReactNode {
  const count = useUnsaved((s) => s.items.length)
  if (!count) return null
  return (
    <div role="alert" className="mb-2 flex items-center gap-2 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
      <span className="min-w-0 flex-1">저장하지 못한 그림 {count}장 — 앱을 닫으면 사라집니다</span>
      <button
        type="button"
        onClick={() => void saveUnsaved()}
        className="h-8 shrink-0 rounded-md bg-danger/20 px-2.5 font-medium active:bg-danger/30"
      >
        다시 저장
      </button>
    </div>
  )
}
