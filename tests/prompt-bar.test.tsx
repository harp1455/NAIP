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
import { canRetry, failedItemsOf, retryBatchesFrom, retryLabel, summarize, useRetry } from '../src/stores/retry'
import { cleanRecent, pushRecent, recentKey, RECENT_LIMIT, useRecentPrompts } from '../src/stores/recentPrompts'
import { collectStoreData } from '../src/backup/stores'
import { Stepper } from '../src/components/ui'
import { fragmentSourceFrom } from '../src/stores/fragments'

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
  await useHistory.getState().init()
})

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
