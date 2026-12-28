import { check, id as isId, name as isName, number, requireIdle, short, unchanged, type Handler } from './mcpCore'
import { estimateAnlas } from './nai/anlas'
import { MODELS, REF_TYPES } from './nai/constants'
import { isV5Model, modelCapabilities, sentModelFor, type NaiModelCapabilities } from './nai/models'
import {
  clampReferenceStrength,
  effectiveSameOutfit,
  referenceBlockReason,
  referenceCaption,
  referencesForModel,
  type ReferenceType
} from './nai/reference'
import { stretchesSource } from './nai/resolution'
import { estimateCurrent } from './stores/generation'
import { usePrompt } from './stores/prompt'
import { encodedInfoValues, refsLoadFailed, useRefs, vibeKey, type CharRef, type Vibe } from './stores/refs'
import { sourceFitSize, useSource } from './stores/source'

/**
 * 레퍼런스(바이브·정밀 레퍼런스)와 i2i·인페인트 원본. 그림·썸네일·인코딩 본문은 주고받지 않는다 (올리기·삭제 없음).
 * 바이브는 화면 모델 기준으로 싣고, 정밀 레퍼런스 규칙은 실제로 보낼 모델(인페인트면 인페인트 모델) 기준이다 (생성과 같이)
 */

const TYPE_VALUES: readonly string[] = REF_TYPES.map((t) => t.value)
const TYPE_LABEL: Record<string, string> = Object.fromEntries(REF_TYPES.map((t) => [t.value, t.label]))
const CHAR_KEYS = ['id', 'enabled', 'type', 'sameOutfit', 'strength', 'fidelity', 'name']
const VIBE_KEYS = ['id', 'enabled', 'strength', 'infoExtracted']
const MAX_ITEMS = 200
/** 승인 창 요약 줄 수 상한 */
const MAX_LINES = 60
const round2 = (x: number): number => Math.round(x * 100) / 100
const onOff = (v: boolean | undefined): string => (v === undefined ? '해당 없음' : v ? '켜짐' : '꺼짐')
const typeLabel = (t: string): string => TYPE_LABEL[t] ?? t

interface Ctx {
  /** 화면에서 고른 모델 (바이브는 이것으로 싣고 인코딩 열쇠도 이것) */
  model: string
  inpaint: boolean
  sentModel: string
  sentCaps: NaiModelCapabilities
  sendsVibes: boolean
  blockReason: string | null
}

function inpaintNow(): boolean {
  const s = useSource.getState()
  return !!(s.image && s.mask)
}

function context(): Ctx {
  const model = usePrompt.getState().params.model
  const inpaint = inpaintNow()
  const sentModel = sentModelFor(model, inpaint)
  return {
    model,
    inpaint,
    sentModel,
    sentCaps: modelCapabilities(sentModel),
    sendsVibes: modelCapabilities(model).vibes,
    blockReason: referenceBlockReason(model, inpaint)
  }
}

/** 이 바이브에 인코딩해 둔 정보 추출값 전부 (모델 무관, 겹침 없이 작은 것부터) */
function allEncodedValues(v: Pick<Vibe, 'encodings'>): number[] {
  return [...new Set(Object.values(encodedByModel(v)).flat())].sort((a, b) => a - b)
}

/** 모델마다 인코딩해 둔 정보 추출값 (작은 것부터) */
function encodedByModel(v: Pick<Vibe, 'encodings'>): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (const k of Object.keys(v.encodings)) {
    const i = k.lastIndexOf('|')
    const x = Number(k.slice(i + 1))
    if (i > 0 && Number.isFinite(x)) (out[k.slice(0, i)] ??= []).push(x)
  }
  for (const list of Object.values(out)) list.sort((a, b) => a - b)
  return out
}

const modelLabel = (m: string): string => MODELS.find((x) => x.value === m)?.label ?? m
/** 바이브를 보내는 모델 */
const VIBE_MODELS = MODELS.map((m) => m.value).filter((m) => modelCapabilities(m).vibes)

const encodedNow = (v: Vibe, c: Ctx): boolean => !!v.encodings[vibeKey(c.model, v.infoExtracted)]

