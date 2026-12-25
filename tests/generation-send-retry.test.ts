/**
 * 0.14 생성 쪽 검토 수정 (v014d generation) — 저장 공간이 꽉 찼을 때, 보낼 문장 보기와 실제로 보낸 것,
 * 첫 장이 실패한 "배치에 한 번" 다시 생성, 토큰 확인 중의 다시 생성·확인 중 표시, 끊긴 장 빼고 다시 생성,
 * 프롬프트 칸 토큰 표시가 세는 문장. 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어들이 localStorage 에 저장한다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다. full이면 저장 한도 초과로 던진다
const disk = vi.hoisted(() => {
  const m = new Map<string, string>()
  const state = { full: false, throws: 0 }
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (state.full) {
        state.throws++
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      }
      m.set(k, String(v))
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return state
})

interface Sent {
  seed: number
  prompt: string
  chars: string[]
}
const sent: Sent[] = []
/** 시드·몇 번째 시도 → 실패 상태 (null = 성공) */
let failWith: (seed: number, attempt: number) => number | null = () => null
const attempts = new Map<number, number>()
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const run = async (_t: string, request: { seed: number; prompt: string; characterPrompts: { prompt: string }[]; negativePrompt: string }) => {
    sent.push({ seed: request.seed, prompt: request.prompt, chars: request.characterPrompts.map((c) => c.prompt) })
    const a = attempts.get(request.seed) ?? 0
    attempts.set(request.seed, a + 1)
    const status = failWith(request.seed, a)
    // retry-after 0 — 재시도 사이를 기다리지 않는다
    if (status) throw new actual.NaiHttpError(`mock ${status}`, status, 0)
    return {
      image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
      payload: { input: request.prompt, parameters: { negative_prompt: request.negativePrompt } },
      stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
    }
  }
  return {
    ...actual,
    fetchSubscription: vi.fn(async () => ({ tier: 3, active: true, anlas: 100, perks: {} })),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(run),
    generateImage: vi.fn(run)
  }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => 'MASK',
  processCharRefImage: async () => 'LETTERBOX',
  processCharRefImageV5: async () => 'BUCKET',
  resizeToPngBase64: async () => 'SRC',
  blobToBase64: async () => '',
  toPngBase64: async () => ({ base64: '', width: 1, height: 1 }),
  pngDataUrl: (b: string) => `data:image/png;base64,${b}`,
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))
// 토큰 수는 흉내 낸다 — 늦게 답하게 할 수 있다 (V5 첫 사전 읽기). 센 문장도 남긴다
const counted: string[][] = []
let tokenDelayMs = 0
let tokenTotal = 1
vi.mock('../src/lib/tokens', () => ({
  countPromptTokens: vi.fn(async (_model: string, texts: readonly string[]) => {
    counted.push([...texts])
    if (tokenDelayMs) await new Promise((r) => setTimeout(r, tokenDelayMs))
    return { each: texts.map(() => 0), total: tokenTotal }
  }),
  useDeferredTokenCounts: () => []
}))

import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { previewNextSend, promptTokenTexts, regenerateBusyNote, useGeneration } from '../src/stores/generation'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { useFragments } from '../src/stores/fragments'
import { useFragmentSeq } from '../src/stores/fragmentSeq'
import { useScenes } from '../src/stores/scenes'
import { useSource } from '../src/stores/source'
import { useRefs } from '../src/stores/refs'
import { answerTokenWarn, registerTokenWarnHost, useTokenWarn } from '../src/stores/tokenWarn'
import { DEFAULT_CAST_OPTIONS, type CastSlot, type DrawState } from '../src/nai/cast'
import { drawKey, retryFailed, safeRetryCount, summarize, useRetry, withBatchPicks, type FailedBatch } from '../src/stores/retry'
import type { Batch, DrawSnapshot, PlanItem } from '../src/stores/generation'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 800 && (useGeneration.getState().running || useGeneration.getState().preparing); i++) await sleep(5)
  expect(useGeneration.getState().running).toBe(false)
}
const bySeed = (seed: number): Sent | undefined => [...sent].reverse().find((s) => s.seed === seed)

