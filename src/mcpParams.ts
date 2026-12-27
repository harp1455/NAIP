import { RequestError } from './mcpLink'
import { textChange } from './mcpText'
import { MODELS, NOISE_SCHEDULES, SAMPLERS } from './nai/constants'
import type { UcPresetIndex } from './nai/types'
import {
  effectiveSteps,
  generationDefaultsForModel,
  isMediumEffortModel,
  isV5Model,
  MEDIUM_EFFORT_FIXED,
  modelCapabilities,
  sendsTransparentBackground
} from './nai/models'
import { NAI_MAX_GENERATION_PIXELS } from './nai/resolution'
import type { Params } from './stores/prompt'

/** MCP에서 쓰는 UC 프리셋 이름 ↔ 앱 인덱스 (2는 쓰지 않는다) */
export const UC_PRESET_NAMES = { heavy: 0, light: 1, human_focus: 3, none: 4 } as const
export type UcPresetName = keyof typeof UC_PRESET_NAMES

export function ucPresetName(index: UcPresetIndex): UcPresetName {
  const hit = (Object.keys(UC_PRESET_NAMES) as UcPresetName[]).find((k) => UC_PRESET_NAMES[k] === index)
  return hit ?? 'heavy'
}

/** 시드 칸 최대값 (NovelAI 시드는 32비트) */
export const MAX_SEED = 4294967295

/** 생성 설정 칸 — 앱 화면(생성 설정 시트)과 같은 범위 */
export const PARAM_LIMITS = {
  steps: { min: 1, max: 50 },
  cfgScale: { min: 0, max: 10, step: 0.1 },
  cfgRescale: { min: 0, max: 1, step: 0.02 }
} as const

const MODEL_VALUES: readonly string[] = MODELS.map((m) => m.value)
const SAMPLER_VALUES: readonly string[] = SAMPLERS.map((s) => s.value)
const NOISE_VALUES: readonly string[] = NOISE_SCHEDULES.map((n) => n.value)

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new RequestError(reason)
}

const isInt = (x: unknown, min: number, max: number): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max
const isNum = (x: unknown, min: number, max: number): x is number =>
  typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max
const roundTo = (v: number, step: number): number => Math.round(Math.round(v / step) * step * 1000) / 1000

/** 생성 설정에 들어가는 MCP 인수 이름 (set_prompt가 받는 것 중 프롬프트 칸이 아닌 것) */
export const PARAM_KEYS = [
  'model',
  'width',
  'height',
  'steps',
  'cfgScale',
  'cfgRescale',
  'sampler',
  'noiseSchedule',
  'variety',
  'qualityToggle',
  'ucPreset',
  'transparentBackground'
] as const

export interface ParamsChange {
  params: Params
  /** 모델을 V4.5 ↔ V5 로 넘겨 앱이 기본값으로 맞춘 칸 (같은 요청에서 따로 준 칸은 빼고) */
  reset: string[]
}

/**
 * MCP 인수로 바꿀 생성 설정을 만든다 (앱 화면의 모델 고르기·슬라이더와 같은 규칙).
 * 모델을 V4.5 ↔ V5 로 바꾸면 화면처럼 steps·CFG·샘플러를 그 모델 기본값으로 맞춘 뒤, 같은 요청에서 준 값을 덮는다.
 * 화면이 그 모델에서 막아 둔 칸(Medium의 스텝 등, V5의 Variety+·노이즈 스케줄)을 켜려 하면 RequestError.
 * 바꿀 칸이 없으면 null
 */
