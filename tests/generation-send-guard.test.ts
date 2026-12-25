/**
 * 생성 엔진의 과금 안전 규칙을 그대로 묶어 둔다 (runBatch를 나눠 고쳐도 같아야 한다):
 * - 보낼 때마다(재시도 포함) 새 요청 id로 "보냄"을 먼저 남기고, 받은 그림의 기록에는 마지막으로 보낸 요청 id가 남는다
 * - 스트리밍을 받지 않는 서버(헤더 단계 404)면 같은 장을 zip으로 한 번 보내고(보냄 기록은 하나), 그 뒤로는 zip으로만
 * - 응답이 시작된 뒤 끊긴 장은 다시 보내지 않고 "실패"로 남긴다 (이어서 하기가 다시 묻지 않게)
 * - 토큰·복원 중 확인과 대기열에 넣을 때의 알림 (생성·프로젝트 배치·이어서 하기)
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Request {
  seed: number
  prompt: string
  negativePrompt: string
}
const calls: { via: 'zip' | 'stream'; seed: number; rows: { state: string; req_id: string }[] }[] = []
let gen: ((n: number, via: 'zip' | 'stream') => Error | null) | null = null
/** 첫 생성 요청을 이것이 풀릴 때까지 붙잡아 둔다 */
let holdFirst: Promise<void> | null = null
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const run = (via: 'zip' | 'stream') => async (_t: string, request: Request) => {
    const { getStorage } = await import('../src/storage')
    const rows = await (await getStorage()).driver.query<{ state: string; req_id: string }>('SELECT state, req_id FROM queue_items')
    const n = calls.length
    calls.push({ via, seed: request.seed, rows })
    if (n === 0 && holdFirst) await holdFirst
    const err = gen ? gen(n, via) : null
    if (err) throw err
    return {
      image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
      payload: { input: request.prompt, parameters: { negative_prompt: request.negativePrompt } },
      stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
    }
  }
  return {
    ...actual,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(async () => 'ENCODED'),
    generateImageStream: vi.fn(run('stream')),
    generateImage: vi.fn(run('zip'))
  }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => null,
  processCharRefImage: async () => '',
  processCharRefImageV5: async () => '',
  resizeToPngBase64: async () => '',
  blobToBase64: async () => '',
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))
vi.mock('../src/lib/native', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/native')>('../src/lib/native')
  return {
    ...actual,
    wait: vi.fn(async (_ms: number, signal?: AbortSignal) => {
      await new Promise((r) => setTimeout(r, 1))
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    })
  }
})

import { holdForRestore, RESTORING_NOTE } from '../src/lib/restoring'
import { NaiHttpError } from '../src/nai/client'
import { StreamInterruptedError } from '../src/nai/stream'
import { getStorage, setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { useCharacters } from '../src/stores/characters'
import { useFragments } from '../src/stores/fragments'
import { useGeneration, type QueueBatch } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { queueStore } from '../src/stores/queue-persist'
import { useRefs } from '../src/stores/refs'
import { useRetry } from '../src/stores/retry'
import { useScenes } from '../src/stores/scenes'
import { useSettings } from '../src/stores/settings'
import { useSource } from '../src/stores/source'
import { useToast } from '../src/stores/toast'
import { useTokenWarn } from '../src/stores/tokenWarn'
import { useUnsaved } from '../src/stores/unsaved'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 1000 && useGeneration.getState().running; i++) await sleep(5)
  expect(useGeneration.getState().running).toBe(false)
  await sleep(10)
}
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !cond(); i++) await sleep(5)
  expect(cond()).toBe(true)
}

async function press(count: number): Promise<void> {
  usePrompt.setState({ count })
  await useGeneration.getState().start()
  await idle()
}

