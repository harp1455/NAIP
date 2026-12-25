/// <reference types="node" />
/**
 * 0.14 생성 막대·프롬프트 화면 — 실패한 장 다시 생성, 최근 가변 프롬프트, 진행 수, Medium 스텝 잠금.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 프롬프트·최근 목록 스토어가 localStorage 에 저장한다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다
const disk = vi.hoisted(() => {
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

interface Sent {
  seed: number
  prompt: string
}
const calls: Sent[] = []
/** n번째(0부터) 요청에 던질 오류 — null 이면 그림을 돌려준다 */
let behave: ((n: number, request: { prompt: string }, signal?: AbortSignal) => Promise<Error | null> | Error | null) | null = null
vi.mock('../src/nai/client', () => {
  class NaiHttpError extends Error {
    status = 0
    retryAfterMs?: number
    constructor(message: string, status: number, retryAfterMs?: number) {
      super(message)
      this.status = status
      this.retryAfterMs = retryAfterMs
    }
  }
  return {
    NaiHttpError,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(),
    generateImage: vi.fn(async (_token: string, request: { seed: number; prompt: string }, _opts: unknown, signal?: AbortSignal) => {
      const n = calls.length
      calls.push({ seed: request.seed, prompt: request.prompt })
      const err = behave ? await behave(n, request, signal) : null
      if (err) throw err
      return {
        image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
        payload: { input: request.prompt, parameters: { negative_prompt: '' } },
        stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
      }
    })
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

import { renderToString } from 'react-dom/server'
import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { NaiHttpError } from '../src/nai/client'
import { StreamInterruptedError } from '../src/nai/stream'
import { DEFAULT_CAST_OPTIONS } from '../src/nai/cast'
import { useGeneration, type Batch, type PlanItem } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { usePrompt } from '../src/stores/prompt'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { useScenes } from '../src/stores/scenes'
import {
  canRetry,
  drawKey,
  failedItemsOf,
  retryBatchesFrom,
  retryFailed,
  retryLabel,
  retryRuns,
  summarize,
  useRetry,
  type FailedItem
} from '../src/stores/retry'
import { cleanRecent, pushRecent, recentKey, RECENT_LIMIT, useRecentPrompts } from '../src/stores/recentPrompts'
import { collectStoreData } from '../src/backup/stores'
import { Stepper } from '../src/components/ui'
import { fragmentSourceFrom, useFragments } from '../src/stores/fragments'
import { useFragmentSeq } from '../src/stores/fragmentSeq'
import { freeSpace } from '../src/storage'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 500 && useGeneration.getState().running; i++) await sleep(10)
  expect(useGeneration.getState().running).toBe(false)
  await sleep(20)
}
/** 언제나 실패하는 일시적 오류 (재시도 3번도 모두 실패 → 그 장만 실패하고 다음 장으로) */
const busy = (): Error => new NaiHttpError('busy', 500, 0)

async function press(count: number, patch: Partial<ReturnType<typeof usePrompt.getState>> = {}): Promise<void> {
  usePrompt.setState({ count, ...patch })
  await useGeneration.getState().start()
  await idle()
}

beforeEach(async () => {
  calls.length = 0
  behave = null
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useSettings.setState({ token: 'pst-test', autoSave: false, background: false, keepAwake: false, vibrate: false, streaming: false, historyLimit: 0, delayMin: 0, delayMax: 0 })
  useCharacters.setState({ folders: [], characters: [], slots: [], options: { ...DEFAULT_CAST_OPTIONS }, cursors: {} })
  useScenes.setState({ scenes: [], folders: [] })
  usePrompt.setState({ base: '1girl', additional: 'smile', detail: '', negative: '', seed: '', count: 1, presets: [], activePresetId: null })
  useRetry.getState().reset()
  useRecentPrompts.setState({ additional: [] })
  useGeneration.setState({ error: null })
  useFragments.setState({ folders: [], fragments: [] })
  useFragmentSeq.setState({ next: {}, epoch: 0 })
  await useHistory.getState().init()
})

/** 계속 실패하는 장 (0부터, 같은 장의 재시도는 같은 시드라 시드가 바뀌면 다음 장) */
function failImages(fail: (image: number) => Error | null): void {
  let image = -1
  let lastSeed = -1
  behave = (_n, req) => {
    const seed = (req as unknown as { seed: number }).seed
    if (seed !== lastSeed) image++
    lastSeed = seed
    return fail(image)
  }
}
const retryNow = (id: number): Promise<boolean> =>
  retryFailed(
    () => id++,
    (batches) => useGeneration.getState().enqueueBatches(batches)
  )

describe('retry failed images', () => {
  it('offers only the failed images and re-runs them once with the same seeds and prompt', async () => {
    // 5장 중 2번째·4번째 장이 계속 실패 (각 장 4번 요청 = 처음 + 재시도 3번)
    let image = -1
    let lastSeed = -1
    behave = (_n, req) => {
      const seed = (req as unknown as { seed: number }).seed
      if (seed !== lastSeed) image++
      lastSeed = seed
      return image === 1 || image === 3 ? busy() : null
    }
    await press(5)
    expect(useGeneration.getState().failed).toBe(2)
    const s = useRetry.getState().summary
    expect(s).toEqual({ failed: 2, unsent: 0, interrupted: 0, sameSeed: true })
    expect(retryLabel(s!)).toBe('실패 2장 다시 생성')
    const failedSeeds = [...new Set(calls.map((c) => c.seed))].filter((_, i) => i === 1 || i === 3)

    behave = null
    calls.length = 0
    const batches = useRetry.getState().take(() => 9001)
    // 꺼내면 비운다 — 두 번 눌러도 다시 꺼낼 것이 없다
    expect(useRetry.getState().take(() => 9002)).toEqual([])
    expect(useRetry.getState().summary).toBeNull()
    expect(batches).toHaveLength(1)
    expect(batches[0].label).toBe('메인 프롬프트 · 5장 · 다시 2장')
    await useGeneration.getState().enqueueBatches(batches)
    await idle()
    expect(calls.map((c) => c.seed)).toEqual(failedSeeds)
    expect(calls.every((c) => c.prompt === '1girl, smile')).toBe(true)
    expect(useRetry.getState().summary).toBeNull()
    expect(useHistory.getState().items).toHaveLength(5)
  }, 30000)

  it('after an error stop, also offers the images that were never sent (fixed seed keeps its +offset)', async () => {
    behave = (n) => (n === 1 ? new NaiHttpError('Anlas 부족', 402) : null)
    await press(4, { seed: '100' })
    expect(calls.map((c) => c.seed)).toEqual([100, 101])
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 2, interrupted: 0, sameSeed: true })
    expect(retryLabel(useRetry.getState().summary!)).toBe('못 만든 3장 다시 생성')

    behave = null
    calls.length = 0
    // 그사이 화면의 시드·프롬프트를 바꿔도 다시 생성은 그때 설정 그대로
    usePrompt.setState({ seed: '', additional: 'angry' })
    await useGeneration.getState().enqueueBatches(useRetry.getState().take(() => 9003))
    await idle()
    expect(calls.map((c) => c.seed)).toEqual([101, 102, 103])
    expect(calls.every((c) => c.prompt === '1girl, smile')).toBe(true)
  }, 30000)

  it('does not offer the images left when the user stopped', async () => {
    behave = async (n, _req, signal) => {
      if (n === 0) return busy()
      if (n >= 4) {
        // 두 번째 장에서 사용자가 멈춘다
        setTimeout(() => useGeneration.getState().stop(), 5)
        await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()))
        return new DOMException('Aborted', 'AbortError')
      }
      return busy()
    }
    await press(5)
    // 첫 장만 실패 (중지 뒤의 장은 넣지 않는다)
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 0, interrupted: 0, sameSeed: true })
  }, 30000)

  it('says 같은 설정 (not 같은 시드) when never-sent images get new random seeds', async () => {
    behave = (n) => (n === 1 ? new NaiHttpError('Anlas 부족', 402) : null)
    await press(4)
    const failedSeed = calls[1].seed
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 2, interrupted: 0, sameSeed: false })
    behave = null
    calls.length = 0
    await useGeneration.getState().enqueueBatches(useRetry.getState().take(() => 9010))
    await idle()
    expect(calls).toHaveLength(3)
    // 실패한 장은 그때의 시드, 보내지 못한 두 장은 새 무작위 시드
    expect(calls[0].seed).toBe(failedSeed)
    expect(useHistory.getState().items).toHaveLength(4)
  }, 30000)

  it('does not offer a resend after a bad request (400) — the same payload fails the same way', async () => {
    behave = (n) => (n === 1 ? new NaiHttpError('잘못된 요청', 400) : null)
    await press(4)
    expect(calls).toHaveLength(2)
    expect(useGeneration.getState().error).toBe('잘못된 요청')
    expect(useRetry.getState().summary).toBeNull()
    // 앞서 일시적 오류로 실패한 장은 그대로 남기고, 400으로 멈춘 뒤 보내지 못한 장은 넣지 않는다
    calls.length = 0
    let image = -1
    let lastSeed = -1
    behave = (_n, req) => {
      const seed = (req as unknown as { seed: number }).seed
      if (seed !== lastSeed) image++
      lastSeed = seed
      return image === 0 ? busy() : image === 2 ? new NaiHttpError('잘못된 요청', 400) : null
    }
    await press(5, { seed: '7' })
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 0, interrupted: 0, sameSeed: true })
    expect(failedItemsOf([{ offset: 0 }, { offset: 1 }], new Set(), new Map([[0, { seed: 1, status: 413 }]]), true)).toEqual([])
  }, 30000)

  it('marks images cut off mid-generation (possibly already charged)', async () => {
    behave = (n) => (n === 0 ? new StreamInterruptedError('끊겼습니다') : null)
    await press(2)
    expect(calls).toHaveLength(2)
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 0, interrupted: 1, sameSeed: true })
  })

  it('a new run closes the old offer', async () => {
    behave = (n) => (n === 0 ? new NaiHttpError('Anlas 부족', 402) : null)
    await press(1)
    expect(useRetry.getState().summary).not.toBeNull()
    behave = null
    await press(1)
    expect(useRetry.getState().summary).toBeNull()
  })

  it('leaves scene reservations and project images to their own retry paths', () => {
    const plain: PlanItem = { offset: 0 }
    const reserved: PlanItem = { offset: 1, scene: { id: 1, name: 's', prompt: '', negative: '', reserved: true } }
    const regenScene: PlanItem = { offset: 0, scene: { id: 1, name: 's', prompt: '', negative: '', reserved: false } }
    const project = { offset: 2, project: { tag: { projectId: 'p', key: 'k' } } } as unknown as PlanItem
    expect([plain, reserved, regenScene, project].map(canRetry)).toEqual([true, false, true, false])
    const failedAt = new Map([
      [0, { seed: 5 }],
      [1, { seed: 6 }],
      [3, { seed: 8 }]
    ])
    const items = failedItemsOf([plain, reserved, { offset: 2 }, project, { offset: 4 }], new Set([2]), failedAt, true)
    expect(items.map((f) => [f.item.offset, f.sent, f.seed])).toEqual([
      [0, true, 5],
      [4, false, undefined]
    ])
    expect(failedItemsOf([{ offset: 0 }, { offset: 1 }], new Set(), new Map([[0, { seed: 1 }]]), false)).toHaveLength(1)
  })

  it('builds retry batches with the failed seeds, fresh keys and the first failed draw state', () => {
    const lib = { folders: [], fragments: [] }
    const draw = { counters: [['x', 3]] as [string, number][], states: [] }
    const batch = {
      id: 1,
      label: '메인 프롬프트 · 6장 · 다시 3장',
      fixedSeed: null,
      plan: [{ offset: 0, key: 0 }, { offset: 1, key: 1 }, { offset: 2, key: 2 }],
      resumeDraw: { counters: [], states: [] },
      fragmentLib: lib,
      fragments: fragmentSourceFrom(lib)
    } as unknown as Batch
    const [out] = retryBatchesFrom(
      [{ batch, items: [{ item: batch.plan[1], sent: true, seed: 42, draw }, { item: batch.plan[2], sent: false }] }],
      () => 77,
      () => 555
    )
    expect(out.id).toBe(77)
    expect(out.label).toBe('메인 프롬프트 · 6장 · 다시 2장')
    // 장마다 시드를 정해 둔다 — 고정 시드 0 + offset (실패한 장은 그때의 시드, 무작위였던 보내지 못한 장은 새 시드)
    expect(out.fixedSeed).toBe(0)
    expect(out.plan).toEqual([{ offset: 42 }, { offset: 555 }])
    expect(out.resumeDraw).toEqual(draw)
    // 원래 배치는 그대로
    expect(batch.plan[1]).toEqual({ offset: 1, key: 1 })
    // 아무 장도 뽑지 못하고 멈춘 배치는 원래 시작 상태로
    const [fresh] = retryBatchesFrom([{ batch, items: batch.plan.map((item) => ({ item, sent: false })) }], () => 78)
    expect(fresh.resumeDraw).toEqual({ counters: [], states: [] })
    expect(summarize([{ batch, items: [] }])).toBeNull()
  })
})

