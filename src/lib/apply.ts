import type { HistoryMeta, SettingsSnapshot } from './db'
import type { ImportedSettings, MetadataVibe } from './metadata'
import { generatedTransparent } from './alpha'
import { MODELS, NOISE_SCHEDULES, SAMPLERS } from '../nai/constants'
import { fitNaiGenerationResolution } from '../nai/resolution'
import {
  composeCaption,
  joinPromptParts,
  type CastCharacter,
  type CastPlan,
  type CastSlot,
  type SlotCandidate
} from '../nai/cast'
import { dropSlotCursors, migrateCharacters, newSlot, useCharacters } from '../stores/characters'
import {
  castNow,
  hasUnsavedPrompt,
  rememberForUndo,
  sameParams,
  snapshotOf,
  unsavedParts,
  usePrompt,
  type Params
} from '../stores/prompt'
import { useRefs } from '../stores/refs'
import { appendPrompt } from '../stores/scenes'

const IMPORT_FOLDER = '가져온 캐릭터'

/** 이미지에서 읽어 온, 항목별로 골라 적용할 수 있는 설정 */
export interface Importable {
  base: string
  additional: string
  detail: string
  negative: string
  params: Partial<Params>
  /** params.model이 그림의 Source 해시로 확인한 것이 아니라 버전만 맞춘 추정인지 (기본 체크하지 않는다) */
  modelGuessed?: boolean
  seed?: number
  chars: {
    name?: string
    prompt: string
    negative: string
    center?: { x: number; y: number }
    /** 이 앱이 뽑은 캐릭터면 그 라이브러리 캐릭터 id와 뽑힌 변형 이름 (기록에 있을 때만) */
    charId?: number
    variations?: string[]
  }[]
  /**
   * 씬 생성이면 그 씬이 메인 설정에 더한 것 — 프롬프트 원문(조각 치환 전, 메인 프롬프트·네거티브 뒤에 붙여 보냈다)과
   * 씬 해상도(메인 해상도와 달랐을 때). 메인 프롬프트·해상도와 따로 고른다
   */
  scene?: { name: string; prompt: string; negative: string; size?: { width: number; height: number } }
  /** 이 그림을 만들 때의 출연 슬롯 설정 (이 앱이 만든 그림만 — 슬롯이 가리킨 캐릭터의 그때 내용 포함) */
  cast?: CastPlan
  /** 이미지에 들어 있던 인코딩된 바이브와, 확인된 경우 그 인코딩 모델 */
  vibes?: MetadataVibe[]
  vibeModel?: string
}

export type ImportPart =
  | 'prompt'
  | 'scene'
  | 'negative'
  | 'chars'
  | 'model'
  | 'size'
  | 'sampling'
  | 'quality'
  | 'seed'
  | 'vibes'

/** 출연을 어떻게 되살릴지 — plan: 그때의 슬롯 설정 그대로, image: 이 그림에 나온 캐릭터를 고정 슬롯으로 */
export type CastFrom = 'plan' | 'image'

export interface ImportOptions {
  /** 바이브의 인코딩 모델을 이미지에서 알 수 없을 때 사용자가 고른 모델 */
  vibeModel?: string
  /** 슬롯 설정이 기록된 그림이면 기본은 plan */
  castFrom?: CastFrom
}

const PARAM_GROUPS: Record<'model' | 'size' | 'sampling' | 'quality', (keyof Params)[]> = {
  model: ['model'],
  size: ['width', 'height'],
  sampling: ['steps', 'cfgScale', 'cfgRescale', 'sampler', 'noiseSchedule', 'variety'],
  // 배경 투명은 프롬프트에 붙는 태그라 퀄리티 태그와 함께 다룬다
  quality: ['qualityToggle', 'ucPreset', 'transparentBackground']
}

/** 히스토리 그림에서 스냅샷과 함께 읽는 것 — 실제로 나온 크기, 실제로 보낸 모델(인페인트는 인페인트 모델), 뽑힌 캐릭터 */
export type SnapshotImage = Pick<HistoryMeta, 'width' | 'height' | 'model'> & Partial<Pick<HistoryMeta, 'sceneName' | 'sent'>>