const CHARS = [
  { id: 1, name: 'A', folderId: null, base: 'ca', additional: '', detail: '', negative: '', variations: [] },
  { id: 2, name: 'B', folderId: null, base: 'cb', additional: '', detail: '', negative: '', variations: [] },
  { id: 3, name: 'C', folderId: null, base: 'cc', additional: '', detail: '', negative: '', variations: [] },
  { id: 4, name: 'D', folderId: null, base: 'cd', additional: '', detail: '', negative: '', variations: [] }
]
const slot = (p: Partial<CastSlot> = {}): CastSlot => ({
  id: 77,
  enabled: true,
  mode: 'sequential',
  charId: null,
  candidates: [1, 2, 3, 4].map((id) => ({ kind: 'char' as const, id, weight: 1 })),
  chance: 100,
  wrap: true,
  center: null,
  ...p
})

beforeEach(async () => {
  disk.full = false
  disk.throws = 0
  sent.length = 0
  counted.length = 0
  attempts.clear()
  failWith = () => null
  tokenDelayMs = 0
  tokenTotal = 1
  vi.restoreAllMocks()
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useSettings.setState({ token: 'pst-test', autoSave: false, background: false, keepAwake: false, vibrate: false, streaming: false, historyLimit: 0, delayMin: 0, delayMax: 0 })
  useCharacters.setState({ folders: [], characters: CHARS, slots: [], options: { ...DEFAULT_CAST_OPTIONS }, cursors: {} })
  useScenes.setState({ scenes: [], folders: [] })
  useFragments.setState({ folders: [], fragments: [{ id: 1, name: 'hair', folderId: null, content: 'red\nblue\ngreen\nblack\nwhite' }] })
  useFragmentSeq.setState({ next: {}, epoch: 0 })
  useRefs.setState({ vibes: [], charRefs: [] })
  useSource.setState({ image: null, mask: null, strength: 0.7, noise: 0, originId: null })
  useRetry.getState().reset()
  useTokenWarn.setState({ off: true, pending: null })
  useGeneration.setState({ error: null, done: 0, failed: 0 })
  usePrompt.setState({
    base: '1girl',
    additional: '',
    detail: '',
    negative: '',
    seed: '100',
    count: 1,
    params: withParamDefaults({ model: 'nai-diffusion-4-5-full', qualityToggle: false, ucPreset: 4 }),
    presets: [],
    activePresetId: null
  })
  await useHistory.getState().init()
})

describe('localStorage full (C3)', () => {
  it('keeps every received image when saving the order position, balance or recent prompt fails', async () => {
    useCharacters.setState({ slots: [slot()] })
    usePrompt.setState({ count: 3, additional: 'smile' })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    disk.full = true
    await useGeneration.getState().start()
    await idle()
    disk.full = false
    const g = useGeneration.getState()
    expect(sent.length).toBe(3)
    // 예전: commitCursors의 저장 오류로 첫 장부터 "오류로 중단", 받은 그림은 기록에 없었다
    expect(g.error).toBeNull()
    expect(g.done).toBe(3)
    expect(useHistory.getState().total).toBe(3)
    expect(disk.throws).toBeGreaterThan(0)
    // 순서 자리는 메모리에서는 넘어갔다 (다음 탭은 D부터)
    expect(useCharacters.getState().cursors['slot:77']).toBe(3)
    expect(sent.map((s) => s.chars[0])).toEqual(['ca', 'cb', 'cc'])
    warn.mockRestore()
  })

  it('a batch with no sequence writes nothing to the character store', async () => {
    usePrompt.setState({ count: 2 })
    const before = localStorage.getItem('naip-characters')
    const spy = vi.spyOn(useCharacters.getState(), 'commitCursors')
    await useGeneration.getState().start()
    await idle()
    expect(spy).not.toHaveBeenCalled()
    expect(localStorage.getItem('naip-characters')).toBe(before)
  })
})

