/**
 * 생성 핵심부 (0.14 generate-core) — 주석 줄, 스트림 오류 재시도, V5 Curated 인페인트, V5 게이지 0%,
 * "보낼 문장 보기"와 토큰 한도 경고. 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { encode as mpEncode } from '@msgpack/msgpack'
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Call {
  request: {
    model: string
    seed: number
    prompt: string
    negativePrompt: string
    variety: boolean
    noiseSchedule: string
    width: number
    height: number
    characterPrompts: { prompt: string; negativePrompt: string; center?: { x: number; y: number } }[]
  }
  opts: { characterReferences?: { referenceType: string; strength: number; fidelity: number; imageBase64?: string }[]; i2i?: { maskBase64?: string } }
}
const calls: Call[] = []
const streamCalls: Call[] = []
let streamError: Error | null = null
const real = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const ok = (request: Call['request']) => ({
    image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
    payload: { input: request.prompt, parameters: { negative_prompt: request.negativePrompt } },
    stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
  })
  return {
    ...actual,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(async (_t: string, request: Call['request'], opts: Call['opts']) => {
      streamCalls.push({ request, opts })
      if (streamError) throw streamError
      return ok(request)
    }),
    generateImage: vi.fn(async (_t: string, request: Call['request'], opts: Call['opts']) => {
      calls.push({ request, opts })
      return ok(request)
    })
  }
})
const charRefImages: string[] = []
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => 'MASK',
  processCharRefImage: async () => {
    charRefImages.push('letterbox')
    return 'LETTERBOX'
  },
  processCharRefImageV5: async () => {
    charRefImages.push('bucket')
    return 'BUCKET'
  },
  resizeToPngBase64: async () => 'SRC',
  blobToBase64: async () => '',
  toPngBase64: async () => ({ base64: '', width: 1, height: 1 }),
  pngDataUrl: (b: string) => `data:image/png;base64,${b}`,
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))
// 토큰 수는 흉내 낸다 (T5 사전·Qwen 워커는 노드에서 읽지 않는다) — 텍스트 길이로 센다
let tokenCounter: (texts: readonly string[]) => number = (texts) => texts.join(' ').split(/[\s,]+/).filter(Boolean).length
vi.mock('../src/lib/tokens', () => ({
  countPromptTokens: vi.fn(async (_model: string, texts: readonly string[]) => ({ each: texts.map(() => 0), total: tokenCounter(texts) })),
  useTokenCount: () => null
}))

import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import {
  composeItem,
  estimateCurrent,
  previewNextSend,
  promptTextsOf,
  tokenOverflow,
  tokenOverflowMessage,
  useGeneration,
  type Batch
} from '../src/stores/generation'
import { appendTagToField, mergePromptParts, usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { useFragments } from '../src/stores/fragments'
import { useFragmentSeq } from '../src/stores/fragmentSeq'
import { useScenes } from '../src/stores/scenes'
import { useSource } from '../src/stores/source'
import { useRefs, type CharRef } from '../src/stores/refs'
import { answerTokenWarn, registerTokenWarnHost, useTokenWarn } from '../src/stores/tokenWarn'
import { buildGenerateImagePayload } from '../src/nai/payload'
import { readImageStream, StreamInterruptedError, StreamServerError } from '../src/nai/stream'
import { referenceBlockReason, referencesForModel } from '../src/nai/reference'
import { hiddenParamsFor, sentModelFor } from '../src/nai/models'
import { isOpusUsageDepleted } from '../src/nai/subscription'
import { fixedSlots } from '../src/nai/cast'
import { estimateContext } from '../src/project/run'
import { useProjects, type Project } from '../src/project'
import type { GenerationRequest, OpusUsageStatus } from '../src/nai/types'

const asRequest = (r: Call['request']): GenerationRequest => r as unknown as GenerationRequest

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => boolean, tries = 500): Promise<void> => {
  for (let i = 0; i < tries && !cond(); i++) await sleep(5)
  expect(cond()).toBe(true)
}
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 500 && useGeneration.getState().running; i++) await sleep(10)
  expect(useGeneration.getState().running).toBe(false)
}

const V45 = 'nai-diffusion-4-5-full'
const V5C = 'nai-diffusion-5-curated'

function ref(id: number, patch: Partial<CharRef> = {}): CharRef {
  return { id, name: `ref${id}`, image: 'IMG', thumb: '', type: 'character&style', strength: 3, fidelity: 0.6, enabled: true, ...patch }
}

async function reset(): Promise<void> {
  calls.length = 0
  streamCalls.length = 0
  streamError = null
  charRefImages.length = 0
  tokenCounter = (texts) => texts.join(' ').split(/[\s,]+/).filter(Boolean).length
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
  usePrompt.setState({
    base: '',
    additional: '',
    detail: '',
    negative: '',
    seed: '',
    count: 1,
    params: withParamDefaults({ model: V45 }),
    presets: [],
    activePresetId: null
  })
  useCharacters.setState({
    characters: [
      { id: 501, name: '민지', folderId: null, base: 'girl, black hair', additional: '', detail: '', negative: 'bad hands', variations: [] },
      { id: 502, name: '하늘', folderId: null, base: 'boy, short hair', additional: '', detail: '', negative: '', variations: [] }
    ],
    slots: [],
    cursors: {}
  })
  useFragments.setState({ folders: [], fragments: [] })
  useFragmentSeq.setState({ next: {}, epoch: 0 })
  useScenes.setState({ scenes: [], folders: [] })
  useSource.setState({ image: null, mask: null, width: 0, height: 0, strength: 0.7, noise: 0, originId: null })
  useRefs.setState({ vibes: [], charRefs: [] })
  useTokenWarn.setState({ off: false, pending: null })
  await useHistory.getState().init()
}

beforeEach(async () => {
  await reset()
})

// ── 1. 주석 줄 ────────────────────────────────────────────────────────────

describe('comment lines do not swallow the next field', () => {
  it('mergePromptParts strips comments per part before joining', () => {
    // 고치기 전: "1girl, solo\n# 작가 메모, smile, sunset" → 보낼 때 주석 줄째 지워져 "1girl, solo"
    expect(mergePromptParts({ base: '1girl, solo\n# 작가 메모', additional: 'smile', detail: 'sunset' })).toBe('1girl, solo, smile, sunset')
    expect(mergePromptParts({ base: '# 전부 주석', additional: '', detail: 'sunset' })).toBe('sunset')
    // 가운데 줄 주석은 그 줄만 빠지고 줄바꿈은 그대로
    expect(mergePromptParts({ base: 'a\n# x\nb', additional: '', detail: '' })).toBe('a\nb')
  })

  it('fragment insertion goes before trailing comment lines, with a comma, so the sent prompt keeps the separator', () => {
    // 예전: '1girl\n# 메모\n<pose>' — 주석을 빼면 '1girl\n<pose>' 로 쉼표 없이 이어졌다
    expect(appendTagToField('1girl\n# 메모', '<pose>')).toBe('1girl, <pose>\n# 메모')
    expect(appendTagToField('1girl, solo,\n# 작가 메모\n\n# 두 번째', '<hair>')).toBe('1girl, solo, <hair>\n# 작가 메모\n\n# 두 번째')
    expect(mergePromptParts({ base: appendTagToField('1girl, solo\n# 작가 메모', '<hair>'), additional: '', detail: '' })).toBe('1girl, solo, <hair>')
    // 가운데 주석은 그대로 두고 끝 줄에
    expect(appendTagToField('a\n# x\nb', '<pose>')).toBe('a\n# x\nb, <pose>')
    expect(appendTagToField('1girl, ', '<pose>')).toBe('1girl, <pose>')
    expect(appendTagToField('', '<pose>')).toBe('<pose>')
    // 주석뿐이면 새 줄에 (앞에 이을 태그가 없다)
    expect(appendTagToField('# 메모,', '<pose>')).toBe('# 메모\n<pose>')
    expect(mergePromptParts({ base: appendTagToField('# 메모', '<pose>'), additional: '', detail: '' })).toBe('<pose>')
  })

  it('the request keeps 가변·디테일 and the sent payload too', async () => {
    usePrompt.setState({ base: '1girl, solo\n# 작가 메모', additional: 'smile', detail: 'sunset', negative: 'lowres\n# 메모' })
    await useGeneration.getState().start()
    await idle()
    expect(calls).toHaveLength(1)
    const req = calls[0].request
    expect(req.prompt).toBe('1girl, solo, smile, sunset')
    const payload = buildGenerateImagePayload(req as never)
    expect(payload.input).toBe('1girl, solo, smile, sunset, very aesthetic, masterpiece, no text')
    // 기록에는 원문(주석 포함)이 남는다
    const meta = useHistory.getState().items[0]
    expect(meta.snap?.base).toBe('1girl, solo\n# 작가 메모')
  })

  it('scene prompt and scene negative survive a comment at the end of the main fields', async () => {
    usePrompt.setState({ base: '1girl\n# 메모', negative: 'lowres\n# 메모' })
    useScenes.setState({ scenes: [{ id: 7, name: '해변', folderId: null, prompt: 'beach, sunset', negative: 'rain', size: null, reserve: 1 }] })
    await useGeneration.getState().start({ scenes: [7] })
    await idle()
    expect(calls).toHaveLength(1)
    expect(calls[0].request.prompt).toBe('1girl, beach, sunset')
    expect(calls[0].request.negativePrompt).toBe('lowres, rain')
  })

  it('a commented-out sequential fragment does not advance the counter', async () => {
    useFragments.setState({ fragments: [{ id: 1, name: 'pose', folderId: null, content: 'standing\nsitting\nlying' }] })
    usePrompt.setState({ base: '1girl, <*pose>\n# old: <*pose>', count: 3 })
    await useGeneration.getState().start()
    await idle()
    // 고치기 전: 주석 속 <*pose>도 차례를 넘겨 standing, lying, sitting (하나씩 건너뜀)
    expect(calls.map((c) => c.request.prompt)).toEqual(['1girl, standing', '1girl, sitting', '1girl, lying'])
  })
})

// ── 2. 스트림 오류 ────────────────────────────────────────────────────────

function streamOf(...frames: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(c) {
      for (const f of frames) c.enqueue(f)
      c.close()
    }
  })
}
function frame(obj: unknown): Uint8Array {
  const body = mpEncode(obj)
  const out = new Uint8Array(4 + body.length)
  new DataView(out.buffer).setUint32(0, body.length)
  out.set(body, 4)
  return out
}
function rawFrame(body: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + body.length)
  new DataView(out.buffer).setUint32(0, body.length)
  out.set(body, 4)
  return out
}

describe('errors after the response started are not retried', () => {
  it('a server error event in the stream is a StreamInterruptedError (StreamServerError)', async () => {
    const err = await readImageStream(streamOf(frame({ event_type: 'intermediate', step_ix: 0 }), frame({ error: 'boom' }))).catch((e) => e)
    expect(err).toBeInstanceOf(StreamServerError)
    expect(err).toBeInstanceOf(StreamInterruptedError)
    expect((err as Error).message).toContain('boom')
  })

  it('an undecodable message is a StreamInterruptedError', async () => {
    const err = await readImageStream(streamOf(rawFrame(new Uint8Array([0xc1, 0xc1, 0xc1])))).catch((e) => e)
    expect(err).toBeInstanceOf(StreamInterruptedError)
  })

  it('a failing preview callback does not fail the image', async () => {
    const img = await readImageStream(
      streamOf(frame({ event_type: 'intermediate', step_ix: 0, image: new Uint8Array([1]) }), frame({ event_type: 'final', image: new Uint8Array([9, 9]) })),
      {
        onProgress: () => {
          throw new Error('preview broke')
        }
      }
    )
    expect([...img]).toEqual([9, 9])
  })

  it('the store sends a mid-stream server error once and marks the image failed', async () => {
    useSettings.setState({ streaming: true })
    streamError = new StreamServerError('NovelAI 스트림 오류: boom')
    usePrompt.setState({ base: '1girl', count: 1 })
    await useGeneration.getState().start()
    await idle()
    // 고치기 전: 일반 Error라 3·6·12초 뒤 세 번 더 보냈다 (4번 과금 위험)
    expect(streamCalls).toHaveLength(1)
    expect(calls).toHaveLength(0)
    expect(useGeneration.getState().failed).toBe(1)
    expect(useGeneration.getState().error).toContain('다시 요청하지 않았습니다')
  })

  describe('zip download after a 200', () => {
    afterEach(() => {
      vi.unstubAllGlobals()
    })
    const req = { ...withParamDefaults({}), prompt: 'a', negativePrompt: '', seed: 1, characterPrompts: [], useCoords: false } as never

    it('a cut download is not retried', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => Promise.reject(new TypeError('network lost')) }))
      )
      const err = await real.generateImage('t', req).catch((e) => e)
      expect(err).toBeInstanceOf(StreamInterruptedError)
    })

    it('a broken zip is not retried', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer })))
      expect(await real.generateImage('t', req).catch((e) => e)).toBeInstanceOf(StreamInterruptedError)
    })

    it('a good zip still works, and an HTTP error is still a retryable NaiHttpError', async () => {
      const zip = new JSZip()
      zip.file('image_0.png', new Uint8Array([7, 7, 7]))
      const body = await zip.generateAsync({ type: 'arraybuffer' })
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, headers: new Headers(), arrayBuffer: async () => body })))
      const ok = await real.generateImage('t', req)
      expect(ok.image.size).toBe(3)
      vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 503, headers: new Headers(), text: async () => 'busy' })))
      const err = await real.generateImage('t', req).catch((e) => e)
      expect(err).toBeInstanceOf(real.NaiHttpError)
      expect(err).not.toBeInstanceOf(StreamInterruptedError)
    })
  })
})

// ── 3. V5 Curated 인페인트 ────────────────────────────────────────────────

describe('V5 Curated inpaint follows the model actually sent', () => {
  it('reference rules use the sent model', () => {
    const refs = [ref(1), ref(2, { type: 'costume' })]
    // V5 Curated 인페인트 → V4.5 Curated 인페인트 모델: 레퍼런스는 가고 의상은 빠진다
    expect(referenceBlockReason(V5C, true)).toBeNull()
    expect(referencesForModel(refs, V5C, true).map((r) => r.id)).toEqual([1])
    // V5 Full·Medium 인페인트는 여전히 막는다
    expect(referenceBlockReason('nai-diffusion-5-full', true)).toContain('V5 Full 인페인트')
    expect(referencesForModel(refs, 'nai-diffusion-5-full', true)).toEqual([])
    expect(referenceBlockReason('nai-diffusion-5-full-medium', true)).toContain('Medium')
    // 인페인트가 아니면 V5 규칙 그대로 (의상 포함)
    expect(referencesForModel(refs, V5C).map((r) => r.id)).toEqual([1, 2])
    expect(sentModelFor(V5C, true)).toBe('nai-diffusion-4-5-curated-inpainting')
    expect(hiddenParamsFor(V5C)).toEqual({ variety: false, noiseSchedule: 'karras' })
    expect(hiddenParamsFor(V45)).toEqual({})
  })

  it('sends references with V4.5 rules and drops hidden Variety+ / noise schedule', async () => {
    usePrompt.setState({ base: '1girl', params: withParamDefaults({ model: V5C, variety: true, noiseSchedule: 'exponential', steps: 23 }) })
    useSource.setState({ image: 'SRC', mask: 'data:image/png;base64,MASK', width: 832, height: 1216 })
    useRefs.setState({ charRefs: [ref(1), ref(2, { type: 'costume' })] })
    useCharacters.setState({ slots: fixedSlots([501, 502], { 501: { x: 0.42, y: 0.42 }, 502: { x: 0.77, y: 0.5 } }) })
    await useGeneration.getState().start()
    await idle()
    expect(calls).toHaveLength(1)
    const { request, opts } = calls[0]
    expect(request.model).toBe('nai-diffusion-4-5-curated-inpainting')
    // 고치기 전: 레퍼런스 없음 (V5 인페인트로 보고 막음)
    expect(opts.characterReferences).toHaveLength(1)
    expect(opts.characterReferences![0]).toMatchObject({ referenceType: 'character&style', strength: 1, fidelity: 0.6, imageBase64: 'LETTERBOX' })
    expect(charRefImages).toEqual(['letterbox'])
    // 화면(V5)에 보이지 않는 예전 값이 실리지 않는다
    expect(request.variety).toBe(false)
    expect(request.noiseSchedule).toBe('karras')
    // 위치는 V4.5 5×5 격자로
    expect(request.characterPrompts.map((c) => c.center)).toEqual([
      { x: 0.5, y: 0.5 },
      { x: 0.7, y: 0.5 }
    ])
    const payload = buildGenerateImagePayload(request as never, opts as never)
    expect(payload.parameters.skip_cfg_above_sigma).toBeNull()
    expect(payload.parameters.noise_schedule).toBe('karras')
    expect(payload.parameters.director_reference_strength_values).toEqual([1])
    expect(payload.parameters.director_reference_secondary_strength_values).toEqual([1 - 0.6])
  })

  it('V5 Full inpaint still sends no references (payload guards it too)', async () => {
    usePrompt.setState({ base: '1girl', params: withParamDefaults({ model: 'nai-diffusion-5-full', steps: 23 }) })
    useSource.setState({ image: 'SRC', mask: 'data:image/png;base64,MASK', width: 832, height: 1216 })
    useRefs.setState({ charRefs: [ref(1)] })
    await useGeneration.getState().start()
    await idle()
    expect(calls[0].request.model).toBe('nai-diffusion-5-full-inpainting')
    expect(calls[0].opts.characterReferences).toBeUndefined()
    const payload = buildGenerateImagePayload({ ...asRequest(calls[0].request), model: 'nai-diffusion-5-full-inpainting' }, {
      i2i: { strength: 1, noise: 0, extraNoiseSeed: 0, colorCorrect: false, imageBase64: 'x', maskBase64: 'm' },
      characterReferences: [{ referenceType: 'character', strength: 1, fidelity: 1, imageBase64: 'r' }]
    })
    expect(payload.parameters.director_reference_images).toBeUndefined()
  })

  it('the cost estimate prices the V4.5 inpaint model and counts the reference', () => {
    useSettings.setState({ subscription: { tier: 'opus', anlasFixed: 0, anlasPurchased: 0 } })
    usePrompt.setState({ params: withParamDefaults({ model: V5C, steps: 23, width: 832, height: 1216 }) })
    useSource.setState({ image: 'SRC', mask: 'M', strength: 1 })
    useRefs.setState({ charRefs: [ref(1)] })
    const est = estimateCurrent()
    // V4.5 인페인트 모델: Opus 무료 범위 → 그림 값 0, 레퍼런스 5 Anlas
    // 고치기 전: V5 값(×1.5)으로 매기고 레퍼런스는 0개로 셌다
    expect(est.generation).toBe(0)
    expect(est.charRef).toBe(5)
    expect(est.usesOpusUsage).toBe(false)
  })
})

// ── 4. V5 게이지 0% ───────────────────────────────────────────────────────

describe('V5 gauge at 0% (not negative) is depleted', () => {
  const usage = (percent: number, purchasedPercent?: number, isNegative = false): OpusUsageStatus =>
    ({ percent, isNegative, timeUntilNextPercent: 600, ...(purchasedPercent !== undefined ? { purchasedPercent } : {}) }) as OpusUsageStatus

  it('isOpusUsageDepleted matches NAIS3', () => {
    expect(isOpusUsageDepleted(usage(0))).toBe(true)
    expect(isOpusUsageDepleted(usage(0, 10))).toBe(false)
    expect(isOpusUsageDepleted(usage(35))).toBe(false)
    expect(isOpusUsageDepleted(usage(35, 0, true))).toBe(true)
  })

  it('the cost chip charges Anlas at 0% and uses the gauge above 0%', () => {
    usePrompt.setState({ count: 10, params: withParamDefaults({ model: 'nai-diffusion-5-full', steps: 23, width: 832, height: 1216 }) })
    useSettings.setState({ subscription: { tier: 'opus', anlasFixed: 0, anlasPurchased: 0, usage: usage(0) } })
    const empty = estimateCurrent()
    // 고치기 전: total 0 · usesOpusUsage true ("V5 게이지")
    expect(empty.total).toBeGreaterThan(0)
    expect(empty.usesOpusUsage).toBe(false)
    useSettings.setState({ subscription: { tier: 'opus', anlasFixed: 0, anlasPurchased: 0, usage: usage(40) } })
    const full = estimateCurrent()
    expect(full.total).toBe(0)
    expect(full.usesOpusUsage).toBe(true)
  })

  it('project estimates use the same rule', () => {
    useSettings.setState({ subscription: { tier: 'opus', anlasFixed: 0, anlasPurchased: 0, usage: usage(0) } })
    useProjects.setState({ projects: [], activeId: null })
    const id = useProjects.getState().create('p')
    const project = useProjects.getState().projects.find((p) => p.id === id) as Project
    expect(estimateContext(project).opusUsageExhausted).toBe(true)
  })
})

// ── 5. 보낼 문장 보기 · 토큰 한도 경고 ────────────────────────────────────

describe('send preview uses the real request builder', () => {
  it('shows the merged prompt, quality tags, UC preset and characters in order', () => {
    usePrompt.setState({ base: '1girl, solo\n# 작가 메모', additional: 'smile', detail: 'sunset', negative: 'blurry\n# 메모' })
    useCharacters.setState({ slots: fixedSlots([501, 502]) })
    const p = previewNextSend(() => 0)
    if (typeof p === 'string') throw new Error(p)
    expect(p.payload.input).toBe('1girl, solo, smile, sunset, very aesthetic, masterpiece, no text')
    expect(String(p.payload.parameters.negative_prompt)).toMatch(/^nsfw, lowres, .*, blurry$/)
    expect(p.chars.map((c) => c.name)).toEqual(['민지', '하늘'])
    expect(promptTextsOf(p.payload)).toEqual([p.payload.input, 'girl, black hair', 'boy, short hair'])
    expect(p.model).toBe(V45)
  })

  it('shows V5 transparent tag and the sent model for V5 Curated inpaint', () => {
    usePrompt.setState({ base: '1girl', params: withParamDefaults({ model: 'nai-diffusion-5-full', transparentBackground: true }) })
    const t = previewNextSend(() => 0)
    if (typeof t === 'string') throw new Error(t)
    expect(t.payload.input).toContain('transparent background')
    usePrompt.setState({ params: withParamDefaults({ model: V5C }) })
    useSource.setState({ image: 'SRC', mask: 'M' })
    const i = previewNextSend(() => 0)
    if (typeof i === 'string') throw new Error(i)
    expect(i.model).toBe('nai-diffusion-4-5-curated-inpainting')
    expect(i.inpaint).toBe(true)
  })

  it('previewing does not use up sequential fragments, and shows the line the next batch will use', async () => {
    useFragments.setState({ fragments: [{ id: 1, name: 'pose', folderId: null, content: 'standing\nsitting' }] })
    usePrompt.setState({ base: '1girl, <*pose>', count: 1 })
    await useGeneration.getState().start()
    await idle()
    // 순차 조각은 배치를 넘어 이어 간다 — 미리보기는 다음 배치가 쓸 줄(sitting)을 보여 주고, 몇 번 봐도 넘기지 않는다
    for (let k = 0; k < 3; k++) {
      const p = previewNextSend(() => 0)
      if (typeof p === 'string') throw new Error(p)
      expect(p.payload.input.startsWith('1girl, sitting')).toBe(true)
    }
    await useGeneration.getState().start()
    await idle()
    expect(calls.map((c) => c.request.prompt)).toEqual(['1girl, standing', '1girl, sitting'])
  })

  it('composeItem gives the same request the store sends', async () => {
    usePrompt.setState({ base: '1girl\n# x', additional: 'smile', seed: '42' })
    await useGeneration.getState().start()
    await idle()
    const p = previewNextSend(() => 0)
    if (typeof p === 'string') throw new Error(p)
    const sent = buildGenerateImagePayload({ ...asRequest(calls[0].request), seed: 0 })
    expect(p.payload.input).toBe(sent.input)
    expect(p.payload.parameters.negative_prompt).toBe(sent.parameters.negative_prompt)
    expect(typeof composeItem).toBe('function')
  })
})

describe('token limit warning', () => {
  const long = Array.from({ length: 600 }, (_, i) => `t${i}`).join(', ')

  it('tokenOverflow compares the sent prompt plus characters with the model limit', async () => {
    usePrompt.setState({ base: long })
    const batch = { ...(await batchOf()) }
    const o = await tokenOverflow(batch, async (_m, texts) => ({ each: [], total: tokenCounter(texts) }))
    expect(o).toMatchObject({ limit: 512 })
    expect(o!.count).toBeGreaterThan(512)
    expect(tokenOverflowMessage(o!)).toBe(`프롬프트가 토큰 한도(512)를 넘어 뒷부분이 잘립니다 (지금 ${o!.count}). 그래도 생성할까요?`)
    usePrompt.setState({ base: '1girl' })
    expect(await tokenOverflow(await batchOf(), async (_m, texts) => ({ each: [], total: tokenCounter(texts) }))).toBeNull()
  })

  it('asks before generating; cancel sends nothing and gives scene reserves back', async () => {
    const unhost = registerTokenWarnHost()
    try {
      usePrompt.setState({ base: long })
      useScenes.setState({ scenes: [{ id: 3, name: '숲', folderId: null, prompt: 'forest', negative: '', size: null, reserve: 2 }] })
      const run = useGeneration.getState().start({ scenes: [3] })
      await until(() => !!useTokenWarn.getState().pending)
      expect(useTokenWarn.getState().pending!.message).toContain('씬 숲')
      answerTokenWarn(false, false)
      await run
      expect(calls).toHaveLength(0)
      expect(useScenes.getState().scenes[0].reserve).toBe(2)
      expect(useGeneration.getState().sceneClaims[3]).toBeUndefined()

      // 그래도 생성 + 다시 묻지 않기
      const again = useGeneration.getState().start()
      await until(() => !!useTokenWarn.getState().pending)
      answerTokenWarn(true, true)
      await again
      await idle()
      expect(calls).toHaveLength(1)
      expect(useTokenWarn.getState().off).toBe(true)

      // 이제 묻지 않는다
      await useGeneration.getState().start()
      await idle()
      expect(calls).toHaveLength(2)
      expect(useTokenWarn.getState().pending).toBeNull()
    } finally {
      unhost()
    }
  })

  it('does not ask for regenerate, resumed or project batches', async () => {
    const unhost = registerTokenWarnHost()
    try {
      usePrompt.setState({ base: long })
      // 대기열에 이미 들어간 배치(프로젝트 등)는 묻지 않는다
      const batch = await batchOf()
      await useGeneration.getState().enqueueBatches([batch])
      await idle()
      expect(calls).toHaveLength(1)
      expect(useTokenWarn.getState().pending).toBeNull()
      // 다시 생성은 묻지 않는다
      const meta = useHistory.getState().items[0]
      await useGeneration.getState().start({ regenerate: meta })
      await idle()
      expect(calls).toHaveLength(2)
      expect(useTokenWarn.getState().pending).toBeNull()
    } finally {
      unhost()
    }
  })

  it('keeps scene reserves while the dialog is open and takes them only after 그래도 생성', async () => {
    // 고치기 전: 묻는 창이 뜨기 전에 예약을 0으로 저장해, 창이 떠 있는 동안 앱이 죽으면 예약 8장이 사라졌다
    const unhost = registerTokenWarnHost()
    try {
      usePrompt.setState({ base: long })
      useScenes.setState({
        scenes: [
          { id: 1, name: '해변', folderId: null, prompt: 'beach', negative: '', size: null, reserve: 5 },
          { id: 2, name: '숲', folderId: null, prompt: 'forest', negative: '', size: null, reserve: 3 }
        ]
      })
      const run = useGeneration.getState().start({ scenes: [1, 2] })
      await until(() => !!useTokenWarn.getState().pending)
      expect(useScenes.getState().scenes.map((x) => x.reserve)).toEqual([5, 3])
      expect(useGeneration.getState().sceneClaims).toEqual({})
      answerTokenWarn(true, false)
      await run
      await idle()
      expect(calls).toHaveLength(8)
      expect(useScenes.getState().scenes.map((x) => x.reserve)).toEqual([0, 0])
      expect(useGeneration.getState().sceneClaims).toEqual({})
    } finally {
      unhost()
    }
  })

  it('takes only what is still reserved when another batch took some while asking', async () => {
    const unhost = registerTokenWarnHost()
    try {
      usePrompt.setState({ base: long })
      useScenes.setState({
        scenes: [
          { id: 1, name: '해변', folderId: null, prompt: 'beach', negative: '', size: null, reserve: 3 },
          { id: 2, name: '숲', folderId: null, prompt: 'forest', negative: '', size: null, reserve: 2 }
        ]
      })
      const run = useGeneration.getState().start({ scenes: [1, 2] })
      await until(() => !!useTokenWarn.getState().pending)
      // 묻는 동안 다른 배치가 해변 2장과 숲 전부를 가져갔다
      useScenes.getState().setReserve(1, 1)
      useScenes.getState().setReserve(2, 0)
      answerTokenWarn(true, false)
      await run
      await idle()
      expect(calls).toHaveLength(1)
      expect(calls[0].request.prompt).toContain('beach')
      expect(useScenes.getState().scenes.map((x) => x.reserve)).toEqual([0, 0])
      expect(useHistory.getState().items[0].sceneName).toBe('해변')

      // 모두 가져가 버렸으면 아무것도 보내지 않고 이유를 알린다
      useScenes.getState().setReserve(2, 2)
      const again = useGeneration.getState().start({ scenes: [2] })
      await until(() => !!useTokenWarn.getState().pending)
      useScenes.getState().setReserve(2, 0)
      answerTokenWarn(true, false)
      await again
      expect(calls).toHaveLength(1)
      expect(useGeneration.getState().error).toBe('예약된 씬이 없습니다. 씬 카드에서 장수를 정해 주세요')
    } finally {
      unhost()
    }
  })

  it('does not block when the count cannot be made', async () => {
    tokenCounter = () => Number.NaN
    usePrompt.setState({ base: long })
    const unhost = registerTokenWarnHost()
    try {
      await useGeneration.getState().start()
      await idle()
      expect(calls).toHaveLength(1)
    } finally {
      unhost()
    }
  })
})

/** 지금 화면 설정의 메인 배치 (대기열에 넣지 않고 만든다) */
async function batchOf(): Promise<Batch> {
  // 미리보기가 쓰는 것과 같은 빌더를 대기열 저장 없이 얻는다 — start를 흉내 내지 않고 composeItem 경로만 확인
  const { buildRequest } = await import('../src/stores/generation')
  const { fragmentLibrary, fragmentSourceFrom } = await import('../src/stores/fragments')
  const { snapshotCastPlan } = await import('../src/stores/characters')
  const prompt = usePrompt.getState()
  const base = buildRequest(0)
  const lib = fragmentLibrary()
  return {
    id: Math.floor(Math.random() * 1e9),
    label: 'test',
    base,
    snap: { base: prompt.base, additional: prompt.additional, detail: prompt.detail, negative: prompt.negative, params: { ...prompt.params }, chars: [] },
    fixedSeed: null,
    source: { image: null, mask: null, strength: 0.7, noise: 0, originId: null },
    vibes: [],
    charRefs: [],
    fragmentLib: lib,
    fragments: fragmentSourceFrom(lib),
    plan: [{ offset: 0 }],
    verbatim: false,
    cast: snapshotCastPlan(),
    continueSequence: true
  }
}

