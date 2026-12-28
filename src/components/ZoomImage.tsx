import { useEffect, useImperativeHandle, useRef, type CSSProperties, type ReactNode, type Ref } from 'react'

const MAX_SCALE = 8
const DOUBLE_TAP_SCALE = 2.5

/**
 * 손가락으로 확대·이동하는 이미지.
 * - 두 손가락: 벌려서 확대, 함께 움직여 이동 (손가락 사이 지점이 고정된다)
 * - 한 손가락: 확대 중이면 이동, 아니면 좌우로 밀어 앞뒤 이미지 (onSwipe)
 * - 두 번 탭: 그 자리를 확대하거나 원래 크기로
 *   (onTap을 주면: 확대하지 않았을 때 한 번 탭 = onTap, 확대 중에는 한 번 탭은 무시하고 두 번 탭 = 원래 크기로)
 * - 마우스 휠: 커서 자리 기준 확대
 * - 꾹 누르기: onLongPress (복사 등)
 * 움직이는 동안에는 React를 거치지 않고 transform만 바꿔 끊김을 줄인다.
 */
export interface ZoomHandle {
  /** 원래 크기로 (부드럽게) */
  reset: () => void
}

export function ZoomImage(props: {
  src: string
  alt: string
  /** 확대하지 않은 상태에서 가로로 밀었을 때: 1 = 다음(왼쪽으로 밂), -1 = 이전 */
  onSwipe: (dir: 1 | -1) => void
  onZoomChange: (zoomed: boolean) => void
  /** 한 손가락으로 움직이지 않고 꾹 눌렀을 때 */
  onLongPress?: () => void
  /** 그림에 줄 스타일 (투명 배경 그림 뒤의 체크무늬 등 — 그림과 함께 확대·이동된다) */
  imgStyle?: CSSProperties
  /** 그림을 읽지 못했을 때 (휴대폰에서 원본 파일이 없는 기록 등) */
  onError?: () => void
  /** 그림을 다 읽었을 때 */
  onLoad?: () => void
  /**
   * 확대하지 않은 상태에서 한 번 탭 (결과 화면의 "크게 보기" 등) — 주면 상자가 단추가 되고(label, Enter·Space로도),
   * 두 번 탭으로 확대하지 않는다 (첫 탭이 이미 onTap이라). 손을 뗀 뒤 오는 click에서 부른다 — 새로 연 화면이 그 click을 받지 않게
   */
  onTap?: () => void
  /** onTap이 있을 때 단추 이름 */
  label?: string
  /** 그림에 더할 class (읽는 중 흐리게 등) */
  imgClassName?: string
  ref?: Ref<ZoomHandle>
}): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const view = useRef({ s: 1, x: 0, y: 0 })
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ dist: number; qx: number; qy: number; s: number } | null>(null)
  const single = useRef<{ startX: number; startY: number; lastX: number; lastY: number; moved: boolean } | null>(null)
  const lastTap = useRef(0)
  const hold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const held = useRef(false)
  /** 방금 손을 뗀 것이 onTap으로 칠 탭이다 — 뒤따르는 click에서 부른다 */
  const tapArmed = useRef(false)
  const handlers = useRef(props)
  handlers.current = props

  const apply = (animate = false): void => {
    const el = img.current
    const b = box.current
    if (!el || !b) return
    const v = view.current
    if (v.s < 1.02) {
      v.s = 1
      v.x = 0
      v.y = 0
    } else {
      // 그림이 화면 밖으로 완전히 나가지 않게 이동 범위를 제한한다
      const mx = ((v.s - 1) * b.clientWidth) / 2
      const my = ((v.s - 1) * b.clientHeight) / 2
      v.x = Math.min(mx, Math.max(-mx, v.x))
      v.y = Math.min(my, Math.max(-my, v.y))
    }
    el.style.transition = animate ? 'transform 0.18s ease-out' : 'none'
    el.style.transform = `translate3d(${v.x}px, ${v.y}px, 0) scale(${v.s})`
    handlers.current.onZoomChange(v.s > 1)
  }

  /** 화면 좌표 (px, py) 아래의 그림 지점이 그대로 있도록 배율을 바꾼다 */
  const zoomAt = (px: number, py: number, scale: number, animate = false): void => {
    const b = box.current
    if (!b) return
    const r = b.getBoundingClientRect()
    const cx = px - r.left - r.width / 2
    const cy = py - r.top - r.height / 2
    const v = view.current
    const next = Math.min(MAX_SCALE, Math.max(1, scale))
    const qx = (cx - v.x) / v.s
    const qy = (cy - v.y) / v.s
    view.current = { s: next, x: cx - next * qx, y: cy - next * qy }
    apply(animate)
  }

  useImperativeHandle(props.ref, () => ({
    reset: () => {
      view.current = { s: 1, x: 0, y: 0 }
      apply(true)
    }
  }))

  // 휠 확대는 기본 스크롤을 막아야 해서 passive가 아닌 리스너로 건다
  useEffect(() => {
    const b = box.current
    if (!b) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      zoomAt(e.clientX, e.clientY, view.current.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2))
    }
    b.addEventListener('wheel', onWheel, { passive: false })
    return () => b.removeEventListener('wheel', onWheel)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const startPinch = (): void => {
    const b = box.current
    const [a, c] = [...pointers.current.values()]
    if (!b || !a || !c) return
    const r = b.getBoundingClientRect()
    const mx = (a.x + c.x) / 2 - r.left - r.width / 2
    const my = (a.y + c.y) / 2 - r.top - r.height / 2
    const v = view.current
    pinch.current = {
      dist: Math.max(1, Math.hypot(a.x - c.x, a.y - c.y)),
      qx: (mx - v.x) / v.s,
      qy: (my - v.y) / v.s,
      s: v.s
    }
    single.current = null
  }

  const tappable = !!props.onTap
  return (
    <div
      ref={box}
      className="no-callout absolute inset-0 touch-none overflow-hidden"
      {...(tappable
        ? {
            role: 'button',
            tabIndex: 0,
            'aria-label': props.label,
            onKeyDown: (e: React.KeyboardEvent) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              handlers.current.onTap?.()
            },
            onClick: () => {
              if (!tapArmed.current) return
              tapArmed.current = false
              handlers.current.onTap?.()
            }
          }
        : {})}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        tapArmed.current = false
        // 이미 끝난 포인터 등으로 붙잡기가 거절되어도 확대·이동은 그대로 (붙잡지 않아도 상자 안에서는 이벤트가 온다)
        try {
          e.currentTarget.setPointerCapture(e.pointerId)
        } catch {
          /* 무시 */
        }
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        if (pointers.current.size === 2) startPinch()
        else if (pointers.current.size === 1) {
          single.current = { startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY, moved: false }
          held.current = false
          clearTimeout(hold.current)
          hold.current = setTimeout(() => {
            if (single.current && !single.current.moved && pointers.current.size === 1) {
              held.current = true
              handlers.current.onLongPress?.()
            }
          }, 480)
        }
        if (pointers.current.size > 1) clearTimeout(hold.current)
      }}
      onPointerMove={(e) => {
        if (!pointers.current.has(e.pointerId)) return
        pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
        const b = box.current
        if (!b) return
        if (pinch.current && pointers.current.size >= 2) {
          const [a, c] = [...pointers.current.values()]
          const r = b.getBoundingClientRect()
          const mx = (a.x + c.x) / 2 - r.left - r.width / 2
          const my = (a.y + c.y) / 2 - r.top - r.height / 2
          const p = pinch.current
          const s = Math.min(MAX_SCALE, Math.max(1, (p.s * Math.hypot(a.x - c.x, a.y - c.y)) / p.dist))
          view.current = { s, x: mx - s * p.qx, y: my - s * p.qy }
          apply()
          return
        }
        const one = single.current
        if (!one) return
        if (Math.hypot(e.clientX - one.startX, e.clientY - one.startY) > 8) {
          one.moved = true
          clearTimeout(hold.current)
        }
        if (view.current.s > 1) {
          view.current.x += e.clientX - one.lastX
          view.current.y += e.clientY - one.lastY
          apply()
        }
        one.lastX = e.clientX
        one.lastY = e.clientY
      }}
      onPointerUp={(e) => {
        pointers.current.delete(e.pointerId)
        clearTimeout(hold.current)
        // 꾹 누른 뒤 손을 떼는 것은 탭으로 치지 않는다
        if (held.current) {
          held.current = false
          single.current = null
          return
        }
        if (pinch.current) {
          // 한 손가락이 남으면 그 손가락으로 이어서 이동할 수 있게 한다
          pinch.current = null
          const rest = [...pointers.current.values()][0]
          single.current = rest
            ? { startX: rest.x, startY: rest.y, lastX: rest.x, lastY: rest.y, moved: true }
            : null
          apply()
          return
        }
        const one = single.current
        single.current = null
        if (!one) return
        const dx = e.clientX - one.startX
        const dy = e.clientY - one.startY
        if (!one.moved) {
          // 확대하지 않은 채 한 번 탭 — onTap (click에서)
          if (handlers.current.onTap && view.current.s === 1) {
            tapArmed.current = true
            return
          }
          const now = Date.now()
          if (now - lastTap.current < 300) {
            lastTap.current = 0
            // onTap이 있으면 두 번 탭은 원래 크기로 돌아가기만 한다 (확대는 두 손가락으로)
            if (view.current.s > 1 || !handlers.current.onTap) zoomAt(e.clientX, e.clientY, view.current.s > 1 ? 1 : DOUBLE_TAP_SCALE, true)
          } else {
            lastTap.current = now
          }
          return
        }
        // 확대하지 않은 상태에서 가로로 충분히 밀면 앞뒤 이미지로
        if (view.current.s === 1 && Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          handlers.current.onSwipe(dx < 0 ? 1 : -1)
        }
      }}
      onPointerCancel={(e) => {
        pointers.current.delete(e.pointerId)
        clearTimeout(hold.current)
        pinch.current = null
        single.current = null
      }}
    >
      <img
        ref={img}
        src={props.src}
        alt={props.alt}
        draggable={false}
        style={props.imgStyle}
        onError={() => handlers.current.onError?.()}
        onLoad={() => handlers.current.onLoad?.()}
        className={`h-full w-full select-none object-contain will-change-transform${props.imgClassName ? ` ${props.imgClassName}` : ''}`}
      />
    </div>
  )
}
