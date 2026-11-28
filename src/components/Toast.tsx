import { useEffect, type ReactNode } from 'react'
import { cx } from '../lib/util'
import { useToast } from '../stores/toast'

/**
 * 화면 아래쪽, 생성 버튼·탭 막대 바로 위에 뜨는 알림 (그 막대 = 탭 57px + 생성 막대 61px — 넓은 화면은 탭이 위에 있다).
 * 위쪽에 띄우면 프리셋 버튼·결과 그림의 복사·공유 버튼을 가렸다. 태그 자동완성 줄(48px)이 떠 있으면 그만큼 더 위로.
 * 누를 수 있는 것은 버튼(되돌리기 등)뿐이다 — 글자 부분은 아래 화면을 그대로 누를 수 있다
 */
export function Toast(): ReactNode {
  const { text, error, action, seq, hide } = useToast()
  useEffect(() => {
    if (!text) return
    const t = setTimeout(hide, action ? 6000 : error ? 3500 : 2000)
    return () => clearTimeout(t)
  }, [text, seq, error, action, hide])
  if (!text) return null
  return (
    <div
      className={cx(
        'pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4',
        'bottom-[calc(env(safe-area-inset-bottom)+128px)] [body.suggesting_&]:bottom-[calc(env(safe-area-inset-bottom)+176px)]',
        'min-[900px]:bottom-6 min-[900px]:[body.suggesting_&]:bottom-[72px]'
      )}
    >
      <div
        key={seq}
        role={error ? 'alert' : 'status'}
        className={cx(
          'sheet-in max-w-full text-[13px] shadow-lg',
          action ? 'flex items-center gap-1 rounded-2xl py-1 pl-4 pr-1 text-left' : 'rounded-full px-4 py-2 text-center',
          error ? 'bg-danger text-white' : 'bg-raised text-fg'
        )}
      >
        <span className="min-w-0">{text}</span>
        {action && (
          <button
            type="button"
            className={cx(
              'pointer-events-auto h-9 shrink-0 rounded-xl px-3 font-semibold active:bg-black/20',
              error ? 'text-white' : 'text-accent'
            )}
            onClick={() => {
              hide()
              action.run()
            }}
          >
            {action.label}
          </button>
        )}
      </div>
    </div>
  )
}
