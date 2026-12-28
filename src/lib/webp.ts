/**
 * WebP(RIFF)의 메타데이터 — 갤러리에 WebP로 저장할 때 NAI 생성 정보(PNG 글 청크)를 NovelAI가 직접 만든 WebP와
 * 같은 자리에 넣고, 그런 WebP에서 다시 읽는다 (설정 불러오기·정리 모드로 넣기).
 *
 * NovelAI가 만든 WebP (요청의 image_format: "webp" — 2026-12 sd-metadata 저장소의 samples/webp/novelai-*.webp로 확인):
 * - 무손실(VP8L) + 알파. 알파 최하위 비트의 스텔스 정보(stealth_pngcomp)도 PNG처럼 들어 있다
 * - EXIF 청크 (앞에 "Exif\0\0" 없이 바로 TIFF), 빅엔디언(MM):
 *   IFD0  DocumentName(0x010D) = Title, ImageDescription(0x010E) = Description, Software(0x0131) = Source,
 *         Exif IFD(0x8769) → UserComment(0x9286) = "ASCII\0\0\0" + PNG 글 청크를 모두 담은 JSON (UTF-8)
 *   V4부터는 Description 앞에 NUL 네 개가 붙는다 (ImageDescription과 JSON 둘 다 — 빈 Description에는 안 붙는다)
 * 그래서 여기서 만드는 EXIF도 같은 모양이다 — 같은 도구(NovelAI 읽기를 아는 뷰어 등)가 똑같이 읽는다.
 *
 * 밖에서 온 파일은 믿을 수 없으므로 읽기는 모든 길이·위치를 확인하고, 이상하면 아무것도 없는 것으로 친다.
 */

const utf8 = new TextEncoder()

/** NovelAI가 UserComment JSON에 넣는 키 (그 순서대로) */
const NAI_KEYS = ['Comment', 'Description', 'Generation time', 'Generation_time', 'Software', 'Source', 'Title'] as const

const TAG_DOCUMENT_NAME = 0x010d
const TAG_IMAGE_DESCRIPTION = 0x010e
const TAG_SOFTWARE = 0x0131
const TAG_EXIF_IFD = 0x8769
const TAG_USER_COMMENT = 0x9286

const ASCII = 2
const LONG = 4
const UNDEFINED = 7

/** VP8X 플래그 */
const FLAG_EXIF = 0x08
const FLAG_ALPHA = 0x10

function fourcc(b: Uint8Array, at: number): string {
  return String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])
}

function u32le(b: Uint8Array, at: number): number {
  return (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0
}

interface RiffChunk {
  type: string
  /** 청크 머리(종류 4바이트)가 시작하는 자리 */
  start: number
  /** 내용 길이 (채움 바이트 빼고) */
  size: number
}

/** WebP의 청크 목록 — WebP가 아니면 null. 잘린 파일은 온전한 청크까지만 */
function riffChunks(b: Uint8Array): RiffChunk[] | null {
  if (b.length < 12 || fourcc(b, 0) !== 'RIFF' || fourcc(b, 8) !== 'WEBP') return null
  const end = Math.min(b.length, 8 + u32le(b, 4))
  const out: RiffChunk[] = []
  let at = 12
  while (at + 8 <= end) {
    const size = u32le(b, at + 4)
    if (at + 8 + size > b.length) break
    out.push({ type: fourcc(b, at), start: at, size })
    at += 8 + size + (size & 1)
  }
  return out
}

function body(b: Uint8Array, c: RiffChunk): Uint8Array {
  return b.subarray(c.start + 8, c.start + 8 + c.size)
}

/** 그림 청크(VP8L·VP8)에서 크기와 알파 유무 — 확장 머리(VP8X)를 새로 만들 때 */
function bitstreamInfo(b: Uint8Array, chunks: RiffChunk[]): { width: number; height: number; alpha: boolean } | null {
  const alpha = chunks.some((c) => c.type === 'ALPH')
  for (const c of chunks) {
    const d = body(b, c)
    if (c.type === 'VP8L' && d.length >= 5 && d[0] === 0x2f) {
      const bits = u32le(d, 1)
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, alpha: alpha || ((bits >>> 28) & 1) === 1 }
    }
    if (c.type === 'VP8 ' && d.length >= 10 && d[3] === 0x9d && d[4] === 0x01 && d[5] === 0x2a) {
      return { width: (d[6] | (d[7] << 8)) & 0x3fff, height: (d[8] | (d[9] << 8)) & 0x3fff, alpha }
    }
  }
  return null
}