/** 레퍼런스·바이브 때문에 장마다 더 드는 Anlas(Opus 무료 생성에도 붙는다)와 다음 생성의 바이브 인코딩 비용 — 앱의 비용 식으로 */
function refCosts(c: Ctx, vibes: readonly Vibe[], charRefs: readonly CharRef[]): { perImage: number; encoding: number } {
  const sent = c.sendsVibes ? vibes.filter((v) => v.enabled) : []
  const p = usePrompt.getState().params
  const e = estimateAnlas({
    model: c.sentModel,
    width: p.width,
    height: p.height,
    steps: p.steps,
    isOpus: false,
    batchCount: 1,
    charRefCount: referencesForModel(charRefs, c.model, c.inpaint).length,
    vibeCount: sent.length,
    // 원본도 인코딩도 없는 바이브는 인코딩하지 못하고 멈춘다 (willFail)
    unencodedVibes: sent.filter((v) => v.image && !encodedNow(v, c)).length
  })
  return { perImage: e.charRef + e.vibeGeneration, encoding: e.vibeEncoding }
}

function vibeView(v: Vibe, c: Ctx): Record<string, unknown> {
  const encoded = encodedNow(v, c)
  const sent = v.enabled && c.sendsVibes
  return {
    id: v.id,
    name: v.name,
    enabled: v.enabled,
    strength: v.strength,
    infoExtracted: v.infoExtracted,
    hasOriginal: !!v.image,
    encodedForModel: encoded,
    encodedValues: encodedInfoValues(v, c.model),
    // V5 화면은 바이브를 보내지 않아 encodedValues가 늘 비어 있다 — 원본 없는 바이브가 고를 수 있는 값은 모델마다
    ...(c.sendsVibes ? {} : { encodedByModel: encodedByModel(v) }),
    sent,
    willFail: sent && !encoded && !v.image
  }
}

function unsentReason(r: CharRef, c: Ctx): string | undefined {
  if (!r.enabled) return undefined
  if (c.blockReason) return c.blockReason
  if (referenceCaption(r.type, r.sameOutfit, c.sentCaps) === null) return '의상(costume)은 V5 Full·Curated 전용이라 이 모델에는 보내지 않습니다'
  return undefined
}

function charRefView(r: CharRef, c: Ctx, sentIds: ReadonlySet<number>): Record<string, unknown> {
  const reason = unsentReason(r, c)
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    type: r.type,
    sameOutfit: effectiveSameOutfit(r.type, r.sameOutfit) ?? null,
    strength: r.strength,
    effectiveStrength: clampReferenceStrength(r.strength, c.sentCaps),
    fidelity: r.fidelity,
    sent: sentIds.has(r.id),
    ...(reason ? { unsentReason: reason } : {})
  }
}

function sourceView(): Record<string, unknown> | null {
  const s = useSource.getState()
  if (!s.image) return null
  const { width, height } = usePrompt.getState().params
  const fit = sourceFitSize(s.width, s.height)
  return {
    kind: s.mask ? 'inpaint' : 'i2i',
    width: s.width,
    height: s.height,
    strength: s.strength,
    noise: s.noise,
    otherMode: { kind: s.mask ? 'i2i' : 'inpaint', strength: s.other.strength, noise: s.other.noise },
    originId: s.originId,
    generationSize: { width, height },
    fitSize: fit,
    stretched: stretchesSource(s, { width, height }, fit)
  }
}