const text = (v: unknown): string => (typeof v === 'string' ? v : '')
const hasText = (sc: { prompt?: unknown; negative?: unknown } | undefined): boolean =>
  !!sc && (text(sc.prompt).trim() !== '' || text(sc.negative).trim() !== '')
const sizeOf = (v: unknown): { width: number; height: number } | null => {
  const o = v as { width?: unknown; height?: unknown } | null | undefined
  return o && typeof o.width === 'number' && typeof o.height === 'number' && o.width > 0 && o.height > 0
    ? { width: o.width, height: o.height }
    : null
}

/**
 * 이 앱이 만든 이미지의 스냅샷 (조각 치환 전 원본 프롬프트 3분할 그대로).
 * image(그 히스토리 항목)를 주면 그 장의 실제 해상도와 실제로 보낸 배경 투명을 쓴다 — i2i 소스 크기로 만든 장은 그 크기로,
 * V4.5·V5 Curated 인페인트처럼 켜 둔 값만 남고 보내지 않은 배경 투명은 끈 것으로.
 * 씬 그림은 메인 설정(프롬프트·해상도)과 씬이 더한 것(씬 프롬프트·씬 해상도)을 나눈다 — 씬 탭에서 다시 만들면
 * 씬이 또 붙으므로, 메인만 고르면 0.13.1처럼 메인 프롬프트·메인 해상도가 된다
 */
export function fromSnapshot(snap: SettingsSnapshot, seed?: number, image?: SnapshotImage): Importable {
  const params: Partial<Params> = { ...(snap.params as Partial<Params>) }
  const size = image && image.width > 0 && image.height > 0 ? fitNaiGenerationResolution(image.width, image.height) : null
  // 씬 프롬프트 원문 — 지금은 snap.scene에, 예전에는 출연 슬롯을 쓴 장만 cast.scene에 남았다
  const sc = hasText(snap.scene) ? snap.scene : snap.cast?.scene
  const sceneImage = !!(snap.scene || snap.cast?.scene || image?.sceneName)
  const main = sizeOf(params)
  // 씬 해상도 — 기록에 있으면 그것, 없으면 그림 크기가 메인 해상도와 다를 때 그림 크기
  const sceneSize = sceneImage
    ? (sizeOf(snap.scene?.size) ?? (size && (!main || main.width !== size.width || main.height !== size.height) ? size : null))
    : null
  if (size && !sceneImage) Object.assign(params, size)
  // 배경 투명 칸이 생기기 전의 기록은 끈 채로 만든 것이다 (없으면 끔 — 지금 켜 둔 값이 남지 않게)
  params.transparentBackground = generatedTransparent({ model: image?.model ?? text(snap.params?.model), snap })
  const scene =
    hasText(sc) || sceneSize
      ? {
          name: text(snap.scene?.name) || image?.sceneName || '',
          prompt: hasText(sc) ? text(sc?.prompt) : '',
          negative: hasText(sc) ? text(sc?.negative) : '',
          ...(sceneSize ? { size: sceneSize } : {})
        }
      : null
  // 뽑힌 캐릭터의 라이브러리 id·변형 (sent.cast는 snap.chars와 같은 순서로 남는다)
  const drawn = image?.sent?.cast?.chars
  const sameOrder = Array.isArray(drawn) && drawn.length === snap.chars.length
  const plan = snap.cast?.plan
  return {
    base: snap.base,
    additional: snap.additional,
    detail: snap.detail,
    negative: snap.negative,
    params,
    ...(seed ? { seed } : {}),
    chars: snap.chars.map((c, i) => {
      const d = sameOrder ? drawn[i] : undefined
      return {
        ...c,
        ...(d && typeof d.charId === 'number' ? { charId: d.charId } : {}),
        ...(d && Array.isArray(d.variations) && d.variations.length
          ? { variations: d.variations.map((v) => text(v?.label)).filter(Boolean) }
          : {})
      }
    }),
    ...(scene ? { scene } : {}),
    ...(plan && Array.isArray(plan.slots) && Array.isArray(plan.characters) ? { cast: plan } : {})
  }
}

