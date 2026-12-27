/// <reference types="node" />
/**
 * 갤러리에 WebP로 저장 — NAI 생성 정보를 NovelAI가 직접 만드는 WebP와 같은 EXIF 자리에 넣고(lib/webp.ts),
 * 그런 WebP에서 다시 읽는다(설정 불러오기). 출력 규칙(lib/output.ts)의 webp 가지와 저장 형식 설정(lib/saveFormat.ts)도 본다.
 * 실제 WebP 인코딩(웹뷰의 무손실·압축)은 tests/convert-harness.ts가 Chromium에서 본다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ converted: [] as { blob: Blob; opts: Record<string, unknown> }[], fallback: false }))
vi.mock('../src/project/convert', async (orig) => {
  const real = await orig<typeof import('../src/project/convert')>()
  return {
    ...real,
    convertInWorker: vi.fn(async (blob: Blob, opts: { format: 'png' | 'jpeg' | 'webp' }) => {
      calls.converted.push({ blob, opts: opts as unknown as Record<string, unknown> })
      // 기기가 WebP를 못 만들면 PNG로 (convert.ts와 같게)
      const format = calls.fallback ? 'png' : opts.format
      const out = format === 'webp' ? simpleWebp(16, 8, true) : new Uint8Array([1, 2, 3])
      return { blob: new Blob([out as BlobPart], { type: real.FORMAT_MIME[format] }), format, width: 16, height: 8, bytes: out.length, scale: 1, encodes: 1, reachedTarget: null, warnings: [] }
    })
  }
})

import { imageTextChunks, readImageSettings } from '../src/lib/metadata'
import { keepsOriginal, outputFormat, outputRule, prepareOutput } from '../src/lib/output'
import { pngTextChunks } from '../src/lib/png'
import { cleanSaveFormat, cleanWebpQuality, saveFormatHint, webpOutputOf } from '../src/lib/saveFormat'
import { novelaiExif, webpExif, webpTextChunks, withExif } from '../src/lib/webp'

// ── 시험용 파일 만들기 ──────────────────────────────────────────────────────

function le32(n: number): number[] {
  return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
}

function chunk(type: string, data: Uint8Array | number[]): number[] {
  const d = [...data]
  return [...type].map((c) => c.charCodeAt(0)).concat(le32(d.length), d, d.length & 1 ? [0] : [])
}

function riff(...chunks: number[][]): Uint8Array {
  const body = chunks.flat()
  return new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat(le32(4 + body.length), [...'WEBP'].map((c) => c.charCodeAt(0)), body))
}

/** 단순 형식의 무손실 WebP — 머리(크기·알파)만 맞고 그림 내용은 읽지 않는다. 내용 길이를 홀수로 해 채움 바이트도 본다 */
function simpleWebp(w: number, h: number, alpha: boolean): Uint8Array {
  const bits = ((w - 1) | ((h - 1) << 14) | ((alpha ? 1 : 0) << 28)) >>> 0
  return riff(chunk('VP8L', [0x2f, ...le32(bits), 7, 7]))
}

function chunkTypes(b: Uint8Array): string[] {
  const out: string[] = []
  for (let at = 12; at + 8 <= b.length; ) {
    const size = b[at + 4] | (b[at + 5] << 8) | (b[at + 6] << 16) | (b[at + 7] << 24)
    out.push(String.fromCharCode(...b.subarray(at, at + 4)))
    at += 8 + size + (size & 1)
  }
  return out
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const v = new DataView(out.buffer)
  v.setUint32(0, data.length)
  out.set(new TextEncoder().encode(type), 4)
  out.set(data, 8)
  v.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
  return out
}
/** NAI처럼 tEXt에 UTF-8 글을 넣은 1×1 PNG (그림 내용은 읽지 않는다) */
function naiPng(text: Record<string, string>): Uint8Array {
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]))]
  for (const [k, v] of Object.entries(text)) parts.push(pngChunk('tEXt', new TextEncoder().encode(`${k}\0${v}`)))
  parts.push(pngChunk('IEND', new Uint8Array()))
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const V4_COMMENT = JSON.stringify({
  prompt: '1boy, muscular male, 근육, smile, rating:general, very aesthetic, masterpiece, no text',
  uc: 'lowres',
  seed: 1234,
  steps: 28,
  scale: 5,
  sampler: 'k_euler_ancestral',
  width: 832,
  height: 1216,
  v4_prompt: { caption: { base_caption: '1boy, muscular male, 근육, smile, rating:general, very aesthetic, masterpiece, no text', char_captions: [] }, use_coords: false },
  v4_negative_prompt: { caption: { base_caption: 'lowres', char_captions: [] } }
})
const NAI_TEXT = {
  Title: 'NovelAI generated image',
  Description: '1boy, muscular male, 근육, smile',
  Software: 'NovelAI',
  Source: 'NovelAI Diffusion V4.5 4BDE2A90',
  'Generation time': '1.71',
  Comment: V4_COMMENT
}

