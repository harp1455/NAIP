/**
 * i2i·인페인트 소스 그림 — 들고 있을 크기(NovelAI가 받는 가장 큰 생성 크기 안), 원본 바이트를 그대로 두는 경우,
 * 보낼 때 투명한 곳을 흰색 위에 합치기. 캔버스·<img>는 흉내 낸다 (tests/helpers/fake-canvas)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { toBase64 } from '../src/backup/bytes'
import { pngDataUrl, resizeToPngBase64, sourceKeepSize, SOURCE_MAX_PIXELS, toSourceImage } from '../src/lib/image'
import { crc32 } from '../src/backup/hash'
import { installFakeDom, type FakeDom } from './helpers/fake-canvas'

/** 크기만 있는 PNG 머리 (서명 + IHDR) */
function pngHead(width: number, height: number, colorType = 6): Uint8Array {
  const out = new Uint8Array(33)
  out.set([137, 80, 78, 71, 13, 10, 26, 10])
  const dv = new DataView(out.buffer)
  dv.setUint32(8, 13)
  out.set([73, 72, 68, 82], 12)
  dv.setUint32(16, width)
  dv.setUint32(20, height)
  out[24] = 8
  out[25] = colorType
  dv.setUint32(29, crc32(out.subarray(12, 29)))
  return out
}
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0])

let dom: FakeDom
beforeEach(() => {
  dom = installFakeDom()
})
afterEach(() => dom.uninstall())

const picture = (bytes: Uint8Array, type: string, width: number, height: number): Blob => {
  const b = new Blob([bytes as BlobPart], { type })
  dom.size(b, width, height)
  return b
}

describe('the size a source is kept at', () => {
  it('pictures within the largest generation size stay as they are', () => {
    expect(sourceKeepSize(832, 1216)).toEqual({ width: 832, height: 1216 })
    expect(sourceKeepSize(1536, 2048)).toEqual({ width: 1536, height: 2048 })
  })

  it('a phone photo is reduced to the largest size NovelAI can generate, keeping its shape', () => {
    const k = sourceKeepSize(3024, 4032)
    expect(k.width * k.height).toBeLessThanOrEqual(SOURCE_MAX_PIXELS)
    expect(k.width * k.height).toBeGreaterThan(SOURCE_MAX_PIXELS * 0.99)
    expect(Math.abs(k.width / k.height / (3024 / 4032) - 1)).toBeLessThan(0.002)
  })

  it('a very long picture also stays within 4096 on its long side', () => {
    expect(Math.max(sourceKeepSize(9000, 300).width, sourceKeepSize(9000, 300).height)).toBeLessThanOrEqual(4096)
  })
})

describe('a picked source', () => {
  it('a NovelAI PNG is kept byte for byte (transparent pixels keep their colour)', async () => {
    const bytes = pngHead(832, 1216)
    const out = await toSourceImage(picture(bytes, 'image/png', 832, 1216))
    expect(out).toEqual({ base64: toBase64(bytes), width: 832, height: 1216 })
    // 고치기 전: 캔버스로 다시 그려 PNG로 인코딩했다 (투명한 곳의 색이 (0,0,0,0)이 됐다)
    expect(dom.log.filter((l) => l.startsWith('encode') || l.startsWith('draw'))).toEqual([])
  })

  it('a 12 MP phone photo is reduced and stays a JPEG instead of a 25 MB PNG', async () => {
    const out = await toSourceImage(picture(JPEG, 'image/jpeg', 3024, 4032))
    const k = sourceKeepSize(3024, 4032)
    expect(out).toMatchObject(k)
    // 고치기 전: 긴 변 4096까지 그대로 두고 PNG로 바꿨다
    expect(dom.log).toContain(`encode image/jpeg 0.95 ${k.width}x${k.height}`)
  })

  it('a small JPEG is kept as it is', async () => {
    const out = await toSourceImage(picture(JPEG, 'image/jpeg', 1000, 1500))
    expect(out).toEqual({ base64: toBase64(JPEG), width: 1000, height: 1500 })
    expect(dom.log.some((l) => l.startsWith('encode'))).toBe(false)
  })

  it('a PNG above the limit is reduced as a PNG', async () => {
    const out = await toSourceImage(picture(pngHead(2048, 2048), 'image/png', 2048, 2048))
    expect(out.width * out.height).toBeLessThanOrEqual(SOURCE_MAX_PIXELS)
    expect(dom.log).toContain(`encode image/png ${out.width}x${out.height}`)
  })

  it('a PNG shown rotated (its header disagrees) is redrawn the way it is shown', async () => {
    const out = await toSourceImage(picture(pngHead(1216, 832), 'image/png', 832, 1216))
    expect(out).toMatchObject({ width: 832, height: 1216 })
    expect(dom.log).toContain('encode image/png 832x1216')
  })

  it('a kept JPEG is still shown as a JPEG', () => {
    expect(pngDataUrl(toBase64(JPEG))).toMatch(/^data:image\/jpeg;base64,/)
    expect(pngDataUrl(toBase64(pngHead(8, 8)))).toMatch(/^data:image\/png;base64,/)
    expect(pngDataUrl('AAAA')).toBe('data:image/png;base64,AAAA')
  })
})

