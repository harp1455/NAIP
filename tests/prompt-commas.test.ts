/// <reference types="node" />
/**
 * 칸 끝 쉼표가 빈 태그(", ,")로 보내지지 않는다 — 자동완성은 늘 끝에 ", "를 붙이고, 조각 줄도 쉼표로 끝날 수 있다.
 */
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
})

import { mergePromptParts } from '../src/stores/prompt'
import { fragmentSourceFrom } from '../src/stores/fragments'
import { processWildcards } from '../src/nai/fragments'
import { buildGenerateImagePayload } from '../src/nai/payload'
import type { GenerationRequest } from '../src/nai/types'

const source = fragmentSourceFrom({
  folders: [],
  fragments: [
    { id: 1, name: 'hair', folderId: null, content: 'red hair,' },
    { id: 2, name: 'pose', folderId: null, content: ',\n , standing, ' }
  ]
})

describe('칸 끝 쉼표', () => {
  it('joins the base/additional/detail fields without an empty tag', () => {
    expect(mergePromptParts({ base: '1boy, muscular, beard, ', additional: 'smile', detail: '' })).toBe('1boy, muscular, beard, smile')
    expect(mergePromptParts({ base: '1boy,', additional: ', smile, ', detail: ' , sunset,\n' })).toBe('1boy, smile, sunset')
    expect(mergePromptParts({ base: 'a, b,\n', additional: '', detail: '' })).toBe('a, b')
    expect(mergePromptParts({ base: ', ', additional: 'x', detail: '' })).toBe('x')
    // 칸 안의 줄 끝 쉼표는 그대로 (줄을 나누는 쉼표)
    expect(mergePromptParts({ base: 'a, b,\nc', additional: '', detail: '' })).toBe('a, b,\nc')
  })

  it('fragment lines lose their edge commas; comma-only lines are skipped', () => {
    expect(processWildcards('<hair>, blue eyes', source, () => 0)).toBe('red hair, blue eyes')
    expect(processWildcards('a, <pose>', source, () => 0)).toBe('a, standing')
  })

  it('empty tags in the middle of a line are dropped when sent', () => {
    expect(processWildcards('a, , b', source, () => 0)).toBe('a, b')
    expect(processWildcards('a,,, b', source, () => 0)).toBe('a, b')
    // 줄 끝·줄 앞 쉼표는 다음·앞 줄과 나누는 것일 수 있어 둔다
    expect(processWildcards('a, b,\nc', source, () => 0)).toBe('a, b, \nc')
    expect(processWildcards('a\n, b', source, () => 0)).toBe('a\n, b')
  })

  it('the request sent to NovelAI has no ", ," after autocomplete-style fields', () => {
    const prompt = processWildcards(
      mergePromptParts({ base: '1boy, <hair>, ', additional: 'smile, ', detail: '' }),
      source,
      () => 0
    )
    const req: GenerationRequest = {
      prompt,
      negativePrompt: 'lowres, ',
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
      qualityToggle: true,
      ucPreset: 2,
      characterPrompts: [],
      useCoords: false
    }
    const p = buildGenerateImagePayload(req)
    expect(p.input).toBe('1boy, red hair, smile, very aesthetic, masterpiece, no text')
    expect(p.input).not.toMatch(/,\s*,/)
  })
})
