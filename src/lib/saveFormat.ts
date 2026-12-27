/**
 * 갤러리에 저장하는 파일 형식 (자동 저장·바로 저장·저장 시트) — 설정에 남기고, 출력 규칙(lib/output.ts)의 webp로 바꾼다.
 *
 * - png: 원본 파일 그대로 (NovelAI가 준 PNG — 메타데이터를 지우면 지운 PNG)
 * - webp-lossless: 그림을 그대로 둔 WebP. NovelAI가 직접 만드는 WebP와 같다 (알파의 숨은 정보·EXIF의 생성 정보)
 * - webp: 압축 WebP (webpQuality) — 훨씬 작지만 그림이 아주 조금 바뀐다
 */
export type SaveFormat = 'png' | 'webp-lossless' | 'webp'

export const SAVE_FORMATS: readonly { value: SaveFormat; label: string }[] = [
  { value: 'png', label: 'PNG' },
  { value: 'webp-lossless', label: 'WebP 무손실' },
  { value: 'webp', label: 'WebP 압축' }
]

/** 고를 수 있는 압축 WebP 품질 */
export const WEBP_QUALITIES: readonly number[] = [0.95, 0.9, 0.85, 0.8, 0.75]

export const DEFAULT_WEBP_QUALITY = 0.9

/** 출력 규칙의 WebP — lossless면 quality는 쓰지 않는다 */
export interface WebpOutput {
  lossless: boolean
  quality: number
}

/** 손상·예전 값은 PNG로 (예전 버전·백업에는 없다) */
export function cleanSaveFormat(v: unknown): SaveFormat {
  return SAVE_FORMATS.some((f) => f.value === v) ? (v as SaveFormat) : 'png'
}

/** 고를 수 있는 값 중 가장 가까운 것 (숫자가 아니면 기본 0.9) */
export function cleanWebpQuality(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_WEBP_QUALITY
  return WEBP_QUALITIES.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a))
}

/** 설정의 형식·품질 → 출력 규칙의 WebP (PNG면 없음) */
export function webpOutputOf(format: unknown, quality: unknown): WebpOutput | undefined {
  const f = cleanSaveFormat(format)
  if (f === 'webp-lossless') return { lossless: true, quality: 1 }
  if (f === 'webp') return { lossless: false, quality: cleanWebpQuality(quality) }
  return undefined
}

/** 고른 파일 형식의 설명 (크기는 NovelAI 1024×1024 그림을 Chromium 웹뷰로 만들어 잰 값) */
export function saveFormatHint(format: SaveFormat, strip: boolean): string {
  if (format === 'webp-lossless') return '무손실 — 그림은 그대로 두고 용량만 PNG보다 20~30% 줄입니다. 저장에 조금 더 걸립니다.'
  if (format === 'webp') return 'PNG의 10분의 1쯤으로 작아집니다. 그림이 아주 조금 바뀝니다 (크게 확대하면 보일 수 있음).'
  return strip ? '생성 정보를 지운 PNG로 저장합니다.' : 'NovelAI가 준 원본 PNG 그대로 저장합니다.'
}