describe('send preview equals what is sent (C6)', () => {
  it('the same sequential fragment twice in one image', async () => {
    usePrompt.setState({ additional: '<*hair> hair, <*hair> eyes' })
    const pv = previewNextSend(() => 0)
    if (typeof pv === 'string') throw new Error(pv)
    expect(pv.payload.input).toBe('1girl, red hair, blue eyes')
    await useGeneration.getState().start()
    await idle()
    expect(sent[0].prompt).toBe(pv.payload.input)
    // 미리보기는 차례를 쓰지 않았고, 생성한 배치가 넘긴 줄(다음 배치가 쓸 줄)을 보여 준다
    expect(previewNextSend(() => 0)).toMatchObject({ payload: { input: '1girl, green hair, black eyes' } })
    expect(previewNextSend(() => 0)).toMatchObject({ payload: { input: '1girl, green hair, black eyes' } })
  })

  it('one sequential fragment in two character prompts', async () => {
    useCharacters.setState({
      characters: [
        { ...CHARS[0], base: 'ca, <*hair> dress' },
        { ...CHARS[1], base: 'cb, <*hair> dress' }
      ],
      slots: [slot({ id: 1, mode: 'fixed', charId: 1, candidates: [] }), slot({ id: 2, mode: 'fixed', charId: 2, candidates: [] })]
    })
    const pv = previewNextSend(() => 0)
    if (typeof pv === 'string') throw new Error(pv)
    expect(pv.chars.map((c) => c.prompt)).toEqual(['ca, red dress', 'cb, blue dress'])
    await useGeneration.getState().start()
    await idle()
    expect(sent[0].chars).toEqual(['ca, red dress', 'cb, blue dress'])
  })
})

describe('retry keeps the batch pick of a failed first image (C7)', () => {
  it('batch-scope random slot: the retried first image gets the character the batch used', async () => {
    useCharacters.setState({ slots: [slot({ mode: 'random' })], options: { ...DEFAULT_CAST_OPTIONS, scope: 'batch' } })
    usePrompt.setState({ count: 3 })
    // 첫 실행은 A(0.1), 다시 생성 때 새로 뽑으면 D(0.9)가 나오게 한다
    let r = 0.1
    vi.spyOn(Math, 'random').mockImplementation(() => r)
    failWith = (seed) => (seed === 100 ? 500 : null)
    await useGeneration.getState().start()
    await idle()
    expect(bySeed(101)?.chars).toEqual(['ca'])
    expect(bySeed(100)?.chars).toEqual(['ca'])
    expect(useRetry.getState().summary).toMatchObject({ failed: 1 })
    r = 0.9
    failWith = () => null
    sent.length = 0
    let id = 5000
    expect(await retryFailed(() => id++, (b) => useGeneration.getState().enqueueBatches(b))).toBe(true)
    await idle()
    // 예전: 첫 장의 뽑기 전 상태(비어 있음)에서 다시 뽑아 cd가 나갔다
    expect(sent).toEqual([{ seed: 100, prompt: '1girl', chars: ['ca'] }])
  })

  it('batch-scope sequential slot: all images failed, the retry uses the first pick and still moves the order on by one', async () => {
    useCharacters.setState({ slots: [slot()], options: { ...DEFAULT_CAST_OPTIONS, scope: 'batch' } })
    usePrompt.setState({ count: 2 })
    failWith = () => 500
    await useGeneration.getState().start()
    await idle()
    expect(useCharacters.getState().cursors['slot:77'] ?? 0).toBe(0)
    failWith = () => null
    sent.length = 0
    let id = 6000
    await retryFailed(() => id++, (b) => useGeneration.getState().enqueueBatches(b))
    await idle()
    expect(sent.map((s) => [s.seed, s.chars[0]])).toEqual([
      [100, 'ca'],
      [101, 'ca']
    ])
    expect(useCharacters.getState().cursors['slot:77']).toBe(1)
  })

  it('withBatchPicks adds only the picks first made by that image, with the order position they used', () => {
    const st = (p: Partial<DrawState>): DrawState => ({ seq: {}, slots: {}, vars: {}, ...p })
    const before: DrawSnapshot = { counters: [['hair', 2]], states: [] }
    const after: DrawSnapshot = {
      counters: [['hair', 3]],
      states: [['batch', st({ seq: { 'slot:1': 5, 'slot:9': 2 }, slots: { 'slot:1': 3 }, vars: { 'var:3:4': 8 }, cursors: { 'slot:1': 4 } })]]
    }
    const merged = withBatchPicks(before, after)
    // 장마다 뽑는 순차(slot:9)·조각 카운터는 뽑기 전 그대로
    expect(merged.counters).toEqual([['hair', 2]])
    expect(merged.states).toEqual([['batch', st({ seq: { 'slot:1': 5 }, slots: { 'slot:1': 3 }, vars: { 'var:3:4': 8 }, cursors: { 'slot:1': 4 } })]])
    // 이미 뽑아 둔 장(배치의 둘째 장부터)은 그대로
    const later: DrawSnapshot = { counters: [], states: [['batch', st({ seq: { 'slot:1': 5 }, slots: { 'slot:1': 3 } })]] }
    expect(drawKey(withBatchPicks(later, { counters: [], states: [['batch', st({ seq: { 'slot:1': 5, 'slot:9': 7 }, slots: { 'slot:1': 3 } })]] }))).toBe(
      drawKey(later)
    )
    // 원본은 고치지 않는다
    expect(before.states).toEqual([])
  })
})

