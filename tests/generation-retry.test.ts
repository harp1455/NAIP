/**
 * 생성의 재시도·오류 처리 — 응답 전에 끊긴 요청은 다시 보내지 않는다(이중 과금), 서버가 처리하지 않고 거절한 요청(408·429·503)은
 * 바이브 인코딩도 기다렸다 다시 보낸다, 연달아 실패하면 멈춘다, 끝난 알림은 결과대로, 상태 번호에 한국어 풀이.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Request {
  seed: number
  prompt: string
  negativePrompt: string
}
/** 요청마다 (어느 길로 보냈는지, 시드) */
const calls: { via: 'zip' | 'stream'; seed: number }[] = []
/** n번째(0부터) 생성 요청에 던질 오류 — null이면 그림을 돌려준다 */
let gen: ((n: number, request: Request) => Error | null) | null = null
/** 첫 생성 요청을 이것이 풀릴 때까지 붙잡아 둔다 (그사이 대기열에 배치를 넣는다) */
let holdFirst: Promise<void> | null = null
let vibeCalls = 0
/** n번째(0부터) 바이브 인코딩에 던질 오류 */
let vibe: ((n: number) => Error | null) | null = null
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const run = (via: 'zip' | 'stream') => async (_t: string, request: Request) => {
    const n = calls.length
    calls.push({ via, seed: request.seed })
    if (n === 0 && holdFirst) await holdFirst
    const err = gen ? gen(n, request) : null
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
    encodeVibe: vi.fn(async () => {
      const err = vibe ? vibe(vibeCalls) : null
      vibeCalls++
      if (err) throw err
      return 'ENCODED'
    }),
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
/** 재시도·연결 대기로 기다린 시간 (장 사이 간격 0은 빼고) — 실제로는 기다리지 않는다 */
const waits: number[] = []
vi.mock('../src/lib/native', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/native')>('../src/lib/native')
  return {
    ...actual,
    wait: vi.fn(async (ms: number, signal?: AbortSignal) => {
      if (ms > 0) waits.push(ms)
      await new Promise((r) => setTimeout(r, 1))
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    })
  }
})

import { job } from '../src/lib/native'
import { NaiHttpError } from '../src/nai/client'
import { httpErrorHint, httpErrorMessage } from '../src/nai/http-errors'
import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { useFragments } from '../src/stores/fragments'
import { useScenes } from '../src/stores/scenes'
import { useSource } from '../src/stores/source'
import { useRefs } from '../src/stores/refs'
import { useRetry } from '../src/stores/retry'
import { useTokenWarn } from '../src/stores/tokenWarn'
import { useUnsaved } from '../src/stores/unsaved'
import { StreamInterruptedError } from '../src/nai/stream'

const real = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')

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
/** 장 하나의 시도 횟수 (처음 + 재시도 3번 + 오래 기다린 재시도 3번) */
const ATTEMPTS = 7
/** 장마다 거절당한 뒤 기다리는 시간 — 3·6·12초, 그다음 1·2·5분 */
const RETRY_WAITS = [3000, 6000, 12000, 60_000, 120_000, 300_000]

async function press(count: number, patch: Partial<ReturnType<typeof usePrompt.getState>> = {}): Promise<void> {
  usePrompt.setState({ count, ...patch })
  await useGeneration.getState().start()
  await idle()
}
const stopSummary = (): string | undefined => vi.mocked(job.stop).mock.calls.at(-1)?.[0]