function chunkBytes(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length + (data.length & 1))
  for (let i = 0; i < 4; i++) out[i] = type.charCodeAt(i)
  new DataView(out.buffer).setUint32(4, data.length, true)
  out.set(data, 8)
  return out
}

/** WebP 안의 EXIF 청크 내용 (없으면 null) */
export function webpExif(webp: Uint8Array): Uint8Array | null {
  const chunks = riffChunks(webp)
  const c = chunks?.find((x) => x.type === 'EXIF')
  return c ? body(webp, c) : null
}

/**
 * WebP에 EXIF 청크를 넣는다 (있던 EXIF는 바꾼다). 단순 형식(VP8L·VP8 하나)이면 확장 머리(VP8X)를 만들어 앞에 둔다.
 * 순서는 WebP 규격대로 그림 청크 뒤, XMP 앞. 그림·색 정보(ICCP)·애니메이션 청크는 그대로 둔다
 */
export function withExif(webp: Uint8Array, exif: Uint8Array): Uint8Array {
  const chunks = riffChunks(webp)
  if (!chunks?.length) throw new Error('WebP 파일이 아닙니다')
  let head: Uint8Array
  if (chunks[0].type === 'VP8X' && chunks[0].size >= 10) {
    head = body(webp, chunks[0]).slice()
  } else {
    const info = bitstreamInfo(webp, chunks)
    if (!info) throw new Error('WebP 그림 정보를 읽지 못했습니다')
    head = new Uint8Array(10)
    if (info.alpha) head[0] |= FLAG_ALPHA
    const w = info.width - 1
    const h = info.height - 1
    head.set([w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff, h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff], 4)
  }
  head[0] |= FLAG_EXIF
  const rest = chunks.filter((c) => c.type !== 'VP8X' && c.type !== 'EXIF')
  const xmpAt = rest.findIndex((c) => c.type === 'XMP ')
  const parts: Uint8Array[] = [chunkBytes('VP8X', head)]
  rest.forEach((c, i) => {
    if (i === xmpAt) parts.push(chunkBytes('EXIF', exif))
    parts.push(webp.subarray(c.start, c.start + 8 + c.size + (c.size & 1)))
  })
  if (xmpAt < 0) parts.push(chunkBytes('EXIF', exif))
  const total = 12 + parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  out.set(webp.subarray(0, 12))
  new DataView(out.buffer).setUint32(4, total - 8, true)
  let at = 12
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

// ── EXIF (TIFF) ───────────────────────────────────────────────────────────

interface Entry {
  tag: number
  type: typeof ASCII | typeof LONG | typeof UNDEFINED
  data: Uint8Array
}

function asciiz(text: string): Uint8Array {
  const b = utf8.encode(text)
  const out = new Uint8Array(b.length + 1)
  out.set(b)
  return out
}

/** 빅엔디언 TIFF: IFD0 + Exif IFD (값이 4바이트보다 길면 IFD 뒤에 두고 위치를 적는다, 짝수 자리로) */
function tiff(ifd0: Entry[], exifIfd: Entry[]): Uint8Array {
  const pointer: Entry = { tag: TAG_EXIF_IFD, type: LONG, data: new Uint8Array(4) }
  const first = [...ifd0, pointer].sort((a, b) => a.tag - b.tag)
  const second = [...exifIfd].sort((a, b) => a.tag - b.tag)
  const even = (n: number): number => n + (n & 1)
  const valuesSize = (list: Entry[]): number => list.reduce((n, e) => n + (e.data.length > 4 ? even(e.data.length) : 0), 0)
  const ifdSize = (list: Entry[]): number => 2 + list.length * 12 + 4
  const firstAt = 8
  const secondAt = firstAt + ifdSize(first) + valuesSize(first)
  const total = secondAt + ifdSize(second) + valuesSize(second)
  const out = new Uint8Array(total)
  const v = new DataView(out.buffer)
  out.set([0x4d, 0x4d]) // MM
  v.setUint16(2, 42)
  v.setUint32(4, firstAt)
  new DataView(pointer.data.buffer).setUint32(0, secondAt)
  const write = (list: Entry[], at: number): void => {
    v.setUint16(at, list.length)
    let value = at + ifdSize(list)
    list.forEach((e, i) => {
      const p = at + 2 + i * 12
      v.setUint16(p, e.tag)
      v.setUint16(p + 2, e.type)
      v.setUint32(p + 4, e.type === LONG ? e.data.length / 4 : e.data.length)
      if (e.data.length <= 4) {
        out.set(e.data, p + 8)
      } else {
        v.setUint32(p + 8, value)
        out.set(e.data, value)
        value += even(e.data.length)
      }
    })
    v.setUint32(at + 2 + list.length * 12, 0) // 다음 IFD 없음
  }
  write(first, firstAt)
  write(second, secondAt)
  return out
}

/** Comment JSON이 V4 이후 것인가 (v4_prompt가 있다) — 그러면 NovelAI는 Description 앞에 NUL 네 개를 붙인다 */
function isV4OrLater(comment: string | undefined): boolean {
  if (!comment) return false
  try {
    const c: unknown = JSON.parse(comment)
    return typeof c === 'object' && c !== null && 'v4_prompt' in c
  } catch {
    return false
  }
}

/**
 * PNG 글 청크(Title·Description·Software·Source·Generation time·Comment)로 NovelAI WebP와 같은 모양의 EXIF를 만든다.
 * NAI 생성 정보(Comment·Description)가 없으면 null
 */
export function novelaiExif(text: Record<string, string>): Uint8Array | null {
  if (text.Comment === undefined && text.Description === undefined) return null
  const prefix = text.Description && isV4OrLater(text.Comment) ? '\0\0\0\0' : ''
  const description = text.Description === undefined ? undefined : prefix + text.Description
  const json: Record<string, string> = {}
  for (const k of NAI_KEYS) {
    const value = k === 'Description' ? description : text[k]
    if (typeof value === 'string') json[k] = value
  }
  const ifd0: Entry[] = []
  if (text.Title !== undefined) ifd0.push({ tag: TAG_DOCUMENT_NAME, type: ASCII, data: asciiz(text.Title) })
  if (description !== undefined) ifd0.push({ tag: TAG_IMAGE_DESCRIPTION, type: ASCII, data: asciiz(description) })
  if (text.Source !== undefined) ifd0.push({ tag: TAG_SOFTWARE, type: ASCII, data: asciiz(text.Source) })
  const comment = utf8.encode(JSON.stringify(json))
  const user = new Uint8Array(8 + comment.length)
  user.set(utf8.encode('ASCII\0\0\0'))
  user.set(comment, 8)
  return tiff(ifd0, [{ tag: TAG_USER_COMMENT, type: UNDEFINED, data: user }])
}

/** EXIF(TIFF)에서 IFD 하나의 태그 → 값 바이트. 망가진 곳은 건너뛴다 */
function readIfd(t: Uint8Array, v: DataView, at: number, le: boolean): Map<number, { type: number; data: Uint8Array }> {
  const out = new Map<number, { type: number; data: Uint8Array }>()
  if (at < 8 || at + 2 > t.length) return out
  const n = v.getUint16(at, le)
  const size: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }
  for (let i = 0; i < n; i++) {
    const p = at + 2 + i * 12
    if (p + 12 > t.length) break
    const tag = v.getUint16(p, le)
    const type = v.getUint16(p + 2, le)
    const count = v.getUint32(p + 4, le)
    const len = (size[type] ?? 1) * count
    if (!Number.isSafeInteger(len)) continue
    const start = len <= 4 ? p + 8 : v.getUint32(p + 8, le)
    if (start + len > t.length) continue
    out.set(tag, { type, data: t.subarray(start, start + len) })
  }
  return out
}

