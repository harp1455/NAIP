/**
 * 보내는 인페인트 마스크 — 알파 없는 RGB PNG (NAIS3처럼), 8px 블록에 맞춘 흑백
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { unzlibSync } from 'fflate'
import { fromBase64 } from '../src/backup/bytes'
import { normalizeInpaintMask } from '../src/lib/image'
import { encodeRgbPng, expandBlockMask, pngHeader } from '../src/lib/png'
import { installFakeDom, type FakeDom } from './helpers/fake-canvas'

/** PNG의 IDAT를 풀어 줄마다 필터 바이트를 뺀 픽셀 (필터 0만 쓰는 PNG) */
function pngPixels(png: Uint8Array): { width: number; height: number; colorType: number; rgb: Uint8Array } {
  const head = pngHeader(png)!
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const idat: Uint8Array[] = []
  for (let at = 8; at < png.length; ) {
    const len = dv.getUint32(at)
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    if (type === 'IDAT') idat.push(png.subarray(at + 8, at + 8 + len))
    at += 12 + len
  }
  const raw = unzlibSync(Uint8Array.from(idat.flatMap((c) => [...c])))
  const channels = head.colorType === 2 ? 3 : 4
  const stride = head.width * channels
  const rgb = new Uint8Array(stride * head.height)
  for (let y = 0; y < head.height; y++) {
    expect(raw[y * (stride + 1)]).toBe(0)
    rgb.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride)
  }
  return { width: head.width, height: head.height, colorType: head.colorType, rgb }
}

describe('RGB PNG', () => {
  it('writes an 8-bit RGB PNG with no alpha that decodes back to the same pixels', () => {
    const rgb = Uint8Array.from({ length: 5 * 3 * 3 }, (_, i) => (i * 37) % 256)
    const png = encodeRgbPng(rgb, 5, 3)
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    expect(pngHeader(png)).toEqual({ width: 5, height: 3, bitDepth: 8, colorType: 2 })
    const back = pngPixels(png)
    expect(back.rgb).toEqual(rgb)
    // 마지막 청크는 IEND
    expect(String.fromCharCode(...png.subarray(png.length - 8, png.length - 4))).toBe('IEND')
  })

  it('a size that does not match the pixels is refused', () => {
    expect(() => encodeRgbPng(new Uint8Array(10), 2, 2)).toThrow()
  })
})

describe('block mask expansion', () => {
  it('every 8×8 block takes its block value', () => {
    // 2×2 블록: 왼쪽 위와 오른쪽 아래만 칠함
    const out = expandBlockMask(Uint8Array.from([1, 0, 0, 1]), 2, 2, 16, 16)
    const at = (x: number, y: number): number => out[(y * 16 + x) * 3]
    expect(at(0, 0)).toBe(255)
    expect(at(7, 7)).toBe(255)
    expect(at(8, 0)).toBe(0)
    expect(at(0, 8)).toBe(0)
    expect(at(15, 15)).toBe(255)
    // 흑백 — 세 채널이 같다
    for (let i = 0; i < out.length; i += 3) expect(out[i + 1] === out[i] && out[i + 2] === out[i]).toBe(true)
  })

  it('edges past the last block repeat it (NAIS3)', () => {
    const out = expandBlockMask(Uint8Array.from([0, 1]), 2, 1, 20, 9)
    expect(out[(8 * 20 + 19) * 3]).toBe(255)
    expect(out[(8 * 20 + 7) * 3]).toBe(0)
  })
})

describe('the mask sent for inpainting', () => {
  let dom: FakeDom
  beforeEach(() => {
    dom = installFakeDom()
  })
  afterEach(() => dom.uninstall())

  it('is an RGB PNG aligned to 8px blocks, not the canvas RGBA PNG', async () => {
    const url = 'data:image/png;base64,MASK'
    dom.size(url, 64, 32)
    // 1/8로 줄인 마스크(8×4): 블록 (2,1)만 밝다
    dom.pixels = (w, h) => {
      const d = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < w * h; i++) d[i * 4 + 3] = 255
      d[(1 * w + 2) * 4] = 200
      return d
    }
    const out = await normalizeInpaintMask(url, 64, 32)
    // 고치기 전: 두 번째 캔버스의 toDataURL — 색 형식 6(RGBA) PNG
    expect(dom.log.some((l) => l.startsWith('encode'))).toBe(false)
    const png = pngPixels(fromBase64(out!))
    expect(png).toMatchObject({ width: 64, height: 32, colorType: 2 })
    const at = (x: number, y: number): number => png.rgb[(y * 64 + x) * 3]
    expect(at(16, 8)).toBe(255)
    expect(at(23, 15)).toBe(255)
    expect(at(24, 8)).toBe(0)
    expect(at(15, 8)).toBe(0)
    expect(at(16, 16)).toBe(0)
  })

  it('nothing painted above the threshold is still no mask', async () => {
    const url = 'data:image/png;base64,FAINT'
    dom.size(url, 64, 64)
    dom.pixels = (w, h) => {
      const d = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < w * h; i++) {
        d[i * 4] = 25
        d[i * 4 + 3] = 255
      }
      return d
    }
    expect(await normalizeInpaintMask(url, 64, 64)).toBeNull()
  })
})