beforeEach(async () => {
  calls.length = 0
  waits.length = 0
  gen = null
  holdFirst = null
  vibe = null
  vibeCalls = 0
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
  vi.spyOn(job, 'stop')
  await useHistory.getState().init()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('a request cut off before the response is not sent again (double charge)', () => {
  it('zip: a network error sends the image once and marks it possibly charged', async () => {
    gen = (n) => (n === 0 ? new TypeError('Failed to fetch') : null)
    await press(2)
    // 고치기 전: 3·6·12초 뒤 같은 장을 세 번 더 보냈다 (서버가 이미 그렸으면 4번 과금)
    expect(calls).toHaveLength(2)
    expect(calls[0].seed).not.toBe(calls[1].seed)
    expect(waits).toEqual([])
    const g = useGeneration.getState()
    expect(g.failed).toBe(1)
    expect(g.done).toBe(1)
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 0, interrupted: 1, sameSeed: true })
  })

  it('streaming: the same', async () => {
    useSettings.setState({ streaming: true })
    gen = () => new TypeError('Failed to fetch')
    await press(1)
    expect(calls).toEqual([{ via: 'stream', seed: expect.any(Number) }])
    expect(useGeneration.getState().error).toMatch(/^통신이 끊겼습니다 \(Failed to fetch\) — 이미 과금됐을 수 있어/)
    expect(useRetry.getState().summary?.interrupted).toBe(1)
  })

  it('offline before sending: waits for the connection instead of sending', async () => {
    let online = false
    vi.stubGlobal('navigator', {
      get onLine() {
        return online
      }
    })
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => waits.length >= 3)
    expect(calls).toHaveLength(0)
    expect(useGeneration.getState().error).toContain('인터넷 연결을 기다리는 중')
    online = true
    await run
    await idle()
    expect(calls).toHaveLength(1)
    expect(useGeneration.getState().done).toBe(1)
    expect(useGeneration.getState().error).toBeNull()
  })
})

describe('busy server: vibe encoding and 408 are retried, not a stop', () => {
  const withVibe = (): void => {
    useRefs.setState({
      vibes: [{ id: 1, name: '바이브', image: 'IMG', thumb: '', strength: 0.6, infoExtracted: 1, enabled: true, encodings: {} }]
    })
  }

  it('vibe encoding 429 waits and tries again, then the batch runs', async () => {
    withVibe()
    vibe = (n) => (n === 0 ? new NaiHttpError('바이브 인코딩 실패 (429) Concurrent generation is locked', 429) : null)
    await press(2)
    // 고치기 전: 인코딩 1번, 생성 0번으로 대기열째 멈췄다
    expect(vibeCalls).toBe(2)
    expect(waits).toEqual([3000])
    expect(calls).toHaveLength(2)
    expect(useGeneration.getState().error).toBeNull()
    expect(useRefs.getState().vibes[0].encodings['nai-diffusion-4-5-full|1']).toBe('ENCODED')
  })

  it('vibe encoding that never gets through stops as before', async () => {
    withVibe()
    vibe = () => new NaiHttpError('바이브 인코딩 실패 (503) busy', 503, 0)
    await press(2)
    expect(vibeCalls).toBe(ATTEMPTS)
    expect(calls).toHaveLength(0)
    expect(useGeneration.getState().error).toBe('바이브 인코딩 실패 (503) busy')
  })

  it('vibe encoding 502 (may have been processed) is not sent again', async () => {
    withVibe()
    vibe = () => new NaiHttpError('bad gateway', 502, 0)
    await press(1)
    expect(vibeCalls).toBe(1)
    expect(calls).toHaveLength(0)
    expect(useGeneration.getState().error).toBe('bad gateway')
  })

  it('vibe encoding cut off by the network is not sent again', async () => {
    withVibe()
    vibe = () => new TypeError('Failed to fetch')
    await press(1)
    expect(vibeCalls).toBe(1)
    expect(calls).toHaveLength(0)
  })

  it('a 408 on generation is retried like 429', async () => {
    gen = (n) => (n === 0 ? new NaiHttpError('timeout', 408) : null)
    await press(2)
    expect(calls).toHaveLength(3)
    expect(calls[0].seed).toBe(calls[1].seed)
    expect(waits).toEqual([3000])
    expect(useGeneration.getState()).toMatchObject({ done: 2, failed: 0 })
  })

  it('500·502·504 keep only the quick retries (the server may have processed them)', async () => {
    gen = (n) => (n < 4 ? new NaiHttpError('bad gateway', 502) : null)
    await press(2)
    expect(calls).toHaveLength(5)
    expect(waits).toEqual([3000, 6000, 12000])
    expect(new Set(calls.slice(0, 4).map((c) => c.seed)).size).toBe(1)
    expect(useGeneration.getState()).toMatchObject({ done: 1, failed: 1 })
  })

  it('other 5xx are not retried but do not stop the batch either', async () => {
    gen = (n) => (n === 0 ? new NaiHttpError('gateway', 524) : null)
    await press(2)
    expect(calls).toHaveLength(2)
    expect(calls[0].seed).not.toBe(calls[1].seed)
    expect(useGeneration.getState()).toMatchObject({ done: 1, failed: 1 })
  })
})