/** 외부 NAI 이미지의 메타데이터 (프롬프트는 통째로 고정 칸에 들어간다) */
export function fromMetadata(m: ImportedSettings): Importable {
  const size = m.width && m.height ? fitNaiGenerationResolution(m.width, m.height) : null
  return {
    base: m.prompt,
    additional: '',
    detail: '',
    negative: m.negative,
    params: {
      qualityToggle: m.qualityToggle,
      ucPreset: m.ucPreset,
      ...(m.model && MODELS.some((x) => x.value === m.model) ? { model: m.model } : {}),
      ...(m.steps ? { steps: Math.min(50, Math.max(1, Math.round(m.steps))) } : {}),
      ...(m.cfgScale !== undefined ? { cfgScale: m.cfgScale } : {}),
      ...(m.cfgRescale !== undefined ? { cfgRescale: m.cfgRescale } : {}),
      ...(m.sampler && SAMPLERS.some((x) => x.value === m.sampler) ? { sampler: m.sampler } : {}),
      ...(m.noiseSchedule && NOISE_SCHEDULES.some((x) => x.value === m.noiseSchedule)
        ? { noiseSchedule: m.noiseSchedule }
        : {}),
      ...(m.variety !== undefined ? { variety: m.variety } : {}),
      transparentBackground: m.transparentBackground,
      ...(size ?? {})
    },
    ...(m.modelGuessed && m.model ? { modelGuessed: true } : {}),
    ...(m.seed !== undefined ? { seed: m.seed } : {}),
    chars: m.characters,
    ...(m.vibes.length ? { vibes: m.vibes } : {}),
    ...(m.vibeModel ? { vibeModel: m.vibeModel } : {})
  }
}

/** 이 설정에 실제로 들어 있는 항목만 (체크박스로 보여 줄 것) */
export function availableParts(data: Importable): ImportPart[] {
  const has = (g: keyof typeof PARAM_GROUPS): boolean => PARAM_GROUPS[g].some((k) => data.params[k] !== undefined)
  const parts: ImportPart[] = []
  if (data.base || data.additional || data.detail) parts.push('prompt')
  if (data.scene && (hasText(data.scene) || data.scene.size)) parts.push('scene')
  if (data.negative) parts.push('negative')
  if (data.chars.some((c) => c.prompt.trim()) || (data.cast?.slots.length ?? 0) > 0) parts.push('chars')
  for (const g of ['model', 'size', 'sampling', 'quality'] as const) if (has(g)) parts.push(g)
  if (data.seed !== undefined) parts.push('seed')
  if (data.vibes?.length) parts.push('vibes')
  return parts
}

/** 출연을 되살리는 기본 방법 — 슬롯 설정이 기록돼 있으면 그대로 (라이브러리 캐릭터를 다시 만들지 않는다) */
export function defaultCastFrom(data: Importable): CastFrom {
  return (data.cast?.slots.length ?? 0) > 0 ? 'plan' : 'image'
}

/**
 * 시트를 열 때 미리 체크해 둘 항목. 시드(같은 그림을 다시 뽑게 된다)와 바이브(지금 켜 둔 바이브가 바뀐다)는 빼 둔다.
 * 씬 프롬프트도 빼 둔다 — 메인 프롬프트(와 새 프리셋)에 씬 글이 들어가면 씬 탭에서 만들 때 두 번 붙는다 (0.13.1도 메인만 되살렸다).
 * 지금 출연 슬롯에 고정이 아닌 것(무작위·순차·확률)이 있으면 캐릭터도 빼 둔다 — 공들인 뽑기 설정을 무심코 바꾸지 않게.
 * 모델을 버전만 맞춰 추정했으면(Source 해시를 모름) 모델도 빼 둔다
 */
export function defaultParts(data: Importable, slots: readonly Pick<CastSlot, 'mode'>[]): Set<ImportPart> {
  const keepCast = slots.some((s) => s.mode !== 'fixed')
  return new Set(
    availableParts(data).filter(
      (p) =>
        p !== 'seed' &&
        p !== 'vibes' &&
        p !== 'scene' &&
        !(p === 'chars' && keepCast) &&
        !(p === 'model' && data.modelGuessed)
    )
  )
}

const tagsOf = (s: string): string[] =>
  s
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .flatMap((l) => l.split(','))
    .map((t) => t.trim().replace(/\s+/g, ' '))
    .filter(Boolean)

