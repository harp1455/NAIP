import { check, integer, optionalText, requireIdle, unchanged, type Handler } from './mcpCore'
import {
  changeLines,
  effectiveParams,
  MAX_SEED,
  PARAM_LIMITS,
  paramsChange,
  paramsView,
  seedField,
  seedView,
  UC_PRESET_NAMES,
  ucPresetName
} from './mcpParams'
import { MODELS, NOISE_SCHEDULES, SAMPLERS, UC_PRESET_OPTIONS } from './nai/constants'
import {
  generationDefaultsForModel,
  isMediumEffortModel,
  isV5Model,
  MEDIUM_EFFORT_FIXED,
  modelCapabilities,
  promptTokenLimit,
  sentModelFor
} from './nai/models'
import { NAI_MAX_GENERATION_PIXELS } from './nai/resolution'
import { exceedsFreeArea, resolutionGroups } from './nai/resolutionList'
import { freePositions } from './lib/position'
import { countPromptTokens } from './lib/tokens'
import { referenceBlockReason } from './nai/reference'
import { castSlotsSummary } from './lib/castSummary'
import { estimateCurrent, previewNextSend, promptTextsOf } from './stores/generation'
import {
  rememberForUndo,
  sameParams,
  snapshotOf,
  unsavedParts,
  UNSAVED_PART_LABEL,
  usePrompt,
  type Params
} from './stores/prompt'
import { useCharacters } from './stores/characters'
import { useRefs } from './stores/refs'
import { useSettings } from './stores/settings'
import { useSource } from './stores/source'
import { toastPromptReplaced } from './components/PresetSwitchDialog'

const TEXT_KEYS = ['base', 'additional', 'detail', 'negative'] as const
const TEXT_LABEL: Record<(typeof TEXT_KEYS)[number], string> = { base: '고정', additional: '가변', detail: '디테일', negative: '네거티브' }
/** V5 Full (Medium)이 늘 보내는 값 (가이던스 리스케일은 보내지 않는다) */
const MEDIUM_SENT = {
  steps: MEDIUM_EFFORT_FIXED.steps,
  sampler: MEDIUM_EFFORT_FIXED.sampler,
  ucPreset: ucPresetName(MEDIUM_EFFORT_FIXED.ucPreset),
  cfgRescale: null
}
const MEDIUM_NEGATIVE = 'V5 Full (Medium)은 네거티브·캐릭터 네거티브를 보내지 않고 UC Heavy만 보냅니다.'

function inpaintNow(): boolean {
  const s = useSource.getState()
  return !!(s.image && s.mask)
}

/** 모델이 하는 일·못 하는 일 (AI가 슬롯·레퍼런스·크기를 다시 정할 수 있게) */
export function capsView(model: string, inpaint = false): Record<string, unknown> {
  const sent = sentModelFor(model, inpaint)
  const caps = modelCapabilities(sent)
  // 바이브·Variety+·노이즈 스케줄은 화면 모델을 따른다 (hiddenParamsFor·set_prompt와 같게) — V5 Curated 인페인트는
  // V4.5 인페인트 모델로 가도 V5 화면처럼 끄고 karras로 보낸다
  const screen = modelCapabilities(model)
  return {
    sentModel: sent,
    maxCharacters: caps.maxCharacters,
    positions: freePositions(sent) ? 'free' : 'grid',
    vibes: screen.vibes,
    // 지금 보낼 수 있는가 — V5 Full 인페인트처럼 모델은 받아도 보내지 않는 경우는 false (naip_list_references와 같게)
    characterReferences: !referenceBlockReason(model, inpaint),
    referenceStrengthMax: caps.referenceStrengthMax,
    outfitReference: caps.outfitReference,
    variety: screen.variety,
    noiseScheduleSelection: screen.noiseScheduleSelection,
    transparency: caps.transparency,
    fixedMedium: isMediumEffortModel(model),
    // Medium은 네거티브·캐릭터 네거티브를 비우고 UC Heavy만 보낸다
    sendsNegative: !isMediumEffortModel(model),
    tokenLimit: promptTokenLimit(sent)
  }
}

type UndoFields = Record<(typeof TEXT_KEYS)[number] | 'seed', string> & { params: Params }

/** 되돌리기에 잡는 칸(고정·가변·디테일·네거티브·시드·생성 설정)이 바뀌는지 — 장수만 바뀌면 false */
function changesSnapshot(p: UndoFields, next: UndoFields): boolean {
  return TEXT_KEYS.some((k) => p[k] !== next[k]) || p.seed !== next.seed || !sameParams(p.params, next.params)
}

