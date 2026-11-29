import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  placeFloor,
  placeToast,
  typingTopFloor,
  type FloorDocument,
  type FloorElement,
  type FloorWindow,
  type ToastAlign,
  type ToastBox,
  type ToastPlace
} from '../lib/toastFloor'
import { cx } from '../lib/util'
import { runToastAction, useToast } from '../stores/toast'

/** 막대·창과 알림 사이 */
const GAP = 8
/** 화면 양옆과 알림 사이 (px-4) */
const MARGIN = 16

const JUSTIFY: Record<ToastAlign, string> = {
  center: 'justify-center',
  start: 'justify-start',
  end: 'justify-end'
}

/** 화면 위·아래 안전 영역 (상태 표시줄·탐색 줄) — 보이지 않는 막대의 패딩으로 잰다 */
function insets(el: HTMLElement | null): { top: number; bottom: number } {
  if (!el) return { top: 0, bottom: 0 }
  const cs = getComputedStyle(el)
  return { top: parseFloat(cs.paddingTop) || 0, bottom: parseFloat(cs.paddingBottom) || 0 }
}

/**
 * 화면 아래쪽, 아래에 붙은 막대들(생성 막대·탭 막대·결과 탭의 최근 그림 줄·시트와 뷰어의 아래 단추 줄) 바로 위에 뜨는 알림.
 * 확인 창이 열려 있으면 그 카드 위, 글을 치는 중이면 치는 칸 위(되돌리기가 다음 칸을 덮으면 화면 맨 위)에 뜨고,
 * 가로로는 누를 것을 덜 덮는 쪽으로 비킨다 (src/lib/toastFloor.ts).
 * 막대 높이는 그때그때 다르므로 화면에서 재고, 떠 있는 동안 계속 따라간다 (창이 나타나기 시작할 때·포커스가 바뀔 때는 바로) —
 * 위쪽에 띄우면 프리셋 버튼·결과 그림의 복사·공유 버튼을, 정해 둔 높이에 띄우면 생성·중지 단추나 확인 창의 단추를 가렸다.
 * 누를 수 있는 것은 버튼(되돌리기 등)뿐이다 — 글자 부분은 아래 화면을 그대로 누를 수 있다
 */
