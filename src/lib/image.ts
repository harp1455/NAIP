import { toBase64 } from '../backup/bytes'
import { planReferenceBucket } from '../nai/reference'
import { NAI_MAX_GENERATION_PIXELS } from '../nai/resolution'
import { flattenOnChecker, hasTransparentPixel } from './alpha'
import { base64ImageType, bytesImageType, encodeRgbPng, expandBlockMask, pngHeader } from './png'

/** 캔버스 기반 이미지 유틸 (NAIS3가 sharp로 하던 전처리를 WebView에서 수행) */

export function loadImage(src: string | Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = typeof src === 'string' ? src : URL.createObjectURL(src)
    const img = new Image()
    img.onload = () => {
      if (typeof src !== 'string') URL.revokeObjectURL(url)
      resolve(img)
    }
    img.onerror = () => {
      if (typeof src !== 'string') URL.revokeObjectURL(url)
      reject(new Error('이미지를 읽을 수 없습니다'))
    }
    img.src = url
  })
}

export function canvasOf(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')!]
}

export function stripDataUrl(s: string): string {
  return s.replace(/^data:[^,]+,/, '')
}

/** base64 → data URL. 보통 PNG지만 i2i 소스는 JPEG·WebP 원본일 수 있어 서명으로 형식을 고른다 */
export function pngDataUrl(base64: string): string {
  return base64.startsWith('data:') ? base64 : `data:${base64ImageType(base64) ?? 'image/png'};base64,${base64}`
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(stripDataUrl(r.result as string))
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

/** 긴 변이 maxSide를 넘으면 축소해서 PNG base64로 */
export async function toPngBase64(src: string | Blob, maxSide = 4096): Promise<{
  base64: string
  width: number
  height: number
}> {
  const img = await loadImage(src)
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight))
  const w = Math.max(1, Math.round(img.naturalWidth * scale))
  const h = Math.max(1, Math.round(img.naturalHeight * scale))
  const [c, ctx] = canvasOf(w, h)
  ctx.drawImage(img, 0, 0, w, h)
  return { base64: stripDataUrl(c.toDataURL('image/png')), width: w, height: h }
}

/** i2i 소스로 들고 있을 크기의 상한 — NovelAI가 받는 가장 큰 생성 크기(3 Mi 픽셀). 어떤 생성 크기로 보내도 이보다 작아 화질이 같다 */
export const SOURCE_MAX_PIXELS = NAI_MAX_GENERATION_PIXELS
export const SOURCE_MAX_SIDE = 4096

/** 소스로 들고 있을 크기 — 긴 변 SOURCE_MAX_SIDE, 넓이 SOURCE_MAX_PIXELS 안으로 (비율 유지). 넘지 않으면 그대로 */
export function sourceKeepSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, SOURCE_MAX_SIDE / Math.max(width, height), Math.sqrt(SOURCE_MAX_PIXELS / (width * height)))
  if (!(scale < 1)) return { width, height }
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) }
}

/**
 * i2i·인페인트 소스로 들고 있을 그림. 보낼 때 생성 크기로 맞추므로(resizeToPngBase64) 그보다 크게 들고 있을 까닭이 없다.
 * - 상한 안의 PNG·JPEG·WebP는 원본 바이트 그대로 — 다시 인코딩하면 JPEG 사진이 몇 배 큰 PNG가 되고,
 *   투명한 곳 밑의 색이 지워진다 (NAIS3도 원본 파일을 그대로 보낸다)
 * - 상한을 넘으면 줄인다 (JPEG는 JPEG로, 그 밖은 PNG로)
 */
export async function toSourceImage(src: Blob | string): Promise<{ base64: string; width: number; height: number }> {
  const blob = typeof src === 'string' ? await (await fetch(src)).blob() : src
  const head = new Uint8Array(await blob.slice(0, 32).arrayBuffer())
  const type = bytesImageType(head)
  const img = await loadImage(blob)
  const w = img.naturalWidth
  const h = img.naturalHeight
  const keep = sourceKeepSize(w, h)
  // PNG는 머리의 크기가 화면에 보이는 크기와 같을 때만 (방향 정보로 돌려 보이는 그림은 다시 만든다)
  const png = type === 'image/png' ? pngHeader(head) : null
  const asIs = type !== null && (type !== 'image/png' || (png?.width === w && png?.height === h))
  if (asIs && keep.width === w && keep.height === h) {
    return { base64: toBase64(new Uint8Array(await blob.arrayBuffer())), width: w, height: h }
  }
  const [c, ctx] = canvasOf(keep.width, keep.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, keep.width, keep.height)
  const jpeg = type === 'image/jpeg'
  return { base64: stripDataUrl(c.toDataURL(jpeg ? 'image/jpeg' : 'image/png', jpeg ? 0.95 : undefined)), ...keep }
}

