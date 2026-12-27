/**
 * MCP 서버(mcp/tools)가 받는 값 목록이 앱의 목록과 같은지 — 앱에 모델·샘플러가 늘면 서버 쪽도 같이 고쳐야 한다.
 */
import { describe, expect, it } from 'vitest'
import { MODELS, NOISE_SCHEDULES, SAMPLERS, UC_PRESET_OPTIONS } from '../src/nai/constants'
import { UC_PRESET_NAMES } from '../src/mcpParams'
import * as enums from '../mcp/tools/enums.mjs'

describe('MCP 도구 목록', () => {
  it('모델·샘플러·노이즈 스케줄이 앱과 같다', () => {
    expect(enums.MODELS).toEqual(MODELS.map((m) => m.value))
    expect(enums.SAMPLERS).toEqual(SAMPLERS.map((m) => m.value))
    expect(enums.NOISE_SCHEDULES).toEqual(NOISE_SCHEDULES.map((m) => m.value))
  })

  it('UC 프리셋 이름이 앱의 UC 프리셋 번호와 하나씩 맞는다', () => {
    expect([...enums.UC_PRESETS].sort()).toEqual(Object.keys(UC_PRESET_NAMES).sort())
    expect(Object.values(UC_PRESET_NAMES).sort()).toEqual(UC_PRESET_OPTIONS.map((o) => o.value).sort())
  })
})