// ── 1b. 프로젝트 프롬프트의 주석 줄 ─────────────────────────────────────────

describe('project prompts: a comment line does not swallow the next part', () => {
  it('joinPrompt strips comments per part before joining', async () => {
    const { joinPrompt } = await import('../src/project/matrix')
    // 고치기 전: "masterpiece style\n# 메모, smile, beach" → 보낼 때 주석 줄째 지워져 "masterpiece style"
    expect(joinPrompt('masterpiece style\n# 메모', 'smile', 'beach')).toBe('masterpiece style, smile, beach')
    expect(joinPrompt('# 전부 주석', 'smile')).toBe('smile')
    expect(joinPrompt('a\n# x\nb', 'c')).toBe('a\nb, c')
  })

  it('a project batch keeps axis values and character parts after a commented style prompt', async () => {
    const { buildJob, expandMatrix } = await import('../src/project/matrix')
    const { projectPlanItem } = await import('../src/project/batches')
    const { createProject } = await import('../src/project')
    const p = createProject('주석', { model: V45, width: 832, height: 1216 }, 1000)
    p.stylePrompt = 'masterpiece style\n# 작가 메모'
    p.negative = 'lowres\n# 메모'
    p.characters = [{ id: 'A', libraryId: null, name: '민지', prompt: 'solo\n# 메모', vibeIds: [], refIds: [] }]
    p.axes = [
      { id: 'e', kind: 'expression', name: '표정', target: 'character', values: [{ id: 's', label: '웃음', prompt: 'smile' }] },
      { id: 'l', kind: 'location', name: '장소', target: 'base', values: [{ id: 'b', label: '해변', prompt: 'beach', negative: 'rain' }] }
    ]
    const combo = expandMatrix(p).combos[0]
    const job = buildJob(p, combo)
    expect(job.prompt).toBe('masterpiece style, beach')
    expect(job.negative).toBe('lowres, rain')
    expect(job.characterPrompt).toBe('solo, smile')
    const item = projectPlanItem(job, [])
    expect(item.characters).toEqual([{ name: '민지', prompt: 'solo, smile', negative: '' }])
  })
})
