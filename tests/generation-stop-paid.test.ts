/**
 * 생성 막대의 중지·과금 안전 — 중지는 보낸 장을 받은 뒤 멈춘다, 무료였던 장이 도중에 유료가 되면(V5 게이지 소진) 보내기 전에 묻는다,
 * 큰 유료 배치는 누를 때 묻는다, 생성 중 자동 저장을 끄면 다음 장부터, 순차 조각은 배치를 넘어 이어 간다,
 * 결과 탭에서 고른 지난 그림은 새 그림이 와도 그대로, 방금 받은 원본은 몇 장만 메모리에.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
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
  return m
})

interface Request {
  seed: number
  prompt: string
  negativePrompt: string
  model: string
}
const calls: Request[] = []
/** n번째(0부터) 생성 요청을 붙잡아 둔다 (풀어 줄 때까지 응답하지 않는다, 끊기면 AbortError) */
let hold: ((n: number, signal?: AbortSignal) => Promise<void>) | null = null
/** 구독 정보 읽기가 돌려줄 값 — 생성 요청마다 바뀌게 할 수 있다 */
let subscription: () => unknown = () => {
  throw new Error('offline')
}
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const run = async (_t: string, request: Request, _o: unknown, signal?: AbortSignal) => {
    const n = calls.length
    calls.push({ seed: request.seed, prompt: request.prompt, negativePrompt: request.negativePrompt, model: request.model })
    if (hold) await hold(n, signal)
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    return {
      image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
      payload: { input: request.prompt, parameters: { negative_prompt: request.negativePrompt } },
      stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
    }
  }
  return {
    ...actual,
    fetchSubscription: vi.fn(async () => subscription()),
    encodeVibe: vi.fn(async () => 'ENCODED'),
    generateImageStream: vi.fn((t: string, r: Request, o: unknown, _p: unknown, s?: AbortSignal) => run(t, r, o, s)),
    generateImage: vi.fn(run)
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
const gallery: number[] = []
/** 자동 저장한 파일 이름과 출력 규칙 (메타데이터 지우기·WebP) */
const galleryFiles: { fileName: string; rule?: { strip: boolean; webp?: { lossless: boolean; quality: number } } }[] = []
vi.mock('../src/storage/export', async () => {
  const actual = await vi.importActual<typeof import('../src/storage/export')>('../src/storage/export')
  return {
    ...actual,
    saveHistoryImageToGallery: vi.fn(async (id: number, _image: Blob, fileName: string, _folder?: string, rule?: (typeof galleryFiles)[number]['rule']) => {
      gallery.push(id)
      galleryFiles.push({ fileName, rule })
    })
  }
})

import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore, type FileStore } from '../src/storage/files'
import { estimateCurrent, freeBasisNow, useGeneration, type QueueBatch } from '../src/stores/generation'
import { NaiHttpError } from '../src/nai/client'
import { PRIMED_MAX, primeImageUrl, useHistory } from '../src/stores/history'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { useFragments } from '../src/stores/fragments'
import { useFragmentSeq } from '../src/stores/fragmentSeq'
import { useScenes } from '../src/stores/scenes'
import { useSource } from '../src/stores/source'
import { useRefs } from '../src/stores/refs'
import { useRetry } from '../src/stores/retry'
import { useTokenWarn } from '../src/stores/tokenWarn'
import { answerPaidAsk, registerPaidAskHost, usePaidAsk } from '../src/stores/paidAsk'
import { useUnsaved } from '../src/stores/unsaved'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 600 && !cond(); i++) await sleep(5)
  expect(cond()).toBe(true)
}
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 1000 && useGeneration.getState().running; i++) await sleep(5)
  expect(useGeneration.getState().running).toBe(false)
  await sleep(10)
}
async function press(count: number): Promise<void> {
  usePrompt.setState({ count })
  await useGeneration.getState().start()
  await idle()
}

const opus = (percent: number) => ({
  tier: 'opus',
  anlasFixed: 10000,
  anlasPurchased: 0,
  usage: { percent, isNegative: false, timeUntilNextPercent: 60 }
})
const V5 = 'nai-diffusion-5-full'

