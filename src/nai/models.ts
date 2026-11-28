export const NAI_V5_CURATED = 'nai-diffusion-5-curated'
export const NAI_V5_FULL = 'nai-diffusion-5-full'
/**
 * V5 Full의 Effort "Medium" — 요청 플래그가 아니라 별도 증류 모델이다.
 * (2026-10-08 공지, 같은 날 novelai.net 번들에서 확인: `naiDiffusionV5FullMedium`)
 */
export const NAI_V5_FULL_MEDIUM = 'nai-diffusion-5-full-medium'

export function isV5Model(model: string): boolean {
  return model.startsWith('nai-diffusion-5-')
}

/** V5 Full 계열 (High·Medium, 인페인트 포함) — Qwen 1471 토큰·nsfw UC 규칙을 공유한다. */
export function isV5FullModel(model: string): boolean {
  return (
    model === NAI_V5_FULL ||
    model === `${NAI_V5_FULL}-inpainting` ||
    model === NAI_V5_FULL_MEDIUM ||
    model === `${NAI_V5_FULL_MEDIUM}-inpainting`
  )
}

export function inpaintingModelFor(model: string): string {
  if (model === NAI_V5_CURATED) return 'nai-diffusion-4-5-curated-inpainting'
  if (model === NAI_V5_FULL) return `${NAI_V5_FULL}-inpainting`
  if (model === NAI_V5_FULL_MEDIUM) return `${NAI_V5_FULL_MEDIUM}-inpainting`
  return model.includes('inpainting') ? model : `${model}-inpainting`
}

export type GenerationEffort = 'medium' | 'high'

/** Effort 토글이 있는 모델인지 (V5 Full, 어느 effort든) */
export function hasEffortToggle(model: string): boolean {
  return model === NAI_V5_FULL || model === NAI_V5_FULL_MEDIUM
}

/** Medium effort 모델인지 (생성·인페인트) */
export function isMediumEffortModel(model: string): boolean {
  return model === NAI_V5_FULL_MEDIUM || model === `${NAI_V5_FULL_MEDIUM}-inpainting`
}

export function effortOf(model: string): GenerationEffort {
  return isMediumEffortModel(model) ? 'medium' : 'high'
}

/** 토글이 있는 모델이면 해당 effort의 모델 id로, 아니면 그대로. */
export function withEffort(model: string, effort: GenerationEffort): string {
  if (!hasEffortToggle(model)) return model
  return effort === 'medium' ? NAI_V5_FULL_MEDIUM : NAI_V5_FULL
}

/** 모델 선택 UI용 — Medium도 "V5 Full"로 보인다 (effort는 별도 토글). */
export function baseModelForSelect(model: string): string {
  return model === NAI_V5_FULL_MEDIUM ? NAI_V5_FULL : model
}

/**
 * Medium이 고정하는 설정 (웹 모델 테이블의 `fixedSettings`).
 * 웹 요청 준비 단계는 여기에 더해 사용자 UC를 비우고(캐릭터 UC 포함) Heavy 프리셋 텍스트만 보내며,
 * 모델에 cfgRescale 기능이 없어 `cfg_rescale` 필드 자체를 지운다.
 * 사용자의 High 설정(steps 등)은 요청 객체에 그대로 두고 전송 시에만 덮어쓴다.
 */
export const MEDIUM_EFFORT_FIXED = {
  steps: 14,
  sampler: 'k_euler_ancestral',
  /** NAIS3 UcPresetIndex 0 = Heavy */
  ucPreset: 0
} as const

/** 실제로 서버에 보내질 steps (Medium은 14 고정) */
export function effectiveSteps(model: string, steps: number): number {
  return isMediumEffortModel(model) ? MEDIUM_EFFORT_FIXED.steps : steps
}

