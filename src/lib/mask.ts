/**
 * 마스크 픽셀 연산 (순수 함수 — 테스트 가능). 마스크는 칠한 곳 1, 안 칠한 곳 0인 Uint8Array(w×h).
 * NovelAI 인페인트는 흑백 마스크만 받고 서버가 합성하므로 경계 흐림(feather)은 쓰지 않는다.
 * 확장·축소는 8px 잠재 블록과 어울리는 정사각 커널을 쓴다.
 */

/** 각 줄에서 [x−r, x+r] 안에 칠한 픽셀이 하나라도 있으면 칠한다 (누적합으로 O(w)) */
function dilateRows(src: Uint8Array, w: number, h: number, r: number): Uint8Array {
  const out = new Uint8Array(src.length)
  const prefix = new Int32Array(w + 1)
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) prefix[x + 1] = prefix[x] + src[row + x]
    for (let x = 0; x < w; x++) {
      const a = Math.max(0, x - r)
      const b = Math.min(w, x + r + 1)
      out[row + x] = prefix[b] - prefix[a] > 0 ? 1 : 0
    }
  }
  return out
}

function transpose(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(src.length)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + y] = src[y * w + x]
  return out
}

export function dilate(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice()
  const rows = dilateRows(mask, w, h, r)
  return transpose(dilateRows(transpose(rows, w, h), h, w, r), h, w)
}

export function invert(mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : 1
  return out
}

/** 축소 = 반전 → 확장 → 반전 (가장자리 바깥은 칠하지 않은 것으로 본다) */
export function erode(mask: Uint8Array, w: number, h: number, r: number): Uint8Array {
  if (r <= 0) return mask.slice()
  return invert(dilate(invert(mask), w, h, r))
}

/** RGBA 알파 → 0/1 */
export function alphaToMask(rgba: Uint8ClampedArray): Uint8Array {
  const out = new Uint8Array(rgba.length / 4)
  for (let i = 0; i < out.length; i++) out[i] = rgba[i * 4 + 3] > 127 ? 1 : 0
  return out
}

/** 0/1 → 흰색 RGBA (칠한 곳만 불투명) */
export function maskToRgba(mask: Uint8Array, target: Uint8ClampedArray): void {
  for (let i = 0; i < mask.length; i++) {
    const o = i * 4
    const v = mask[i] ? 255 : 0
    target[o] = target[o + 1] = target[o + 2] = 255
    target[o + 3] = v
  }
}

export function maskCoverage(mask: Uint8Array): number {
  let n = 0
  for (let i = 0; i < mask.length; i++) n += mask[i]
  return mask.length ? n / mask.length : 0
}

/** NovelAI가 마스크를 정리하는 블록 한 변 (보낼 크기 기준 px) */
export const MASK_BLOCK = 8

/**
 * 확장·축소 한 번의 크기(편집기 픽셀) — 보낼 크기에서 블록 하나(8px) 이상이 되게. 편집기 그림이 보낼 크기보다 크면
 * 그만큼 더 넓힌다 (원본 8px로는 큰 사진에서 블록의 1/3밖에 안 됐다)
 */
export function growStep(width: number, height: number, target?: { width: number; height: number }): number {
  if (!target || !(target.width > 0 && target.height > 0)) return MASK_BLOCK
  const scale = Math.max(width / target.width, height / target.height)
  return Math.max(1, Math.ceil(MASK_BLOCK * scale - 1e-9))
}

/** 편집기의 붓 크기(px)가 보낼 크기에서 몇 px인지 — 크기가 거의 같으면(5% 안) null */
export function sentBrushSize(size: number, width: number, height: number, target?: { width: number; height: number }): number | null {
  if (!target || !(target.width > 0 && target.height > 0 && width > 0 && height > 0)) return null
  const k = Math.sqrt((target.width * target.height) / (width * height))
  if (Math.abs(k - 1) <= 0.05) return null
  return Math.max(1, Math.round(size * k))
}

/** 획 조각(points[from]부터 끝까지)이 칠할 수 있는 사각형 — 붓 반지름과 경계 여유를 더해 캔버스 안으로 자른 정수 좌표 */
export function strokeBounds(
  points: readonly { x: number; y: number }[],
  from: number,
  size: number,
  width: number,
  height: number
): { x: number; y: number; w: number; h: number } | null {
  if (!points.length) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (let i = Math.max(0, Math.min(from, points.length - 1)); i < points.length; i++) {
    const p = points[i]
    x0 = Math.min(x0, p.x)
    y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x)
    y1 = Math.max(y1, p.y)
  }
  const pad = size / 2 + 2
  const left = Math.max(0, Math.floor(x0 - pad))
  const top = Math.max(0, Math.floor(y0 - pad))
  const right = Math.min(width, Math.ceil(x1 + pad))
  const bottom = Math.min(height, Math.ceil(y1 + pad))
  return right > left && bottom > top ? { x: left, y: top, w: right - left, h: bottom - top } : null
}