export function Toast(): ReactNode {
  const { text, error, action, seq, hide } = useToast()
  const ref = useRef<HTMLDivElement>(null)
  const pillRef = useRef<HTMLDivElement>(null)
  const actionRef = useRef<HTMLButtonElement>(null)
  const insetRef = useRef<HTMLDivElement>(null)
  /** 화면 아래에서 알림 아래 끝까지(px)와 가로 자리. 재기 전이면 null */
  const [place, setPlace] = useState<{ lift: number; align: ToastAlign } | null>(null)
  /**
   * 자리(가로 자리·글을 치는 동안의 맨 위 자리)는 알림이 새로 뜨거나, 늘 자리의 바닥이 바뀌거나, 글 치기가 시작·끝날 때만
   * 다시 고른다 — 아래 목록을 스크롤해도 알림이 이리저리 뛰지 않게.
   * base: 늘 자리의 바닥 (placeFloor) · high: 글을 치는 동안의 맨 위 자리 (typingTopFloor, 쓸 수 없으면 null)
   */
  const last = useRef<{ seq: number; base: number; high: number | null; width: number; place: ToastPlace } | null>(null)
  useEffect(() => {
    if (!text) return
    const t = setTimeout(hide, action ? 6000 : error ? 3500 : 2000)
    return () => clearTimeout(t)
  }, [text, seq, error, action, hide])
  useLayoutEffect(() => {
    if (!text) return
    let frame = 0
    /** recheck: 자리(가로 자리·맨 위 자리)를 다시 고른다 (바닥이 그대로여도) */
    const measure = (recheck = false): void => {
      const pill = pillRef.current
      if (!pill) return
      const btn = actionRef.current
      // 나타나는 움직임(위로 조금 밀려 올라옴)은 알림과 버튼을 함께 옮긴다 — 둘의 차는 그대로다
      const pr = pill.getBoundingClientRect()
      const br = btn?.getBoundingClientRect()
      const edge = insets(insetRef.current)
      const box: ToastBox = {
        width: pill.offsetWidth,
        height: pill.offsetHeight,
        action: br ? { left: br.left - pr.left, top: br.top - pr.top, width: br.width, height: br.height } : null,
        gap: GAP,
        margin: MARGIN,
        insetTop: edge.top,
        insetBottom: edge.bottom,
        skip: ref.current as unknown as FloorElement | null
      }
      const doc = document as unknown as FloorDocument
      const win = window as unknown as FloorWindow
      const base = placeFloor(doc, win, box)
      // 글 치기가 시작·끝났거나, 치는 칸이 맨 위 자리로 올라왔다
      const high = typingTopFloor(doc, win, box)
      const prev = last.current
      const changed = !prev || prev.seq !== seq || Math.abs(prev.base - base) >= 1 || prev.width !== box.width || prev.high !== high
      const place = changed || recheck || !prev ? placeToast(doc, win, box, base) : prev.place
      last.current = { seq, base, high, width: box.width, place }
      const lift = Math.max(0, Math.round(window.innerHeight - place.floor))
      const align = place.align
      setPlace((v) => (v && v.lift === lift && v.align === align ? v : { lift, align }))
      // 막 바뀐 화면은 다음 그리기에서 한 번 더 움직인다 (목록 순서를 바꾼 뒤 스크롤 위치 맞추기 등) —
      // 두 프레임 뒤 다시 고른다. 알림이 막 나타나는 중(흐릿할 때)이라 옮겨도 눈에 띄지 않는다
      if (changed && !recheck) {
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => measure(true))))
      }
    }
    const tick = (): void => measure()
    /** 창·시트가 나타나기 시작했다 (sheet-in) — 0.2초 뒤까지 기다리지 않고 바로 비킨다. 알림 자신의 움직임은 빼고 */
    const onAnimation = (e: Event): void => {
      const target = e.target as Node | null
      if (!ref.current || !target || !ref.current.contains(target)) measure()
    }
    measure()
    // 떠 있는 동안(길어야 6초) 막대가 자라거나 탭이 바뀌거나 창이 열려도 따라간다
    const t = setInterval(tick, 200)
    window.addEventListener('resize', tick)
    document.addEventListener('animationstart', onAnimation, true)
    document.addEventListener('focusin', tick)
    document.addEventListener('focusout', tick)
    return () => {
      clearInterval(t)
      cancelAnimationFrame(frame)
      window.removeEventListener('resize', tick)
      document.removeEventListener('animationstart', onAnimation, true)
      document.removeEventListener('focusin', tick)
      document.removeEventListener('focusout', tick)
    }
  }, [text, seq])
  if (!text) return null
  return (
    <>
      <div
        ref={insetRef}
        aria-hidden="true"
        className="pointer-events-none invisible fixed left-0 top-0 w-0 pb-[env(safe-area-inset-bottom)] pt-[env(safe-area-inset-top)]"
      />
      <div
        ref={ref}
        className={cx(
          'pointer-events-none fixed inset-x-0 z-[70] flex px-4',
          JUSTIFY[place?.align ?? 'center'],
          !place && 'bottom-[calc(env(safe-area-inset-bottom)+16px)]'
        )}
        style={place ? { bottom: place.lift + GAP } : undefined}
      >
        <div
          ref={pillRef}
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
            // 누르는 높이 40px — 위아래 2px씩 알림의 안쪽 여백으로 나가(-my-0.5) 알림 크기는 그대로다.
            // 버튼의 상자가 곧 누르는 곳이라, 알림 자리를 고를 때(toastFloor) 재는 것도 이 40px이다
            <button
              ref={actionRef}
              type="button"
              className={cx(
                'pointer-events-auto -my-0.5 h-10 shrink-0 rounded-xl px-3 font-semibold active:bg-black/20',
                error ? 'text-white' : 'text-accent'
              )}
              onClick={() => runToastAction(action)}
            >
              {action.label}
            </button>
          )}
        </div>
      </div>
    </>
  )
}