/** 모델을 바꿨을 때 달라지는 것 — 바이브·레퍼런스·캐릭터 수 */
function modelNotes(before: Params, after: Params): string[] {
  if (before.model === after.model) return []
  const notes: string[] = []
  const caps = modelCapabilities(after.model)
  const refs = useRefs.getState()
  const vibes = refs.vibes.filter((v) => v.enabled).length
  if (vibes && !caps.vibes) notes.push(`켜 둔 바이브 ${vibes}개는 이 모델에서 보내지 않습니다.`)
  const charRefs = refs.charRefs.filter((r) => r.enabled).length
  if (charRefs && !caps.characterReferences) notes.push(`켜 둔 캐릭터 레퍼런스 ${charRefs}개는 이 모델에서 보내지 않습니다.`)
  const on = useCharacters.getState().slots.filter((s) => s.enabled).length
  if (on > caps.maxCharacters) notes.push(`켜진 출연 슬롯 ${on}개 중 앞 ${caps.maxCharacters}개만 보냅니다.`)
  if (isV5Model(after.model) !== isV5Model(before.model))
    notes.push(isV5Model(after.model) ? 'V5는 캐릭터 위치를 자유롭게(0.001 단위) 씁니다.' : 'V4·V4.5는 캐릭터 위치를 5×5 격자로 맞춰 보냅니다.')
  return notes
}

function promptView(): Record<string, unknown> {
  const p = usePrompt.getState()
  const inpaint = inpaintNow()
  const active = p.presets.find((x) => x.id === p.activePresetId)
  const src = useSource.getState()
  const refs = useRefs.getState()
  const cast = useCharacters.getState()
  return {
    base: p.base,
    additional: p.additional,
    detail: p.detail,
    negative: p.negative,
    count: p.count,
    seed: seedView(p.seed),
    ...paramsView(p.params),
    effective: effectiveParams(p.params, inpaint),
    caps: capsView(p.params.model, inpaint),
    preset: active
      ? { id: active.id, name: active.name, unsaved: unsavedParts(p).map((k) => UNSAVED_PART_LABEL[k]) }
      : null,
    source: src.image ? { kind: src.mask ? 'inpaint' : 'i2i', strength: src.strength, noise: src.noise } : null,
    references: {
      vibesOn: refs.vibes.filter((v) => v.enabled).length,
      charRefsOn: refs.charRefs.filter((r) => r.enabled).length
    },
    cast: {
      slotsOn: cast.slots.filter((s) => s.enabled).length,
      summary: castSlotsSummary(cast.slots, cast.characters)
    }
  }
}

const getPrompt: Handler = async () => ({ data: promptView() })