/** TIFF IFD 하나를 읽어 태그 → 값 바이트 (시험용 — 앱의 읽기와 따로) */
function ifd(t: Uint8Array, at: number, le: boolean): Map<number, Uint8Array> {
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength)
  const out = new Map<number, Uint8Array>()
  const n = v.getUint16(at, le)
  for (let i = 0; i < n; i++) {
    const p = at + 2 + i * 12
    const type = v.getUint16(p + 2, le)
    const count = v.getUint32(p + 4, le)
    const len = (type === 4 ? 4 : 1) * count
    const start = len <= 4 ? p + 8 : v.getUint32(p + 8, le)
    out.set(v.getUint16(p, le), t.subarray(start, start + len))
  }
  return out
}

beforeEach(() => {
  calls.converted.length = 0
  calls.fallback = false
})

// ── EXIF 만들기·읽기 ─────────────────────────────────────────────────────────

describe('NovelAI 모양의 EXIF', () => {
  it('빅엔디언 TIFF: IFD0에 DocumentName·ImageDescription·Software(=Source), Exif IFD에 "ASCII\\0\\0\\0" + JSON', () => {
    const t = novelaiExif(NAI_TEXT)!
    expect([...t.subarray(0, 4)]).toEqual([0x4d, 0x4d, 0, 42])
    const v = new DataView(t.buffer)
    const first = ifd(t, v.getUint32(4), false)
    expect([...first.keys()]).toEqual([0x010d, 0x010e, 0x0131, 0x8769])
    const dec = (b: Uint8Array): string => new TextDecoder().decode(b)
    expect(dec(first.get(0x010d)!)).toBe('NovelAI generated image\0')
    // V4 이후(v4_prompt가 있는 Comment)는 Description 앞에 NUL 네 개 — NovelAI의 WebP와 같다
    expect(dec(first.get(0x010e)!)).toBe(`\0\0\0\0${NAI_TEXT.Description}\0`)
    expect(dec(first.get(0x0131)!)).toBe('NovelAI Diffusion V4.5 4BDE2A90\0')
    const exifAt = new DataView(first.get(0x8769)!.buffer, first.get(0x8769)!.byteOffset).getUint32(0)
    const user = ifd(t, exifAt, false).get(0x9286)!
    expect(dec(user.subarray(0, 8))).toBe('ASCII\0\0\0')
    const json = JSON.parse(dec(user.subarray(8))) as Record<string, string>
    expect(Object.keys(json)).toEqual(['Comment', 'Description', 'Generation time', 'Software', 'Source', 'Title'])
    expect(json.Comment).toBe(V4_COMMENT)
    expect(json.Description).toBe(`\0\0\0\0${NAI_TEXT.Description}`)
    expect(json.Software).toBe('NovelAI')
  })

  it('V3(v4_prompt 없음)와 빈 Description에는 NUL을 붙이지 않고, 생성 정보가 없으면 만들지 않는다', () => {
    const v3 = novelaiExif({ ...NAI_TEXT, Comment: JSON.stringify({ prompt: 'a' }) })!
    expect(new TextDecoder().decode(v3)).toContain(`"Description":"${NAI_TEXT.Description}"`)
    const empty = novelaiExif({ ...NAI_TEXT, Description: '' })!
    expect(new TextDecoder().decode(empty)).toContain('"Description":""')
    expect(novelaiExif({ Title: 'x', Software: 'GIMP' })).toBeNull()
    expect(novelaiExif({})).toBeNull()
  })

  it('만든 EXIF를 넣은 WebP에서 PNG와 같은 글 청크로 되읽는다 (Description의 NUL은 뺀다)', () => {
    const webp = withExif(simpleWebp(4, 4, true), novelaiExif(NAI_TEXT)!)
    expect(webpTextChunks(webp)).toEqual(NAI_TEXT)
    expect(imageTextChunks(webp)).toEqual(NAI_TEXT)
    expect(imageTextChunks(naiPng(NAI_TEXT))).toEqual(NAI_TEXT)
  })

  it('다른 모양도 읽는다: 작은엔디언·"Exif\\0\\0" 앞머리·정렬 안 된 태그·UNICODE(UTF-16) UserComment', () => {
    // NovelAI V4.5 Curated의 WebP는 Software를 먼저 적는다 (태그가 정렬돼 있지 않다)
    const enc = new TextEncoder()
    const comment = JSON.stringify({ Comment: V4_COMMENT, Description: '\0\0\0\0hello' })
    const utf16 = new Uint8Array(comment.length * 2)
    for (let i = 0; i < comment.length; i++) {
      utf16[i * 2] = comment.charCodeAt(i) & 0xff
      utf16[i * 2 + 1] = comment.charCodeAt(i) >> 8
    }
    const user = new Uint8Array([...enc.encode('UNICODE\0'), ...utf16])
    const software = enc.encode('NovelAI Diffusion V4.5 C02D4F98\0')
    // 머리 8 + IFD0(2 + 2×12 + 4 = 30) → 38: Software 값, 그 뒤 Exif IFD, 그 뒤 UserComment 값
    const sAt = 38
    const exifAt = sAt + software.length + (software.length & 1)
    const uAt = exifAt + 18
    const t = new Uint8Array(uAt + user.length)
    const v = new DataView(t.buffer)
    t.set([0x49, 0x49])
    v.setUint16(2, 42, true)
    v.setUint32(4, 8, true)
    v.setUint16(8, 2, true)
    v.setUint16(10, 0x0131, true)
    v.setUint16(12, 2, true)
    v.setUint32(14, software.length, true)
    v.setUint32(18, sAt, true)
    v.setUint16(22, 0x8769, true)
    v.setUint16(24, 4, true)
    v.setUint32(26, 1, true)
    v.setUint32(30, exifAt, true)
    t.set(software, sAt)
    v.setUint16(exifAt, 1, true)
    v.setUint16(exifAt + 2, 0x9286, true)
    v.setUint16(exifAt + 4, 7, true)
    v.setUint32(exifAt + 6, user.length, true)
    v.setUint32(exifAt + 10, uAt, true)
    t.set(user, uAt)
    const exif = new Uint8Array([...enc.encode('Exif\0\0'), ...t])
    const webp = riff(chunk('VP8X', [0x18, 0, 0, 0, 3, 0, 0, 3, 0, 0]), chunk('VP8L', [0x2f, 0, 0, 0, 0]), chunk('EXIF', exif))
    expect(webpTextChunks(webp)).toEqual({ Comment: V4_COMMENT, Description: 'hello', Source: 'NovelAI Diffusion V4.5 C02D4F98' })
  })

  it('망가진 파일은 아무것도 없는 것으로 (던지지 않는다)', () => {
    const good = withExif(simpleWebp(4, 4, false), novelaiExif(NAI_TEXT)!)
    for (let cut = 12; cut < good.length; cut += 7) expect(() => webpTextChunks(good.subarray(0, cut))).not.toThrow()
    const broken = good.slice()
    const exifAt = chunkTypes(broken).indexOf('EXIF')
    expect(exifAt).toBeGreaterThan(0)
    // IFD0 위치를 파일 밖으로
    const exif = webpExif(broken)!
    new DataView(exif.buffer, exif.byteOffset).setUint32(4, 0xfffffff0)
    expect(webpTextChunks(broken)).toEqual({})
    expect(webpTextChunks(new Uint8Array([1, 2, 3]))).toEqual({})
    expect(webpTextChunks(simpleWebp(2, 2, false))).toEqual({})
    expect(pngTextChunks(simpleWebp(2, 2, false))).toEqual({})
  })
})

