import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { toastFloor, type FloorDocument, type FloorElement, type FloorWindow } from '../lib/toastFloor'
import { cx } from '../lib/util'
import { useToast } from '../stores/toast'

/** 막대와 알림 사이 */
const GAP = 8

/**
 * 화면 아래쪽, 아래에 붙은 막대들(생성 막대·탭 막대·결과 탭의 최근 그림 줄·시트와 뷰어의 아래 단추 줄) 바로 위에 뜨는 알림.
 * 막대 높이는 그때그때 다르므로(대기 중 줄·오류 줄 등) 화면에서 재고, 떠 있는 동안 계속 따라간다 (src/lib/toastFloor.ts) —
 * 위쪽에 띄우면 프리셋 버튼·결과 그림의 복사·공유 버튼을, 정해 둔 높이에 띄우면 생성·중지 단추를 가렸다.
 * 누를 수 있는 것은 버튼(되돌리기 등)뿐이다 — 글자 부분은 아래 화면을 그대로 누를 수 있다
 */
export function Toast(): ReactNode {
  const { text, error, action, seq, hide } = useToast()
  const ref = useRef<HTMLDivElement>(null)
  /** 화면 아래에서 알림 아래 끝까지 (px). 재기 전이나 아래에 막대가 없으면 null */
  const [lift, setLift] = useState<number | null>(null)
  useEffect(() => {
    if (!text) return
    const t = setTimeout(hide, action ? 6000 : error ? 3500 : 2000)
    return () => clearTimeout(t)
  }, [text, seq, error, action, hide])
  useLayoutEffect(() => {
    if (!text) return
    const measure = (): void => {
      const floor = toastFloor(
        document as unknown as FloorDocument,
        window as unknown as FloorWindow,
        ref.current as unknown as FloorElement | null
      )
      const next = Math.max(0, Math.round(window.innerHeight - floor))
      setLift((v) => (v === next ? v : next))
    }
    measure()
    // 떠 있는 동안(길어야 6초) 막대가 자라거나 탭이 바뀌어도 따라간다
    const t = setInterval(measure, 200)
    window.addEventListener('resize', measure)
    return () => {
      clearInterval(t)
      window.removeEventListener('resize', measure)
    }
  }, [text, seq])
  if (!text) return null
  return (
    <div
      ref={ref}
      className={cx(
        'pointer-events-none fixed inset-x-0 z-[70] flex justify-center px-4',
        !lift && 'bottom-[calc(env(safe-area-inset-bottom)+16px)]'
      )}
      style={lift ? { bottom: lift + GAP } : undefined}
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