describe('the source sent with a request', () => {
  const png = toBase64(pngHead(832, 1216))
  const transparentCorner = (w: number, h: number): Uint8ClampedArray => {
    const d = new Uint8ClampedArray(w * h * 4).fill(255)
    d[3] = 0
    return d
  }

  it('an opaque PNG at the request size goes as it is', async () => {
    dom.size(pngDataUrl(png), 832, 1216)
    // NAI 그림은 알파 최하위 비트에 정보가 있어 254가 섞여 있어도 투명한 것이 아니다
    dom.pixels = (w, h) => {
      const d = new Uint8ClampedArray(w * h * 4).fill(255)
      d[3] = 254
      return d
    }
    expect(await resizeToPngBase64(png, 832, 1216, { opaque: true })).toBe(png)
    expect(dom.log.some((l) => l.startsWith('encode'))).toBe(false)
  })

  it('a transparent PNG is put on white unless the alpha is kept', async () => {
    dom.size(pngDataUrl(png), 832, 1216)
    dom.pixels = transparentCorner
    const out = await resizeToPngBase64(png, 832, 1216, { opaque: true })
    expect(out).not.toBe(png)
    // 고치기 전: 같은 크기면 그대로, 다른 크기면 투명한 곳이 (0,0,0,0) 검정인 채로 보냈다
    expect(dom.log).toContain('fill #ffffff destination-over 0,0,832,1216')
    expect(dom.log).toContain('encode image/png 832x1216')
  })

  it('keeping the alpha sends the original bytes untouched', async () => {
    dom.size(pngDataUrl(png), 832, 1216)
    dom.pixels = transparentCorner
    expect(await resizeToPngBase64(png, 832, 1216)).toBe(png)
    expect(await resizeToPngBase64(png, 832, 1216, { opaque: false })).toBe(png)
  })

  it('a resized source is drawn on white first', async () => {
    dom.size(pngDataUrl(png), 832, 1216)
    await resizeToPngBase64(png, 1024, 1472, { opaque: true })
    const fill = dom.log.indexOf('fill #ffffff source-over 0,0,1024,1472')
    expect(fill).toBeGreaterThanOrEqual(0)
    expect(dom.log.findIndex((l) => l.startsWith('draw'))).toBeGreaterThan(fill)
    expect(dom.log).toContain('encode image/png 1024x1472')
  })

  it('a kept JPEG is turned into a PNG even at the request size', async () => {
    const jpeg = toBase64(JPEG)
    dom.size(pngDataUrl(jpeg), 832, 1216)
    const out = await resizeToPngBase64(jpeg, 832, 1216)
    expect(out).not.toBe(jpeg)
    expect(dom.log).toContain('encode image/png 832x1216')
  })
})
