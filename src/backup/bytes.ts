/** 바이트 다루기 — 브라우저·웹뷰·Node(테스트) 공용, DOM 의존 없음 */

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export function utf8(text: string): Uint8Array {
  return encoder.encode(text)
}

/** 잘못된 UTF-8 이면 예외 (손상된 JSON을 조용히 통과시키지 않는다) */
export function fromUtf8(bytes: Uint8Array): string {
  return decoder.decode(bytes)
}

export function concatBytes(chunks: readonly Uint8Array[], total?: number): Uint8Array {
  const size = total ?? chunks.reduce((n, c) => n + c.byteLength, 0)
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** 12비트 → base64 두 글자 (Uint16 한 칸에 두 바이트) */
let pairs: Uint16Array | null = null
const ascii = new TextDecoder()

type NativeBase64 = { toBase64?: (this: Uint8Array) => string }

/**
 * base64 — 백업 쓰기는 조각(1MB)마다 이것으로 네이티브에 넘긴다. 내장(Uint8Array.prototype.toBase64)이 있으면 그것으로,
 * 없으면 표로 바로 글자 바이트를 만든다 (예전의 String.fromCharCode(...조각) + btoa 보다 열 배쯤 빠르다)
 */
export function toBase64(bytes: Uint8Array): string {
  const native = (Uint8Array.prototype as NativeBase64).toBase64
  if (typeof native === 'function') return native.call(bytes)
  if (!pairs) {
    // 메모리에 놓이는 바이트 순서대로 (거의 모든 기기는 리틀 엔디언)
    const little = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
    pairs = new Uint16Array(4096)
    for (let i = 0; i < 4096; i++) {
      const a = B64.charCodeAt(i >> 6)
      const b = B64.charCodeAt(i & 63)
      pairs[i] = little ? a | (b << 8) : (a << 8) | b
    }
  }
  const table = pairs
  const n = bytes.length
  const full = n - (n % 3)
  const out = new Uint16Array((full / 3) * 2)
  let o = 0
  for (let i = 0; i < full; i += 3) {
    const v = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]
    out[o++] = table[v >> 12]
    out[o++] = table[v & 4095]
  }
  // 글자 바이트는 모두 ASCII 라 UTF-8 로 읽어도 그대로다 (Uint16 두 칸 = 네 글자)
  let s = full ? ascii.decode(new Uint8Array(out.buffer, 0, o * 2)) : ''
  const rem = n - full
  if (rem) {
    const v = (bytes[full] << 16) | (rem === 2 ? bytes[full + 1] << 8 : 0)
    s += B64[v >> 18] + B64[(v >> 12) & 63] + (rem === 2 ? B64[(v >> 6) & 63] : '=') + '='
  }
  return s
}

export function fromBase64(base64: string): Uint8Array {
  const bin = atob(base64.replace(/^data:[^,]*,/, '').replace(/\s+/g, ''))
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** base64 문자열을 디코딩하지 않고 바이트 수만 계산 */
export function base64ByteLength(base64: string): number {
  const body = base64.replace(/^data:[^,]*,/, '')
  const pad = body.endsWith('==') ? 2 : body.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((body.length * 3) / 4) - pad)
}

/** 내용으로 그림 형식을 판별 (확장자·MIME를 믿지 않는다) */
export function sniffImage(bytes: Uint8Array): { mime: string; ext: string } | null {
  const b = bytes
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { mime: 'image/png', ext: 'png' }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: 'webp' }
  }
  return null
}

export function extForMime(mime: string | undefined): string {
  if (mime === 'image/png') return 'png'
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/jpeg') return 'jpg'
  return 'bin'
}

/** 경로 조각으로 안전한 이름 (NAIS3 archive.ts safeSegment 와 같은 규칙) */
export function safeSegment(value: string | number): string {
  return String(value).replace(/[^a-zA-Z0-9._-]/g, '_') || 'item'
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false
  return true
}
