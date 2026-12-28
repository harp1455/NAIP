import { useEffect, useRef, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import type { GridShape } from './virtual'

/** 두 손가락 사이가 이만큼 벌어지거나(배) 좁아지면 열을 하나 줄이거나 늘린다 */
export const PINCH_STEP = 1.25
/** 손을 뗄 때는 이만큼만 움직였어도 한 단계 (살짝 벌리고 뗀 것도 받아 준다) */
const RELEASE_STEP = 1.1
/** 단계가 바뀌기 전, 손가락을 따라 격자를 키우고 줄여 보이는 배율의 한계 */
const LIVE_MIN = 0.7
const LIVE_MAX = 1.6
/** Ctrl+휠(노트북 터치패드로 오므리고 벌리기)을 이만큼 모으면 한 단계 */
const WHEEL_STEP = 50
/** 손가락을 뗀 뒤 이 시간 동안은 칸 누르기·꾹 누르기를 받지 않는다 */
const QUIET_MS = 400
const SETTLE_MS = 180

/** 벌린 정도(지금 손가락 사이 거리 / 시작 거리) → 다음 열 수. 벌리면 열이 줄어 칸이 커진다 */
export function pinchCols(cols: number, scale: number, min: number, max: number, step = PINCH_STEP): number {
  if (scale >= step && cols > min) return cols - 1
  if (scale <= 1 / step && cols < max) return cols + 1
  return cols
}

/**
 * 열 수가 바뀔 때 손가락 사이(focus, 목록 안 좌표)에 있던 칸이 그대로 손가락 밑에 남도록 스크롤을 옮길 양.
 * 칸 안에서 몇 번째 높이쯤을 짚고 있었는지도 그대로 둔다
 */
export function anchorShift(before: GridShape, after: GridShape, count: number, focus: { x: number; y: number }): number {
  if (count <= 0) return 0
  const rowB = before.cell + before.gap
  const row = Math.max(0, Math.floor(focus.y / rowB))
  const col = Math.min(before.cols - 1, Math.max(0, Math.floor(focus.x / (before.size + before.gap))))
  const index = Math.min(count - 1, row * before.cols + col)
  const at = Math.floor(index / before.cols)
  const frac = Math.min(1, Math.max(0, (focus.y - at * rowB) / rowB))
  const y = (Math.floor(index / after.cols) + frac) * (after.cell + after.gap)
  return y - focus.y
}

/** 두 손가락으로 크기를 바꾸는 동안의 상태 */
export interface PinchTrack {
  cols: number
  /** 마지막으로 열 수가 바뀐 때(처음엔 손가락을 댄 때)의 손가락 사이 거리 — 다음 단계는 여기서부터 잰다 */
  base: number
  /** 그때 화면에 보이던 배율 (지금 열 수의 칸 크기 기준) — 칸이 갑자기 커지거나 작아져 보이지 않게 */
  shown: number
  /** 이번 두 손가락에서 열 수가 바뀐 적이 있는지 */
  stepped: boolean
}

/**
 * 손가락 사이가 dist가 됐을 때의 다음 상태와 화면에 보일 배율. 단계는 마지막 단계 때의 거리에서 잰다 —
 * 그래서 한 단계 바뀐 뒤 되돌리려면 그만큼(PINCH_STEP) 다시 움직여야 해서, 칸 크기 차이가 큰 1열·2열 사이에서도 오가며 떨리지 않는다
 */
export function pinchMove(
  t: PinchTrack,
  dist: number,
  min: number,
  max: number,
  sizeOf: (cols: number) => number,
  step = PINCH_STEP
): { track: PinchTrack; view: number } {
  const progress = dist / t.base
  const next = pinchCols(t.cols, progress, min, max, step)
  if (next === t.cols) return { track: t, view: t.shown * progress }
  const shown = (sizeOf(t.cols) * t.shown * progress) / sizeOf(next)
  return { track: { cols: next, base: dist, shown, stepped: true }, view: shown }
}

/** 손을 뗄 때 — 이번에 열 수가 바뀐 적이 없을 때만, 조금(RELEASE_STEP) 벌리거나 오므린 것도 한 단계로 친다 */
export function pinchRelease(t: PinchTrack, dist: number, min: number, max: number, sizeOf: (cols: number) => number): { track: PinchTrack; view: number } {
  if (t.stepped) return { track: t, view: (t.shown * dist) / t.base }
  return pinchMove(t, dist, min, max, sizeOf, RELEASE_STEP)
}

export interface PinchGridOptions {
  /** 격자 목록 (손가락을 따라 크기를 바꿔 보일 상자) */
  content: RefObject<HTMLElement | null>
  cols: number
  min: number
  max: number
  /** 열 수 → 칸 크기 (px) */
  sizeOf: (cols: number) => number
  /**
   * 열 수를 바꾼다 — focus는 손가락 사이의 목록 안 좌표(크기를 바꿔 보이기 전 기준). 돌아오기 전에 새 열 수로 그리고
   * 스크롤도 옮겨 두어야 한다 (flushSync 안에서 부른다)
   */
  change: (cols: number, focus: { x: number; y: number }) => void
}

/**
 * 격자를 두 손가락으로 벌리면 칸이 커지고(열 줄어듦) 오므리면 작아진다. 손가락을 따라 격자를 키우고 줄여 보이다가
 * 한 단계만큼 움직이면 열 수를 바꾸고, 손을 떼면 제 크기로 돌아온다. 컴퓨터에서는 Ctrl+휠(터치패드 핀치)로도.
 * busy()는 그 사이와 직후 잠깐 true — 칸의 누르기·꾹 누르기가 함께 일어나지 않게 막을 때
 */
export function usePinchGrid(scroller: RefObject<HTMLElement | null>, opts: PinchGridOptions): { busy: () => boolean } {
  const live = useRef(opts)
  live.current = opts
  const state = useRef({ active: false, quietUntil: 0 })

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const box = (): HTMLElement | null => live.current.content.current

    /** 크기를 바꿔 보이기 전의 목록 자리 — 화면 좌표 → 목록 안 좌표 */
    let origin = { left: 0, top: 0, scroll: 0 }
    const measure = (): boolean => {
      const c = box()
      if (!c) return false
      for (const a of c.getAnimations?.() ?? []) a.cancel()
      c.style.transform = ''
      const r = c.getBoundingClientRect()
      origin = { left: r.left, top: r.top, scroll: el.scrollTop }
      return true
    }
    const toContent = (p: { x: number; y: number }): { x: number; y: number } => ({
      x: p.x - origin.left,
      y: p.y - origin.top + (el.scrollTop - origin.scroll)
    })
    const show = (scale: number, at: { x: number; y: number }): void => {
      const c = box()
      if (!c) return
      c.style.transformOrigin = `${at.x}px ${at.y}px`
      c.style.transform = scale === 1 ? '' : `scale(${scale})`
    }
    /** 보이던 배율에서 제 크기로 */
    const settle = (from: number, at: { x: number; y: number }): void => {
      const c = box()
      if (!c) return
      c.style.transform = ''
      if (Math.abs(from - 1) < 0.01 || !c.animate) return
      const transformOrigin = `${at.x}px ${at.y}px`
      c.animate(
        [
          { transform: `scale(${from})`, transformOrigin },
          { transform: 'scale(1)', transformOrigin }
        ],
        { duration: SETTLE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' }
      )
    }
    /** 열 수를 바꾸고 그 자리에서 다시 그린다 (스크롤도 옮긴다) */
    const commit = (next: number, focus: { x: number; y: number }): void => {
      const o = live.current
      flushSync(() => o.change(next, toContent(focus)))
    }
    const clampLive = (s: number): number => Math.min(LIVE_MAX, Math.max(LIVE_MIN, s))

    // 두 손가락 — 처음 댄 두 손가락만 (identifier로) 따라간다. 세 번째 손가락은 보지 않는다
    type Point = { x: number; y: number }
    let g: { ids: [number, number]; track: PinchTrack; dist: number; focus: Point; at: Point } | null = null
    const pair = (t: TouchList, ids?: [number, number]): { dist: number; mid: Point; touches: Touch[] } | null => {
      const all = Array.from(t)
      const a = ids ? all.find((x) => x.identifier === ids[0]) : all[0]
      const b = ids ? all.find((x) => x.identifier === ids[1]) : all[1]
      if (!a || !b) return null
      return {
        dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)),
        mid: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
        touches: [a, b]
      }
    }
    // 터치 이벤트는 손가락을 댄 요소로만 간다 — 열 수가 바뀌며 그 요소(칸·원본 그림)가 빠지면 상자까지 올라오지 않으므로
    // 손가락을 댄 요소에도 직접 붙는다. 같은 이벤트가 두 곳에서 오면 한 번만
    let followed: EventTarget[] = []
    let last: Event | null = null
    const once = (fn: (e: TouchEvent) => void) => (e: Event): void => {
      if (e === last) return
      last = e
      fn(e as TouchEvent)
    }
    const follow = (touches: Touch[]): void => {
      for (const touch of touches) {
        const target = touch.target
        if (!target || target === el || followed.includes(target)) continue
        followed.push(target)
        target.addEventListener('touchmove', move, { passive: false })
        target.addEventListener('touchend', end)
        target.addEventListener('touchcancel', end)
      }
    }
    const unfollow = (): void => {
      for (const target of followed) {
        target.removeEventListener('touchmove', move)
        target.removeEventListener('touchend', end)
        target.removeEventListener('touchcancel', end)
      }
      followed = []
    }
    /** 계산한 다음 상태로 — 열 수가 바뀌었으면 다시 그린다 */
    const apply = (r: { track: PinchTrack; view: number }): number => {
      if (!g) return 1
      if (r.track.cols !== g.track.cols) {
        commit(r.track.cols, g.focus)
        g.at = toContent(g.focus)
      }
      g.track = r.track
      return r.view
    }
    const onStart = (e: TouchEvent): void => {
      if (e.touches.length !== 2 || g) return
      const p = pair(e.touches)
      if (!p || !measure()) return
      const o = live.current
      g = {
        ids: [p.touches[0].identifier, p.touches[1].identifier],
        track: { cols: o.cols, base: p.dist, shown: 1, stepped: false },
        dist: p.dist,
        focus: p.mid,
        at: toContent(p.mid)
      }
      state.current.active = true
      follow(p.touches)
      // 스크롤·브라우저 확대로 넘기지 않는다 (이미 스크롤 중이면 막을 수 없다 — 그래도 크기는 바꾼다)
      if (e.cancelable) e.preventDefault()
    }
    const onMove = (e: TouchEvent): void => {
      if (!g) return
      const p = pair(e.touches, g.ids)
      if (!p) return
      if (e.cancelable) e.preventDefault()
      const o = live.current
      // 그사이 다른 까닭(화면 폭)으로 열 수가 바뀌었으면 거기서부터
      if (o.cols !== g.track.cols) g.track = { ...g.track, cols: o.cols }
      g.dist = p.dist
      show(clampLive(apply(pinchMove(g.track, p.dist, o.min, o.max, o.sizeOf))), g.at)
    }
    const onEnd = (e: TouchEvent): void => {
      if (!g || pair(e.touches, g.ids)) return
      const o = live.current
      if (o.cols !== g.track.cols) g.track = { ...g.track, cols: o.cols }
      const view = apply(pinchRelease(g.track, g.dist, o.min, o.max, o.sizeOf))
      settle(clampLive(view), g.at)
      g = null
      unfollow()
      state.current = { active: false, quietUntil: performance.now() + QUIET_MS }
    }
    const move = once(onMove)
    const end = once(onEnd)

    // Ctrl+휠 (컴퓨터)
    let wheel = 0
    let wheelAt = 0
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey) return
      e.preventDefault()
      if (e.timeStamp - wheelAt > 300) wheel = 0
      wheelAt = e.timeStamp
      wheel += e.deltaY
      if (Math.abs(wheel) < WHEEL_STEP) return
      const o = live.current
      const next = pinchCols(o.cols, wheel < 0 ? PINCH_STEP : 1 / PINCH_STEP, o.min, o.max)
      wheel = 0
      if (next === o.cols || g || !measure()) return
      const focus = { x: e.clientX, y: e.clientY }
      const from = o.sizeOf(o.cols) / o.sizeOf(next)
      commit(next, focus)
      settle(from, toContent(focus))
      state.current.quietUntil = performance.now() + QUIET_MS
    }

    el.addEventListener('touchstart', onStart, { passive: false })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', end)
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end)
      el.removeEventListener('touchcancel', end)
      el.removeEventListener('wheel', onWheel)
      unfollow()
      const c = box()
      if (c) c.style.transform = ''
    }
  }, [scroller])

  return { busy: () => state.current.active || performance.now() < state.current.quietUntil }
}