function refNotes(c: Ctx, vibes: readonly Vibe[], charRefs: readonly CharRef[]): string[] {
  const notes: string[] = []
  if (!useRefs.getState().hydrated) notes.push('바이브·레퍼런스를 아직 불러오는 중이라 목록이 비어 보일 수 있습니다. 잠시 뒤 다시 읽으세요.')
  if (refsLoadFailed()) notes.push('이번 실행에서 바이브·레퍼런스를 불러오지 못했습니다. 바꿔도 저장되지 않으니 앱을 다시 시작하세요.')
  const vibesOn = vibes.filter((v) => v.enabled)
  if (vibesOn.length && !c.sendsVibes) notes.push(`켜 둔 바이브 ${vibesOn.length}개는 V5 모델에서 보내지 않습니다 (V4·V4.5 전용).`)
  if (c.sendsVibes) {
    for (const v of vibesOn) {
      if (!v.image && !encodedNow(v, c))
        notes.push(
          `「${short(v.name, 40)}」 바이브는 원본이 없고 정보 추출 ${v.infoExtracted}의 인코딩도 없어 생성이 멈춥니다. encodedValues의 값으로 바꾸거나 끄세요.`
        )
    }
  }
  const cost = refCosts(c, vibes, charRefs)
  if (cost.encoding) notes.push(`다음 생성 때 바이브를 인코딩합니다 (한 번 ${cost.encoding} Anlas).`)
  const refsOn = charRefs.filter((r) => r.enabled)
  const sent = referencesForModel(charRefs, c.model, c.inpaint)
  if (refsOn.length && c.blockReason) notes.push(`${c.blockReason} — 켜 둔 레퍼런스 ${refsOn.length}개를 보내지 않습니다.`)
  if (!c.blockReason && refsOn.length > sent.length)
    notes.push(`의상(costume) 레퍼런스 ${refsOn.length - sent.length}개는 이 모델에 보내지 않습니다 (V5 Full·Curated 전용, 인페인트 제외).`)
  if (sent.length && isV5Model(c.model) && !isV5Model(c.sentModel))
    notes.push('V5 Curated 인페인트는 V4.5 Curated 인페인트 모델로 보내 레퍼런스도 V4.5 규칙(강도 1까지·의상 제외·충실도 사용)을 따릅니다.')
  const max = c.sentCaps.referenceStrengthMax
  const over = sent.filter((r) => r.strength > max).length
  if (over) notes.push(`강도가 ${max}를 넘는 레퍼런스 ${over}개는 ${max}로 보냅니다 (저장값은 그대로, V5 Full·Curated는 5까지).`)
  if (sent.length && !c.sentCaps.referenceFidelity) notes.push('V5는 충실도(fidelity)를 쓰지 않습니다 (저장값만 남습니다).')
  if (sent.length && !c.sentCaps.outfitReference && sent.some((r) => r.sameOutfit !== undefined))
    notes.push('이 모델은 같은 의상 선호(sameOutfit)를 보내지 않습니다.')
  if (cost.perImage)
    notes.push(
      `레퍼런스·바이브 때문에 이미지 1장마다 ${cost.perImage} Anlas가 더 듭니다 (보내는 레퍼런스 1개당 5, 바이브 5개째부터 1개당 2 — Opus 무료 생성에도 부과).`
    )
  return notes
}

function refsView(): Record<string, unknown> & { notes: string[] } {
  const c = context()
  const { vibes, charRefs, hydrated } = useRefs.getState()
  const sentIds = new Set(referencesForModel(charRefs, c.model, c.inpaint).map((r) => r.id))
  const cost = refCosts(c, vibes, charRefs)
  return {
    model: c.model,
    sentModel: c.sentModel,
    inpaint: c.inpaint,
    caps: {
      vibes: c.sendsVibes,
      // 지금 요청에 실을 수 있는지 (V5 Full 인페인트·Medium·V4는 false, 이유는 blockReason)
      characterReferences: !c.blockReason,
      referenceStrengthMax: c.sentCaps.referenceStrengthMax,
      referenceFidelity: c.sentCaps.referenceFidelity,
      outfitReference: c.sentCaps.outfitReference
    },
    blockReason: c.blockReason,
    hydrated,
    loadFailed: refsLoadFailed(),
    vibes: vibes.map((v) => vibeView(v, c)),
    charRefs: charRefs.map((r) => charRefView(r, c, sentIds)),
    source: sourceView(),
    anlasPerImage: cost.perImage,
    vibeEncodingAnlas: cost.encoding,
    notes: refNotes(c, vibes, charRefs)
  }
}

/** 예상 Anlas — 앱 화면 값과, naip_generate가 매기는 값(원본이 있으면 Opus 무료로 치지 않는다) */
function estimates(): { estimatedAnlas: number; mcpEstimatedAnlas: number } {
  const est = estimateCurrent()
  const count = Math.max(1, usePrompt.getState().count)
  const paid = useSource.getState().image && est.generation === 0 ? est.perImage * count : 0
  return { estimatedAnlas: est.total, mcpEstimatedAnlas: est.total + paid }
}

const listReferences: Handler = async () => ({ data: refsView() })