describe('retry keeps each image on its own sequential fragment line', () => {
  const hair = (lines: string[]): void => {
    useFragments.setState({ folders: [], fragments: [{ id: 1, name: 'hair', folderId: null, content: lines.join('\n') }] })
  }

  it('re-sends images 2 and 4 of <*hair> with their own lines, not the next ones in a row', async () => {
    hair(['red', 'blue', 'green', 'black'])
    failImages((i) => (i === 1 || i === 3 ? busy() : null))
    await press(4, { additional: '<*hair>' })
    const first = [...new Map(calls.map((c) => [c.seed, c.prompt])).entries()]
    expect(first.map(([, p]) => p)).toEqual(['1girl, red', '1girl, blue', '1girl, green', '1girl, black'])
    behave = null
    calls.length = 0
    expect(await retryNow(9100)).toBe(true)
    await idle()
    // 하나로 이어 뽑으면 blue, green 이 나가 black 은 끝내 안 나오고 green 이 두 장이 된다
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, blue', '1girl, black'])
    // 그 장의 시드도 그 장의 줄과 함께
    expect(calls.map((c) => c.seed)).toEqual([first[1][0], first[3][0]])
    expect(useHistory.getState().items.map((h) => h.prompt).sort()).toEqual(
      ['1girl, black', '1girl, blue', '1girl, green', '1girl, red']
    )
  }, 30000)

  it('after a transient failure and then an error stop, sends blue, black, white with the fixed seed +offset', async () => {
    hair(['red', 'blue', 'green', 'black', 'white'])
    failImages((i) => (i === 1 ? busy() : i === 3 ? new NaiHttpError('Anlas 부족', 402) : null))
    await press(5, { additional: '<*hair>', seed: '50' })
    expect(useRetry.getState().summary).toEqual({ failed: 2, unsent: 1, interrupted: 0, sameSeed: true })
    behave = null
    calls.length = 0
    await retryNow(9200)
    await idle()
    expect(calls).toEqual([
      { seed: 51, prompt: '1girl, blue' },
      { seed: 53, prompt: '1girl, black' },
      { seed: 54, prompt: '1girl, white' }
    ])
  }, 30000)

  it('an error stop before any image keeps the never-sent images on lines from the first', async () => {
    hair(['red', 'blue', 'green'])
    behave = (n) => (n === 0 ? new NaiHttpError('Anlas 부족', 402) : null)
    await press(3, { additional: '<*hair>', seed: '10' })
    behave = null
    calls.length = 0
    await retryNow(9300)
    await idle()
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, red', '1girl, blue', '1girl, green'])
  }, 30000)

  it('when saving an image stops the batch, the never-sent images continue from where the batch stopped', async () => {
    hair(['red', 'blue', 'green', 'black', 'white'])
    failImages((i) => (i === 1 ? busy() : null))
    // 세 번째 그림을 히스토리에 넣다가 실패 → 배치가 오류로 멈춘다 (그 그림은 받았으니 다시 보내지 않는다)
    const add = useHistory.getState().add
    let saves = 0
    useHistory.setState({
      add: (async (...args: Parameters<typeof add>) => {
        if (++saves === 2) throw new Error('저장 공간이 가득 찼습니다')
        return add(...args)
      }) as typeof add
    })
    try {
      await press(5, { additional: '<*hair>', seed: '70' })
    } finally {
      useHistory.setState({ add })
    }
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 2, interrupted: 0, sameSeed: true })
    behave = null
    calls.length = 0
    await retryNow(9350)
    await idle()
    expect(calls).toEqual([
      { seed: 71, prompt: '1girl, blue' },
      { seed: 73, prompt: '1girl, black' },
      { seed: 74, prompt: '1girl, white' }
    ])
  }, 30000)

  it('an error stop in one part of a split retry keeps the other parts on offer', async () => {
    hair(['red', 'blue', 'green', 'black'])
    failImages((i) => (i === 1 || i === 3 ? busy() : null))
    await press(4, { additional: '<*hair>' })
    // 다시 생성의 첫 배치(blue)에서 Anlas 부족 → 대기 중인 둘째 배치(black)는 돌지 못한다
    calls.length = 0
    behave = (n) => (n === 0 ? new NaiHttpError('Anlas 부족', 402) : null)
    await retryNow(9450)
    await idle()
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, blue'])
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 1, interrupted: 0, sameSeed: true })
    behave = null
    calls.length = 0
    await retryNow(9460)
    await idle()
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, blue', '1girl, black'])
  }, 30000)

  it('queued batches cancelled by an error stop are offered as never made', async () => {
    let open!: () => void
    const gate = new Promise<void>((r) => (open = r))
    behave = async (n) => {
      if (n === 0) await gate
      return n === 1 ? new NaiHttpError('Anlas 부족', 402) : null
    }
    usePrompt.setState({ count: 2, seed: '300', additional: 'smile' })
    const run = useGeneration.getState().start()
    await sleep(30)
    expect(useGeneration.getState().running).toBe(true)
    // 생성 중에 한 번 더 눌러 대기열에 넣는다 — 앞 배치가 Anlas 부족으로 멈추면 이 배치는 돌지 못한다
    usePrompt.setState({ count: 3, seed: '400', additional: 'angry' })
    await useGeneration.getState().start()
    expect(useGeneration.getState().queue).toHaveLength(1)
    open()
    await run
    await idle()
    expect(calls.map((c) => c.seed)).toEqual([300, 301])
    expect(useRetry.getState().summary).toEqual({ failed: 1, unsent: 3, interrupted: 0, sameSeed: true })
    behave = null
    calls.length = 0
    await retryNow(9470)
    await idle()
    expect(calls).toEqual([
      { seed: 301, prompt: '1girl, smile' },
      { seed: 400, prompt: '1girl, angry' },
      { seed: 401, prompt: '1girl, angry' },
      { seed: 402, prompt: '1girl, angry' }
    ])
  }, 30000)

  it('a retry that fails again keeps the lines for the next retry', async () => {
    hair(['red', 'blue', 'green', 'black'])
    failImages((i) => (i === 1 || i === 3 ? busy() : null))
    await press(4, { additional: '<*hair>' })
    // 다시 생성에서 black 장이 또 실패
    calls.length = 0
    failImages((i) => (i === 1 ? busy() : null))
    await retryNow(9400)
    await idle()
    expect(useRetry.getState().summary).toMatchObject({ failed: 1, unsent: 0 })
    behave = null
    calls.length = 0
    await retryNow(9500)
    await idle()
    expect(calls.map((c) => c.prompt)).toEqual(['1girl, black'])
  }, 60000)

  it('splits only where the draw state moved between the failed images', () => {
    const lib = { folders: [], fragments: [] }
    const batch = {
      id: 1,
      label: '메인 프롬프트 · 6장',
      fixedSeed: null,
      plan: [0, 1, 2, 3, 4, 5].map((offset) => ({ offset })),
      fragmentLib: lib,
      fragments: fragmentSourceFrom(lib)
    } as unknown as Batch
    const d = (n: number): { counters: [string, number][]; states: [] } => ({ counters: n ? [['hair', n]] : [], states: [] })
    const f = (pos: number, extra: Partial<FailedItem> = {}): FailedItem => ({ item: batch.plan[pos], sent: true, seed: pos, pos, ...extra })
    const runs = (items: FailedItem[], b: Batch = batch): number[][] => retryRuns(b, items).map((r) => r.map((x) => x.pos!))
    // 순차 조각이 장마다 움직였다 — 떨어진 장은 따로
    expect(runs([f(1, { draw: d(1) }), f(3, { draw: d(3) })])).toEqual([[1], [3]])
    // 이웃한 장, 멈춘 뒤 보내지 못한 장은 이어서
    expect(runs([f(1, { draw: d(1) }), f(2, { draw: d(2) }), f(4, { draw: d(4) }), f(5, { sent: false })])).toEqual([[1, 2], [4, 5]])
    // 뽑기 상태가 그대로였다(순차를 쓰지 않았다) — 떨어져 있어도 한 배치
    const plainState = { seq: {}, slots: {}, vars: {} }
    expect(runs([f(0, { draw: { counters: [], states: [] } }), f(3, { draw: { counters: [], states: [['batch', plainState]] } })])).toEqual([[0, 3]])
    // 문장 그대로 다시 생성(뽑지 않는다)은 언제나 한 배치
    expect(runs([f(0, { draw: null }), f(4, { draw: null })], { ...batch, verbatim: true })).toEqual([[0, 4]])
    // 키 순서가 달라도 같은 상태
    expect(drawKey({ counters: [['a', 1], ['b', 2]], states: [] })).toBe(drawKey({ counters: [['b', 2], ['a', 1]], states: [] }))

    // 묶음마다 배치 하나 — 그 묶음 첫 장의 뽑기 상태에서
    const out = retryBatchesFrom([{ batch, items: [f(1, { draw: d(1) }), f(3, { draw: d(3) }), f(4, { sent: false })] }], ((n) => () => n++)(50))
    expect(out.map((b) => [b.id, b.label, b.plan.map((p) => p.offset), b.resumeDraw])).toEqual([
      [50, '메인 프롬프트 · 6장 · 다시 1장', [1], d(1)],
      [51, '메인 프롬프트 · 6장 · 다시 2장', [3, expect.any(Number)], d(3)]
    ])
  })

  it('gives the first never-sent image the draw state it would have been drawn from', () => {
    const plan: PlanItem[] = [0, 1, 2, 3].map((offset) => ({ offset }))
    const at = { counters: [['hair', 2]] as [string, number][], states: [] }
    const items = failedItemsOf(plan, new Set([0]), new Map([[1, { seed: 1, draw: { counters: [['hair', 1]] as [string, number][], states: [] }, status: 402 }]]), true, { pos: 2, draw: at })
    expect(items.map((x) => [x.pos, x.sent, x.draw])).toEqual([
      [1, true, { counters: [['hair', 1]], states: [] }],
      [2, false, at],
      [3, false, undefined]
    ])
  })
})