/** target의 프롬프트(# 주석 줄 빼고)에 add의 태그들이 그 순서대로 이미 들어 있는지 */
export function containsTags(target: string, add: string): boolean {
  const want = tagsOf(add)
  if (!want.length) return true
  const have = tagsOf(target)
  for (let i = 0; i + want.length <= have.length; i++) if (want.every((t, j) => have[i + j] === t)) return true
  return false
}

/**
 * 프롬프트 칸 끝에 덧붙인다 (씬 프롬프트를 디테일 끝에 붙여, 보낸 순서 "메인, 씬" 그대로).
 * 끝줄이 # 주석이면 주석 안에 들어가 지워지지 않게 마지막 프롬프트 줄에 붙인다.
 * 그 태그들이 그 순서대로 이미 들어 있으면 그대로 둔다 — 같은 그림을 두 번 적용해도 두 번 붙지 않게
 */
export function appendToPart(target: string, add: string): string {
  const a = add.trim().replace(/^,+\s*/, '')
  if (!a || containsTags(target, a)) return target
  const lines = target.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim() || lines[i].trimStart().startsWith('#')) continue
    lines[i] = appendPrompt(lines[i], a)
    return lines.join('\n')
  }
  return target.trim() ? `${a}\n${target}` : a
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

/** 고정·변형을 빼고 같은 캐릭터인지 (이름과 프롬프트 칸이 모두 같으면 — 지웠다가 다시 만든 같은 캐릭터) */
const sameCharacter = (a: CastCharacter, b: CastCharacter): boolean =>
  a.name.trim() === b.name.trim() &&
  joinPromptParts([a.base]) === joinPromptParts([b.base]) &&
  joinPromptParts([a.additional]) === joinPromptParts([b.additional]) &&
  joinPromptParts([a.detail]) === joinPromptParts([b.detail]) &&
  joinPromptParts([a.negative]) === joinPromptParts([b.negative])

/** 라이브러리 캐릭터를 지금 보내면 늘 같은 캡션이 되는지 (켜진 변형 그룹이 모두 고정이면 그 항목으로) — 아니면 null */
function fixedCaption(c: CastCharacter): string | null {
  const picks: { prompt: string }[] = []
  for (const g of c.variations) {
    if (g.mode === 'off' || g.items.length === 0) continue
    if (g.mode !== 'fixed') return null
    picks.push(g.items.find((x) => x.id === g.fixedId) ?? g.items[0])
  }
  return composeCaption(c, picks)
}

function importFolder(): number {
  const store = useCharacters.getState()
  return store.folders.find((f) => f.name === IMPORT_FOLDER)?.id ?? store.addFolder(IMPORT_FOLDER)
}

/** 출연을 되살리며 라이브러리에 새로 만들 캐릭터 (미리 보기에서는 만들지 않고 모으기만 한다) */
type Maker = (c: Omit<CastCharacter, 'id' | 'folderId'> & { id?: number; folderId: number | null | 'import' }) => number

/** 미리 보기: 만들지 않고 받은(그때) id를 그대로 돌려준다 */
const dryMaker =
  (made: CastCharacter[]): Maker =>
  (c) => {
    const id = c.id ?? -(made.length + 1)
    made.push({ ...c, id, folderId: c.folderId === 'import' ? null : c.folderId })
    return id
  }

const realMaker: Maker = (c) =>
  useCharacters.getState().saveCharacter({ ...c, folderId: c.folderId === 'import' ? importFolder() : c.folderId })

/**
 * 이 그림에 나온 캐릭터들을 고정 슬롯으로 (위치 유지). 라이브러리 캐릭터가 지금 그대로 보내도 그 장과 똑같으면
 * (고정·변형(고정 그룹만)·가변·디테일을 합친 캡션과 네거티브가 같으면) 그것을 쓰고 — 그 장에 뽑혔던 캐릭터를 먼저 본다 —
 * 아니면 "가져온 캐릭터" 폴더에 새로 만든다 (프롬프트는 고정 칸으로, 이름에는 뽑힌 변형을 붙여 원래 캐릭터와 구별한다).
 * 같은 캡션으로 전에 가져온 캐릭터가 있으면 그것을 다시 쓴다 — 같은 그림을 여러 번 적용해도 늘어나지 않게
 */