/** 항목 배열 모양 확인 — 객체, 아는 칸만, 정수 id, id 겹침 없음 */
function itemList(x: unknown, label: string, keys: readonly string[]): Record<string, unknown>[] | undefined {
  if (x === undefined) return undefined
  check(Array.isArray(x) && x.length <= MAX_ITEMS, `${label}는 항목 ${MAX_ITEMS}개 이하의 배열입니다.`)
  const seen = new Set<number>()
  for (const it of x as unknown[]) {
    check(!!it && typeof it === 'object' && !Array.isArray(it), `${label}의 항목은 {id, …} 객체입니다.`)
    const o = it as Record<string, unknown>
    const extra = Object.keys(o).filter((k) => !keys.includes(k))
    check(!extra.length, `${label} 항목에 쓸 수 없는 칸: ${extra.join(', ')} (쓸 수 있는 칸: ${keys.join(', ')})`)
    const id = o.id
    check(isId(id), `${label} 항목의 id는 naip_list_references의 정수 id입니다.`)
    check(!seen.has(id), `${label}에 같은 id(${id})가 두 번 있습니다.`)
    seen.add(id)
  }
  return x as Record<string, unknown>[]
}

type CharPatch = Partial<Pick<CharRef, 'enabled' | 'type' | 'sameOutfit' | 'strength' | 'fidelity' | 'name'>>
type VibePatch = Partial<Pick<Vibe, 'enabled' | 'strength' | 'infoExtracted'>>

function charRefPatch(r: CharRef, it: Record<string, unknown>): CharPatch {
  const tag = `charRefs id ${r.id}`
  const p: CharPatch = {}
  const { enabled, type: givenType, sameOutfit: givenSame, strength, fidelity, name } = it
  if (enabled !== undefined) {
    check(typeof enabled === 'boolean', `${tag}: enabled는 true 또는 false입니다.`)
    if (enabled !== r.enabled) p.enabled = enabled
  }
  let type = r.type
  if (givenType !== undefined) {
    check(typeof givenType === 'string' && TYPE_VALUES.includes(givenType), `${tag}: type은 ${TYPE_VALUES.join(', ')} 중 하나입니다.`)
    type = givenType as ReferenceType
  }
  // 종류를 바꾸면 화면처럼 같은 의상 선호를 그 종류의 기본값으로 (같은 요청에서 주면 그 값)
  let same = type === r.type ? r.sameOutfit : undefined
  if (givenSame !== undefined) {
    check(givenSame === null || typeof givenSame === 'boolean', `${tag}: sameOutfit은 true·false 또는 null(종류 기본값)입니다.`)
    check(
      givenSame === null || effectiveSameOutfit(type, undefined) !== undefined,
      `${tag}: sameOutfit은 종류가 character·character&style일 때만 줄 수 있습니다 (빼거나 null).`
    )
    same = givenSame ?? undefined
  }
  if (type !== r.type) {
    p.type = type
    p.sameOutfit = same
  } else if (effectiveSameOutfit(type, same) !== effectiveSameOutfit(type, r.sameOutfit)) p.sameOutfit = same
  if (strength !== undefined) {
    check(number(strength, 0, 5), `${tag}: strength는 0~5입니다 (V4.5는 보낼 때 1까지).`)
    if (round2(strength) !== r.strength) p.strength = round2(strength)
  }
  if (fidelity !== undefined) {
    check(number(fidelity, 0, 1), `${tag}: fidelity는 0~1입니다.`)
    if (round2(fidelity) !== r.fidelity) p.fidelity = round2(fidelity)
  }
  if (name !== undefined) {
    check(isName(name), `${tag}: name은 공백만이 아닌 100자 이하 문자열입니다.`)
    if (name.trim() !== r.name) p.name = name.trim()
  }
  return p
}

/** 가장 가까운 값 (차이가 0.005 미만인 것만) */
function nearest(list: readonly number[], x: number): number | undefined {
  let best: number | undefined
  for (const e of list) if (Math.abs(e - x) < 0.005 && (best === undefined || Math.abs(e - x) < Math.abs(best - x))) best = e
  return best
}

/**
 * 정보 추출값 — 인코딩 캐시 열쇠가 문자열(`모델|값`)이라 0.15000000000000002는 0.15와 다른 값이 되어 다시 인코딩(2 Anlas)한다.
 * 인코딩해 둔 값이나 지금 값과 거의 같으면 그 값을 그대로, 아니면 0.01 단위로
 */
function infoValue(v: Vibe, x: number, model: string): number {
  return nearest(encodedInfoValues(v, model), x) ?? nearest([v.infoExtracted, ...allEncodedValues(v)], x) ?? round2(x)
}