export function paramsChange(current: Params, a: Record<string, unknown>, inpaint = false): ParamsChange | null {
  const given = PARAM_KEYS.filter((k) => a[k] !== undefined)
  if (!given.length) return null
  let next: Params = { ...current }
  const reset: string[] = []
  if (a.model !== undefined) {
    check(typeof a.model === 'string' && MODEL_VALUES.includes(a.model), 'model은 naip_get_options의 models 값 중 하나로 지정하세요.')
    const crossed = isV5Model(a.model) !== isV5Model(current.model)
    next.model = a.model
    if (crossed) {
      const d = generationDefaultsForModel(a.model)
      next = { ...next, steps: d.steps, cfgScale: d.cfgScale, sampler: d.sampler }
      for (const k of ['steps', 'cfgScale', 'sampler'] as const) if (a[k] === undefined) reset.push(k)
    }
  }
  if (a.width !== undefined || a.height !== undefined) {
    check(
      isInt(a.width, 64, 8192) &&
        isInt(a.height, 64, 8192) &&
        !(a.width % 64 || a.height % 64) &&
        a.width * a.height <= NAI_MAX_GENERATION_PIXELS,
      '가로·세로를 함께, 모두 64 배수로, 총 3 Mi 픽셀(3,145,728) 이하로 지정하세요.'
    )
    next.width = a.width
    next.height = a.height
  }
  if (a.steps !== undefined) {
    check(isInt(a.steps, PARAM_LIMITS.steps.min, PARAM_LIMITS.steps.max), 'steps는 1~50 정수입니다.')
    next.steps = a.steps
  }
  if (a.cfgScale !== undefined) {
    check(isNum(a.cfgScale, PARAM_LIMITS.cfgScale.min, PARAM_LIMITS.cfgScale.max), 'cfgScale은 0~10입니다.')
    next.cfgScale = roundTo(a.cfgScale, PARAM_LIMITS.cfgScale.step)
  }
  if (a.cfgRescale !== undefined) {
    check(isNum(a.cfgRescale, PARAM_LIMITS.cfgRescale.min, PARAM_LIMITS.cfgRescale.max), 'cfgRescale은 0~1입니다.')
    next.cfgRescale = roundTo(a.cfgRescale, PARAM_LIMITS.cfgRescale.step)
  }
  if (a.sampler !== undefined) {
    check(typeof a.sampler === 'string' && SAMPLER_VALUES.includes(a.sampler), 'sampler는 naip_get_options의 samplers 값 중 하나입니다.')
    next.sampler = a.sampler
  }
  if (a.noiseSchedule !== undefined) {
    check(
      typeof a.noiseSchedule === 'string' && NOISE_VALUES.includes(a.noiseSchedule),
      'noiseSchedule은 naip_get_options의 noiseSchedules 값 중 하나입니다.'
    )
    next.noiseSchedule = a.noiseSchedule
  }
  for (const k of ['variety', 'qualityToggle', 'transparentBackground'] as const) {
    if (a[k] === undefined) continue
    check(typeof a[k] === 'boolean', k + '는 true 또는 false입니다.')
    next[k] = a[k]
  }
  if (a.ucPreset !== undefined) {
    // in은 __proto__·constructor 같은 Object 원형 이름도 통과시킨다 — 제 이름만
    check(typeof a.ucPreset === 'string' && Object.hasOwn(UC_PRESET_NAMES, a.ucPreset), 'ucPreset은 heavy, light, human_focus, none 중 하나입니다.')
    next.ucPreset = UC_PRESET_NAMES[a.ucPreset as UcPresetName]
  }
  // 화면이 막아 둔 칸은 켜지 않는다 (끄거나 기본값으로 두는 것은 된다)
  const caps = modelCapabilities(next.model)
  if (isMediumEffortModel(next.model)) {
    const fixed = (['steps', 'sampler', 'ucPreset', 'cfgRescale'] as const).filter((k) => a[k] !== undefined)
    check(!fixed.length, 'V5 Full (Medium)은 스텝 14·Euler Ancestral·UC Heavy로 고정이고 가이던스 리스케일이 없습니다. ' + fixed.join(', ') + '를 빼고 요청하세요.')
  }
  check(!(a.variety === true && !caps.variety), 'Variety+는 V4·V4.5 계열에서만 켤 수 있습니다.')
  check(
    !(a.noiseSchedule !== undefined && !caps.noiseScheduleSelection && a.noiseSchedule !== 'karras'),
    'V5 계열은 노이즈 스케줄을 고를 수 없습니다 (karras로 보냅니다).'
  )
  check(
    !(a.transparentBackground === true && !sendsTransparentBackground(next.model, inpaint)),
    isV5Model(next.model) ? '이 모델의 인페인트에서는 배경 투명을 쓸 수 없습니다.' : '배경 투명은 V5 모델에서만 쓸 수 있습니다.'
  )
  return { params: next, reset }
}

/** 앱이 실제로 보낼 값 (Medium 고정값, V5가 감추는 Variety+·노이즈 스케줄, 배경 투명 가능 여부) */
export function effectiveParams(params: Params, inpaint = false): Record<string, unknown> {
  const caps = modelCapabilities(params.model)
  const medium = isMediumEffortModel(params.model)
  return {
    steps: effectiveSteps(params.model, params.steps),
    sampler: medium ? MEDIUM_EFFORT_FIXED.sampler : params.sampler,
    ucPreset: ucPresetName(medium ? MEDIUM_EFFORT_FIXED.ucPreset : params.ucPreset),
    cfgRescale: medium ? null : params.cfgRescale,
    noiseSchedule: caps.noiseScheduleSelection ? params.noiseSchedule : 'karras',
    variety: caps.variety && params.variety,
    transparentBackground: sendsTransparentBackground(params.model, inpaint) && !!params.transparentBackground
  }
}

/** MCP에 보여 줄 생성 설정 (UC 프리셋은 이름으로) */
export function paramsView(params: Params): Record<string, unknown> {
  return {
    model: params.model,
    modelLabel: MODELS.find((m) => m.value === params.model)?.label ?? params.model,
    width: params.width,
    height: params.height,
    steps: params.steps,
    cfgScale: params.cfgScale,
    cfgRescale: params.cfgRescale,
    sampler: params.sampler,
    noiseSchedule: params.noiseSchedule,
    variety: params.variety,
    qualityToggle: params.qualityToggle,
    ucPreset: ucPresetName(params.ucPreset),
    transparentBackground: !!params.transparentBackground
  }
}

/** 시드 인수 → 앱의 시드 칸 (null = 매 장 무작위). 잘못되면 RequestError */
export function seedField(v: unknown): string {
  if (v === null) return ''
  check(isInt(v, 0, MAX_SEED), 'seed는 0~4294967295 정수, 무작위는 null입니다.')
  return String(v)
}

export function seedView(seed: string): number | null {
  return seed.trim() === '' ? null : Number(seed)
}

/** 바뀌는 칸만 "이전 → 이후"로 (승인 창 요약). 긴 글은 바뀐 곳과 그 둘레를 보인다 */
export function changeLines(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const out: string[] = []
  const show = (v: unknown): string => (typeof v === 'string' ? v : JSON.stringify(v))
  for (const k of Object.keys(after)) {
    if (JSON.stringify(before[k]) === JSON.stringify(after[k])) continue
    const b = before[k] ?? ''
    const a = after[k]
    out.push(`${k}: ` + (typeof b === 'string' && typeof a === 'string' ? textChange(b, a) : `${show(b)} → ${show(a)}`))
  }
  return out
}