function imageCast(chars: Importable['chars'], make: Maker, made: CastCharacter[]): CastSlot[] {
  const picks: { charId: number; center: { x: number; y: number } | null }[] = []
  chars.forEach((c, i) => {
    const caption = joinPromptParts([c.prompt])
    if (!caption) return
    const characters = [...useCharacters.getState().characters, ...made]
    const negative = joinPromptParts([c.negative])
    const same = (x: CastCharacter): boolean => fixedCaption(x) === caption && joinPromptParts([x.negative]) === negative
    let id = (characters.find((x) => x.id === c.charId && same(x)) ?? characters.find(same))?.id
    if (id === undefined) {
      const name = c.name?.trim() || `가져온 캐릭터 ${i + 1}`
      id = make({
        name: c.variations?.length ? `${name} (${c.variations.join(', ')})` : name,
        folderId: 'import',
        base: c.prompt,
        additional: '',
        detail: '',
        negative: c.negative,
        variations: []
      })
    }
    picks.push({ charId: id, center: c.center ?? null })
  })
  return picks.map((x) => newSlot({ mode: 'fixed', charId: x.charId, center: x.center }))
}

/**
 * 그 그림을 만들 때의 출연 슬롯 설정을 지금 라이브러리에 맞춘다 (무작위·순차·확률·위치·켜짐 그대로).
 * 슬롯이 가리키는 라이브러리 캐릭터는 그대로 쓰고, 그사이 지운 캐릭터는 그 슬롯이 실제로 뽑는 것만 그때 내용으로 다시 만든다
 * (고정 슬롯은 그 캐릭터, 뽑기 슬롯은 후보) — 같은 이름·프롬프트의 캐릭터가 있으면 그것을 쓴다.
 * 다시 만든 캐릭터는 그때 있던 폴더(미분류면 미분류)에 넣고, 그 폴더도 지웠으면 "가져온 캐릭터" 폴더에 넣는다.
 * 뽑지 않는 참조(뽑기 슬롯에 남은 예전 고정 캐릭터, 고정 슬롯에 남은 예전 후보)는 지운 캐릭터면 뺀다.
 * 지운 폴더 후보는 그때 그 폴더에 있던 캐릭터들로 바꾼다 (비중은 나눠 갖던 그대로)
 */
function planCast(raw: CastPlan, make: Maker, made: CastCharacter[]): CastSlot[] {
  const plan = migrateCharacters({ characters: raw.characters, slots: raw.slots })
  const s = useCharacters.getState()
  const live = new Set(s.characters.map((c) => c.id))
  const folders = new Set(s.folders.map((f) => f.id))
  /** 그때의 캐릭터 id → 지금 라이브러리 id (다시 만든 것·같은 캐릭터) */
  const remap = new Map<number, number | null>()
  const bring = (id: number | null): void => {
    if (id === null || live.has(id) || remap.has(id)) return
    const then = plan.characters.find((c) => c.id === id)
    if (!then) return void remap.set(id, null)
    const twin = [...useCharacters.getState().characters, ...made].find((c) => sameCharacter(c, then))
    // 그때 있던 자리로 — 미분류(null)는 미분류로, 폴더는 그 폴더가 아직 있으면 거기, 그사이 지웠으면 "가져온 캐릭터"
    const folderId = then.folderId === null ? null : folders.has(then.folderId) ? then.folderId : 'import'
    remap.set(id, twin?.id ?? make({ ...clone(then), id, folderId }))
  }
  const lost = (c: SlotCandidate): boolean => c.kind === 'folder' && c.id !== null && !folders.has(c.id)
  // 1) 실제로 뽑는 캐릭터만 되살린다
  for (const slot of plan.slots) {
    if (slot.mode === 'fixed') bring(slot.charId)
    else
      for (const c of slot.candidates) {
        if (c.kind === 'char') bring(c.id)
        else if (lost(c)) for (const x of plan.characters) if (x.folderId === c.id) bring(x.id)
      }
  }
  // 2) 슬롯을 맞춘다 — 되살리지 않은 지운 캐릭터는 뺀다
  const now = (id: number | null): number | null => (id === null ? null : live.has(id) ? id : (remap.get(id) ?? null))
  return plan.slots.flatMap((slot): CastSlot[] => {
    const draws = slot.mode !== 'fixed'
    const candidates = slot.candidates.flatMap((c): SlotCandidate[] => {
      if (c.kind === 'char') {
        const id = now(c.id)
        return id === null ? [] : [{ ...c, id }]
      }
      if (!lost(c)) return [c]
      if (!draws) return []
      const ids = plan.characters
        .filter((x) => x.folderId === c.id)
        .map((x) => now(x.id))
        .filter((x): x is number => x !== null)
      return ids.map((id) => ({ kind: 'char' as const, id, weight: c.weight / ids.length }))
    })
    const charId = now(slot.charId)
    if (!draws && charId === null) return []
    // 후보가 모두 사라진 뽑기 슬롯은 빈 슬롯으로 남기지 않는다
    if (draws && slot.candidates.length > 0 && candidates.length === 0) return []
    return [{ ...slot, charId, candidates }]
  })
}

