import { create } from 'zustand'
import { toSourceImage } from '../lib/image'
import { sourceGenerationSize } from '../nai/resolution'
import { usePrompt } from './prompt'
import { useSettings } from './settings'
import { toast } from './toast'

type Size = { width: number; height: number }

/** 소스를 넣기 전 해상도와 소스에 맞춰 바꾼 해상도 — 소스를 빼면 (그사이 직접 바꾸지 않았으면) 앞의 것으로 되돌린다 */
interface SizeRestore {
  before: Size
  set: Size
}

/** i2i / 인페인트 소스 (세션 한정 — 저장하지 않음) */
interface SourceState {
  /**
   * base64 — 넣은 PNG·JPEG·WebP 원본 그대로이거나, NovelAI가 받는 가장 큰 생성 크기(3 Mi 픽셀)보다 크면 그 안으로 줄인 것
   * (lib/image toSourceImage). 보낼 때 생성 크기의 PNG로 맞춘다
   */
  image: string | null
  width: number
  height: number
  /** 마스크 편집 결과 (투명 배경 위 흰색, 소스와 같은 해상도의 PNG dataURL). 있으면 인페인트 */
  mask: string | null
  /** 지금 쓰는 값 (마스크가 있으면 인페인트 값, 없으면 i2i 값) */
  strength: number
  noise: number
  /**
   * 다른 쪽 값 — 마스크를 칠하거나 빼면 지금 값과 서로 바꾼다. 인페인트는 강도 1 · 노이즈 0에서 시작한다
   * (NAIS3·NAI 웹 기본값: i2i 0.7, 인페인트 1.0)
   */
  other: { strength: number; noise: number }
  /** 히스토리에서 가져온 원본이면 그 이미지 id — 결과에 "어느 그림을 고친 것인지"로 남긴다 */
  originId: number | null
  /** 지금 마스크를 칠한 그림의 id (마스크를 이어서 쓸지 볼 때). 마스크가 없거나 히스토리 밖 그림에 칠했으면 null */
  maskBaseId: number | null
  sizeRestore: SizeRestore | null
  /**
   * keepMask: 같은 크기이고 마스크를 칠한 그림이거나, 그 그림 또는 지금 소스를 인페인트한 결과(형제 포함)면
   * 지금 마스크를 그대로 둔다 (인페인트 결과를 이어서 다시 인페인트). 같은 원본에서 나왔을 뿐인 그림이나 i2i 결과는
   * 구도가 다를 수 있어 빼낸다. parentId: 보낸 그림이 고친 그림이면 그 원본 id, inpainted: 그것이 인페인트 결과인지
   */
  setImage: (
    src: Blob | string,
    opts?: { originId?: number; parentId?: number; inpainted?: boolean; keepMask?: boolean }
  ) => Promise<void>
  setMask: (mask: string | null) => void
  patch: (p: Partial<Pick<SourceState, 'strength' | 'noise'>>) => void
  clear: () => void
}

/** Opus면(구독을 아직 모를 때도 — 싼 쪽으로) 소스에 맞춘 해상도를 Opus 무료 범위 안으로 */
export function sourceFitsFree(): boolean {
  const sub = useSettings.getState().subscription
  return !sub || sub.tier === 'opus'
}

/** 이 소스에 맞춘 생성 해상도 (소스를 넣을 때 고르는 크기, "소스 비율로" 단추가 고르는 크기) */
export function sourceFitSize(width: number, height: number): Size {
  return sourceGenerationSize(width, height, sourceFitsFree())
}

/** 지금 마스크를 이 그림에 그대로 써도 되는지 — 마스크를 칠한 그림, 그 그림이나 지금 소스를 인페인트한 결과 */
function maskFits(
  prev: Pick<SourceState, 'originId' | 'maskBaseId'>,
  opts: { originId?: number; parentId?: number; inpainted?: boolean }
): boolean {
  const base = prev.maskBaseId
  if (base !== null && opts.originId === base) return true
  if (!opts.inpainted || opts.parentId === undefined) return false
  return opts.parentId === base || opts.parentId === prev.originId
}