describe('WebP에 EXIF 넣기', () => {
  it('단순 형식(VP8L 하나)이면 VP8X를 만든다 — 크기·알파·EXIF 플래그, RIFF 크기', () => {
    const exif = new Uint8Array([9, 9, 9])
    const out = withExif(simpleWebp(832, 1216, true), exif)
    expect(chunkTypes(out)).toEqual(['VP8X', 'VP8L', 'EXIF'])
    const v = new DataView(out.buffer)
    expect(v.getUint32(4, true)).toBe(out.length - 8)
    expect(out[20]).toBe(0x08 | 0x10)
    expect(out[24] | (out[25] << 8) | (out[26] << 16)).toBe(831)
    expect(out[27] | (out[28] << 8) | (out[29] << 16)).toBe(1215)
    expect([...webpExif(out)!]).toEqual([9, 9, 9])
    const opaque = withExif(simpleWebp(8, 8, false), exif)
    expect(opaque[20]).toBe(0x08)
  })

  it('웹뷰가 만든 확장 형식(VP8X·ICCP·ALPH·VP8)은 플래그만 더하고, 있던 EXIF는 바꾸고, XMP 앞에 둔다', () => {
    const vp8 = [0, 0, 0, 0x9d, 0x01, 0x2a, 4, 0, 4, 0]
    const src = riff(chunk('VP8X', [0x30, 0, 0, 0, 3, 0, 0, 3, 0, 0]), chunk('ICCP', [1, 2, 3]), chunk('ALPH', [5]), chunk('VP8 ', vp8), chunk('EXIF', [7]), chunk('XMP ', [8]))
    const out = withExif(src, new Uint8Array([1, 2]))
    expect(chunkTypes(out)).toEqual(['VP8X', 'ICCP', 'ALPH', 'VP8 ', 'EXIF', 'XMP '])
    expect(out[20]).toBe(0x30 | 0x08)
    expect([...webpExif(out)!]).toEqual([1, 2])
    expect(new DataView(out.buffer).getUint32(4, true)).toBe(out.length - 8)
    expect(() => withExif(new Uint8Array([1, 2, 3]), new Uint8Array([1]))).toThrow()
  })
})