describe('a long lock (429) does not burn the whole batch as failed', () => {
  it('waits longer on the same image, then stops after 3 images in a row fail', async () => {
    gen = () => new NaiHttpError('생성 실패 (429) Concurrent generation is locked', 429)
    await press(10)
    // 고치기 전: 장마다 4번 보내고 실패로 넘겨 10장이 다 "실패"가 됐다
    expect(calls).toHaveLength(3 * ATTEMPTS)
    expect(waits).toEqual([...RETRY_WAITS, ...RETRY_WAITS, ...RETRY_WAITS])
    expect(new Set(calls.map((c) => c.seed)).size).toBe(3)
    expect(useGeneration.getState().failed).toBe(3)
    expect(useGeneration.getState().error).toMatch(/^3장 연달아 실패해 멈췄습니다 — /)
    // 남은 7장은 보내지 않았다 — "못 만든 10장 다시 생성"
    expect(useRetry.getState().summary).toEqual({ failed: 3, unsent: 7, interrupted: 0, sameSeed: false })
    expect(stopSummary()).toBe('오류로 중단 — 0장 완료 · 실패 3장')
  })

  it('the lock lifting during the long wait finishes the image', async () => {
    gen = (n) => (n < 5 ? new NaiHttpError('busy', 429) : null)
    await press(2)
    expect(calls).toHaveLength(7)
    expect(waits).toEqual(RETRY_WAITS.slice(0, 5))
    expect(useGeneration.getState()).toMatchObject({ done: 2, failed: 0 })
    expect(useGeneration.getState().error).toBeNull()
  })

  it('a Retry-After from the server is used (no shorter than the request gap)', async () => {
    gen = (n) => (n < 4 ? new NaiHttpError('busy', 429, 2000) : null)
    await press(1)
    expect(waits).toEqual([2000, 2000, 2000, 2000])
  })

  it('counts across small batches queued one after another (1 image each with +)', async () => {
    let release!: () => void
    holdFirst = new Promise<void>((r) => (release = r))
    gen = () => new NaiHttpError('생성 실패 (429) Concurrent generation is locked', 429)
    usePrompt.setState({ count: 1 })
    const run = useGeneration.getState().start()
    await until(() => calls.length === 1)
    for (let k = 0; k < 4; k++) await useGeneration.getState().start()
    expect(useGeneration.getState().queue).toHaveLength(4)
    release()
    await run
    await idle()
    // 고치기 전: 배치마다 0부터 세어 5장 모두 7번씩(약 8분씩) 보내고 "0장 생성 완료 (배치 5개) · 실패 5장"으로 끝났다
    expect(calls).toHaveLength(3 * ATTEMPTS)
    expect(useGeneration.getState().error).toMatch(/^3장 연달아 실패해 멈췄습니다 — /)
    // 돌지 못한 배치 2개는 "못 만든 5장 다시 생성"에
    expect(useRetry.getState().summary).toEqual({ failed: 3, unsent: 2, interrupted: 0, sameSeed: false })
    expect(stopSummary()).toBe('오류로 중단 — 0장 완료 · 실패 3장')
  })

  it('a new run starts counting again', async () => {
    gen = () => new StreamInterruptedError('끊겼습니다')
    await press(2)
    expect(stopSummary()).toBe('0장 생성 완료 · 실패 2장')
    // 지난 실행의 2장을 이어 세면 새 실행의 첫 장에서 멈춘다
    await press(2)
    expect(calls).toHaveLength(4)
    expect(stopSummary()).toBe('0장 생성 완료 · 실패 2장')
  })

  it('a success in between resets the count', async () => {
    // 1·2번째 장 실패, 3번째 성공, 4·5번째 실패 — 연달아 3장이 아니라 끝까지 돈다
    let image = -1
    let lastSeed = -1
    gen = (_n, req) => {
      if (req.seed !== lastSeed) image++
      lastSeed = req.seed
      return image === 2 ? null : new NaiHttpError('busy', 503, 0)
    }
    await press(5)
    expect(useGeneration.getState()).toMatchObject({ done: 1, failed: 4 })
    expect(stopSummary()).toBe('1장 생성 완료 · 실패 4장')
  })
})