/** ASCII 칸 — NovelAI는 UTF-8을 그대로 쓴다. 끝의 NUL은 뺀다 */
function textOf(data: Uint8Array | undefined): string | undefined {
  if (!data) return undefined
  let end = data.length
  while (end > 0 && data[end - 1] === 0) end--
  return new TextDecoder('utf-8').decode(data.subarray(0, end))
}

/** UserComment — 앞 8바이트가 글자 형식 (ASCII·UNICODE·비어 있음) */
function userComment(data: Uint8Array | undefined, le: boolean): string | undefined {
  if (!data || data.length < 8) return undefined
  const code = String.fromCharCode(...data.subarray(0, 8)).replace(/\0+$/, '')
  const rest = data.subarray(8)
  if (code === 'UNICODE') {
    // UTF-16: 바이트 순서표가 있으면 그것을, 없으면 TIFF의 바이트 순서를 따른다
    const bomLe = rest[0] === 0xff && rest[1] === 0xfe
    const bomBe = rest[0] === 0xfe && rest[1] === 0xff
    const text = new TextDecoder(bomLe || (!bomBe && le) ? 'utf-16le' : 'utf-16be').decode(rest.subarray(bomLe || bomBe ? 2 : 0))
    return text.replace(/\0+$/, '')
  }
  return textOf(rest)
}