function vibePatch(v: Vibe, it: Record<string, unknown>, c: Ctx): VibePatch {
  const tag = `vibes id ${v.id}`
  const p: VibePatch = {}
  const { enabled, strength, infoExtracted } = it
  if (enabled !== undefined) {
    check(typeof enabled === 'boolean', `${tag}: enabled는 true 또는 false입니다.`)
    if (enabled !== v.enabled) p.enabled = enabled
  }
  if (strength !== undefined) {
    check(number(strength, 0, 1), `${tag}: strength는 0~1입니다.`)
    if (round2(strength) !== v.strength) p.strength = round2(strength)
  }
  if (infoExtracted !== undefined) {
    check(number(infoExtracted, 0.01, 1), `${tag}: infoExtracted는 0.01~1입니다.`)
    const value = infoValue(v, infoExtracted, c.model)
    if (value !== v.infoExtracted) {
      // 원본이 없으면 다시 인코딩할 수 없다 — 인코딩해 둔 값만 (V5 화면이면 어느 모델 것이든)
      const usable = c.sendsVibes ? encodedInfoValues(v, c.model) : allEncodedValues(v)
      check(
        !!v.image || usable.includes(value),
        `${tag}: 「${short(v.name, 40)}」 바이브는 원본 그림이 없어 인코딩해 둔 정보 추출값만 쓸 수 있습니다: ${usable.join(', ') || '없음'}`
      )
      p.infoExtracted = value
    }
  }
  return p
}

const FIELD_LABEL: Record<string, string> = {
  enabled: '사용',
  type: '종류',
  sameOutfit: '같은 의상 선호',
  strength: '강도',
  fidelity: '충실도',
  name: '이름',
  infoExtracted: '정보 추출'
}

function charRefLines(r: CharRef, p: CharPatch): string[] {
  const next = { ...r, ...p }
  const out = [`정밀 레퍼런스 「${short(r.name, 40)}」`]
  for (const k of Object.keys(p) as (keyof CharPatch)[]) {
    if (k === 'sameOutfit') {
      const a = effectiveSameOutfit(r.type, r.sameOutfit)
      const b = effectiveSameOutfit(next.type, next.sameOutfit)
      if (a !== b) out.push(`· ${FIELD_LABEL[k]}: ${onOff(a)} → ${onOff(b)}`)
    } else if (k === 'enabled') out.push(`· ${FIELD_LABEL[k]}: ${onOff(r.enabled)} → ${onOff(next.enabled)}`)
    else if (k === 'type') out.push(`· ${FIELD_LABEL[k]}: ${typeLabel(r.type)} → ${typeLabel(next.type)}`)
    else if (k === 'name') out.push(`· ${FIELD_LABEL[k]}: ${short(r.name, 60)} → ${short(next.name, 60)}`)
    else out.push(`· ${FIELD_LABEL[k]}: ${r[k]} → ${next[k]}`)
  }
  return out
}

function vibeLines(v: Vibe, p: VibePatch): string[] {
  const out = [`바이브 「${short(v.name, 40)}」`]
  for (const k of Object.keys(p) as (keyof VibePatch)[]) {
    const [from, to] = k === 'enabled' ? [onOff(v.enabled), onOff(p.enabled)] : [v[k], p[k]]
    out.push(`· ${FIELD_LABEL[k]}: ${from} → ${to}`)
  }
  return out
}

function applyPatches<T extends { id: number }, P>(list: readonly T[], patches: ReadonlyMap<number, P>): T[] {
  return list.map((x) => (patches.has(x.id) ? { ...x, ...patches.get(x.id) } : x))
}