function castSlotsFor(data: Importable, from: CastFrom, make: Maker, made: CastCharacter[]): CastSlot[] {
  return from === 'plan' && data.cast?.slots.length ? planCast(data.cast, make, made) : imageCast(data.chars, make, made)
}

/**
 * 출연을 되살리면 라이브러리에 새로 만들 캐릭터의 이름 (미리 보기 — 아무것도 바꾸지 않는다).
 * 그때 출연 설정이면 그사이 지운 캐릭터, 이 그림의 캐릭터면 라이브러리로 똑같이 보낼 수 없는 캐릭터
 */
export function castCreates(data: Importable, from: CastFrom = defaultCastFrom(data)): string[] {
  const made: CastCharacter[] = []
  castSlotsFor(data, from, dryMaker(made), made)
  return made.map((c) => c.name)
}

/**
 * 설정을 불러오면 바뀌어 사라지는, 프리셋에 저장하지 않은 칸 (경고에 보일 이름).
 * 같은 값으로 바뀌는 칸과, 씬 프롬프트처럼 지금 글 끝에 덧붙이기만 하는 것은 빼고
 */
export function importLoses(
  data: Importable,
  parts: ReadonlySet<ImportPart>,
  s: Parameters<typeof unsavedParts>[0] & { additional: string }
): string[] {
  const unsaved = new Set(unsavedParts(s))
  const out: string[] = []
  const prompt = parts.has('prompt')
  if (unsaved.has('base') && prompt && s.base !== data.base) out.push('고정')
  if (prompt && s.additional.trim() && s.additional !== data.additional) out.push('가변')
  if (unsaved.has('detail') && prompt && s.detail !== data.detail) out.push('디테일')
  if (unsaved.has('negative') && parts.has('negative') && s.negative !== data.negative) out.push('네거티브')
  if (unsaved.has('params')) {
    const patch = importPatch(data, parts)
    if (Object.keys(patch).length && !sameParams(s.params, { ...s.params, ...patch })) out.push('생성 설정')
  }
  return out
}

/** 고른 항목이 바꾸는 생성 설정 (씬을 고르면 씬 해상도가 메인 해상도 대신) */
function importPatch(data: Importable, parts: ReadonlySet<ImportPart>): Partial<Params> {
  const patch: Partial<Params> = {}
  for (const g of ['model', 'size', 'sampling', 'quality'] as const) {
    if (!parts.has(g)) continue
    for (const k of PARAM_GROUPS[g]) {
      if (data.params[k] !== undefined) (patch as Record<string, unknown>)[k] = data.params[k]
    }
  }
  if (parts.has('scene') && data.scene?.size) Object.assign(patch, data.scene.size)
  // 네거티브는 UC 프리셋 뒤에 붙어 갔다 (외부 그림은 프리셋 문구를 벗긴 나머지) — 퀄리티 항목을 끄고 네거티브만 골라도
  // 그 그림의 프리셋을 함께 넣어야 보내는 UC가 그림과 같다
  if (parts.has('negative') && data.params.ucPreset !== undefined) patch.ucPreset = data.params.ucPreset
  return patch
}

