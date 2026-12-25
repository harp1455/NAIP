/**
 * 마스크 편집기 — 확장·축소는 보낼 크기의 8px 블록 기준, 붓 크기를 보낼 때 몇 px인지, 칠하는 동안 다시 칠할 사각형
 */
import { describe, expect, it } from 'vitest'
import { dilate, growStep, sentBrushSize, strokeBounds } from '../src/lib/mask'

describe('grow and shrink follow the 8px blocks of the size that is sent', () => {
  it('same size as the request: 8px', () => {
    expect(growStep(832, 1216, { width: 832, height: 1216 })).toBe(8)
    expect(growStep(832, 1216)).toBe(8)
  })

  it('a big photo grows by a whole sent block, not a third of one', () => {
    // 고치기 전: 3024×4032 → 1024×1408 에서 8px = 보낼 크기 약 2.7px
    const step = growStep(3024, 4032, { width: 1024, height: 1408 })
    expect(step).toBe(24)
    expect(step * (1024 / 3024)).toBeGreaterThanOrEqual(8)
    expect(step * (1408 / 4032)).toBeGreaterThanOrEqual(8)
  })

  it('a source smaller than the request grows by fewer source pixels', () => {
    const step = growStep(512, 768, { width: 832, height: 1216 })
    expect(step).toBe(6)
    expect(step * (832 / 512)).toBeGreaterThanOrEqual(8)
  })

  it('one grow on a big source widens the mask by at least one sent block after scaling', () => {
    const W = 96
    const H = 96
    const m = new Uint8Array(W * H)
    m[48 * W + 48] = 1
    const step = growStep(W, H, { width: 32, height: 32 })
    const grown = dilate(m, W, H, step)
    // 보낼 크기(1/3)에서 오른쪽으로 8px 이상 넓어진다
    let right = 48
    while (right + 1 < W && grown[48 * W + right + 1]) right++
    expect((right - 48) / 3).toBeGreaterThanOrEqual(8)
  })

  it('the brush size shows its sent size only when the sizes differ', () => {
    expect(sentBrushSize(60, 3024, 4032, { width: 1024, height: 1408 })).toBe(21)
    expect(sentBrushSize(40, 832, 1216, { width: 832, height: 1216 })).toBeNull()
    expect(sentBrushSize(40, 832, 1216)).toBeNull()
  })
})

describe('only the changed rectangle is repainted while painting', () => {
  it('covers the new segment and the brush radius', () => {
    const pts = [
      { x: 10, y: 10 },
      { x: 100, y: 100 },
      { x: 120, y: 90 }
    ]
    // 앞 획은 이미 그렸고 1번 점부터 새로 그린다
    expect(strokeBounds(pts, 1, 20, 1000, 1000)).toEqual({ x: 88, y: 78, w: 44, h: 34 })
  })

  it('stays inside the canvas', () => {
    expect(strokeBounds([{ x: 2, y: 3 }], 0, 40, 50, 50)).toEqual({ x: 0, y: 0, w: 24, h: 25 })
    expect(strokeBounds([], 0, 10, 50, 50)).toBeNull()
  })
})
