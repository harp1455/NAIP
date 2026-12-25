/**
 * i2i·인페인트 소스로 생성할 때 — 칠한 곳이 너무 작은 마스크는 보내기 전에 멈추기, 씬 탭에 소스를 쓴다는 줄,
 * 대기열 배치의 바이브 인코딩. 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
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

interface Call {
  request: { model: string; width: number; height: number }
  opts: { i2i?: { maskBase64?: string; strength: number }; vibes?: { encodedVibeBase64: string }[] }
}
const calls: Call[] = []
const encodes: string[] = []
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  return {
    ...actual,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(async (_t: string, _image: string, info: number) => {
      encodes.push(String(info))
      return 'NEW'
    }),
    generateImageStream: vi.fn(),
    generateImage: vi.fn(async (_t: string, request: Call['request'], opts: Call['opts']) => {
      calls.push({ request, opts })
      return {
        image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
        payload: { input: '', parameters: { negative_prompt: '' } },
        stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
      }
    })
  }
})
const normalized = vi.hoisted(() => ({ value: 'MASK' as string | null }))
const resize = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => 'SRC'))
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => normalized.value,
  processCharRefImage: async () => '',
  processCharRefImageV5: async () => '',
  resizeToPngBase64: resize,
  blobToBase64: async () => '',
  toPngBase64: async () => ({ base64: '', width: 1, height: 1 }),
  pngDataUrl: (b: string) => `data:image/png;base64,${b}`,
  pickImageFiles: async () => [],
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))
vi.mock('../src/lib/tokens', () => ({
  countPromptTokens: vi.fn(async (_model: string, texts: readonly string[]) => ({ each: texts.map(() => 0), total: 1 })),
  useTokenCount: () => null
}))

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { buildRequest, useGeneration, type Batch } from '../src/stores/generation'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useScenes } from '../src/stores/scenes'
import { useSource } from '../src/stores/source'
import { useRefs, vibeKey, type Vibe } from '../src/stores/refs'
import { useTokenWarn } from '../src/stores/tokenWarn'
import { fragmentLibrary, fragmentSourceFrom } from '../src/stores/fragments'
import { snapshotCastPlan } from '../src/stores/characters'
import { ScenePane } from '../src/components/ScenePane'

const V45 = 'nai-diffusion-4-5-full'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 500 && useGeneration.getState().running; i++) await sleep(10)
  expect(useGeneration.getState().running).toBe(false)
}

beforeEach(async () => {
  calls.length = 0
  encodes.length = 0
  resize.mockClear()
  normalized.value = 'MASK'
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useSettings.setState({
    token: 'pst-test',
    autoSave: false,
    background: false,
    keepAwake: false,
    vibrate: false,
    streaming: false,
    historyLimit: 0,
    delayMin: 0,
    delayMax: 0,
    subscription: null
  })
  usePrompt.setState({ base: '1girl', count: 1, seed: '', params: withParamDefaults({ model: V45, width: 832, height: 1216 }) })
  useScenes.setState({ scenes: [], folders: [] })
  useSource.setState({ image: null, mask: null, width: 0, height: 0, strength: 0.7, noise: 0, originId: null })
  useRefs.setState({ vibes: [], charRefs: [] })
  useTokenWarn.setState({ off: false, pending: null })
  useGeneration.setState({ error: null })
  await useHistory.getState().init()
})

describe('a mask that normalizes to nothing stops before sending', () => {
  it('does not silently send a whole-picture i2i', async () => {
    useSource.setState({ image: 'SRC', mask: 'data:image/png;base64,TINY', width: 832, height: 1216, strength: 1 })
    normalized.value = null
    await useGeneration.getState().start()
    await idle()
    // 고치기 전: action=img2img, 인페인트 모델이 아닌 채 그림 전체를 다시 그렸다
    expect(calls).toHaveLength(0)
    expect(useGeneration.getState().error).toContain('너무 작아')
  })

  it('a real mask still goes to the inpainting model', async () => {
    useSource.setState({ image: 'SRC', mask: 'data:image/png;base64,M', width: 832, height: 1216, strength: 1 })
    await useGeneration.getState().start()
    await idle()
    expect(calls).toHaveLength(1)
    expect(calls[0].request.model).toBe('nai-diffusion-4-5-full-inpainting')
    expect(calls[0].opts.i2i).toMatchObject({ maskBase64: 'MASK', strength: 1 })
  })
})

describe('a transparent source is sent on white unless the batch keeps a transparent background', () => {
  it('asks for an opaque source for an ordinary i2i', async () => {
    useSource.setState({ image: 'SRC', mask: null, width: 832, height: 1216 })
    await useGeneration.getState().start()
    await idle()
    expect(calls).toHaveLength(1)
    // 고치기 전: 옵션 없이 캔버스로 다시 만들어 투명한 곳이 (0,0,0,0) 검정으로 갔다
    expect(resize.mock.calls[0].slice(1)).toEqual([832, 1216, { opaque: true }])
  })

  it('a V5 transparent-background i2i keeps the alpha', async () => {
    usePrompt.getState().patchParams({ model: 'nai-diffusion-5-full', transparentBackground: true })
    useSource.setState({ image: 'SRC', mask: null, width: 832, height: 1216 })
    await useGeneration.getState().start()
    await idle()
    expect(calls).toHaveLength(1)
    expect(resize.mock.calls[0][3]).toEqual({ opaque: false })
  })

  it('the switch does nothing on a model that cannot send a transparent background', async () => {
    usePrompt.getState().patchParams({ transparentBackground: true })
    useSource.setState({ image: 'SRC', mask: null, width: 832, height: 1216 })
    await useGeneration.getState().start()
    await idle()
    expect(resize.mock.calls[0][3]).toEqual({ opaque: true })
  })
})

describe('the scene tab shows that scenes use the i2i source', () => {
  // 서버 렌더는 스토어의 처음 상태를 읽는다 — 그리는 동안 지금 소스·해상도를 거기에 둔다
  const html = (): string => {
    const source = useSource.getInitialState()
    const prompt = usePrompt.getInitialState()
    const kept = { source: { ...source }, params: prompt.params }
    Object.assign(source, useSource.getState())
    prompt.params = usePrompt.getState().params
    try {
      return renderToString(createElement(ScenePane, { bar: () => null })).replace(/<!-- -->/g, '')
    } finally {
      Object.assign(source, kept.source)
      prompt.params = kept.params
    }
  }

  it('nothing without a source', () => {
    expect(html()).not.toContain('소스를 씁니다')
  })

  it('names inpaint and the size that replaces scene sizes', () => {
    useSource.setState({ image: 'SRC', mask: 'data:image/png;base64,M', width: 832, height: 1216 })
    const out = html()
    // 고치기 전: 씬 탭에는 소스가 있다는 표시가 없었다
    expect(out).toContain('모든 씬에 인페인트 소스를 씁니다')
    expect(out).toContain('씬 해상도 대신 832×1216')
    expect(out).toContain('빼기')
    useSource.setState({ mask: null })
    expect(html()).toContain('모든 씬에 i2i 소스를 씁니다')
  })
})

describe('a queued batch keeps the vibe encoding it was queued with', () => {
  it('uses the snapshot encoding when the live vibe no longer has it', async () => {
    const key = vibeKey(V45, 0.7)
    const vibe: Vibe = { id: 77, name: 'v', image: 'IMG', thumb: '', strength: 0.6, infoExtracted: 0.7, enabled: true, encodings: { [key]: 'OLD' } }
    // 넣은 뒤 다른 값을 인코딩하며 이 값의 인코딩이 정리된 바이브
    useRefs.setState({ vibes: [{ ...vibe, encodings: {} }] })
    const lib = fragmentLibrary()
    const prompt = usePrompt.getState()
    const batch: Batch = {
      id: 9001,
      label: 'queued',
      base: buildRequest(0),
      snap: { base: prompt.base, additional: '', detail: '', negative: '', params: { ...prompt.params }, chars: [] },
      fixedSeed: null,
      source: { image: null, mask: null, strength: 0.7, noise: 0, originId: null },
      vibes: [vibe],
      charRefs: [],
      fragmentLib: lib,
      fragments: fragmentSourceFrom(lib),
      plan: [{ offset: 0 }],
      verbatim: false,
      cast: snapshotCastPlan(),
      continueSequence: false
    }
    await useGeneration.getState().enqueueBatches([batch])
    await idle()
    // 고치기 전: 지금 바이브만 보고 다시 인코딩(2 Anlas)했다
    expect(encodes).toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0].opts.vibes?.[0].encodedVibeBase64).toBe('OLD')
  })
})