/** base64 PNG 머리의 크기 (PNG가 아니면 null) */
function pngSizeOf(base64: string): { width: number; height: number } | null {
  const b = stripDataUrl(base64)
  if (base64ImageType(b) !== 'image/png') return null
  try {
    return pngHeader(Uint8Array.from(atob(b.slice(0, 44)), (ch) => ch.charCodeAt(0)))
  } catch {
    return null
  }
}

/**
 * 지정 해상도로 강제 리사이즈(fit: fill) — i2i 소스를 요청 해상도에 맞춘다. 크기가 같은 PNG는 원본 바이트 그대로 보낸다.
 * opaque: 투명한 곳을 흰색 위에 합쳐 불투명하게 — 캔버스를 거치면 투명한 곳의 색이 검정(0,0,0,0)이 되어,
 * 서버가 알파를 버리면 배경이 검게 들어간다 (배경 투명으로 보낼 때만 투명도를 그대로 둔다)
 */
export async function resizeToPngBase64(
  src: string,
  width: number,
  height: number,
  opts?: { opaque?: boolean }
): Promise<string> {
  const img = await loadImage(pngDataUrl(src))
  const [c, ctx] = canvasOf(width, height)
  const png = pngSizeOf(src)
  if (img.naturalWidth === width && img.naturalHeight === height && png?.width === width && png.height === height) {
    if (!opts?.opaque) return stripDataUrl(src)
    // 투명한 곳이 없으면 원본 그대로 (NAI 그림은 알파 최하위 비트에 정보를 숨겨 254·255가 섞여 있다)
    ctx.drawImage(img, 0, 0)
    if (!hasTransparentPixel(ctx.getImageData(0, 0, width, height).data)) return stripDataUrl(src)
    ctx.globalCompositeOperation = 'destination-over'
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    return stripDataUrl(c.toDataURL('image/png'))
  }
  if (opts?.opaque) {
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)
  return stripDataUrl(c.toDataURL('image/png'))
}

/** 썸네일 크기 — 긴 변을 side로 (더 작으면 그대로) */
export function thumbSize(width: number, height: number, side: number): { width: number; height: number } {
  const scale = Math.min(1, side / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/**
 * 썸네일로 그릴 그림. Blob이면 createImageBitmap으로 화면 스레드 밖에서 풀고, PNG는 머리에서 크기를 읽어
 * 줄이기까지 맡긴다 (받은 원본마다 2MB PNG를 화면 스레드에서 풀면 장마다 0.1초쯤 멈췄다). 못 쓰면 예전처럼 <img>로
 */
async function thumbSource(
  src: string | Blob,
  side: number
): Promise<{ image: CanvasImageSource; width: number; height: number; close: () => void }> {
  if (typeof src !== 'string' && typeof createImageBitmap === 'function') {
    try {
      const head = pngHeader(new Uint8Array(await src.slice(0, 32).arrayBuffer()))
      if (head) {
        const t = thumbSize(head.width, head.height, side)
        const bmp = await createImageBitmap(src, { resizeWidth: t.width, resizeHeight: t.height, resizeQuality: 'high' })
        return { image: bmp, ...t, close: () => bmp.close() }
      }
      const bmp = await createImageBitmap(src)
      return { image: bmp, ...thumbSize(bmp.width, bmp.height, side), close: () => bmp.close() }
    } catch {
      // 오래된 웹뷰 등 — 아래의 예전 방식으로
    }
  }
  const img = await loadImage(src)
  return { image: img, ...thumbSize(img.naturalWidth, img.naturalHeight, side), close: () => {} }
}

export async function makeThumb(src: string | Blob, side = 320): Promise<string> {
  const t = await thumbSource(src, side)
  const { width: w, height: h } = t
  const [c, ctx] = canvasOf(w, h)
  ctx.imageSmoothingQuality = 'high'
  try {
    ctx.drawImage(t.image, 0, 0, w, h)
  } finally {
    t.close()
  }
  // JPEG에는 알파가 없어 투명한 곳이 검게 된다 — 투명 배경 그림이면 체크무늬 위에 합친다 (보통 그림은 그대로)
  try {
    const data = ctx.getImageData(0, 0, w, h)
    if (flattenOnChecker(data.data, w)) ctx.putImageData(data, 0, 0)
  } catch {
    // 픽셀을 읽을 수 없는 캔버스면 예전처럼
  }
  return c.toDataURL('image/jpeg', 0.8)
}

/**
 * 캐릭터 레퍼런스 전처리 — 1024×1536 / 1536×1024 / 1472×1472 캔버스에
 * 검정 패딩(contain)으로 맞춘다 (NAIS3 processCharRefImage).
 */
export async function processCharRefImage(src: string): Promise<string> {
  const img = await loadImage(pngDataUrl(src))
  const ratio = img.naturalWidth / img.naturalHeight
  const cv = ratio > 1.2 ? { w: 1536, h: 1024 } : ratio < 1 / 1.2 ? { w: 1024, h: 1536 } : { w: 1472, h: 1472 }
  const [c, ctx] = canvasOf(cv.w, cv.h)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, cv.w, cv.h)
  const s = Math.min(cv.w / img.naturalWidth, cv.h / img.naturalHeight)
  const w = img.naturalWidth * s
  const h = img.naturalHeight * s
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, (cv.w - w) / 2, (cv.h - h) / 2, w, h)
  return stripDataUrl(c.toDataURL('image/png'))
}