describe('retry or project batch tapped while a 생성 tap is counting tokens (C8, C18)', () => {
  const failTwice = async (): Promise<void> => {
    usePrompt.setState({ count: 3, seed: '500' })
    failWith = (seed) => (seed === 501 || seed === 502 ? 500 : null)
    await useGeneration.getState().start()
    await idle()
    expect(useRetry.getState().summary?.failed).toBe(2)
    failWith = () => null
    sent.length = 0
  }

  it('shows 확인 중 right away, ignores a second tap, and clears it when the batch starts', async () => {
    useTokenWarn.setState({ off: false })
    tokenDelayMs = 80
    const first = useGeneration.getState().start()
    // 누른 그 순간부터 (토큰을 세는 동안) — 예전에는 아무 표시가 없었다
    expect(useGeneration.getState().preparing).toBe(true)
    expect(useGeneration.getState().running).toBe(false)
    await useGeneration.getState().start()
    await first
    await idle()
    expect(useGeneration.getState().preparing).toBe(false)
    expect(sent.length).toBe(1)
  })

  it('the viewer 다시 생성 tapped during the check says why instead of being dropped silently', async () => {
    expect(regenerateBusyNote()).toBeNull()
    useTokenWarn.setState({ off: false })
    tokenDelayMs = 80
    const first = useGeneration.getState().start()
    // start는 확인 중에 들어온 생성을 받지 않는다 — 뷰어는 이 글을 보여 주고 start를 부르지 않는다
    expect(regenerateBusyNote()).toBe('생성 확인 중입니다 — 끝난 뒤에 다시 눌러 주세요')
    await first
    await idle()
    expect(regenerateBusyNote()).toBeNull()
    expect(regenerateBusyNote({ running: true, preparing: false })).toBe('생성이 끝난 뒤에 다시 눌러 주세요')
    expect(sent.length).toBe(1)
  })

  it('a retry accepted during the check runs even when the token dialog is cancelled', async () => {
    useTokenWarn.setState({ off: true })
    await failTwice()
    useTokenWarn.setState({ off: false })
    tokenTotal = 99999
    tokenDelayMs = 60
    const unmount = registerTokenWarnHost()
    const pressed = useGeneration.getState().start()
    await sleep(10)
    expect(useGeneration.getState().preparing).toBe(true)
    let id = 7000
    const accepted = await retryFailed(() => id++, (b) => useGeneration.getState().enqueueBatches(b))
    expect(accepted).toBe(true)
    for (let i = 0; i < 100 && !useTokenWarn.getState().pending; i++) await sleep(5)
    answerTokenWarn(false, false)
    await pressed
    await idle()
    unmount()
    // 예전: 대기열에 남은 채 아무도 돌리지 않았다 (요청 0, queue 1)
    expect(sent.map((s) => s.seed)).toEqual([501, 502])
    expect(useGeneration.getState().queue).toEqual([])
    expect(useGeneration.getState().preparing).toBe(false)
  })
})

