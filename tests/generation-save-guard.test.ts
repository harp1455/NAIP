/**
 * 생성 중 저장이 실패할 때 — "보냄" 기록을 못 쓰면 그 장을 보내지 않고 멈춘다(앱이 꺼지면 다시 보낼 수 있어서),
 * 받은(과금한) 그림을 히스토리에 넣지 못하면 버리지 않고 들고 있다가 "다시 저장"으로 넣는다, 보관 한도 정리 실패로 멈추지 않는다.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Request {
  seed: number
  prompt: string
  negativePrompt: string
}
/** 보낸 요청의 시드 */
const calls: { seed: number }[] = []
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const run = async (_t: string, request: Request) => {
    calls.push({ seed: request.seed })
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
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(run),
    generateImage: vi.fn(run)
  }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: vi.fn(async () => 'data:image/jpeg;base64,AAAA'),
  normalizeInpaintMask: async () => null,
  processCharRefImage: async () => '',
  processCharRefImageV5: async () => '',
  resizeToPngBase64: async () => '',
  blobToBase64: async () => '',
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))
import { getStorage, setStorageForTests } from '../src/storage'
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
import { saveUnsaved, useUnsaved } from '../src/stores/unsaved'
import { makeThumb } from '../src/lib/image'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 1000 && useGeneration.getState().running; i++) await sleep(5)
  expect(useGeneration.getState().running).toBe(false)
  await sleep(10)
}
async function press(count: number, patch: Partial<ReturnType<typeof usePrompt.getState>> = {}): Promise<void> {
  usePrompt.setState({ count, ...patch })
  await useGeneration.getState().start()
  await idle()
}

beforeEach(async () => {
  calls.length = 0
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
  await useHistory.getState().init()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the "sent" record must be written before a request goes out', () => {
  it('a failed write is tried once more, then the image is not sent and the batch stops', async () => {
    const { queue } = await getStorage()
    const mark = vi.spyOn(queue, 'mark').mockRejectedValue(new Error('SQLITE_FULL: database or disk is full'))
    await press(2)
    // 고치기 전: 기록 실패를 삼키고 보냈다 — 앱이 죽으면 이어서 생성이 이 장을 다시 보낸다
    expect(calls).toHaveLength(0)
    expect(mark.mock.calls.filter((c) => c[2] === 'sending')).toHaveLength(2)
    expect(useGeneration.getState().error).toMatch(/^진행 기록을 저장하지 못해 보내기 전에 멈췄습니다 — 저장 공간을 확인하세요/)
    // 보내지 않은 장이라 과금 걱정 없이 다시 생성할 수 있다
    expect(useRetry.getState().summary).toEqual({ failed: 0, unsent: 2, interrupted: 0, sameSeed: false })
  })

  it('one failed write that works the second time sends normally', async () => {
    const { queue } = await getStorage()
    const original = queue.mark.bind(queue)
    let failedOnce = false
    vi.spyOn(queue, 'mark').mockImplementation(async (...args) => {
      if (args[2] === 'sending' && !failedOnce) {
        failedOnce = true
        throw new Error('busy')
      }
      return original(...args)
    })
    await press(2)
    expect(calls).toHaveLength(2)
    expect(useGeneration.getState()).toMatchObject({ done: 2, error: null })
  })
})

describe('an image that came back but could not be saved is kept', () => {
  it('holds the paid image in memory, says why in Korean, and saves it later', async () => {
    const { history } = await getStorage()
    const add = vi.spyOn(history, 'add').mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'))
    await press(3)
    expect(calls).toHaveLength(1)
    expect(useGeneration.getState().error).toBe(
      '저장 공간이 부족해 받은 그림 1장을 저장하지 못하고 멈췄습니다 — 공간을 비운 뒤 "다시 저장"을 누르세요'
    )
    // 고치기 전: 받은 그림이 어디에도 남지 않았다
    expect(useUnsaved.getState().items).toHaveLength(1)
    expect(useHistory.getState().total).toBe(0)
    // 받은 장은 다시 생성에 넣지 않는다 (이미 과금됐다) — 보내지 않은 2장만
    expect(useRetry.getState().summary).toMatchObject({ failed: 0, unsent: 2 })

    expect(await saveUnsaved()).toBe(1)
    expect(add).toHaveBeenCalledTimes(2)
    expect(useUnsaved.getState().items).toHaveLength(0)
    expect(useHistory.getState().total).toBe(1)
    expect(useHistory.getState().recent[0].seed).toBe(calls[0].seed)
  })

  it('the generate bar shows the kept images with a save button only while there are some', async () => {
    const { createElement } = await import('react')
    const { renderToString } = await import('react-dom/server')
    const { UnsavedImages } = await import('../src/components/UnsavedImages')
    expect(renderToString(createElement(UnsavedImages))).toBe('')
    const { history } = await getStorage()
    vi.spyOn(history, 'add').mockRejectedValueOnce(new Error('SQLITE_FULL'))
    await press(1)
    // 서버 렌더는 스토어의 처음 상태를 읽는다 — 그동안 지금 상태를 거기에 둔다
    const initial = useUnsaved.getInitialState()
    const kept = initial.items
    initial.items = useUnsaved.getState().items
    const html = renderToString(createElement(UnsavedImages))
    initial.items = kept
    expect(html).toContain('저장하지 못한 그림 <!-- -->1<!-- -->장')
    expect(html).toContain('다시 저장')
  })

  it('a thumbnail that cannot be made does not lose the paid image', async () => {
    vi.mocked(makeThumb).mockRejectedValueOnce(new Error('decode failed'))
    await press(2)
    // 고치기 전: 저장 전에 썸네일에서 멈춰 받은 그림이 기록에도 "다시 저장"에도 남지 않고 영어 오류가 떴다
    expect(calls).toHaveLength(2)
    expect(useGeneration.getState()).toMatchObject({ done: 2, error: null })
    expect(useHistory.getState().total).toBe(2)
    expect(useUnsaved.getState().items).toHaveLength(0)
    // 빈 썸네일은 목록이 원본으로 다시 만든다 (repairThumb)
    expect(useHistory.getState().recent.find((m) => m.seed === calls[0].seed)?.thumb).toBe('')
  })

  it('a save that still fails keeps the image', async () => {
    const { history } = await getStorage()
    vi.spyOn(history, 'add').mockRejectedValue(new Error('SQLITE_FULL'))
    await press(1)
    expect(useUnsaved.getState().items).toHaveLength(1)
    expect(await saveUnsaved()).toBe(0)
    expect(useUnsaved.getState().items).toHaveLength(1)
  })

  it('a failing cleanup for the keep limit does not stop the run (the image is already saved)', async () => {
    useSettings.setState({ historyLimit: 1 })
    const { history } = await getStorage()
    vi.spyOn(history, 'oldestIds').mockRejectedValue(new Error('locked'))
    await press(3)
    expect(calls).toHaveLength(3)
    expect(useGeneration.getState()).toMatchObject({ done: 3, error: null })
    expect(useUnsaved.getState().items).toHaveLength(0)
  })
})