/**
 * WebP의 EXIF에서 NAI 생성 정보를 PNG 글 청크와 같은 모양(Comment·Description·Source…)으로 읽는다.
 * UserComment JSON이 있으면 그것을, 없으면 ImageDescription·Software·DocumentName을 쓴다. 없으면 빈 객체
 */
export function webpTextChunks(webp: Uint8Array): Record<string, string> {
  const exif = webpExif(webp)
  if (!exif) return {}
  // "Exif\0\0"로 시작하는 파일도 있다 (JPEG APP1을 옮겨 온 것 등)
  const t = exif.length >= 6 && fourcc(exif, 0) === 'Exif' && exif[4] === 0 && exif[5] === 0 ? exif.subarray(6) : exif
  if (t.length < 8) return {}
  const le = t[0] === 0x49 && t[1] === 0x49
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return {}
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength)
  if (v.getUint16(2, le) !== 42) return {}
  const ifd0 = readIfd(t, v, v.getUint32(4, le), le)
  const pointer = ifd0.get(TAG_EXIF_IFD)
  const exifIfd = pointer && pointer.data.length >= 4 ? readIfd(t, v, new DataView(pointer.data.buffer, pointer.data.byteOffset, 4).getUint32(0, le), le) : new Map()
  const out: Record<string, string> = {}
  const comment = userComment(exifIfd.get(TAG_USER_COMMENT)?.data, le)
  if (comment) {
    try {
      const j: unknown = JSON.parse(comment)
      if (typeof j === 'object' && j !== null && !Array.isArray(j)) {
        for (const k of NAI_KEYS) {
          const value = (j as Record<string, unknown>)[k]
          if (typeof value === 'string') out[k] = value
        }
      }
    } catch {
      // JSON이 아닌 UserComment (다른 프로그램) — 아래 칸들로
    }
  }
  if (out.Description === undefined) {
    const d = textOf(ifd0.get(TAG_IMAGE_DESCRIPTION)?.data)
    if (d !== undefined) out.Description = d
  }
  if (out.Source === undefined && (out.Comment !== undefined || out.Description !== undefined)) {
    const s = textOf(ifd0.get(TAG_SOFTWARE)?.data)
    if (s !== undefined) out.Source = s
  }
  if (out.Title === undefined) {
    const title = textOf(ifd0.get(TAG_DOCUMENT_NAME)?.data)
    if (title !== undefined) out.Title = title
  }
  // V4부터 Description 앞에 붙는 NUL 네 개는 프롬프트가 아니다
  if (out.Description !== undefined) out.Description = out.Description.replace(/^\0+/, '')
  return out
}