/** 마스크가 생기거나 없어지면 i2i 값과 인페인트 값을 서로 바꾼다 */
function modeSwap(prev: Pick<SourceState, 'mask' | 'strength' | 'noise' | 'other'>, mask: string | null): Partial<SourceState> {
  if (!!prev.mask === !!mask) return {}
  return { strength: prev.other.strength, noise: prev.other.noise, other: { strength: prev.strength, noise: prev.noise } }
}

// 소스는 저장하지 않는다 — 소스를 넣은 채 앱이 닫혀도 다음 실행에서 넣기 전 해상도로 되돌리게 이것만 적어 둔다
const RESTORE_KEY = 'naip-source-size'

function writeRestore(r: SizeRestore | null): void {
  try {
    if (r) localStorage.setItem(RESTORE_KEY, JSON.stringify(r))
    else localStorage.removeItem(RESTORE_KEY)
  } catch {
    // 못 적으면 다시 켰을 때 되돌리지 못할 뿐이다
  }
}

/** 해상도가 아직 소스에 맞춘 그대로면 넣기 전으로 되돌린다. 되돌렸으면 true */
function restoreSize(r: SizeRestore): boolean {
  const p = usePrompt.getState().params
  if (p.width !== r.set.width || p.height !== r.set.height) return false
  if (p.width === r.before.width && p.height === r.before.height) return false
  usePrompt.getState().patchParams({ width: r.before.width, height: r.before.height })
  return true
}

function isSize(x: unknown): x is Size {
  const s = x as Size | null
  return !!s && Number.isInteger(s.width) && Number.isInteger(s.height) && s.width > 0 && s.height > 0
}

/** 지난 실행이 소스를 넣은 채 끝났으면 넣기 전 해상도로 (앱을 켤 때 한 번) */
export function restoreSizeAfterRestart(): void {
  let raw: string | null
  try {
    raw = localStorage.getItem(RESTORE_KEY)
  } catch {
    return
  }
  if (!raw) return
  writeRestore(null)
  try {
    const r = JSON.parse(raw) as Partial<SizeRestore> | null
    if (r && isSize(r.before) && isSize(r.set)) restoreSize({ before: r.before, set: r.set })
  } catch {
    // 깨진 기록은 버린다
  }
}

export const useSource = create<SourceState>()((set) => ({
  image: null,
  width: 0,
  height: 0,
  mask: null,
  strength: 0.7,
  noise: 0,
  other: { strength: 1, noise: 0 },
  originId: null,
  maskBaseId: null,
  sizeRestore: null,
  setImage: async (src, opts) => {
    const { base64, width, height } = await toSourceImage(src)
    const prev = useSource.getState()
    const keep =
      !!opts?.keepMask &&
      !!prev.mask &&
      prev.width === width &&
      prev.height === height &&
      maskFits(prev, opts)
    const mask = keep ? prev.mask : null
    // 생성 해상도를 소스 비율에 맞춘 유효 NAI 해상도로 (Opus면 무료 범위 안). 넣기 전 해상도는 빼면 되돌린다
    const fit = sourceFitSize(width, height)
    const { params } = usePrompt.getState()
    const sizeRestore: SizeRestore = { before: prev.sizeRestore?.before ?? { width: params.width, height: params.height }, set: fit }
    set({
      image: base64,
      width,
      height,
      mask,
      ...modeSwap(prev, mask),
      originId: opts?.originId ?? null,
      maskBaseId: keep ? prev.maskBaseId : null,
      sizeRestore
    })
    writeRestore(sizeRestore)
    usePrompt.getState().patchParams(fit)
  },
  // 새로 칠한 마스크는 지금 소스 그림에 칠한 것이다
  setMask: (mask) => set((s) => ({ mask, maskBaseId: mask ? s.originId : null, ...modeSwap(s, mask) })),
  patch: (p) => set(p),
  clear: () => {
    const prev = useSource.getState()
    set({ image: null, width: 0, height: 0, mask: null, ...modeSwap(prev, null), originId: null, maskBaseId: null, sizeRestore: null })
    writeRestore(null)
    const r = prev.sizeRestore
    if (r && restoreSize(r)) toast(`해상도를 소스를 넣기 전 크기(${r.before.width}×${r.before.height})로 되돌렸습니다`)
  }
}))

restoreSizeAfterRestart()