describe('retry offer when the retry cannot start', () => {
  it('stays when there is no token, and works once the token is set', async () => {
    behave = (n) => (n === 1 ? new NaiHttpError('토큰이 잘못됐습니다', 401) : null)
    await press(3, { seed: '20' })
    const offer = useRetry.getState().summary
    expect(offer).toEqual({ failed: 1, unsent: 1, interrupted: 0, sameSeed: true })
    useSettings.setState({ token: '' })
    behave = null
    calls.length = 0
    expect(await retryNow(9600)).toBe(false)
    expect(useGeneration.getState().error).toContain('API 토큰')
    expect(useRetry.getState().summary).toEqual(offer)
    expect(calls).toHaveLength(0)
    useSettings.setState({ token: 'pst-test' })
    expect(await retryNow(9700)).toBe(true)
    await idle()
    expect(calls.map((c) => c.seed)).toEqual([21, 22])
    expect(useRetry.getState().summary).toBeNull()
  }, 30000)

  it('stays when the low-space warning is declined', async () => {
    failImages((i) => (i === 0 ? busy() : null))
    await press(2)
    const offer = useRetry.getState().summary
    expect(offer).toMatchObject({ failed: 1 })
    const nav = globalThis.navigator as unknown as Record<string, unknown>
    const g = globalThis as unknown as Record<string, unknown>
    let quota = 1
    Object.defineProperty(nav, 'storage', { value: { estimate: async () => ({ quota, usage: 0 }) }, configurable: true })
    const asked: string[] = []
    g.confirm = (m: string) => (asked.push(m), false)
    try {
      await freeSpace(true)
      behave = null
      calls.length = 0
      expect(await retryNow(9800)).toBe(false)
      expect(asked).toHaveLength(1)
      expect(calls).toHaveLength(0)
      expect(useRetry.getState().summary).toEqual(offer)
    } finally {
      quota = 1e12
      await freeSpace(true)
      delete nav.storage
      delete g.confirm
    }
    expect(await retryNow(9900)).toBe(true)
    await idle()
    expect(calls).toHaveLength(1)
  }, 30000)
})

