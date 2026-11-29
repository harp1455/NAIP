import { useLayoutEffect, type ReactNode } from 'react'
import { useBackClose } from '../lib/back'
import { Button, settleSuggestOffset } from './ui'

/**
 * 저장하지 않은 편집기를 닫으려 할 때 묻는 창 — 저장하고 닫기 / 저장하지 않고 닫기 / 계속 편집.
 * 안드로이드 뒤로가기와 바깥 누르기는 "계속 편집"이다 (캐릭터 편집의 확인 창과 같은 모양)
 */
export function UnsavedDialog(props: {
  /** 무엇을 저장하지 않았는지 한 문장 (예: 「해변」에서 바꾼 내용을 아직 저장하지 않았습니다.) */
  message: ReactNode
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}): ReactNode {
  useBackClose(props.onCancel)
  useLayoutEffect(() => void settleSuggestOffset(), [])
  return (
    <div
      className="sheet-overlay fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center"
      onClick={(e) => e.target === e.currentTarget && props.onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4"
      >
        <h2 id="unsaved-title" className="text-base font-semibold">
          저장하지 않은 내용이 있습니다
        </h2>
        <p className="mt-1.5 break-words text-sm leading-relaxed">
          {props.message} 저장하지 않고 닫으면 바꾼 내용은 사라집니다.
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <Button variant="primary" onClick={props.onSave}>
            저장하고 닫기
          </Button>
          <Button variant="danger" onClick={props.onDiscard}>
            저장하지 않고 닫기
          </Button>
          <Button variant="ghost" onClick={props.onCancel}>
            계속 편집
          </Button>
        </div>
      </div>
    </div>
  )
}