/**
 * 고른 항목만 현재 설정에 적용한다 (고르지 않은 항목은 지금 값 유지).
 * presetName을 주면 적용한 결과를 새 프롬프트 프리셋으로 저장하고 그 프리셋을 선택한다 (가변은 프리셋에 들어가지 않는다 — 화면에만).
 * 프리셋에 저장하지 않은 프롬프트(또는 가변)를 바꿨거나 출연 슬롯을 바꿨으면 바뀌기 전 것을 되돌리기용으로 잡아 두고 undoable로 알린다
 * (프롬프트·네거티브·생성 설정·시드·고른 프리셋·출연 슬롯 — 슬롯이 없었으면 되돌리기는 슬롯을 비운다.
 * 바이브와 새로 만든 캐릭터는 그대로 둔다 — created로 그 이름을 알린다).
 */
export function applyImport(
  data: Importable,
  parts: ReadonlySet<ImportPart>,
  presetName: string | null,
  /** 예전 호출 형식 (바이브 모델만 주던 것)도 받는다 */
  options?: ImportOptions | string
): { undoable: boolean; created: string[] } {
  const opts: ImportOptions = typeof options === 'string' ? { vibeModel: options } : (options ?? {})
  const p = usePrompt.getState()
  const before = snapshotOf(p, true)
  const unsaved = hasUnsavedPrompt(p) || p.additional.trim() !== ''
  const castBefore = parts.has('chars') ? castNow() : null
  if (parts.has('prompt')) p.set({ base: data.base, additional: data.additional, detail: data.detail })
  if (parts.has('negative')) p.set({ negative: data.negative })
  if (parts.has('scene') && data.scene) {
    // 씬 프롬프트는 메인 프롬프트 뒤에 붙어 갔다 — 디테일·네거티브 끝에 붙여 보낸 문장 그대로
    const s = usePrompt.getState()
    p.set({ detail: appendToPart(s.detail, data.scene.prompt), negative: appendToPart(s.negative, data.scene.negative) })
  }
  if (parts.has('seed') && data.seed !== undefined) p.set({ seed: String(data.seed) })
  // 모델은 setModel 대신 그대로 넣는다 — 함께 고른 스텝·CFG를 기본값으로 덮어쓰지 않게
  p.patchParams(importPatch(data, parts))
  const created: CastCharacter[] = []
  if (parts.has('chars')) {
    const library = new Set(useCharacters.getState().characters.map((c) => c.id))
    const slots = castSlotsFor(data, opts.castFrom ?? defaultCastFrom(data), realMaker, [])
    // 빠지는 슬롯의 순서 자리는 빼서 기억해 둔다 (변형 그룹의 자리·같은 id로 남는 슬롯의 자리는 그대로) —
    // 그 슬롯으로 도는 대기열 배치와 되돌리기가 이어 간다
    useCharacters.setState((st) => ({ slots, cursors: dropSlotCursors(st, new Set(slots.map((x) => `slot:${x.id}`))) }))
    created.push(...useCharacters.getState().characters.filter((c) => !library.has(c.id)))
  }
  const vibeModel = data.vibeModel ?? opts.vibeModel
  if (parts.has('vibes') && data.vibes?.length && vibeModel) {
    useRefs.getState().restoreVibes(data.vibes, vibeModel)
  }
  if (presetName !== null) usePrompt.getState().savePreset(presetName)
  const after = snapshotOf(usePrompt.getState(), true)
  const replaced =
    before.base !== after.base ||
    before.additional !== after.additional ||
    before.detail !== after.detail ||
    before.negative !== after.negative ||
    !sameParams(before.params, after.params) ||
    before.activePresetId !== after.activePresetId
  // 슬롯은 어디에도 저장돼 있지 않다 — 슬롯을 바꿨으면 늘 되돌릴 수 있게 (비어 있었으면 다시 비운다)
  const castChanged = !!castBefore && JSON.stringify(castBefore.slots) !== JSON.stringify(useCharacters.getState().slots)
  const undoable = (unsaved && replaced) || castChanged
  if (undoable) rememberForUndo({ ...before, ...(castChanged && castBefore ? { cast: castBefore } : {}) })
  return { undoable, created: created.map((c) => c.name) }
}
