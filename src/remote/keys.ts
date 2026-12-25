/**
 * 객체 키(R2·S3의 "경로")와 공개 주소.
 *
 * R2의 폴더는 진짜 폴더가 아니라 키의 앞부분(접두어, 예: cast/GM/)이다. 키 자체는 사람이 읽는 글자(한글 포함) 그대로 두고,
 * 주소를 만들 때만 세그먼트마다 퍼센트 인코딩한다 (서명도 같은 인코딩을 쓴다 — s3.ts).
 */
import { uriEncode } from './sigv4'

const enc = new TextEncoder()

/** 제어 문자와 보이지 않는 방향 문자 (복사해 붙인 이름에 섞여 들어오는 것). ZWJ(U+200D)는 STRAY_ZWJ가 따로 */
const INVISIBLE = /[\u0000-\u001f\u007f\u200b\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g
/** 이모지 사이가 아닌 ZWJ — 합친 이모지(👨‍❤️‍👨, 🏳️‍🌈)를 잇는 ZWJ는 남겨야 쪼개지지 않는다 */
const STRAY_ZWJ = /(?<![\p{Extended_Pictographic}\u{fe0f}\u{1f3fb}-\u{1f3ff}])\u200d|\u200d(?!\p{Extended_Pictographic})/gu

/** 사람이 적은 경로를 키로 — NFC, 보이지 않는 글자 제거, \ → /, 앞 / 와 겹친 / 제거, 세그먼트 앞뒤 공백 제거. 끝의 / 는 남긴다 */
export function normalizeKey(raw: string): string {
  const s = raw.normalize('NFC').replace(INVISIBLE, '').replace(STRAY_ZWJ, '').replace(/\\/g, '/')
  const trailing = /\/\s*$/.test(s)
  const parts = s
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
  return parts.join('/') + (trailing && parts.length ? '/' : '')
}

/**
 * . 이나 .. 인 조각이 있는 키 (다른 도구로만 생김) — 주소에서 풀려(a/../b → b, %2E로 바꿔도 같음) 다른 파일을 가리키므로
 * 이 앱은 이런 키로 요청하지 않는다
 */
export function dotSegmentKey(key: string): boolean {
  return key.split('/').some((p) => p === '.' || p === '..')
}

/** 쓸 수 없는 키면 이유, 괜찮으면 null */
export function validateKey(key: string): string | null {
  if (!key || key === '/') return '키(경로)가 비었습니다'
  if (enc.encode(key).length > 1024) return '경로가 너무 깁니다 (1024바이트까지)'
  if (dotSegmentKey(key)) return '. 이나 .. 는 폴더 이름으로 쓸 수 없습니다'
  if (key.startsWith('/')) return '경로는 / 로 시작할 수 없습니다'
  return null
}

/** 주소에 넣을 경로 — 세그먼트마다 인코딩, / 는 그대로 */
export function encodeKeyPath(key: string): string {
  return key
    .split('/')
    .map((p) => uriEncode(p, false))
    .join('/')
}

/** 조각을 이어 키로 (빈 조각은 건너뛴다). 마지막 조각이 비면 폴더(끝 /) */
export function joinKey(...parts: string[]): string {
  const last = parts[parts.length - 1] ?? ''
  const joined = normalizeKey(parts.filter((p) => p !== '').join('/'))
  return last === '' && joined && !joined.endsWith('/') ? `${joined}/` : joined
}

/** 공개 주소 (끝 / 를 뗀 기본 주소 + 인코딩한 키) */
export function publicUrl(base: string, key: string): string {
  return `${base.replace(/\/+$/, '')}/${encodeKeyPath(key)}`
}

/** 부모 접두어 — a/b/c.png → a/b/, a/b/ → a/, c.png → '' */
export function parentPrefix(key: string): string {
  const k = key.endsWith('/') ? key.slice(0, -1) : key
  const i = k.lastIndexOf('/')
  return i < 0 ? '' : k.slice(0, i + 1)
}

/** 마지막 이름 — a/b/c.png → c.png, a/b/ → b */
export function baseName(key: string): string {
  const k = key.endsWith('/') ? key.slice(0, -1) : key
  return k.slice(k.lastIndexOf('/') + 1)
}

/** 확장자 (점 없이, 소문자) */
export function extOf(key: string): string {
  const name = baseName(key)
  const i = name.lastIndexOf('.')
  return i <= 0 ? '' : name.slice(i + 1).toLowerCase()
}

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'])

export function isImageKey(key: string): boolean {
  return IMAGE_EXT.has(extOf(key))
}

export function mimeOfKey(key: string): string {
  switch (extOf(key)) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    case 'avif':
      return 'image/avif'
    case 'json':
      return 'application/json'
    case 'txt':
    case 'md':
      return 'text/plain; charset=utf-8'
    case 'csv':
      return 'text/csv; charset=utf-8'
    default:
      return 'application/octet-stream'
  }
}
