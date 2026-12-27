import { check, integer, optionalText, requireIdle, short, unchanged, type Handler } from './mcpCore'
import { changeLines, effectiveParams, MAX_SEED, PARAM_LIMITS, paramsChange, paramsView, seedField, seedView, UC_PRESET_NAMES } from './mcpParams'
import { MODELS, NOISE_SCHEDULES, SAMPLERS, UC_PRESET_OPTIONS } from './nai/constants'
import { generationDefaultsForModel, isMediumEffortModel, isV5Model, modelCapabilities, promptTokenLimit, sentModelFor } from './nai/models'
import { NAI_MAX_GENERATION_PIXELS } from './nai/resolution'
import { exceedsFreeArea, resolutionGroups } from './nai/resolutionList'
import { freePositions } from './lib/position'
import { countPromptTokens } from './lib/tokens'
import { castSlotsSummary } from './lib/castSummary'
import { estimateCurrent, previewNextSend, promptTextsOf } from './stores/generation'
import { rememberForUndo, snapshotOf, unsavedParts, UNSAVED_PART_LABEL, usePrompt, type Params } from './stores/prompt'
import { useCharacters } from './stores/characters'
import { useRefs } from './stores/refs'
import { useSettings } from './stores/settings'
import { useSource } from './stores/source'
import { toastPromptReplaced } from './components/PresetSwitchDialog'

const TEXT_KEYS = ['base', 'additional', 'detail', 'negative'] as const
const TEXT_LABEL: Record<(typeof TEXT_KEYS)[number], string> = { base: '고정', additional: '가변', detail: '디테일', negative: '네거티브' }

function inpaintNow(): boolean {
  const s = useSource.getState()
  return !!(s.image && s.mask)
}

/** 모델이 하는 일·못 하는 일 (AI가 슬롯·레퍼런스·크기를 다시 정할 수 있게) */
export function capsView(model: string, inpaint = false): Record<string, unknown> {
  const sent = sentModelFor(model, inpaint)
  const caps = modelCapabilities(sent)
  return {
    sentModel: sent,
    maxCharacters: caps.maxCharacters,
    positions: freePositions(sent) ? 'free' : 'grid',
    vibes: modelCapabilities(model).vibes,
    characterReferences: caps.characterReferences,
    referenceStrengthMax: caps.referenceStrengthMax,
    outfitReference: caps.outfitReference,
    variety: caps.variety,
    noiseScheduleSelection: caps.noiseScheduleSelection,
    transparency: caps.transparency,
    fixedMedium: isMediumEffortModel(model),
    tokenLimit: promptTokenLimit(sent)
  }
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
    check(integer(a.count, 1, 20), 'count는 1~20입니다.')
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
  const verify = unchanged(() => usePrompt.getState(), () => useSource.getState())
  await ask(
    '메인 입력·생성 설정 변경 · 빈 문자열은 지우기\n' +
      (lines.length ? lines.join('\n') : '(값이 지금과 같습니다)') +
      (notes.length ? '\n\n' + notes.join('\n') : '')
  )
  requireIdle()
  verify()
  // 앱에서 되돌릴 수 있게 바꾸기 전 것을 잡아 둔다 (가변·시드 포함)
  rememberForUndo(snapshotOf(p, true))
  usePrompt.setState({
    ...texts,
    ...(count !== undefined ? { count } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(change ? { params: change.params } : {})
  })
  toastPromptReplaced('AI가 메인 입력을 바꿨습니다', true)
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
        defaults: generationDefaultsForModel(m.value),
        caps: capsView(m.value)
      })),
      samplers: SAMPLERS.map((x) => ({ value: x.value, label: x.label })),
      noiseSchedules: NOISE_SCHEDULES.map((x) => ({ value: x.value, label: x.label })),
      ucPresets: UC_PRESET_OPTIONS.map((o) => ({
        value: Object.keys(UC_PRESET_NAMES).find((k) => UC_PRESET_NAMES[k as keyof typeof UC_PRESET_NAMES] === o.value),
        label: o.label
      })),
      limits: {
        count: { min: 1, max: 20 },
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

/** 승인 창 요약에 쓰는 프롬프트 칸 이름 */
export function promptFieldsSummary(t: Partial<Record<string, string>>): string {
  return Object.entries(t)
    .map(([k, v]) => `${TEXT_LABEL[k as (typeof TEXT_KEYS)[number]] ?? k}: ${short(v ?? '')}`)
    .join('\n')
}
