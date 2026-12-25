/// <reference types="node" />
/**
 * 외부 NovelAI PNG의 설정 불러오기 — Source(`<모델 이름> <해시>`) 해시로 모델 찾기(모르는 해시는 버전만 추정),
 * 네거티브만 불러와도 그림의 UC 프리셋을 함께 넣어 보내는 UC가 그림과 같게.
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
})

// 서버 렌더링은 스토어의 처음 상태를 읽는다 — 시험에서는 훅이 지금 상태를 읽게 한다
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

import { renderToString } from 'react-dom/server'
import { ImportSheet } from '../src/components/ImportSheet'
import { applyImport, availableParts, defaultParts, fromMetadata, importLoses } from '../src/lib/apply'
import { modelFromSource, readImageSettings } from '../src/lib/metadata'
import { mergeUcPreset, UC_PRESETS_V45_FULL } from '../src/nai/presets'
import { useImporter } from '../src/stores/importer'
import { usePrompt, type Params } from '../src/stores/prompt'

function png(texts: Record<string, string>): Blob {
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length)
    new DataView(out.buffer).setUint32(0, data.length)
    out.set(new TextEncoder().encode(type), 4)
    out.set(data, 8)
    return out // CRC는 읽는 쪽이 보지 않는다
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', new Uint8Array(13)),
    ...Object.entries(texts).map(([k, v]) => chunk('tEXt', new TextEncoder().encode(`${k}\0${v}`))),
    chunk('IEND', new Uint8Array(0))
  ]
  return new Blob(parts as BlobPart[], { type: 'image/png' })
}

const comment = (c: Record<string, unknown> = {}): string =>
  JSON.stringify({ prompt: '1girl', uc: 'lowres', steps: 23, scale: 7, width: 832, height: 1216, ...c })

const PARAMS: Params = {
  model: 'nai-diffusion-4-5-full',
  width: 832,
  height: 1216,
  steps: 28,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  variety: false,
  qualityToggle: true,
  ucPreset: 4,
  transparentBackground: false
}

describe('Source 해시 → 모델', () => {
  it('확인된 해시는 변형까지 정확히', () => {
    expect(modelFromSource('NovelAI Diffusion V4.5 C02D4F98')).toEqual({ model: 'nai-diffusion-4-5-curated', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V4.5 4BDE2A90')).toEqual({ model: 'nai-diffusion-4-5-full', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V4.5 1229B44F')).toEqual({ model: 'nai-diffusion-4-5-full', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V4 7ABFFA2A')).toEqual({ model: 'nai-diffusion-4-curated-preview', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V4 37442FCA')).toEqual({ model: 'nai-diffusion-4-full', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V5 0ADF9AB7')).toEqual({ model: 'nai-diffusion-5-full', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V5 DB276663')).toEqual({ model: 'nai-diffusion-5-curated', guessed: false })
    expect(modelFromSource('NovelAI Diffusion V5 70AB5786')).toEqual({ model: 'nai-diffusion-5-full-medium', guessed: false })
  })

  it('모르는 해시는 버전만 맞춰 추정, 버전도 모르면 없음', () => {
    expect(modelFromSource('NovelAI Diffusion V5 ABCDEF01')).toEqual({ model: 'nai-diffusion-5-full', guessed: true })
    expect(modelFromSource('NovelAI Diffusion V4.5 ABCDEF01')).toEqual({ model: 'nai-diffusion-4-5-full', guessed: true })
    expect(modelFromSource('NovelAI Diffusion V4 ABCDEF01')).toEqual({ model: 'nai-diffusion-4-full', guessed: true })
    expect(modelFromSource('Stable Diffusion XL 7BCCAA2C')).toBeUndefined()
    expect(modelFromSource('')).toBeUndefined()
  })

  it('V4.5 Curated 그림은 Curated로, 바이브 모델과도 맞음', async () => {
    const m = await readImageSettings(png({ Comment: comment(), Source: 'NovelAI Diffusion V4.5 C02D4F98' }))
    expect(m?.model).toBe('nai-diffusion-4-5-curated')
    expect(m?.vibeModel).toBe('nai-diffusion-4-5-curated')
    expect(m?.modelGuessed).toBeUndefined()
    const full = await readImageSettings(png({ Comment: comment(), Source: 'NovelAI Diffusion V4.5 4BDE2A90' }))
    expect(full?.vibeModel).toBe('nai-diffusion-4-5-full')
  })

  it('V5 그림도 모델 항목이 생기고 기본으로 체크됨', async () => {
    const m = await readImageSettings(png({ Comment: comment(), Source: 'NovelAI Diffusion V5 0ADF9AB7' }))
    const data = fromMetadata(m!)
    expect(data.params.model).toBe('nai-diffusion-5-full')
    expect(availableParts(data)).toContain('model')
    expect(defaultParts(data, []).has('model')).toBe(true)
  })

  it('추정한 모델은 기본으로 체크하지 않고, 시트에 추정이라고 적음', async () => {
    const m = await readImageSettings(png({ Comment: comment(), Source: 'NovelAI Diffusion V5 12345678' }))
    const data = fromMetadata(m!)
    expect(data.modelGuessed).toBe(true)
    expect(availableParts(data)).toContain('model')
    expect(defaultParts(data, []).has('model')).toBe(false)
    usePrompt.setState({ params: { ...PARAMS } })
    useImporter.getState().open(data, '그림')
    const html = renderToString(<ImportSheet />).replace(/<!-- -->/g, '')
    expect(html).toContain('V5 Full (추정')
    expect(html).toMatch(/role="checkbox" aria-checked="false"[^>]*>(?:(?!role="checkbox").)*V5 Full \(추정/)
    useImporter.getState().close()
  })
})

describe('네거티브만 불러오기', () => {
  beforeEach(() => {
    usePrompt.setState({ base: '', additional: '', detail: '', negative: '', params: { ...PARAMS }, presets: [], activePresetId: null })
  })

  it('퀄리티 항목을 꺼도 그림의 UC 프리셋을 함께 넣어 보내는 UC가 그림과 같음', async () => {
    const uc = `${UC_PRESETS_V45_FULL[0]}, bad hands`
    const m = await readImageSettings(png({ Comment: comment({ uc }), Source: 'NovelAI Diffusion V4.5 4BDE2A90' }))
    const data = fromMetadata(m!)
    expect(data.negative).toBe('bad hands')
    applyImport(data, new Set(['negative']), null)
    const s = usePrompt.getState()
    expect(s.negative).toBe('bad hands')
    expect(s.params.ucPreset).toBe(0)
    expect(mergeUcPreset(s.negative, s.params.ucPreset)).toBe(uc)
    // 퀄리티 태그 켬/끔은 그대로
    expect(s.params.qualityToggle).toBe(true)
  })

  it('프리셋이 바뀌면 저장하지 않은 생성 설정 경고에도 들어감', async () => {
    const m = await readImageSettings(png({ Comment: comment({ uc: `${UC_PRESETS_V45_FULL[0]}, bad hands` }) }))
    const data = fromMetadata(m!)
    const preset = { id: 1, name: 'A', base: '', detail: '', negative: '', params: { ...PARAMS } }
    const edited = { ...usePrompt.getState(), presets: [preset], activePresetId: 1, params: { ...PARAMS, steps: 40 } }
    expect(importLoses(data, new Set(['negative']), edited)).toEqual(['생성 설정'])
    // 프리셋이 같으면 생성 설정은 그대로
    const same = fromMetadata((await readImageSettings(png({ Comment: comment({ uc: 'bad hands' }) })))!)
    expect(importLoses(same, new Set(['negative']), edited)).toEqual([])
  })
})
