/// <reference types="node" />
/**
 * 위치 판 — NovelAI는 위치 사용이 요청 전체에 하나뿐이라, 한 명이라도 위치를 정하면
 * 정하지 않은 캐릭터는 가운데(0.5, 0.5)로 보내진다. 칩도 'AI 선택'이 아니라 '가운데'로 보여야 한다.
 */
import { describe, expect, it } from 'vitest'
import { renderToString } from 'react-dom/server'
import { createElement } from 'react'
import { PositionCanvas, type PositionedCharacter } from '../src/components/PositionCanvas'
import { buildGenerateImagePayload } from '../src/nai/payload'
import type { GenerationRequest } from '../src/nai/types'

const render = (characters: PositionedCharacter[]): string =>
  renderToString(
    createElement(PositionCanvas, {
      characters,
      width: 832,
      height: 1216,
      model: 'nai-diffusion-4-5-full',
      onChange: () => undefined
    })
  )

describe('위치 판 칩 표시', () => {
  it('아무도 정하지 않으면 모두 AI 선택', () => {
    const html = render([
      { key: 1, name: '도윤', center: null },
      { key: 2, name: '재혁', center: null }
    ])
    expect(html.match(/AI 선택/g)?.length).toBe(2)
    expect(html).not.toContain('가운데로 보냅니다')
  })

  it('한 명만 정하면 나머지는 가운데로 표시하고 알림', () => {
    const html = render([
      { key: 1, name: '도윤', center: { x: 0.1, y: 0.5 } },
      { key: 2, name: '재혁', center: null }
    ])
    expect(html).not.toContain('AI 선택')
    expect(html).toContain('>가운데<')
    expect(html).toContain('정하지 않은 캐릭터는 가운데로 보냅니다')
  })

  it('표시대로 요청에도 가운데 좌표가 간다', () => {
    const req: GenerationRequest = {
      prompt: '2boys',
      negativePrompt: '',
      model: 'nai-diffusion-4-5-full',
      width: 832,
      height: 1216,
      steps: 28,
      cfgScale: 5,
      cfgRescale: 0,
      sampler: 'k_euler_ancestral',
      noiseSchedule: 'karras',
      seed: 1,
      variety: false,
      qualityToggle: false,
      ucPreset: 3,
      characterPrompts: [
        { prompt: 'a', negativePrompt: '', enabled: true, center: { x: 0.1, y: 0.5 } },
        { prompt: 'b', negativePrompt: '', enabled: true }
      ],
      useCoords: true
    }
    const p = buildGenerateImagePayload(req).parameters as { characterPrompts: { center: unknown }[] }
    expect(p.characterPrompts.map((c) => c.center)).toEqual([
      { x: 0.1, y: 0.5 },
      { x: 0.5, y: 0.5 }
    ])
  })
})
