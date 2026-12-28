/**
 * PNG 바이트 다루기 (DOM 없이 — 테스트 가능). 캔버스를 거치지 않고 그림의 형식·크기를 읽고,
 * 인페인트 마스크처럼 알파 없는 RGB PNG를 직접 만든다 (캔버스 toDataURL은 늘 RGBA PNG를 만든다).
 */
import { zlibSync } from 'fflate'
import { crc32 } from '../backup/hash'

const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])

/** base64 앞부분으로 본 그림 형식 (PNG·JPEG·WebP 서명). 모르면 null */
export function base64ImageType(base64: string): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  const b = base64.startsWith('data:') ? base64.slice(base64.indexOf(',') + 1) : base64
  if (b.startsWith('iVBORw0KGgo')) return 'image/png'
  if (b.startsWith('/9j/')) return 'image/jpeg'
  if (b.startsWith('UklGR') && atobHead(b).slice(8, 12) === 'WEBP') return 'image/webp'
  return null
}

function atobHead(b: string): string {
  try {
    return atob(b.slice(0, 16))
  } catch {
    return ''
  }
}

/** 바이트 앞부분으로 본 그림 형식 */
export function bytesImageType(bytes: Uint8Array): 'image/png' | 'image/jpeg' | 'image/webp' | null {
  if (pngHeader(bytes)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  const tag = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (bytes.length >= 12 && tag(0) === 'RIFF' && tag(8) === 'WEBP') return 'image/webp'
  return null
}

/** PNG 머리(IHDR)의 크기·색 형식 — 그림을 풀지 않고 읽는다. PNG가 아니면 null */
export function pngHeader(bytes: Uint8Array): { width: number; height: number; bitDepth: number; colorType: number } | null {
  if (bytes.length < 26) return null
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) return null
  // 첫 청크는 IHDR: 길이(4) 종류(4) 너비(4) 높이(4) 비트 깊이(1) 색 형식(1)
  if (String.fromCharCode(...bytes.subarray(12, 16)) !== 'IHDR') return null
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const width = dv.getUint32(16)
  const height = dv.getUint32(20)
  if (!width || !height) return null
  return { width, height, bitDepth: bytes[24], colorType: bytes[25] }
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** 8비트 RGB(알파 없음, 색 형식 2) PNG. rgb는 width×height×3 바이트 */
export function encodeRgbPng(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 3
  if (rgb.length !== stride * height) throw new Error('RGB 크기가 맞지 않습니다')
  // 줄마다 필터 0(없음) 한 바이트 + 그 줄의 픽셀
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) raw.set(rgb.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  const ihdr = new Uint8Array(13)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, width)
  dv.setUint32(4, height)
  ihdr[8] = 8 // 비트 깊이
  ihdr[9] = 2 // RGB
  const parts = [SIGNATURE, chunk('IHDR', ihdr), chunk('IDAT', zlibSync(raw, { level: 6 })), chunk('IEND', new Uint8Array(0))]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

/**
 * 1/8 블록 마스크(mw×mh, 0이 아니면 칠한 블록)를 width×height 흑백 RGB로 늘린다 — 블록마다 8×8 픽셀,
 * 끝이 8로 나누어떨어지지 않으면 마지막 블록으로 채운다 (NAIS3 normalizeInpaintMask와 같다)
 */
export function expandBlockMask(blocks: Uint8Array, mw: number, mh: number, width: number, height: number): Uint8Array {
  const stride = width * 3
  const out = new Uint8Array(stride * height)
  const row = new Uint8Array(stride)
  let filled = -1
  for (let y = 0; y < height; y++) {
    const sy = Math.min(mh - 1, y >> 3)
    if (sy !== filled) {
      for (let x = 0; x < width; x++) {
        const v = blocks[sy * mw + Math.min(mw - 1, x >> 3)] ? 255 : 0
        row[x * 3] = row[x * 3 + 1] = row[x * 3 + 2] = v
      }
      filled = sy
    }
    out.set(row, y * stride)
  }
  return out
}

/** PNG의 글 청크 (tEXt·iTXt) — 키 → 글. PNG가 아니면 빈 객체 */
export function pngTextChunks(buf: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {}
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (buf.length < 8 || sig.some((b, i) => buf[i] !== b)) return out
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const latin1 = new TextDecoder('latin1')
  const utf8 = new TextDecoder('utf-8')
  let off = 8
  while (off + 8 <= buf.length) {
    const len = view.getUint32(off)
    const type = latin1.decode(buf.subarray(off + 4, off + 8))
    const data = buf.subarray(off + 8, off + 8 + len)
    if (off + 8 + len > buf.length || type === 'IEND') break
    if (type === 'tEXt') {
      const nul = data.indexOf(0)
      // NAI는 tEXt에 UTF-8을 그대로 쓴다 (표준은 latin1이지만 한글·일본어 프롬프트가 들어감)
      if (nul >= 0) out[latin1.decode(data.subarray(0, nul))] = utf8.decode(data.subarray(nul + 1))
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0)
      if (nul >= 0 && data[nul + 1] === 0) {
        let p = data.indexOf(0, nul + 3) + 1
        p = data.indexOf(0, p) + 1
        out[latin1.decode(data.subarray(0, nul))] = utf8.decode(data.subarray(p))
      }
    }
    off += 12 + len
  }
  return out
}
