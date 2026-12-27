// 앱(src/nai/constants.ts)의 목록과 같아야 한다 — tests/mcp-tools.test.ts가 맞는지 본다. zod 없이 읽히게 따로 둔다
export const MODELS = [
  'nai-diffusion-4-5-full',
  'nai-diffusion-4-5-curated',
  'nai-diffusion-4-full',
  'nai-diffusion-4-curated-preview',
  'nai-diffusion-5-full',
  'nai-diffusion-5-full-medium',
  'nai-diffusion-5-curated'
]
export const SAMPLERS = [
  'k_euler_ancestral',
  'k_euler',
  'k_dpmpp_2s_ancestral',
  'k_dpmpp_2m_sde',
  'k_dpmpp_2m',
  'k_dpmpp_sde',
  'ddim_v3'
]
export const NOISE_SCHEDULES = ['karras', 'native', 'exponential', 'polyexponential']
export const UC_PRESETS = ['heavy', 'light', 'human_focus', 'none']
export const REF_TYPES = ['character&style', 'character', 'style', 'costume']
