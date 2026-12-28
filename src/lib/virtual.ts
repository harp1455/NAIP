import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'

export interface VirtualGrid extends GridLayout {
  /** 스크롤되는 상자에 붙인다 */
  ref: RefObject<HTMLDivElement | null>
  /** 스크롤한 자리를 지금 바로 다시 읽는다 — 코드로 scrollTop을 옮긴 직후 (다음 scroll 이벤트까지 빈 줄이 보이지 않게) */
  sync: () => void
}

/** 격자의 모양 — 열 수와 칸 크기 */
export interface GridShape {
  cols: number
  /** 칸 한 변 (px) */
  size: number
  /** 칸 높이 (px) — cellHeight를 주지 않으면 size와 같다 (정사각형) */
  cell: number
  gap: number
}

interface GridLayout extends GridShape {
  /** 폭에 맞춘 열 수 (opts.zoom이 0일 때의 열 수) */
  autoCols: number
  /** 칸을 놓는 폭 (px, 상자 안쪽 여백 뺀 것) */
  width: number
  /** 그릴 칸 범위 [start, end) */
  start: number
  end: number
  /** 목록 전체 높이 (px) */
  height: number
  /** i번째 칸의 위치 */
  pos: (i: number) => { top: number; left: number }
  /** 끝 근처까지 내려왔는지 — 다음 페이지를 읽을 때 */
  nearEnd: boolean
}

/**
 * 정사각형 칸 격자의 가상 스크롤 — 화면에 보이는 줄(과 위아래 몇 줄)만 그린다.
 * `grid-cols-[repeat(auto-fill,minmax(min,1fr))]`와 같은 규칙으로 열 수·칸 크기를 정해 겉모습은 예전 격자와 같다.
 * cellHeight: 칸 너비 → 칸 높이 (세로로 긴 그림 칸 + 이름 줄 등. 없으면 정사각형)
 */
export function useVirtualGrid(count: number, opts: GridOptions): VirtualGrid {
  const ref = useRef<HTMLDivElement | null>(null)
  const [box, setBox] = useState({ width: 0, height: 0 })
  const [scrollTop, setScrollTop] = useState(0)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (): void => {
      const style = getComputedStyle(el)
      const width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      setBox((b) => (b.width === width && b.height === el.clientHeight ? b : { width, height: el.clientHeight }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    let frame = 0
    const onScroll = (): void => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setScrollTop(el.scrollTop)
      })
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])

  const sync = (): void => setScrollTop(ref.current?.scrollTop ?? 0)
  return { ref, sync, ...layoutGrid(count, box, scrollTop, opts) }
}

type GridOptions = {
  min: number
  gap: number
  overscan?: number
  cellHeight?: (size: number) => number
  /** 폭에 맞춘 열 수보다 이만큼 적게(음수)·많게(양수) — 두 손가락으로 칸 크기를 바꿀 때 */
  zoom?: number
  /** zoom으로 늘릴 수 있는 열 수의 한도 (colsLimit) */
  maxCols?: number
}

/** 폭에 맞춘 열 수 — `repeat(auto-fill, minmax(min, 1fr))`와 같은 규칙 */
function autoColsOf(width: number, opts: Pick<GridOptions, 'min' | 'gap'>): number {
  return Math.max(1, Math.floor((width + opts.gap) / (opts.min + opts.gap)))
}

/** zoom으로 늘릴 수 있는 열 수 — maxCols, 넓은 화면에서는 폭에 맞춘 열 수보다 둘 더까지 */
export function colsLimit(autoCols: number, maxCols: number): number {
  return Math.max(maxCols, autoCols + 2)
}

/** 폭에 맞춘 열 수 + zoom → 실제 열 수 (1 ~ colsLimit) */
function zoomedCols(autoCols: number, zoom: number, maxCols: number): number {
  const z = Number.isFinite(zoom) ? Math.round(zoom) : 0
  return Math.min(colsLimit(autoCols, maxCols), Math.max(1, autoCols + z))
}

/** 폭·열 수 → 칸 크기 */
export function gridShape(width: number, cols: number, opts: Pick<GridOptions, 'min' | 'gap' | 'cellHeight'>): GridShape {
  const { gap } = opts
  const size = width > 0 ? (width - gap * (cols - 1)) / cols : opts.min
  const cell = opts.cellHeight ? Math.max(1, opts.cellHeight(size)) : size
  return { cols, size, cell, gap }
}

/** 격자 계산 (useVirtualGrid의 순수 부분) — 상자 크기·내려 본 자리로 열 수, 칸 크기, 그릴 범위 */
export function layoutGrid(count: number, box: { width: number; height: number }, scrollTop: number, opts: GridOptions): GridLayout {
  const { gap } = opts
  const overscan = opts.overscan ?? 3
  const width = Math.max(0, box.width)
  const autoCols = autoColsOf(width, opts)
  const { cols, size, cell } = gridShape(width, opts.zoom ? zoomedCols(autoCols, opts.zoom, opts.maxCols ?? 0) : autoCols, opts)
  const rowH = cell + gap
  const rows = Math.ceil(count / cols)
  const firstRow = Math.max(0, Math.floor(scrollTop / rowH) - overscan)
  const lastRow = Math.min(rows - 1, Math.ceil((scrollTop + box.height) / rowH) + overscan)
  return {
    cols,
    size,
    cell,
    gap,
    autoCols,
    width,
    start: Math.min(count, firstRow * cols),
    end: Math.min(count, (lastRow + 1) * cols),
    height: rows > 0 ? rows * rowH - gap : 0,
    pos: (i) => ({ top: Math.floor(i / cols) * rowH, left: (i % cols) * (size + gap) }),
    nearEnd: rows === 0 || lastRow >= rows - 1 - overscan * 2
  }
}

/** 값이 바뀌면 스크롤을 맨 위로 (필터·검색이 바뀔 때) */
export function useScrollReset(ref: RefObject<HTMLDivElement | null>, key: unknown): void {
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
}
