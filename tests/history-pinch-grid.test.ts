/**
 * 히스토리 격자 두 손가락 확대 — 벌리면 열이 줄어 칸이 커지고 오므리면 늘어난다. 손가락 밑의 칸이 그 자리에 남게
 * 스크롤을 옮기고, 고른 열 수는 설정에 남아(화면 폭에 맞춘 열 수와의 차이로) 백업에도 담긴다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import { planRestore } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'
import { anchorShift, PINCH_STEP, pinchCols, pinchMove, pinchRelease, type PinchTrack } from '../src/lib/pinchGrid'
import { colsLimit, gridShape, layoutGrid } from '../src/lib/virtual'
import { cleanHistoryZoom, useSettings } from '../src/stores/settings'

const GRID = { min: 104, gap: 6 }
/** 390px 휴대폰의 히스토리 격자 폭 (안쪽 여백 6px씩 뺀 것) */
const PHONE = { width: 378, height: 640 }

describe('history grid columns', () => {
  it('fits three columns on a phone and follows the zoom from there', () => {
    expect(layoutGrid(100, PHONE, 0, GRID).cols).toBe(3)
    const big = layoutGrid(100, PHONE, 0, { ...GRID, zoom: -1, maxCols: 8 })
    expect(big.cols).toBe(2)
    expect(big.autoCols).toBe(3)
    expect(big.size).toBe((378 - 6) / 2)
    expect(layoutGrid(100, PHONE, 0, { ...GRID, zoom: -2, maxCols: 8 }).cols).toBe(1)
    // 한 칸보다 적게, 한도보다 많게는 가지 않는다
    expect(layoutGrid(100, PHONE, 0, { ...GRID, zoom: -9, maxCols: 8 }).cols).toBe(1)
    expect(layoutGrid(100, PHONE, 0, { ...GRID, zoom: 9, maxCols: 8 }).cols).toBe(8)
    expect(layoutGrid(100, PHONE, 0, { ...GRID, zoom: 2.4, maxCols: 8 }).cols).toBe(5)
  })

  it('keeps the same difference when the screen gets wider (turning the phone)', () => {
    const wide = { width: 832, height: 360 }
    expect(layoutGrid(100, wide, 0, GRID).cols).toBe(7)
    expect(layoutGrid(100, wide, 0, { ...GRID, zoom: -1, maxCols: 8 }).cols).toBe(6)
    // 넓은 화면은 폭에 맞춘 열 수보다 둘 더까지
    const tablet = layoutGrid(100, { width: 1200, height: 800 }, 0, GRID)
    expect(tablet.cols).toBe(10)
    expect(colsLimit(10, 8)).toBe(12)
    expect(layoutGrid(100, { width: 1200, height: 800 }, 0, { ...GRID, zoom: 5, maxCols: 8 }).cols).toBe(12)
  })

  it('draws only the rows on screen at one column too', () => {
    const one = layoutGrid(6005, PHONE, 0, { ...GRID, zoom: -2, maxCols: 8 })
    expect(one.cols).toBe(1)
    expect(one.end - one.start).toBeLessThan(10)
    expect(one.height).toBe(6005 * (378 + 6) - 6)
  })
})

describe('pinch steps', () => {
  it('takes one column away when the fingers spread, adds one when they close', () => {
    expect(pinchCols(3, PINCH_STEP, 1, 8)).toBe(2)
    expect(pinchCols(3, 1 / PINCH_STEP, 1, 8)).toBe(4)
    expect(pinchCols(3, 1.1, 1, 8)).toBe(3)
    expect(pinchCols(3, 0.9, 1, 8)).toBe(3)
    // 끝에서는 그대로
    expect(pinchCols(1, 3, 1, 8)).toBe(1)
    expect(pinchCols(8, 0.2, 1, 8)).toBe(8)
    // 손을 뗄 때는 조금만 움직였어도
    expect(pinchCols(3, 1.1, 1, 8, 1.1)).toBe(2)
  })

  it('keeps the picture under the fingers in place when the columns change', () => {
    const before = gridShape(378, 3, GRID)
    const after = gridShape(378, 2, GRID)
    const row = before.cell + before.gap
    // 31번째 줄 가운데 칸(인덱스 91)의 위에서 40% 높이를 짚었다
    const focus = { x: before.size * 1.5 + 6, y: 30 * row + 0.4 * before.cell }
    const shift = anchorShift(before, after, 6005, focus)
    const index = 30 * 3 + 1
    const top = Math.floor(index / 2) * (after.cell + after.gap)
    // 옮긴 뒤 손가락이 있는 높이 = 같은 칸의 같은 높이쯤
    const y = focus.y + shift
    expect(y).toBeGreaterThan(top)
    expect(y).toBeLessThan(top + after.cell)
    expect((y - top) / (after.cell + after.gap)).toBeCloseTo((0.4 * before.cell) / row, 5)
  })

  it('anchors to the last picture when the fingers are below the end, and does nothing on an empty grid', () => {
    const before = gridShape(378, 3, GRID)
    const after = gridShape(378, 4, GRID)
    const shift = anchorShift(before, after, 7, { x: 10, y: 10 * (before.cell + before.gap) })
    // 마지막 칸(6)은 4열에서 둘째 줄
    const y = 10 * (before.cell + before.gap) + shift
    expect(y).toBeGreaterThanOrEqual(after.cell + after.gap)
    expect(y).toBeLessThanOrEqual(2 * (after.cell + after.gap))
    expect(anchorShift(before, after, 0, { x: 0, y: 500 })).toBe(0)
  })
})

