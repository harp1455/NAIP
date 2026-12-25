/**
 * 생성 결과 썸네일 — 받은 PNG를 화면 스레드에서 <img>로 풀지 않고 createImageBitmap으로 (줄이기까지) 맡긴다.
 * 캔버스·createImageBitmap은 흉내 낸다 (tests/helpers/fake-canvas)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeThumb, thumbSize } from '../src/lib/image'
import { encodeRgbPng } from '../src/lib/png'
import { installFakeDom, type FakeDom } from './helpers/fake-canvas'

let dom: FakeDom
beforeEach(() => {
  dom = installFakeDom()
})
afterEach(() => dom.uninstall())

const png = (w: number, h: number): Blob => {
  const b = new Blob([encodeRgbPng(new Uint8Array(w * h * 3), w, h) as BlobPart], { type: 'image/png' })
  dom.size(b, w, h)
  return b
}

describe('result thumbnails', () => {
  it('thumbSize keeps the shape with the long side at 320', () => {
    expect(thumbSize(832, 1216, 320)).toEqual({ width: 219, height: 320 })
    expect(thumbSize(100, 50, 320)).toEqual({ width: 100, height: 50 })
  })

  it('a PNG result is decoded and shrunk by createImageBitmap, not an <img> on the screen thread', async () => {
    const out = await makeThumb(png(832, 1216))
    expect(out).toMatch(/^data:image\/jpeg;base64,/)
    // 고치기 전: <img>로 원본 전체를 풀고 화면 스레드에서 줄였다
    expect(dom.log.some((l) => l.startsWith('img '))).toBe(false)
    expect(dom.log).toContain('bitmap 219x320 high')
    expect(dom.log).toContain('bitmap close')
    expect(dom.log).toContain('encode image/jpeg 0.8 219x320')
  })

  it('a picture whose size is not in its header is decoded whole off the screen thread, then shrunk', async () => {
    const jpeg = new Blob([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]) as BlobPart], { type: 'image/jpeg' })
    dom.size(jpeg, 1000, 1500)
    await makeThumb(jpeg)
    expect(dom.log).toContain('bitmap 1000x1500')
    expect(dom.log).toContain('draw 0,0,213,320')
    expect(dom.log).toContain('encode image/jpeg 0.8 213x320')
  })

  it('without createImageBitmap (old WebView) it falls back to an <img>', async () => {
    dom.noBitmap()
    await makeThumb(png(832, 1216))
    expect(dom.log).toContain('img 832x1216')
    expect(dom.log).toContain('encode image/jpeg 0.8 219x320')
  })

  it('a transparent result is still put on the checkerboard', async () => {
    dom.pixels = (w, h) => new Uint8ClampedArray(w * h * 4)
    await makeThumb(png(832, 1216))
    expect(dom.log).toContain('put')
  })
})