describe('the finish notice follows the outcome, not a leftover error', () => {
  it('only the last image failing is "done · failed 1", not "stopped by an error"', async () => {
    let image = -1
    let lastSeed = -1
    gen = (_n, req) => {
      if (req.seed !== lastSeed) image++
      lastSeed = req.seed
      return image === 2 ? new NaiHttpError('busy', 503, 0) : null
    }
    await press(3)
    expect(useGeneration.getState()).toMatchObject({ done: 2, failed: 1 })
    // 막대에는 마지막 장의 오류가 남는다 (무엇이 실패했는지)
    expect(useGeneration.getState().error).toBe('busy')
    // 고치기 전: "오류로 중단 — 2장 완료"
    expect(stopSummary()).toBe('2장 생성 완료 · 실패 1장')
  })

  it('a short batch where every image fails ran to the end — not "stopped"', async () => {
    gen = () => new StreamInterruptedError('끊겼습니다')
    await press(3)
    expect(calls).toHaveLength(3)
    expect(stopSummary()).toBe('0장 생성 완료 · 실패 3장')
  })

  it('a real stop (402) still says so', async () => {
    gen = (n) => (n === 1 ? new NaiHttpError('생성 실패 — Anlas가 부족합니다 (402)', 402) : null)
    await press(3)
    expect(stopSummary()).toBe('오류로 중단 — 1장 완료 · 실패 1장')
  })
})

describe('HTTP errors explained in Korean', () => {
  it('known statuses get a Korean line first and the server text after', () => {
    expect(httpErrorMessage('생성 실패', 402, 'Insufficient Anlas')).toBe('생성 실패 — Anlas가 부족합니다 (402: Insufficient Anlas)')
    expect(httpErrorMessage('생성 실패', 402, '', '남은 Anlas 10 · 1장당 약 30')).toBe(
      '생성 실패 — Anlas가 부족합니다 · 남은 Anlas 10 · 1장당 약 30 (402)'
    )
    expect(httpErrorHint(401)).toContain('토큰')
    expect(httpErrorHint(429)).toContain('다른 곳에서 생성 중')
    expect(httpErrorHint(400)).toContain('크기')
    expect(httpErrorHint(503)).toContain('서버')
    // 풀이가 없는 번호는 예전 모양 그대로
    expect(httpErrorMessage('생성 실패', 418, 'teapot')).toBe('생성 실패 (418) teapot')
  })

  it('the client builds the message from the response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 402, headers: new Headers(), text: async () => JSON.stringify({ message: 'Insufficient Anlas' }) }))
    )
    const req = { ...withParamDefaults({}), prompt: 'a', negativePrompt: '', seed: 1, characterPrompts: [], useCoords: false } as never
    const err = (await real.generateImage('t', req).catch((e: unknown) => e)) as InstanceType<typeof real.NaiHttpError>
    expect(err).toBeInstanceOf(real.NaiHttpError)
    expect(err.message).toBe('생성 실패 — Anlas가 부족합니다 (402: Insufficient Anlas)')
    expect(err.status).toBe(402)
    expect(err.detail).toBe('Insufficient Anlas')
  })

  it('Anlas shortage during a batch adds the balance and the cost of one image', async () => {
    useSettings.setState({ subscription: { tier: 'scroll', anlasFixed: 1000, anlasPurchased: 200 } })
    gen = () => new NaiHttpError('생성 실패 — Anlas가 부족합니다 (402: Insufficient Anlas)', 402, undefined, 'Insufficient Anlas')
    await press(1)
    expect(useGeneration.getState().error).toMatch(/^생성 실패 — Anlas가 부족합니다 · 남은 Anlas 1,200 · 1장당 약 \d+ \(402: Insufficient Anlas\)$/)
  })
})