const setPrompt: Handler = async (a, { ask }) => {
  requireIdle()
  const p = usePrompt.getState()
  const texts: Partial<Record<(typeof TEXT_KEYS)[number], string>> = {}
  for (const k of TEXT_KEYS) {
    if (a[k] === undefined) continue
    check(optionalText(a[k]), TEXT_LABEL[k] + ' 칸은 8000자 이하 문자열입니다.')
    texts[k] = a[k] as string
  }
  let count: number | undefined
  if (a.count !== undefined) {
    check(integer(a.count, 1, 999), 'count는 1~999입니다 (앱의 생성 버튼 장수).')
    count = a.count
  }
  const seed = a.seed === undefined ? undefined : seedField(a.seed)
  const inpaint = inpaintNow()
  const change = paramsChange(p.params, a, inpaint)
  check(Object.keys(texts).length || count !== undefined || seed !== undefined || change, '바꿀 항목을 입력하세요.')

  const before: Record<string, unknown> = { ...p, ...paramsView(p.params), seed: seedView(p.seed) }
  const after: Record<string, unknown> = {
    ...texts,
    ...(count !== undefined ? { count } : {}),
    ...(seed !== undefined ? { seed: seedView(seed) } : {}),
    ...(change ? paramsView(change.params) : {})
  }
  const lines = changeLines(before, after)
  const notes = change ? modelNotes(p.params, change.params) : []
  if (change?.reset.length) notes.unshift('모델 계열이 바뀌어 ' + change.reset.join('·') + '를 그 모델 기본값으로 맞춥니다.')
  const next = {
    base: texts.base ?? p.base,
    additional: texts.additional ?? p.additional,
    detail: texts.detail ?? p.detail,
    negative: texts.negative ?? p.negative,
    seed: seed ?? p.seed,
    params: change ? change.params : p.params
  }
  // Medium에 네거티브를 넣거나, 네거티브가 있는 채 Medium으로 바꿀 때
  if (
    isMediumEffortModel(next.params.model) &&
    next.negative.trim() &&
    (texts.negative !== undefined || !isMediumEffortModel(p.params.model))
  )
    notes.push(MEDIUM_NEGATIVE)
  const undoable = changesSnapshot(p, next)
  const verify = unchanged(() => usePrompt.getState(), () => useSource.getState())
  await ask(
    '메인 입력·생성 설정 변경 · 빈 문자열은 지우기\n' +
      (lines.length ? lines.join('\n') : '(값이 지금과 같습니다)') +
      (notes.length ? '\n\n' + notes.join('\n') : '')
  )
  requireIdle()
  verify()
  // 앱에서 되돌릴 수 있게 바꾸기 전 것을 잡아 둔다 (가변·시드 포함). 잡는 칸이 그대로면(장수만 등)
  // 잡아 둔 것(프리셋 이동에서 버린 프롬프트 등)을 덮지 않는다
  if (undoable) rememberForUndo(snapshotOf(p, true))
  usePrompt.setState({
    ...texts,
    ...(count !== undefined ? { count } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(change ? { params: change.params } : {})
  })
  toastPromptReplaced('AI가 메인 입력을 바꿨습니다', undoable)
  const now = usePrompt.getState()
  return {
    data: {
      applied: true,
      changed: lines.length,
      ...(change?.reset.length ? { reset: change.reset } : {}),
      params: paramsView(now.params),
      effective: effectiveParams(now.params, inpaint),
      caps: capsView(now.params.model, inpaint),
      notes,
      estimatedAnlas: estimateCurrent().total
    }
  }
}

const getOptions: Handler = async () => {
  const s = useSettings.getState()
  const groups = resolutionGroups({ resolutions: s.resolutions, hiddenResolutions: s.hiddenResolutions })
  return {
    data: {
      models: MODELS.map((m) => ({
        value: m.value,
        label: m.label,
        // Medium은 화면에 남은 High 값이 아니라 늘 보내는 고정값
        defaults: isMediumEffortModel(m.value)
          ? { ...generationDefaultsForModel(m.value), ...MEDIUM_SENT }
          : generationDefaultsForModel(m.value),
        caps: capsView(m.value)
      })),
      samplers: SAMPLERS.map((x) => ({ value: x.value, label: x.label })),
      noiseSchedules: NOISE_SCHEDULES.map((x) => ({ value: x.value, label: x.label })),
      ucPresets: UC_PRESET_OPTIONS.map((o) => ({
        value: Object.keys(UC_PRESET_NAMES).find((k) => UC_PRESET_NAMES[k as keyof typeof UC_PRESET_NAMES] === o.value),
        label: o.label
      })),
      limits: {
        count: { min: 1, max: 999, mcpGenerateMax: 20 },
        steps: PARAM_LIMITS.steps,
        cfgScale: PARAM_LIMITS.cfgScale,
        cfgRescale: PARAM_LIMITS.cfgRescale,
        seed: { min: 0, max: MAX_SEED, random: null },
        size: { multipleOf: 64, min: 64, maxPixels: NAI_MAX_GENERATION_PIXELS, freeMaxPixels: 1024 * 1024 }
      },
      resolutions: groups.map((g) => ({
        group: g.label,
        items: g.items.map((o) => ({ text: o.text, width: o.width, height: o.height, opusFree: !exceedsFreeArea(o.width, o.height) }))
      }))
    }
  }
}

/** 다음 한 장(메인 프롬프트)에 실제로 보낼 문장 — 조각·슬롯 뽑기·퀄리티 태그·UC 프리셋을 거친 것 */
const previewSend: Handler = async (a) => {
  check(a.random === undefined || typeof a.random === 'boolean', 'random은 true 또는 false입니다.')
  const preview = previewNextSend(a.random ? Math.random : () => 0)
  check(typeof preview !== 'string', typeof preview === 'string' ? preview : '')
  const params = preview.payload.parameters as Record<string, unknown>
  const positive = promptTextsOf(preview.payload)
  const counted = await countPromptTokens(preview.model, positive, true).catch(() => null)
  return {
    data: {
      model: preview.model,
      inpaint: preview.inpaint,
      prompt: preview.payload.input,
      negative: String(params.negative_prompt ?? ''),
      characters: preview.chars.map((c) => ({
        name: c.name ?? '',
        prompt: c.prompt,
        negative: c.negativePrompt,
        center: c.center ?? null
      })),
      useCoords: params.use_coords === true,
      notes: preview.notes,
      tokens: { positive: counted?.total ?? null, limit: promptTokenLimit(preview.model) },
      sample: a.random ? 'random' : 'first-candidates'
    }
  }
}

export const promptHandlers: Record<string, Handler> = {
  get_prompt: getPrompt,
  set_prompt: setPrompt,
  get_options: getOptions,
  preview_send: previewSend
}