describe('recent 가변 prompts', () => {
  it('remembers the 가변 prompt of generated images, newest first, once each', async () => {
    await press(2)
    expect(useRecentPrompts.getState().additional.map((r) => r.text)).toEqual(['smile'])
    await press(1, { additional: 'crying, tears' })
    await press(1, { additional: '  smile ' })
    expect(useRecentPrompts.getState().additional.map((r) => r.text)).toEqual(['smile', 'crying, tears'])
    // 이 기기에만 — 저장은 따로, 백업에는 들어가지 않는다
    expect(JSON.parse(disk.get('naip-recent-prompts')!).state.additional).toHaveLength(2)
    expect(JSON.stringify(collectStoreData())).not.toContain('crying, tears')
  })

  it('does not remember a prompt whose images all failed, or an empty one', async () => {
    behave = () => new NaiHttpError('bad', 400)
    await press(1, { additional: 'never made' })
    behave = null
    await press(1, { additional: '' })
    expect(useRecentPrompts.getState().additional).toEqual([])
  })

  it('a full storage does not stop generation or lose the received image', async () => {
    const real = localStorage.setItem
    localStorage.setItem = (k: string, v: string) => {
      if (k === 'naip-recent-prompts') throw new DOMException("Setting the value of 'naip-recent-prompts' exceeded the quota", 'QuotaExceededError')
      real(k, v)
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await press(2, { additional: 'new one' })
    } finally {
      localStorage.setItem = real
      warn.mockRestore()
    }
    expect(calls).toHaveLength(2)
    expect(useGeneration.getState().error).toBeNull()
    expect(useHistory.getState().items).toHaveLength(2)
    // 메모리에는 남는다 (다음 저장 때 다시 써 본다)
    expect(useRecentPrompts.getState().additional.map((r) => r.text)).toEqual(['new one'])
  })

  it('keeps at most 20 and treats spacing differences as the same prompt', () => {
    let list = cleanRecent([])
    for (let i = 0; i < 25; i++) list = pushRecent(list, `tag${i}`, i)
    expect(list).toHaveLength(RECENT_LIMIT)
    expect(list[0].text).toBe('tag24')
    list = pushRecent(list, 'tag10', 99)
    expect(list.filter((r) => r.text === 'tag10')).toHaveLength(1)
    expect(list[0]).toEqual({ text: 'tag10', ts: 99 })
    expect(recentKey('a ,b,\n c')).toBe(recentKey('a, b, c'))
    expect(pushRecent([{ text: 'a, b', ts: 1 }], 'a,b', 2)).toEqual([{ text: 'a,b', ts: 2 }])
  })

  it('reads damaged stored values without failing', () => {
    expect(cleanRecent(null)).toEqual([])
    expect(cleanRecent([null, 3, 'x', { text: '' }, { text: 'ok', ts: 'bad' }, { text: 'ok ' }])).toEqual([{ text: 'ok', ts: 0 }])
  })

  it('remove and clear can be undone with restore', () => {
    useRecentPrompts.setState({ additional: [{ text: 'a', ts: 2 }, { text: 'b', ts: 1 }] })
    const before = useRecentPrompts.getState().additional
    useRecentPrompts.getState().remove('a')
    expect(useRecentPrompts.getState().additional.map((r) => r.text)).toEqual(['b'])
    useRecentPrompts.getState().clear()
    expect(useRecentPrompts.getState().additional).toEqual([])
    useRecentPrompts.getState().restore(before)
    expect(useRecentPrompts.getState().additional).toEqual(before)
  })
})

describe('stepper', () => {
  it('a disabled stepper renders its buttons and input disabled', () => {
    const html = renderToString(<Stepper label="스텝" value={14} min={1} max={50} disabled onChange={() => {}} />)
    expect(html.match(/disabled=""/g)).toHaveLength(3)
    const on = renderToString(<Stepper label="스텝" value={14} min={1} max={50} onChange={() => {}} />)
    expect(on).not.toContain('disabled=""')
  })
})