describe('retry without the images cut off mid-generation (C9)', () => {
  const batch = (): Batch =>
    ({
      id: 1,
      label: '메인 프롬프트 · 3장',
      base: {},
      snap: {},
      fixedSeed: 10,
      source: { image: null, mask: null, strength: 0.7, noise: 0, originId: null },
      vibes: [],
      charRefs: [],
      fragments: { getLines: () => null },
      fragmentLib: { folders: [], fragments: [] },
      plan: [{ offset: 0 }, { offset: 1 }, { offset: 2 }] as PlanItem[],
      verbatim: true,
      cast: null
    }) as unknown as Batch
  const record = (b: Batch): FailedBatch => ({
    batch: b,
    items: [
      { item: b.plan[0], sent: true, seed: 10, pos: 0, interrupted: true },
      { item: b.plan[1], sent: true, seed: 11, pos: 1, status: 500 },
      { item: b.plan[2], sent: true, seed: 12, pos: 2, status: 500 }
    ]
  })

  it('sends only the safely failed images and drops the cut-off one', async () => {
    const b = batch()
    useRetry.getState().note(record(b))
    const summary = useRetry.getState().summary!
    expect(safeRetryCount(summary)).toBe(2)
    const got: Batch[][] = []
    const ok = await retryFailed(
      () => 900,
      async (batches) => {
        got.push(batches)
        return true
      },
      { skipInterrupted: true }
    )
    expect(ok).toBe(true)
    expect(got[0].flatMap((x) => x.plan.map((p) => p.offset))).toEqual([11, 12])
    expect(useRetry.getState().summary).toBeNull()
  })

  it('puts everything back when generation refuses, or when nothing is left to send', async () => {
    const b = batch()
    useRetry.getState().note(record(b))
    expect(await retryFailed(() => 901, async () => false, { skipInterrupted: true })).toBe(false)
    expect(useRetry.getState().summary).toEqual(summarize([record(b)]))
    useRetry.getState().reset()
    useRetry.getState().note({ batch: b, items: [record(b).items[0]] })
    let called = false
    expect(
      await retryFailed(
        () => 902,
        async () => {
          called = true
          return true
        },
        { skipInterrupted: true }
      )
    ).toBe(false)
    expect(called).toBe(false)
    expect(useRetry.getState().summary).toMatchObject({ failed: 1, interrupted: 1 })
  })
})

describe('prompt token badge counts what is sent', () => {
  it('includes the V5 transparent background tag, like the token warning', async () => {
    usePrompt.setState({
      base: '1girl, solo, smile',
      params: withParamDefaults({ model: 'nai-diffusion-5-full', transparentBackground: true, qualityToggle: false })
    })
    const t = promptTokenTexts()
    expect(t?.positive[0]).toContain('transparent background')
    // 생성 전 토큰 경고가 센 것과 같다
    useTokenWarn.setState({ off: false })
    counted.length = 0
    await useGeneration.getState().start()
    await idle()
    expect(counted[0]).toEqual(t?.positive)
  })

  it('counts a fragment the way it is sent', () => {
    usePrompt.setState({ additional: '<*hair> hair, <*hair> eyes' })
    expect(promptTokenTexts()?.positive[0]).toBe('1girl, red hair, blue eyes')
  })
})