// ── 출력 규칙 ────────────────────────────────────────────────────────────────

describe('출력 규칙의 WebP', () => {
  const lossless = webpOutputOf('webp-lossless', 0.8)!
  const lossy = webpOutputOf('webp', 0.8)!

  it('저장 형식 → 규칙: PNG면 없음, 무손실은 품질 1, 압축은 고른 품질. 프리셋 변환이 있으면 쓰지 않는다', () => {
    expect(webpOutputOf('png', 0.8)).toBeUndefined()
    expect(webpOutputOf('bogus', 0.8)).toBeUndefined()
    expect(lossless).toEqual({ lossless: true, quality: 1 })
    expect(lossy).toEqual({ lossless: false, quality: 0.8 })
    expect(outputRule(null, false, lossy)).toEqual({ convert: null, strip: false, webp: lossy })
    expect('webp' in outputRule(null, false)).toBe(false)
    const preset = { name: 'p', format: 'png' as const, fit: 'contain' as const, scrubAlpha: true, quality: 0.9 }
    expect('webp' in outputRule(preset as never, false, lossy)).toBe(false)
    expect(keepsOriginal(outputRule(null, false, lossless))).toBe(false)
    expect(outputFormat(outputRule(null, true, lossless), 'image/png')).toEqual({ mime: 'image/webp', ext: 'webp' })
    expect(outputFormat(outputRule(null, false, lossy), 'image/png')).toEqual({ mime: 'image/webp', ext: 'webp' })
  })

  it('메타데이터를 남기면: 알파를 지우지 않고(무손실은 품질 1) 다시 만든 WebP에 원본 PNG의 생성 정보를 EXIF로 넣는다', async () => {
    const png = new Blob([naiPng(NAI_TEXT) as BlobPart], { type: 'image/png' })
    const out = await prepareOutput(png, 'image/png', outputRule(null, false, lossless))
    expect(calls.converted).toHaveLength(1)
    expect(calls.converted[0].opts).toMatchObject({ format: 'webp', quality: 1, scrubAlpha: false })
    expect(out).toMatchObject({ mime: 'image/webp', ext: 'webp' })
    const bytes = new Uint8Array(await out.blob.arrayBuffer())
    expect(chunkTypes(bytes)).toEqual(['VP8X', 'VP8L', 'EXIF'])
    expect(webpTextChunks(bytes)).toEqual(NAI_TEXT)
    const settings = await readImageSettings(out.blob)
    expect(settings).toMatchObject({ seed: 1234, steps: 28, model: 'nai-diffusion-4-5-full', negative: 'lowres' })
    expect(settings?.prompt).toBe('1boy, muscular male, 근육, smile, rating:general')

    await prepareOutput(png, 'image/png', outputRule(null, false, lossy))
    expect(calls.converted[1].opts).toMatchObject({ format: 'webp', quality: 0.8, scrubAlpha: false })
  })

  it('메타데이터를 지우면: 알파의 숨은 정보도 지우고(scrubAlpha) EXIF 없이', async () => {
    const png = new Blob([naiPng(NAI_TEXT) as BlobPart], { type: 'image/png' })
    const out = await prepareOutput(png, 'image/png', outputRule(null, true, lossy))
    expect(calls.converted[0].opts).toMatchObject({ format: 'webp', quality: 0.8, scrubAlpha: true })
    const bytes = new Uint8Array(await out.blob.arrayBuffer())
    expect(webpExif(bytes)).toBeNull()
    expect(await readImageSettings(out.blob)).toBeNull()
  })

  it('원본이 이미 WebP면: 무손실·남기기는 그대로, 압축은 원본의 EXIF를 옮긴다', async () => {
    const src = withExif(simpleWebp(4, 4, true), novelaiExif(NAI_TEXT)!)
    const blob = new Blob([src as BlobPart], { type: 'image/webp' })
    const same = await prepareOutput(blob, 'image/webp', outputRule(null, false, lossless))
    expect(same.blob).toBe(blob)
    expect(calls.converted).toHaveLength(0)
    const small = await prepareOutput(blob, 'image/webp', outputRule(null, false, lossy))
    expect(calls.converted).toHaveLength(1)
    expect([...webpExif(new Uint8Array(await small.blob.arrayBuffer()))!]).toEqual([...webpExif(src)!])
  })

  it('기기가 WebP를 못 만들면: 남기기는 원본 그대로(정보를 잃지 않게), 지우기는 지운 PNG', async () => {
    calls.fallback = true
    const png = new Blob([naiPng(NAI_TEXT) as BlobPart], { type: 'image/png' })
    const kept = await prepareOutput(png, 'image/png', outputRule(null, false, lossless))
    expect(kept.blob).toBe(png)
    expect(kept).toMatchObject({ mime: 'image/png', ext: 'png' })
    const clean = await prepareOutput(png, 'image/png', outputRule(null, true, lossless))
    expect(clean.blob).not.toBe(png)
    expect(clean).toMatchObject({ mime: 'image/png', ext: 'png' })
  })
})

describe('저장 형식 설정', () => {
  it('모르는 값은 PNG, 품질은 고를 수 있는 가장 가까운 값', () => {
    expect(cleanSaveFormat('webp')).toBe('webp')
    expect(cleanSaveFormat('webp-lossless')).toBe('webp-lossless')
    expect(cleanSaveFormat('gif')).toBe('png')
    expect(cleanSaveFormat(undefined)).toBe('png')
    expect(cleanWebpQuality(0.9)).toBe(0.9)
    expect(cleanWebpQuality(0.93)).toBe(0.95)
    expect(cleanWebpQuality(0.1)).toBe(0.75)
    expect(cleanWebpQuality('0.9')).toBe(0.9)
    expect(cleanWebpQuality(Number.NaN)).toBe(0.9)
  })

  it('설명은 형식과 메타데이터 지우기에 맞게', () => {
    expect(saveFormatHint('png', false)).toContain('원본 PNG')
    expect(saveFormatHint('png', true)).toContain('지운 PNG')
    expect(saveFormatHint('webp-lossless', false)).toContain('무손실')
    expect(saveFormatHint('webp', false)).toContain('10분의 1')
  })
})