const setReferences: Handler = async (a, { ask }) => {
  const charItems = itemList(a.charRefs, 'charRefs', CHAR_KEYS)
  const vibeItems = itemList(a.vibes, 'vibes', VIBE_KEYS)
  check(a.only === undefined || typeof a.only === 'boolean', 'only는 true 또는 false입니다.')
  const only = a.only === true
  check(charItems || vibeItems, 'charRefs나 vibes 중 하나는 주세요.')
  if (only) {
    for (const [label, list] of [['charRefs', charItems], ['vibes', vibeItems]] as const)
      for (const it of list ?? []) check(typeof it.enabled === 'boolean', `only=true면 ${label}의 항목마다 enabled(true·false)를 주세요.`)
  }
  const r0 = useRefs.getState()
  check(r0.hydrated, '바이브·레퍼런스를 아직 불러오는 중입니다. 잠시 뒤 naip_list_references로 다시 읽고 요청하세요.')
  check(!refsLoadFailed(), '이번 실행에서 바이브·레퍼런스를 불러오지 못해 바꿔도 저장되지 않습니다. 앱을 다시 시작한 뒤 요청하세요.')
  const missingRefs = (charItems ?? []).filter((it) => !r0.charRefs.some((r) => r.id === it.id)).map((it) => it.id)
  check(!missingRefs.length, `없는 정밀 레퍼런스 id: ${missingRefs.join(', ')}. naip_list_references로 다시 읽으세요.`)
  const missingVibes = (vibeItems ?? []).filter((it) => !r0.vibes.some((v) => v.id === it.id)).map((it) => it.id)
  check(!missingVibes.length, `없는 바이브 id: ${missingVibes.join(', ')}. naip_list_references로 다시 읽으세요.`)

  const c = context()
  const refPatches = new Map<number, CharPatch>()
  const vibePatches = new Map<number, VibePatch>()
  for (const it of charItems ?? []) {
    const p = charRefPatch(r0.charRefs.find((r) => r.id === it.id)!, it)
    if (Object.keys(p).length) refPatches.set(it.id as number, p)
  }
  for (const it of vibeItems ?? []) {
    const p = vibePatch(r0.vibes.find((v) => v.id === it.id)!, it, c)
    if (Object.keys(p).length) vibePatches.set(it.id as number, p)
  }
  // only: 준 목록마다, enabled:true로 준 것 말고는 끈다 (주지 않은 종류는 그대로)
  if (only && charItems) {
    const listed = new Set(charItems.map((it) => it.id))
    for (const r of r0.charRefs) if (!listed.has(r.id) && r.enabled) refPatches.set(r.id, { enabled: false })
  }
  if (only && vibeItems) {
    const listed = new Set(vibeItems.map((it) => it.id))
    for (const v of r0.vibes) if (!listed.has(v.id) && v.enabled) vibePatches.set(v.id, { enabled: false })
  }
  requireIdle()
  const changed = refPatches.size + vibePatches.size
  if (!changed) {
    const view = refsView()
    return { data: { changed: 0, ...view, ...estimates(), notes: ['값이 지금과 같아 바꾸지 않았습니다.', ...view.notes] } }
  }

  const callNotes: string[] = []
  const nextRefs = applyPatches(r0.charRefs, refPatches)
  const nextVibes = applyPatches(r0.vibes, vibePatches)
  const refList = [...refPatches.values()]
  if (refList.some((p) => p.fidelity !== undefined) && !c.sentCaps.referenceFidelity)
    callNotes.push('V5는 충실도(fidelity)를 쓰지 않습니다 — 저장만 합니다.')
  if ((charItems ?? []).some((it) => it.sameOutfit !== undefined && it.sameOutfit !== null) && !c.sentCaps.outfitReference)
    callNotes.push('이 모델에서는 같은 의상 선호(sameOutfit)를 보내지 않습니다 — 저장만 합니다.')
  const max = c.sentCaps.referenceStrengthMax
  if (refList.some((p) => p.strength !== undefined && p.strength > max))
    callNotes.push(`강도는 이 모델에서 ${max}까지만 보냅니다 (저장값은 그대로).`)
  if (vibePatches.size && !c.sendsVibes) callNotes.push('V5 모델은 바이브를 보내지 않습니다 — 바꾼 값은 V4·V4.5로 생성할 때 씁니다.')
  // 원본이 없으면 그 값을 인코딩해 둔 모델에서만 생성된다 (V5 화면은 어느 모델 것이든 받고, V4·V4.5 화면도 다른 모델·에셋 프로젝트에는 없을 수 있다)
  for (const v of r0.vibes) {
    const value = vibePatches.get(v.id)?.infoExtracted
    if (value === undefined || v.image) continue
    const byModel = encodedByModel(v)
    const has = (m: string): boolean => (byModel[m] ?? []).includes(value)
    // 바이브를 보내는 모델(V4·V4.5) 중 그 값이 없는 것 — 모두 있으면 알릴 것이 없다
    const missing = VIBE_MODELS.filter((m) => !has(m))
    if (!missing.length) continue
    const models = Object.keys(byModel).filter(has).map(modelLabel)
    callNotes.push(
      `「${short(v.name, 40)}」 바이브는 원본이 없어 정보 추출 ${value}로는 ${models.join('·')}에서만 생성할 수 있습니다 (${missing.map(modelLabel).join('·')}로는 생성이 멈춤, 에셋 프로젝트 포함).`
    )
  }
  // 프로젝트는 꺼 둔 레퍼런스·바이브도 골라 쓰므로 켜기와 이름 말고는 그쪽에도 미친다 (project/batches.ts)
  if ([...refList, ...vibePatches.values()].some((p) => Object.keys(p).some((k) => k !== 'enabled' && k !== 'name')))
    callNotes.push('에셋 프로젝트가 이 레퍼런스·바이브를 골라 두었으면 그 생성에도 바뀐 값을 씁니다.')
  // 프로젝트 모델로 그 값을 인코딩해 둔 것이 없으면 프로젝트 생성이 인코딩한다 (원본이 있을 때)
  if (r0.vibes.some((v) => v.image && vibePatches.get(v.id)?.infoExtracted !== undefined))
    callNotes.push('정보 추출값을 바꾼 바이브는 프로젝트가 쓰는 모델로 인코딩해 둔 값이 없으면 프로젝트 생성 때 인코딩합니다 (바이브마다 2 Anlas).')

  const before = refCosts(c, r0.vibes, r0.charRefs)
  const after = refCosts(c, nextVibes, nextRefs)
  const lines: string[] = []
  for (const r of r0.charRefs) if (refPatches.has(r.id)) lines.push(...charRefLines(r, refPatches.get(r.id)!))
  for (const v of r0.vibes) if (vibePatches.has(v.id)) lines.push(...vibeLines(v, vibePatches.get(v.id)!))
  const shown = lines.length > MAX_LINES ? [...lines.slice(0, MAX_LINES - 1), `… 외 ${lines.length - MAX_LINES + 1}줄`] : lines
  const costLines: string[] = []
  if (before.perImage !== after.perImage || after.perImage)
    costLines.push(`이미지 1장마다 레퍼런스·바이브 비용: ${before.perImage} → ${after.perImage} Anlas (Opus 무료 생성에도 부과)`)
  if (before.encoding !== after.encoding) costLines.push(`다음 생성의 바이브 인코딩: ${before.encoding} → ${after.encoding} Anlas`)
  const verify = unchanged(
    () => useRefs.getState().vibes,
    () => useRefs.getState().charRefs,
    () => usePrompt.getState().params.model,
    inpaintNow
  )
  await ask(
    `레퍼런스·바이브 변경 · ${changed}개 항목\n` +
      shown.join('\n') +
      (costLines.length ? '\n\n' + costLines.join('\n') : '') +
      (callNotes.length ? '\n\n' + callNotes.join('\n') : '')
  )
  requireIdle()
  verify()
  const store = useRefs.getState()
  for (const [id, p] of refPatches) store.patchCharRef(id, p)
  for (const [id, p] of vibePatches) store.patchVibe(id, p)
  const view = refsView()
  return { data: { changed, ...view, ...estimates(), notes: [...new Set([...callNotes, ...view.notes])] } }
}