beforeEach(async () => {
  calls.length = 0
  gen = null
  holdFirst = null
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
    base: '1girl',
    additional: '',
    detail: '',
    negative: '',
    seed: '',
    count: 1,
    params: withParamDefaults({ model: 'nai-diffusion-4-5-full' }),
    presets: [],
    activePresetId: null
  })
  useCharacters.setState({ characters: [], slots: [], cursors: {} })
  useFragments.setState({ folders: [], fragments: [] })
  useScenes.setState({ scenes: [], folders: [] })
  useSource.setState({ image: null, mask: null, strength: 0.7, noise: 0, originId: null })
  useRefs.setState({ vibes: [], charRefs: [] })
  useTokenWarn.setState({ off: true, pending: null })
  useRetry.getState().reset()
  useUnsaved.setState({ items: [] })
  useGeneration.setState({ error: null })
  useToast.getState().hide()
  await useHistory.getState().init()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('보냄 기록과 다시 보내기', () => {
  it('보낼 때마다 새 요청 id로 "보냄"을 먼저 남기고, 받은 그림에는 마지막 요청 id가 남는다', async () => {
    const sending = vi.spyOn(queueStore, 'sending')
    gen = (n) => (n === 0 ? new NaiHttpError('busy', 429) : null)
    await press(1)
    expect(calls).toHaveLength(2)
    expect(calls[0].seed).toBe(calls[1].seed)
    // 보내는 순간 그 장은 "보냄" — 앱이 죽으면 이어서 하기가 다시 보내지 않고 묻는다
    expect(calls[0].rows).toEqual([{ state: 'sending', req_id: sending.mock.calls[0][2] }])
    expect(calls[1].rows).toEqual([{ state: 'sending', req_id: sending.mock.calls[1][2] }])
    expect(sending.mock.calls[0][2]).not.toBe(sending.mock.calls[1][2])
    const id = useGeneration.getState().latestId!
    expect((await (await getStorage()).history.get(id))?.requestId).toBe(sending.mock.calls[1][2])
  })

  it('스트리밍을 받지 않는 서버(헤더 단계 404)면 같은 장을 zip으로 한 번, 그 뒤로는 zip으로만', async () => {
    useSettings.setState({ streaming: true })
    const sending = vi.spyOn(queueStore, 'sending')
    gen = (_n, via) => (via === 'stream' ? new NaiHttpError('not found', 404) : null)
    await press(2)
    expect(calls.map((c) => c.via)).toEqual(['stream', 'zip', 'zip'])
    expect(calls[0].seed).toBe(calls[1].seed)
    expect(calls[2].seed).not.toBe(calls[1].seed)
    // 404는 서버가 그리기 전에 거절한 것 — 같은 "보냄" 기록으로 zip을 보낸다 (장마다 하나)
    expect(sending).toHaveBeenCalledTimes(2)
    expect(useGeneration.getState()).toMatchObject({ done: 2, failed: 0 })
  })

  it('응답이 시작된 뒤 끊긴 장은 다시 보내지 않고 "실패"로 남긴다', async () => {
    useSettings.setState({ streaming: true })
    const sending = vi.spyOn(queueStore, 'sending')
    const failed = vi.spyOn(queueStore, 'failed')
    gen = (n) => (n === 0 ? new StreamInterruptedError('스트림이 끊겼습니다') : null)
    await press(2)
    expect(calls).toHaveLength(2)
    expect(calls[0].seed).not.toBe(calls[1].seed)
    expect(failed).toHaveBeenCalledTimes(1)
    expect(failed.mock.calls[0].slice(1)).toEqual([0, sending.mock.calls[0][2]])
    expect(useGeneration.getState()).toMatchObject({ done: 1, failed: 1 })
    expect(useRetry.getState().summary).toMatchObject({ failed: 1, interrupted: 1 })
  })

  it('보낸 장을 받는 중에 누른 중지는 그 장을 받아 저장하고, 다음 장은 보내지 않는다', async () => {
    let release!: () => void
    holdFirst = new Promise((r) => (release = r))
    usePrompt.setState({ count: 3 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    useGeneration.getState().requestStop()
    expect(useGeneration.getState().stopping).toBe(true)
    release()
    await run
    await idle()
    expect(calls).toHaveLength(1)
    expect(useGeneration.getState().done).toBe(1)
    expect(useHistory.getState().recent).toHaveLength(1)
  })
})

describe('생성을 받기 전 확인', () => {
  const projectBatch = (): QueueBatch =>
    ({ id: 1, label: 'p', plan: [{ offset: 0 }], vibes: [], charRefs: [], base: {}, source: {} }) as unknown as QueueBatch

  it('토큰이 없으면 생성·이어서 하기·프로젝트 배치 모두 보내지 않고 막대에 알린다', async () => {
    useSettings.setState({ token: '' })
    await useGeneration.getState().start()
    expect(useGeneration.getState().error).toBe('API 토큰을 먼저 설정해 주세요 (설정 탭)')
    useGeneration.setState({ error: null })
    await useGeneration.getState().resume([], false)
    expect(useGeneration.getState().error).toBe('API 토큰을 먼저 설정해 주세요 (설정 탭)')
    useGeneration.setState({ error: null })
    expect(await useGeneration.getState().enqueueBatches([projectBatch()])).toBe(false)
    expect(useGeneration.getState().error).toBe('API 토큰을 먼저 설정해 주세요 (설정 탭)')
    expect(calls).toHaveLength(0)
  })

  it('토큰도 없고 복원 중이면: 생성·이어서 하기는 토큰을, 프로젝트 배치는 복원 중을 알린다', async () => {
    useSettings.setState({ token: '' })
    const done = holdForRestore()
    try {
      await useGeneration.getState().start()
      expect(useGeneration.getState().error).toBe('API 토큰을 먼저 설정해 주세요 (설정 탭)')
      expect(useToast.getState().text).not.toBe(RESTORING_NOTE)
      useGeneration.setState({ error: null })
      expect(await useGeneration.getState().enqueueBatches([projectBatch()])).toBe(false)
      expect(useToast.getState()).toMatchObject({ text: RESTORING_NOTE, error: true })
      expect(useGeneration.getState().error).toBeNull()
    } finally {
      done()
    }
  })

  it('생성 중에 누른 생성은 대기열에 몇 번째인지 알리고, 끝나면 이어서 돈다', async () => {
    let release!: () => void
    holdFirst = new Promise((r) => (release = r))
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    usePrompt.setState({ count: 2 })
    await useGeneration.getState().start()
    expect(useToast.getState().text).toBe('대기열에 추가했습니다 — 1번째 (메인 프롬프트 · 2장)')
    expect(useGeneration.getState().queue).toEqual([{ id: expect.any(Number), label: '메인 프롬프트 · 2장', count: 2 }])
    release()
    await run
    await idle()
    expect(calls).toHaveLength(3)
    expect(useGeneration.getState().queue).toEqual([])
  })
})