export interface NaiModelCapabilities {
  vibes: boolean
  /** 정밀(캐릭터) 레퍼런스 — V4.5 계열과 V5 Full·Curated. V4와 V5 Medium은 지원하지 않는다 */
  characterReferences: boolean
  /** 레퍼런스 Fidelity 지원 — 없으면(V5) secondary strength는 항상 0 */
  referenceFidelity: boolean
  /** 레퍼런스 Strength 상한 (V4.5 = 1, V5 = 5) */
  referenceStrengthMax: number
  /** 레퍼런스 종류 "의상"과 "같은 의상 선호" 지원 (V5) */
  outfitReference: boolean
  /** 보낼 때 레퍼런스 이미지 손질 — letterbox = 검정 여백 캔버스(V4.5), bucket = V5 크기 표에 맞춰 잘라 냄 */
  referencePreprocess: 'letterbox' | 'bucket'
  /** 인페인트 요청에도 레퍼런스를 실을 수 있는가 (V5는 아직 불가) */
  referenceWithInpaint: boolean
  variety: boolean
  noiseScheduleSelection: boolean
  transparency: boolean
  maxCharacters: number
}

export function modelCapabilities(model: string): NaiModelCapabilities {
  if (isV5Model(model)) {
    return {
      vibes: false,
      // 2026-11-24: V5 Full(High)·Curated에 정밀 레퍼런스 개방. Medium은 웹도 "needs High effort"로 막는다
      characterReferences: !isMediumEffortModel(model),
      referenceFidelity: false,
      referenceStrengthMax: 5,
      outfitReference: true,
      referencePreprocess: 'bucket',
      referenceWithInpaint: false,
      variety: false,
      noiseScheduleSelection: false,
      transparency: true,
      maxCharacters: 32
    }
  }
  return {
    vibes: true,
    characterReferences: model.includes('nai-diffusion-4-5'),
    referenceFidelity: true,
    referenceStrengthMax: 1,
    outfitReference: false,
    referencePreprocess: 'letterbox',
    referenceWithInpaint: true,
    variety: true,
    noiseScheduleSelection: true,
    transparency: false,
    maxCharacters: 6
  }
}

/**
 * 배경 투명(straight_alpha)이 실제로 실리는지 — V5 계열만. 인페인트면 실제로 보낼 인페인트 모델 기준
 * (V5 Curated 인페인트는 V4.5 Curated 인페인트 모델로 가서 실리지 않는다)
 */
export function sendsTransparentBackground(model: string, inpaint = false): boolean {
  return modelCapabilities(sentModelFor(model, inpaint)).transparency
}

/**
 * 실제로 요청할 모델 — 인페인트면 그 모델의 인페인트 버전 (V5 Curated 인페인트는 V4.5 Curated 인페인트 모델).
 * 레퍼런스 규칙·캐릭터 위치·비용은 화면에서 고른 모델이 아니라 이것을 따른다
 */
export function sentModelFor(model: string, inpaint = false): string {
  return inpaint ? inpaintingModelFor(model) : model
}

/**
 * 화면이 이 모델에서 감추는 설정은 기본값으로 보낸다. V5 화면은 Variety+·노이즈 스케줄을 보여 주지 않는데,
 * V5 Curated 인페인트는 V4.5 인페인트 모델로 가서 감춰진 예전 값(V4.5에서 켠 Variety+ 등)이 실리던 것을 막는다
 */
export function hiddenParamsFor(screenModel: string): { variety?: false; noiseSchedule?: 'karras' } {
  const caps = modelCapabilities(screenModel)
  return {
    ...(caps.variety ? {} : { variety: false as const }),
    ...(caps.noiseScheduleSelection ? {} : { noiseSchedule: 'karras' as const })
  }
}

export function canEnableAnotherCharacter(model: string, enabledCount: number): boolean {
  return enabledCount < modelCapabilities(model).maxCharacters
}

export function generationDefaultsForModel(model: string): {
  steps: number
  cfgScale: number
  sampler: string
  noiseSchedule: string
  variety: boolean
} {
  return isV5Model(model)
    ? {
        steps: 23,
        cfgScale: 7,
        sampler: 'k_euler_ancestral',
        noiseSchedule: 'karras',
        variety: false
      }
    : {
        steps: 28,
        cfgScale: 5,
        sampler: 'k_euler_ancestral',
        noiseSchedule: 'karras',
        variety: false
      }
}

/** Current NovelAI web limits: Qwen for V5, T5 for V4/V4.5. */
export function promptTokenLimit(model: string): number {
  if (isV5FullModel(model)) return 1471
  if (isV5Model(model)) return 703
  return 512
}