let unhost: (() => void) | null = null

beforeEach(async () => {
  calls.length = 0
  gallery.length = 0
  hold = null
  subscription = () => {
    throw new Error('offline')
  }
  mem.clear()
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
    params: withParamDefaults({ model: 'nai-diffusion-4-5-full', width: 832, height: 1216, steps: 23 }),
    presets: [],
    activePresetId: null
  })
  useCharacters.setState({ characters: [], slots: [], cursors: {} })
  useFragments.setState({ folders: [], fragments: [] })
  useFragmentSeq.setState({ next: {}, epoch: 0 })
  useScenes.setState({ scenes: [], folders: [] })
  useSource.setState({ image: null, mask: null, strength: 0.7, noise: 0, originId: null })
  useRefs.setState({ vibes: [], charRefs: [] })
  useTokenWarn.setState({ off: true, pending: null })
  usePaidAsk.setState({ off: false, pending: null })
  useRetry.getState().reset()
  useUnsaved.setState({ items: [] })
  useGeneration.setState({ error: null, latestId: null, pinned: false, newSincePin: 0 })
  await useHistory.getState().init()
})

afterEach(() => {
  unhost?.()
  unhost = null
  vi.restoreAllMocks()
})

describe('the stop button finishes the image already sent', () => {
  it('stopping while a request is out keeps that image and sends nothing more', async () => {
    let release!: () => void
    hold = (n) => (n === 0 ? new Promise<void>((r) => (release = r)) : Promise.resolve())
    usePrompt.setState({ count: 5 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    useGeneration.getState().requestStop()
    expect(useGeneration.getState().stopping).toBe(true)
    // 고치기 전: 중지가 날아가는 요청을 바로 끊어 과금됐을 수 있는 그림을 버렸다
    release()
    await run
    await idle()
    expect(calls).toHaveLength(1)
    expect(useHistory.getState().recent).toHaveLength(1)
    const g = useGeneration.getState()
    expect(g.stopping).toBe(false)
    expect(g.done).toBe(1)
    expect(g.error).toBeNull()
    // 중지 뒤의 장은 다시 생성에 넣지 않는다
    expect(useRetry.getState().summary).toBeNull()
  })

  it('stopping between images stops right away', async () => {
    // 첫 장을 보낸 뒤 장 사이 간격을 길게 (배치 앞의 간격은 기다리지 않게)
    hold = async (n) => {
      if (n === 0) useSettings.setState({ delayMin: 30, delayMax: 30 })
    }
    usePrompt.setState({ count: 3 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1 && useGeneration.getState().phase === 'waiting')
    useGeneration.getState().requestStop()
    await run
    await idle()
    expect(calls).toHaveLength(1)
  })

  it('cutting the image off (stop while stopping) says it may have been charged', async () => {
    hold = (_n, signal) =>
      new Promise<void>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
    usePrompt.setState({ count: 2 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    useGeneration.getState().requestStop()
    useGeneration.getState().stop()
    await run
    await idle()
    expect(calls).toHaveLength(1)
    expect(useHistory.getState().recent).toHaveLength(0)
    expect(useGeneration.getState().error).toMatch(/끊어 받지 못했습니다 \(이미 Anlas가 빠졌을 수 있습니다\)/)
  })

  it('a busy (429) or bad gateway (502) answer after stop is not sent again', async () => {
    for (const status of [429, 502]) {
      calls.length = 0
      let fail!: (e: Error) => void
      hold = (n) => (n === 0 ? new Promise<void>((_, reject) => (fail = reject)) : Promise.resolve())
      usePrompt.setState({ count: 3 })
      const run = useGeneration.getState().start()
      await until(() => calls.length === 1)
      useGeneration.getState().requestStop()
      fail(new NaiHttpError(`생성 실패 (${status}) busy`, status))
      await run
      await idle()
      // 고치기 전: "멈추는 중"인 채로 3초 뒤 같은 장을 다시 보냈다 (502는 또 과금될 수 있고, 429 잠금이면 몇 분씩 이어졌다)
      expect(calls).toHaveLength(1)
      const g = useGeneration.getState()
      expect(g).toMatchObject({ running: false, stopping: false, done: 0, failed: 1 })
      expect(g.error).toBe(`생성 실패 (${status}) busy — 중지해 다시 보내지 않았습니다`)
      // 실패한 그 장만 다시 생성할 수 있다 (중지 뒤의 장은 넣지 않는다)
      expect(useRetry.getState().summary).toMatchObject({ failed: 1, unsent: 0 })
    }
  })

  it('a vibe encoding refused after stop is not waited for and sent again', async () => {
    const { encodeVibe } = await import('../src/nai/client')
    const before = vi.mocked(encodeVibe).mock.calls.length
    let fail!: (e: Error) => void
    vi.mocked(encodeVibe).mockImplementationOnce(() => new Promise<string>((_, reject) => (fail = reject)))
    useRefs.setState({
      vibes: [{ id: 1, name: '바이브', image: 'IMG', thumb: '', strength: 0.6, infoExtracted: 1, enabled: true, encodings: {} }]
    })
    usePrompt.setState({ count: 2 })
    const run = useGeneration.getState().start()
    await until(() => vi.mocked(encodeVibe).mock.calls.length === before + 1)
    useGeneration.getState().requestStop()
    fail(new NaiHttpError('바이브 인코딩 실패 (429) busy', 429))
    await run
    await idle()
    expect(vi.mocked(encodeVibe).mock.calls.length).toBe(before + 1)
    expect(calls).toHaveLength(0)
    // 고치기 전: "재시도 1/6"을 띄우고 기다린 뒤에야 멈췄다
    expect(useGeneration.getState()).toMatchObject({ running: false, stopping: false, error: null })
  })

  it('a batch queued with + while stopping still runs', async () => {
    let release!: () => void
    hold = (n) => (n === 0 ? new Promise<void>((r) => (release = r)) : Promise.resolve())
    usePrompt.setState({ count: 3 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    useGeneration.getState().requestStop()
    usePrompt.setState({ count: 1, base: '1boy' })
    await useGeneration.getState().start()
    release()
    await run
    await idle()
    expect(calls.map((c) => c.prompt)).toEqual(['1girl', '1boy'])
  })
})

describe('a free batch that becomes paid asks before sending', () => {
  beforeEach(() => {
    usePrompt.setState({ params: withParamDefaults({ model: V5, width: 832, height: 1216, steps: 23 }) })
    useSettings.setState({ subscription: opus(50) as never })
    unhost = registerPaidAskHost()
  })

  it('pauses before the next image when the V5 gauge runs out, and stops when told to', async () => {
    // 첫 장을 받은 뒤 다시 읽은 게이지가 0
    subscription = () => opus(0)
    usePrompt.setState({ count: 4 })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    const ask = usePaidAsk.getState().pending!
    expect(ask.kind).toBe('guard')
    expect(ask.title).toBe('V5 게이지를 다 썼습니다')
    expect(ask.message).toMatch(/이 장부터 장당 약 \d+ Anlas/)
    expect(useGeneration.getState().phase).toBe('asking')
    // 묻는 동안 다음 장은 보내지 않았다
    expect(calls).toHaveLength(1)
    answerPaidAsk(false, false)
    await run
    await idle()
    expect(calls).toHaveLength(1)
    expect(useGeneration.getState().error).toMatch(/무료로 생성할 수 없게 돼 멈췄습니다 — 남은 \d장은 보내지 않았습니다/)
    // 보내지 않은 장은 다시 생성할 수 있다 (끊긴 장이 아니다)
    expect(useRetry.getState().summary).toMatchObject({ interrupted: 0 })
  })

  it('continues paid once the user agrees, without asking again in that run', async () => {
    subscription = () => opus(0)
    usePrompt.setState({ count: 3 })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    answerPaidAsk(true, false)
    await run
    await idle()
    expect(calls).toHaveLength(3)
    expect(usePaidAsk.getState().pending).toBeNull()
  })

  it('the stop button closes the question and stops', async () => {
    subscription = () => opus(0)
    usePrompt.setState({ count: 3 })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    useGeneration.getState().requestStop()
    await run
    await idle()
    expect(usePaidAsk.getState().pending).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('re-reads the gauge before sending a refused image again, and asks if it ran out meanwhile', async () => {
    // 첫 요청이 잠금(429)으로 거절된 사이 같은 계정의 다른 기기가 게이지를 다 썼다
    hold = async (n) => {
      if (n !== 0) return
      subscription = () => opus(0)
      throw new NaiHttpError('생성 실패 (429) Concurrent generation is locked', 429, 0)
    }
    usePrompt.setState({ count: 2 })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    // 고치기 전: 잔액을 다시 보지 않고 같은 장을 유료로 다시 보냈다
    expect(calls).toHaveLength(1)
    expect(usePaidAsk.getState().pending!.title).toBe('V5 게이지를 다 썼습니다')
    answerPaidAsk(false, false)
    await run
    await idle()
    expect(calls).toHaveLength(1)
    expect(useGeneration.getState().error).toBe(
      '무료로 생성할 수 없게 돼 멈췄습니다 — 이 장은 다시 보내지 않았고 남은 1장도 보내지 않았습니다'
    )
    expect(useRetry.getState().summary).toMatchObject({ failed: 1, unsent: 1, interrupted: 0 })
  })

  it('sends the refused image again once the user agrees to pay', async () => {
    hold = async (n) => {
      if (n !== 0) return
      subscription = () => opus(0)
      throw new NaiHttpError('busy', 429, 0)
    }
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    answerPaidAsk(true, false)
    await run
    await idle()
    expect(calls).toHaveLength(2)
    expect(calls[0].seed).toBe(calls[1].seed)
    expect(useGeneration.getState()).toMatchObject({ done: 1, failed: 0, error: null })
  })

  it('does not ask while the gauge lasts', async () => {
    subscription = () => opus(40)
    await press(3)
    expect(calls).toHaveLength(3)
    expect(usePaidAsk.getState().pending).toBeNull()
  })

  it('does not ask for a batch that was already paid when pressed (the cost was shown)', async () => {
    useSettings.setState({ subscription: opus(0) as never })
    subscription = () => opus(0)
    await press(3)
    expect(calls).toHaveLength(3)
  })

  it('a queued batch pressed while free also asks when its turn comes after the gauge ran out', async () => {
    let release!: () => void
    hold = (n) => (n === 0 ? new Promise<void>((r) => (release = r)) : Promise.resolve())
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    // 무료일 때 + 로 넣은 배치
    await useGeneration.getState().start()
    subscription = () => opus(0)
    release()
    await until(() => usePaidAsk.getState().pending !== null)
    expect(calls).toHaveLength(1)
    answerPaidAsk(false, false)
    await run
    await idle()
    expect(calls).toHaveLength(1)
  })
})

describe('a large paid batch asks once when pressed', () => {
  beforeEach(() => {
    unhost = registerPaidAskHost()
  })

  it('asks before sending a batch over 100 Anlas, and sends nothing when cancelled', async () => {
    usePrompt.setState({ count: 20 })
    expect(freeBasisNow()).toEqual({ opus: false })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    const ask = usePaidAsk.getState().pending!
    expect(ask.kind).toBe('press')
    // 머리 줄 비용 칩과 같은 값
    expect(ask.message).toBe(`20장에 약 ${estimateCurrent().total.toLocaleString('ko-KR')} Anlas가 듭니다. 생성할까요?`)
    answerPaidAsk(false, false)
    await run
    await idle()
    expect(calls).toHaveLength(0)
  })

  it('"다시 묻지 않기" stops asking on this device', async () => {
    usePrompt.setState({ count: 20 })
    const run = useGeneration.getState().start()
    await until(() => usePaidAsk.getState().pending !== null)
    answerPaidAsk(true, true)
    await run
    await idle()
    expect(calls).toHaveLength(20)
    expect(usePaidAsk.getState().off).toBe(true)
    calls.length = 0
    await press(20)
    expect(calls).toHaveLength(20)
  })

  it('a small paid batch or a free one is not asked', async () => {
    await press(2)
    expect(calls).toHaveLength(2)
    useSettings.setState({ subscription: opus(50) as never })
    calls.length = 0
    usePrompt.setState({ params: withParamDefaults({ model: 'nai-diffusion-4-5-full', width: 832, height: 1216, steps: 23 }) })
    await press(30)
    expect(calls).toHaveLength(30)
  })
})

describe('settings changed mid-run apply from the next image', () => {
  it('turning auto save off stops saving the rest of the batch', async () => {
    useSettings.setState({ autoSave: true, delayMin: 0, delayMax: 0 })
    hold = async (n) => {
      if (n === 2) useSettings.setState({ autoSave: false })
    }
    await press(4)
    await sleep(20)
    // 고치기 전: 배치를 시작할 때의 값으로 굳어 4장 모두 갤러리에 저장했다
    expect(gallery).toHaveLength(2)
  })

  it('switching the save format to WebP saves the next images as .webp with that quality', async () => {
    galleryFiles.length = 0
    useSettings.setState({ autoSave: true, saveFormat: 'png', webpQuality: 0.9, stripMeta: false, delayMin: 0, delayMax: 0 })
    hold = async (n) => {
      if (n === 1) useSettings.setState({ saveFormat: 'webp', webpQuality: 0.8 })
    }
    await press(3)
    await sleep(20)
    useSettings.setState({ autoSave: false, saveFormat: 'png' })
    expect(galleryFiles.map((f) => f.fileName.slice(f.fileName.lastIndexOf('.')))).toEqual(['.png', '.webp', '.webp'])
    expect(galleryFiles[0].rule?.webp).toBeUndefined()
    expect(galleryFiles[1].rule).toMatchObject({ strip: false, webp: { lossless: false, quality: 0.8 } })
  })
})

describe('sequential fragments continue across batches', () => {
  beforeEach(() => {
    useFragments.setState({ fragments: [{ id: 1, name: 'face', folderId: null, content: 'smile\ncry\nangry' }] })
    usePrompt.setState({ base: '1girl, <*face>' })
  })

  it('one image at a time goes smile → cry → angry → smile', async () => {
    for (let k = 0; k < 4; k++) await press(1)
    // 고치기 전: 배치마다 첫 줄로 돌아가 smile만 나왔다
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, smile', '1girl, cry', '1girl, angry', '1girl, smile'])
  })

  it('"처음부터" goes back to the first line', async () => {
    await press(2)
    useFragmentSeq.getState().reset()
    await press(1)
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, smile', '1girl, cry', '1girl, smile'])
  })

  it('a batch whose only image failed does not move the line on', async () => {
    hold = async (n) => {
      if (n === 0) throw new NaiHttpError('잘못된 요청', 400)
    }
    await press(1)
    hold = null
    await press(1)
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, smile', '1girl, smile'])
  })

  it('a reset made while a batch runs is not undone by that batch', async () => {
    let release!: () => void
    hold = (n) => (n === 0 ? new Promise<void>((r) => (release = r)) : Promise.resolve())
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    useFragmentSeq.getState().reset()
    release()
    await run
    await idle()
    hold = null
    await press(1)
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, smile', '1girl, smile'])
  })
})

describe('the result tab keeps an older image the user picked', () => {
  it('follows new images until an older one is picked during the run, then counts them', async () => {
    await press(2)
    const [newest, older] = useHistory.getState().recent
    expect(useGeneration.getState().latestId).toBe(newest.id)
    // 생성 중에(새 실행의 첫 장을 기다리는 사이) 지난 그림을 고른다
    let release!: () => void
    hold = (n) => (n === 2 ? new Promise<void>((r) => (release = r)) : Promise.resolve())
    usePrompt.setState({ count: 3 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 3)
    useGeneration.getState().setLatest(older.id, true)
    release()
    await run
    await idle()
    const g = useGeneration.getState()
    // 고치기 전: 새 그림이 나올 때마다 최신으로 넘어갔다
    expect(g.latestId).toBe(older.id)
    expect(g.newSincePin).toBe(3)
    // 가장 새 그림을 고르면 다시 따라간다
    useGeneration.getState().setLatest(useHistory.getState().recent[0].id)
    await press(1)
    expect(useGeneration.getState().latestId).toBe(useHistory.getState().recent[0].id)
    expect(useGeneration.getState().newSincePin).toBe(0)
  })

  it('a pick does not carry over to the next press', async () => {
    await press(2)
    const older = useHistory.getState().recent[1]
    useGeneration.getState().setLatest(older.id, true)
    let release!: () => void
    hold = (n) => (n === 2 ? new Promise<void>((r) => (release = r)) : Promise.resolve())
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 3)
    // 새로 누른 생성은 새 그림을 따라간다 — 씬 탭이 넘겨 준 결과 탭·끌어내린 결과가 지난 그림을 붙잡고 있지 않게
    expect(useGeneration.getState()).toMatchObject({ pinned: false, newSincePin: 0, latestId: null })
    release()
    await run
    await idle()
    // 고치기 전: 지난 그림에 머물고 "새 그림 1장"을 셌다
    expect(useGeneration.getState()).toMatchObject({ latestId: useHistory.getState().recent[0].id, pinned: false, newSincePin: 0 })
  })
})

describe('memory held for just-received images', () => {
  it('keeps only the last few originals as object URLs', () => {
    const made: string[] = []
    const revoked: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      made.push(`blob:${made.length}`)
      return made[made.length - 1]
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u) => void revoked.push(u))
    for (let i = 0; i < 10; i++) primeImageUrl(900_000 + i, new Blob([new Uint8Array(4)]))
    // 고치기 전: 40장(장당 1~2MB)을 들고 있었다
    expect(PRIMED_MAX).toBeLessThanOrEqual(3)
    expect(made.filter((u) => !revoked.includes(u))).toEqual(made.slice(-PRIMED_MAX))
  })

  it('on the phone the list keeps the thumbnail file address, not the data: text', async () => {
    const base = memoryFileStore()
    const files: FileStore = { ...base, kind: 'native', urlSync: (p: string) => `https://localhost/_capacitor_file_/files/${p}` }
    const repo = (await setStorageForTests(await createSqlJsDriver(), files)).history
    const meta = {
      id: 77,
      ts: 1,
      thumb: 'data:image/jpeg;base64,AAAA',
      width: 8,
      height: 8,
      seed: 1,
      model: 'm',
      kind: 't2i' as const,
      prompt: '',
      negative: '',
      mime: 'image/png'
    }
    expect(await repo.add(meta, new Blob([new Uint8Array(4)], { type: 'image/png' }))).toBe(
      'https://localhost/_capacitor_file_/files/thumbs/77.jpg'
    )
    // 생성이 넣은 그림도 결과 목록에는 파일 주소로
    await useHistory.getState().init()
    await useHistory.getState().add({ ...meta, id: 78 }, new Blob([new Uint8Array(4)], { type: 'image/png' }))
    expect(useHistory.getState().recent[0]).toMatchObject({ id: 78, thumb: 'https://localhost/_capacitor_file_/files/thumbs/78.jpg' })
    // 브라우저 저장소는 그대로 (data: 썸네일)
    const web = (await setStorageForTests(await createSqlJsDriver(), memoryFileStore())).history
    expect(await web.add(meta, new Blob([new Uint8Array(4)], { type: 'image/png' }))).toBeNull()
  })
})

// 시험 사이에 대기열 배치 타입이 바뀌지 않았는지 (밖에서 배치를 만드는 프로젝트가 같은 모양을 쓴다)
export type _Batch = QueueBatch
