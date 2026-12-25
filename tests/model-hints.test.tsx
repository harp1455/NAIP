/// <reference types="node" />
/**
 * 지금 모델이 화면에 보이는지 — 생성 줄의 생성 설정 단추에 짧은 모델 이름, V5에서 연 바이브 창의 안내.
 * 서버 렌더링한 HTML로 본다 (브라우저 없이).
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

// 서버 렌더링은 스토어의 처음 상태를 읽는다 — 시험에서는 훅이 지금 상태를 읽게 한다 (구독은 필요 없다)
vi.mock('zustand', async () => {
  const actual = await vi.importActual<typeof import('zustand')>('zustand')
  type Init = import('zustand').StateCreator<unknown>
  const make = (init: Init): unknown => {
    const api = actual.createStore<unknown>()(init)
    const hook = (selector: (s: unknown) => unknown = (s) => s): unknown => selector(api.getState())
    return Object.assign(hook, api)
  }
  return { ...actual, create: (init?: Init) => (init ? make(init) : make) }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => '',
  normalizeInpaintMask: async () => null,
  processCharRefImage: async () => '',
  processCharRefImageV5: async () => '',
  resizeToPngBase64: async () => '',
  blobToBase64: async () => '',
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  pickImageFiles: async () => [],
  scrubAlpha: () => {}
}))

import { renderToString } from 'react-dom/server'
import { GenerateBar } from '../src/components/GenerateBar'
import { ParamsButton, shortModelName } from '../src/components/ParamsSheet'
import { VibeSheet } from '../src/components/RefSheets'
import { MODELS } from '../src/nai/constants'
import { usePrompt } from '../src/stores/prompt'
import { useRefs, type Vibe } from '../src/stores/refs'

const setModel = (model: string): void => {
  usePrompt.setState({ params: { ...usePrompt.getState().params, model } })
}
const text = (html: string): string => html.replace(/<!-- -->/g, '')

describe('생성 줄에 지금 모델', () => {
  it('모델마다 짧은 이름 (Full·Curated는 첫 글자, V5 Full Medium은 V5 M)', () => {
    expect(Object.fromEntries(MODELS.map((m) => [m.value, shortModelName(m.value)]))).toEqual({
      'nai-diffusion-4-5-full': 'V4.5 F',
      'nai-diffusion-4-5-curated': 'V4.5 C',
      'nai-diffusion-4-full': 'V4 F',
      'nai-diffusion-4-curated-preview': 'V4 C',
      'nai-diffusion-5-full': 'V5 F',
      'nai-diffusion-5-full-medium': 'V5 M',
      'nai-diffusion-5-curated': 'V5 C'
    })
  })

  it('생성 설정 단추가 모델을 보이고, 읽어 주는 이름에는 전체 이름', () => {
    setModel('nai-diffusion-5-curated')
    const html = text(renderToString(<ParamsButton onClick={() => {}} />))
    expect(html).toContain('>V5 C</span>')
    expect(html).toContain('aria-label="생성 설정 · V5 Curated"')
  })

  it('프롬프트 탭·씬 탭의 생성 줄 둘 다 모델이 보인다', () => {
    setModel('nai-diffusion-4-5-full')
    const prompt = text(renderToString(<GenerateBar openParams={() => {}} />))
    expect(prompt).toContain('aria-label="생성 설정 · V4.5 Full"')
    expect(prompt).toContain('>V4.5 F</span>')
    setModel('nai-diffusion-5-full-medium')
    const scene = text(renderToString(<GenerateBar openParams={() => {}} scene={{ ids: [1], count: 2, cost: 0 }} />))
    expect(scene).toContain('aria-label="생성 설정 · V5 Full (Medium)"')
    expect(scene).toContain('>V5 M</span>')
  })
})

describe('V5에서 연 바이브 창', () => {
  const vibe: Vibe = { id: 1, name: 'look', thumb: '', image: 'IMG', strength: 0.6, infoExtracted: 1, enabled: true, encodings: {} }

  beforeEach(() => void useRefs.setState({ vibes: [vibe] }))

  it('V5면 맨 위에 보내지 않는다고 알리고, 인코딩 비용을 말하지 않는다', () => {
    setModel('nai-diffusion-5-full')
    const html = text(renderToString(<VibeSheet onClose={() => {}} />))
    expect(html).toContain('V5 모델은 바이브를 보내지 않습니다')
    expect(html).toContain('이 모델에는 보내지 않음')
    expect(html).not.toContain('미인코딩 · 2 Anlas')
  })

  it('V4.5면 안내 없이 평소대로', () => {
    setModel('nai-diffusion-4-5-full')
    const html = text(renderToString(<VibeSheet onClose={() => {}} />))
    expect(html).not.toContain('V5 모델은 바이브를 보내지 않습니다')
    expect(html).toContain('미인코딩 · 2 Anlas')
  })
})