const NO_SOURCE = '지금 i2i·인페인트 원본이 없습니다. 원본은 앱에서 넣으세요 (MCP로 올릴 수 없습니다).'

function sourceResult(changed: boolean, notes: string[]): { data: Record<string, unknown> } {
  const p = usePrompt.getState().params
  return {
    data: {
      changed,
      source: sourceView(),
      model: p.model,
      sentModel: sentModelFor(p.model, inpaintNow()),
      generationSize: { width: p.width, height: p.height },
      ...estimates(),
      notes
    }
  }
}

/** 마스크가 없어지면(인페인트 → i2i) 레퍼런스를 보내는 규칙이 바뀌는 것 */
function maskRemovedNotes(model: string): string[] {
  if (!useRefs.getState().charRefs.some((r) => r.enabled)) return []
  if (referenceBlockReason(model, true) && !referenceBlockReason(model)) return ['인페인트가 아니게 되어 켜 둔 정밀 레퍼런스를 다시 보냅니다.']
  if (isV5Model(model) && !isV5Model(sentModelFor(model, true))) return ['V5 Curated로 다시 보내 켜 둔 정밀 레퍼런스도 V5 규칙을 따릅니다.']
  return []
}

const setSource: Handler = async (a, { ask }) => {
  const { strength, noise, removeMask, clear } = a
  check(clear === undefined || typeof clear === 'boolean', 'clear는 true 또는 false입니다.')
  check(removeMask === undefined || typeof removeMask === 'boolean', 'removeMask는 true 또는 false입니다.')
  check(
    !clear || (strength === undefined && noise === undefined && removeMask === undefined),
    'clear는 다른 항목과 함께 쓸 수 없습니다. clear만 주거나 빼세요.'
  )
  check(strength === undefined || number(strength, 0.01, 1), 'strength는 0.01~1입니다.')
  check(noise === undefined || number(noise, 0, 0.99), 'noise는 0~0.99입니다.')
  check(
    clear || removeMask || strength !== undefined || noise !== undefined,
    '바꿀 항목을 입력하세요 (strength, noise, removeMask, clear).'
  )
  const s0 = useSource.getState()
  check(s0.image, NO_SOURCE)
  check(!removeMask || s0.mask, '지금 마스크가 없습니다 (i2i). removeMask를 빼고 요청하세요.')
  requireIdle()

  const params = usePrompt.getState().params
  const lines: string[] = []
  const values: { strength?: number; noise?: number } = {}
  let restoreTo: { width: number; height: number } | null = null
  if (clear) {
    lines.push(`원본 빼기 · ${s0.mask ? '인페인트' : 'i2i'} ${s0.width}×${s0.height}${s0.mask ? ' · 마스크 포함' : ''}`)
    const r = s0.sizeRestore
    // source.ts clear()와 같은 조건 — 해상도가 소스에 맞춘 그대로일 때만 넣기 전 크기로 되돌린다
    const fitted = !!r && params.width === r.set.width && params.height === r.set.height
    if (r && fitted && (r.before.width !== params.width || r.before.height !== params.height)) {
      restoreTo = r.before
      lines.push(`해상도: ${params.width}×${params.height} → ${r.before.width}×${r.before.height} (원본을 넣기 전 크기)`)
    }
  } else {
    // 마스크를 먼저 지운다 — 강도·노이즈는 바뀐 모드(i2i)의 값에 들어간다
    const target = removeMask ? s0.other : { strength: s0.strength, noise: s0.noise }
    const mode = removeMask || !s0.mask ? 'i2i' : '인페인트'
    if (removeMask) lines.push(`마스크: 있음 → 없음 (인페인트 → i2i, 강도·노이즈는 i2i 값 ${target.strength}·${target.noise}에서 시작)`)
    if (strength !== undefined && round2(strength) !== target.strength) {
      values.strength = round2(strength)
      lines.push(`${mode} 강도: ${target.strength} → ${values.strength}`)
    }
    if (noise !== undefined && round2(noise) !== target.noise) {
      values.noise = round2(noise)
      lines.push(`${mode} 노이즈: ${target.noise} → ${values.noise}`)
    }
  }
  if (!lines.length) return sourceResult(false, ['값이 지금과 같아 바꾸지 않았습니다.'])
  const notes = s0.mask && (clear || removeMask) ? maskRemovedNotes(params.model) : []
  const verify = unchanged(
    () => useSource.getState(),
    () => usePrompt.getState().params
  )
  await ask(`i2i·인페인트 원본 변경\n${lines.join('\n')}${notes.length ? '\n\n' + notes.join('\n') : ''}`, clear ? '빼기' : '적용')
  requireIdle()
  verify()
  const source = useSource.getState()
  if (clear) source.clear()
  else {
    if (removeMask) source.setMask(null)
    if (Object.keys(values).length) useSource.getState().patch(values)
  }
  if (restoreTo) notes.push(`해상도를 원본을 넣기 전 크기(${restoreTo.width}×${restoreTo.height})로 되돌렸습니다.`)
  if (useSource.getState().image)
    notes.push('naip_generate는 원본이 있으면 Opus 무료로 치지 않고 장마다 ceil(기본 비용×강도), 최소 2 Anlas로 매깁니다 (mcpEstimatedAnlas).')
  return sourceResult(true, notes)
}

export const refHandlers: Record<string, Handler> = {
  list_references: listReferences,
  set_references: setReferences,
  set_source: setSource
}
