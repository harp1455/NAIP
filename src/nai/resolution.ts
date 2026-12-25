export const NAI_RESOLUTION_STEP = 64
export const NAI_MIN_RESOLUTION = 64
export const NAI_MAX_GENERATION_PIXELS = 3 * 1024 * 1024

export type ResolutionDimension = 'width' | 'height'

export function snapNaiDimension(value: number): number {
  if (!Number.isFinite(value)) return Number.NaN
  return Math.max(NAI_MIN_RESOLUTION, Math.round(value / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
}

/**
 * NovelAI 웹의 Custom 해상도 규칙: 64 배수로 맞추고 총 3 Mi 픽셀을 넘으면
 * 마지막으로 편집한 변은 유지하면서 반대 변을 64 단위로 줄인다.
 */
export function fitNaiGenerationResolution(
  inputWidth: number,
  inputHeight: number,
  preservedDimension: ResolutionDimension = 'height'
): { width: number; height: number } | null {
  let width = snapNaiDimension(inputWidth)
  let height = snapNaiDimension(inputHeight)
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null
  if (width * height <= NAI_MAX_GENERATION_PIXELS) return { width, height }

  const maxPreservedDimension = NAI_MAX_GENERATION_PIXELS / NAI_MIN_RESOLUTION
  if (preservedDimension === 'width') {
    width = Math.min(width, maxPreservedDimension)
    height = Math.max(
      NAI_MIN_RESOLUTION,
      Math.floor(NAI_MAX_GENERATION_PIXELS / width / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP
    )
  } else {
    height = Math.min(height, maxPreservedDimension)
    width = Math.max(
      NAI_MIN_RESOLUTION,
      Math.floor(NAI_MAX_GENERATION_PIXELS / height / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP
    )
  }

  return { width, height }
}

/** 소스 해상도를 유효 NAI 해상도로 스냅 — 64 배수, 픽셀 상한 내에서 비율 최대한 보존 */
export function snapNaiResolution(w: number, h: number): { width: number; height: number } {
  const maxPixels = 1216 * 1216
  let width = w
  let height = h
  if (width * height > maxPixels) {
    const scale = Math.sqrt(maxPixels / (width * height))
    width *= scale
    height *= scale
  }
  const snap = (value: number): number => snapNaiDimension(value)
  return { width: snap(width), height: snap(height) }
}

/** Opus 무료 생성의 픽셀 상한 (1024², 스텝 28 이하) — nai/anlas.ts freeEligible과 같다 */
export const OPUS_FREE_PIXELS = 1024 * 1024

/**
 * i2i 소스에 맞춘 생성 해상도. free면 Opus 무료 범위(1024²) 안에서 — 64 배수로 반올림해 넘치면 내림한 것 중
 * 비율이 가장 가까운 것. 아니면 NAIS3와 같은 snapNaiResolution (1216² 상한)
 */
export function sourceGenerationSize(w: number, h: number, free: boolean): { width: number; height: number } {
  if (!free) return snapNaiResolution(w, h)
  const scale = w * h > OPUS_FREE_PIXELS ? Math.sqrt(OPUS_FREE_PIXELS / (w * h)) : 1
  const sw = w * scale
  const sh = h * scale
  const rounded = { width: snapNaiDimension(sw), height: snapNaiDimension(sh) }
  if (rounded.width * rounded.height <= OPUS_FREE_PIXELS) return rounded
  const down = (v: number): number => Math.max(NAI_MIN_RESOLUTION, Math.floor(v / NAI_RESOLUTION_STEP) * NAI_RESOLUTION_STEP)
  const ratio = w / h
  const fits = [
    { width: down(sw), height: rounded.height },
    { width: rounded.width, height: down(sh) },
    { width: down(sw), height: down(sh) }
  ].filter((s) => s.width * s.height <= OPUS_FREE_PIXELS)
  const off = (s: { width: number; height: number }): number => Math.abs(s.width / s.height / ratio - 1)
  return fits.reduce((best, s) => (off(s) < off(best) - 1e-9 ? s : best))
}

/** 생성 크기의 비율이 소스와 이만큼 넘게 다르면 보낼 때 그림이 눈에 띄게 늘어난다 */
const STRETCH_TOLERANCE = 0.01

/** 소스(sw×sh)를 생성 크기(gw×gh)로 늘이면 비율이 얼마나 바뀌는지 (0 = 같은 비율) */
export function aspectChange(sw: number, sh: number, gw: number, gh: number): number {
  if (!(sw > 0 && sh > 0 && gw > 0 && gh > 0)) return 0
  return Math.abs(gw / gh / (sw / sh) - 1)
}

/**
 * 소스를 이 생성 크기로 보내면 눈에 띄게 늘어나는지 — 소스에 맞춘 크기(fit)는 64 배수라 조금 어긋나도 더 맞출 수 없어 빼고,
 * 그보다 비율이 1% 넘게 다르면 늘어난다
 */
export function stretchesSource(
  source: { width: number; height: number },
  gen: { width: number; height: number },
  fit: { width: number; height: number }
): boolean {
  if (gen.width === fit.width && gen.height === fit.height) return false
  const change = aspectChange(source.width, source.height, gen.width, gen.height)
  return change > STRETCH_TOLERANCE && change > aspectChange(source.width, source.height, fit.width, fit.height) + 1e-9
}