/**
 * V5 레퍼런스 전처리 — 종횡비가 가장 가까운 V5 크기 칸을 덮도록 그리고 가운데를 잘라 낸다
 * (검정 여백 없이). 공식 웹과 같은 표·식이며 NAIS3처럼 무손실 PNG로 보낸다.
 */
export async function processCharRefImageV5(src: string): Promise<string> {
  const img = await loadImage(pngDataUrl(src))
  const plan = planReferenceBucket(img.naturalWidth, img.naturalHeight)
  const [c, ctx] = canvasOf(plan.width, plan.height)
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, plan.width, plan.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, -plan.left, -plan.top, plan.resizeWidth, plan.resizeHeight)
  return stripDataUrl(c.toDataURL('image/png'))
}

/**
 * 인페인트 마스크 정규화 (NAIS3 normalizeInpaintMask):
 * 1/8로 평균 축소 → 블록 평균 > 25면 흰색 → 8배 확대(nearest). 8×8 잠재 블록에 정렬된
 * 순수 흑백 RGB PNG. 칠한 영역이 없으면 null.
 */
export async function normalizeInpaintMask(
  maskDataUrl: string,
  width: number,
  height: number
): Promise<string | null> {
  const img = await loadImage(maskDataUrl)
  const mw = Math.max(1, Math.round(width / 8))
  const mh = Math.max(1, Math.round(height / 8))
  const [, sctx] = canvasOf(mw, mh)
  sctx.fillStyle = '#000'
  sctx.fillRect(0, 0, mw, mh)
  sctx.imageSmoothingEnabled = true
  sctx.imageSmoothingQuality = 'high'
  sctx.drawImage(img, 0, 0, mw, mh)
  const small = sctx.getImageData(0, 0, mw, mh).data
  const blocks = new Uint8Array(mw * mh)
  let any = false
  for (let i = 0; i < blocks.length; i++) {
    if (small[i * 4] > 25) {
      blocks[i] = 1
      any = true
    }
  }
  if (!any) return null
  // NAI는 RGB 마스크를 기대한다 (NAIS3) — 캔버스 toDataURL은 RGBA PNG라 알파 없는 PNG를 직접 만든다
  return toBase64(encodeRgbPng(expandBlockMask(blocks, mw, mh, width, height), width, height))
}

export function pickImageFiles(multiple = false, accept = 'image/*'): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.multiple = multiple
    input.onchange = () => resolve(Array.from(input.files ?? []))
    input.oncancel = () => resolve([])
    input.click()
  })
}

/**
 * NAI 메타데이터를 지운 PNG로 다시 만든다. NAI는 생성 정보를 두 군데에 넣는다:
 * - PNG 텍스트 청크(tEXt: Comment, Description, Source …) — 캔버스로 다시 인코딩하면 사라진다
 * - 알파 채널 최하위 비트(stealth pnginfo) — 알파 값을 정리해 지운다.
 *   불투명 그림은 전부 255로, 투명 배경 그림은 투명도를 유지한 채 최하위 비트만 고정한다
 */
export async function stripMetadataOnMainThread(blob: Blob): Promise<Blob> {
  const img = await loadImage(blob)
  const [c, ctx] = canvasOf(img.naturalWidth, img.naturalHeight)
  ctx.drawImage(img, 0, 0)
  const data = ctx.getImageData(0, 0, c.width, c.height)
  scrubAlpha(data.data)
  ctx.putImageData(data, 0, 0)
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('이미지를 다시 만들지 못했습니다'))), 'image/png')
  )
}

/** RGBA 배열의 알파에서 숨은 비트를 지운다 (불투명 그림은 전부 255, 투명 배경 그림은 최하위 비트만 고정) */
export function scrubAlpha(d: Uint8ClampedArray): void {
  let opaque = true
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] < 254) {
      opaque = false
      break
    }
  }
  if (opaque) {
    for (let i = 3; i < d.length; i += 4) d[i] = 255
    return
  }
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i]
    d[i] = a >= 254 ? 255 : a <= 1 ? 0 : a | 1
  }
}