describe('following two fingers', () => {
  const sizeOf = (cols: number): number => gridShape(378, cols, GRID).size
  const start = (cols: number, dist: number): PinchTrack => ({ cols, base: dist, shown: 1, stepped: false })
  /** 손가락 사이 거리를 차례로 움직이고 열 수가 바뀐 기록과 손을 뗀 뒤의 열 수 */
  const run = (cols: number, dists: number[]): { trace: number[]; end: number } => {
    let t = start(cols, dists[0])
    const trace: number[] = []
    for (const d of dists.slice(1)) {
      const prev = t.cols
      t = pinchMove(t, d, 1, 8, sizeOf).track
      if (t.cols !== prev) trace.push(t.cols)
    }
    return { trace, end: pinchRelease(t, dists.at(-1)!, 1, 8, sizeOf).track.cols }
  }
  const ramp = (from: number, to: number, n = 60): number[] => Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n)

  it('steps once between two and one column however slowly the fingers spread or close (no flicker)', () => {
    expect(run(2, ramp(100, 260))).toEqual({ trace: [1], end: 1 })
    expect(run(1, ramp(260, 170))).toEqual({ trace: [2], end: 2 })
    // 크게 오므리면 여러 단계로 차례로
    expect(run(1, ramp(260, 100)).trace).toEqual([2, 3, 4, 5])
    // 3열에서 크게 벌리면 2열, 1열로 차례로 — 되돌아가지 않는다
    expect(run(3, ramp(100, 250)).trace).toEqual([2, 1])
  })

  it('keeps a step that just happened when the fingers lift, and takes a small pinch as one step', () => {
    // 1.25배를 조금 넘긴 채 떼도 3열 → 2열 그대로 (되돌아가지 않는다)
    expect(run(3, ramp(100, 130)).end).toBe(2)
    expect(run(3, ramp(100, 138)).end).toBe(2)
    expect(run(2, ramp(100, 75)).end).toBe(3)
    // 단계가 안 될 만큼만 벌리거나 오므렸다 떼면 한 단계
    expect(run(3, ramp(100, 115))).toEqual({ trace: [], end: 2 })
    expect(run(3, ramp(100, 88))).toEqual({ trace: [], end: 4 })
    // 거의 안 움직였으면 그대로
    expect(run(3, ramp(100, 104)).end).toBe(3)
  })

  it('keeps the size on screen continuous at a step', () => {
    const t = start(3, 100)
    const r = pinchMove(t, 125, 1, 8, sizeOf)
    expect(r.track.cols).toBe(2)
    // 보이는 칸 크기 = 3열 칸 × 1.25 = 2열 칸 × 새 배율
    expect(sizeOf(2) * r.view).toBeCloseTo(sizeOf(3) * 1.25, 6)
    // 이어서 벌리면 그 배율에서 이어진다
    const next = pinchMove(r.track, 130, 1, 8, sizeOf)
    expect(next.track.cols).toBe(2)
    expect(next.view).toBeCloseTo(r.view * (130 / 125), 6)
  })
})

describe('saved column choice', () => {
  beforeEach(() => {
    localStorage.clear()
    useSettings.setState({ historyZoom: 0 })
  })

  it('cleans damaged values', () => {
    expect(cleanHistoryZoom(-1)).toBe(-1)
    expect(cleanHistoryZoom(2.6)).toBe(3)
    // 아주 넓은 화면(폭에 맞춘 열 수 19)에서 3열로 줄인 값도 그대로 남는다
    expect(cleanHistoryZoom(-16)).toBe(-16)
    expect(cleanHistoryZoom(99)).toBe(64)
    expect(cleanHistoryZoom(-99)).toBe(-64)
    expect(cleanHistoryZoom('2')).toBe(0)
    expect(cleanHistoryZoom(Number.NaN)).toBe(0)
    expect(cleanHistoryZoom(undefined)).toBe(0)
  })

  it('remembers the choice and loads older or damaged settings as the fitted grid', async () => {
    useSettings.getState().patch({ historyZoom: -1 })
    expect(JSON.parse(localStorage.getItem('naip-settings') ?? '{}').state.historyZoom).toBe(-1)
    localStorage.setItem('naip-settings', JSON.stringify({ state: { autoSave: true }, version: 0 }))
    useSettings.setState({ historyZoom: 0 })
    await useSettings.persist.rehydrate()
    expect(useSettings.getState().historyZoom).toBe(0)
    localStorage.setItem('naip-settings', JSON.stringify({ state: { historyZoom: 'big' }, version: 0 }))
    await useSettings.persist.rehydrate()
    expect(useSettings.getState().historyZoom).toBe(0)
  })

  it('goes into a backup and comes back, cleaned', () => {
    useSettings.setState({ historyZoom: 2 })
    expect(collectStoreData().settings).toMatchObject({ historyZoom: 2 })
    for (const [value, expected] of [
      [-1, -1],
      [-16, -16],
      [400, 64]
    ] as const) {
      useSettings.setState({ historyZoom: 0 })
      applyRestorePlan(planRestore({}, normalizeBackupData({ settings: { historyZoom: value } }), { mode: 'overwrite' }))
      expect(useSettings.getState().historyZoom).toBe(expected)
    }
  })
})
