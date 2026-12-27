/**
 * MCP 생성 주문과 앱 대기열 — 자기 배치가 끝나면 답하기, 승인 거절이 앱 대기열을 취소하지 않기,
 * 500·502·504를 다시 보내지 않기, 확인하는 사이 시작된 다른 생성, 재추첨 다시 생성의 토큰 확인.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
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
let sendDelayMs = 0
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const run = async (_t: string, request: { seed: number; prompt: string; characterPrompts: { prompt: string }[]; negativePrompt: string }) => {
    sent.push({ seed: request.seed, prompt: request.prompt, chars: request.characterPrompts.map((c) => c.prompt) })
    const a = attempts.get(request.seed) ?? 0
    attempts.set(request.seed, a + 1)
    if (sendDelayMs) await new Promise((r) => setTimeout(r, sendDelayMs))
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
import { useGeneration } from '../src/stores/generation'
import { McpBudget } from '../src/mcpBudget'
import type { Approver, Decision } from '../src/mcpApproval'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { useFragments } from '../src/stores/fragments'
import { useFragmentSeq } from '../src/stores/fragmentSeq'
import { useScenes } from '../src/stores/scenes'
import { useSource } from '../src/stores/source'
import { useRefs } from '../src/stores/refs'
import { useTokenWarn } from '../src/stores/tokenWarn'
import { DEFAULT_CAST_OPTIONS, type CastSlot } from '../src/nai/cast'
import { useRetry } from '../src/stores/retry'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 800 && (useGeneration.getState().running || useGeneration.getState().preparing); i++) await sleep(5)
  expect(useGeneration.getState().running).toBe(false)
}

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
  sendDelayMs = 0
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


/** 승인 창 흉내 — answer를 기다리게 할 수 있다 */
function approver(answer: () => Promise<Decision> = async () => 'approved'): Approver & { asked: number } {
  const a = {
    asked: 0,
    live: () => true,
    ready: () => true,
    ask: async () => {
      a.asked++
      return answer()
    }
  }
  return a
}
const until = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 800 && !ok(); i++) await sleep(5)
  expect(ok()).toBe(true)
}

describe('MCP order and the app queue', () => {
  it('answers when its own batch ends, not after batches queued behind it', async () => {
    sendDelayMs = 30
    const budget = new McpBudget(approver(), 100000, () => true)
    usePrompt.setState({ base: 'mcp order' })
    const run = useGeneration.getState().start({ mcp: { budget, count: 2 } })
    await until(() => useGeneration.getState().running)
    // 앱에서 누른 배치가 뒤에 줄 선다
    usePrompt.setState({ base: 'user batch', count: 3 })
    await useGeneration.getState().start()
    await budget.finished
    expect(budget.result).toEqual({ done: 2, failed: 0, error: false })
    expect(budget.images).toHaveLength(2)
    // 답할 때 앱 대기열은 아직 돈다
    expect(useGeneration.getState().running).toBe(true)
    await run
    await idle()
    expect(sent.filter((s) => s.prompt.includes('user batch'))).toHaveLength(3)
    expect(useHistory.getState().total).toBe(5)
  }, 20000)

  it('a denied approval stops only the MCP batch and keeps the app queue', async () => {
    let answer!: (d: Decision) => void
    const pending = new Promise<Decision>((r) => (answer = r))
    const a = approver(() => pending)
    const budget = new McpBudget(a, 100000, () => true)
    usePrompt.setState({ base: 'mcp order' })
    const run = useGeneration.getState().start({ mcp: { budget, count: 2 } })
    await until(() => a.asked === 1)
    usePrompt.setState({ base: 'user batch', count: 2 })
    await useGeneration.getState().start()
    answer('denied')
    await run
    await idle()
    expect(budget.state).toBe('denied')
    expect(budget.result).toMatchObject({ done: 0, error: true })
    expect(sent.filter((s) => s.prompt.includes('mcp order'))).toHaveLength(0)
    // 예전: BudgetStop이 'fatal'이 돼 앱에서 넣은 배치까지 취소했다
    expect(sent.filter((s) => s.prompt.includes('user batch'))).toHaveLength(2)
    expect(useHistory.getState().total).toBe(2)
    // 거절로 멈춘 MCP 장은 "못 만든 장 다시 생성"에 넣지 않는다 (앱 배치는 다 받았다)
    expect(useRetry.getState().summary).toBeNull()
  }, 20000)

  it('does not resend an MCP image after 500, 502 or 504, but does after 503', async () => {
    for (const status of [500, 502, 504]) {
      sent.length = 0
      attempts.clear()
      failWith = (_seed, attempt) => (attempt === 0 ? status : null)
      const budget = new McpBudget(approver(), 100000, () => true)
      await useGeneration.getState().start({ mcp: { budget, count: 1 } })
      await idle()
      expect(sent).toHaveLength(1)
      expect(budget.result).toMatchObject({ done: 0, failed: 1 })
    }
    sent.length = 0
    attempts.clear()
    failWith = (_seed, attempt) => (attempt === 0 ? 503 : null)
    const budget = new McpBudget(approver(), 100000, () => true)
    await useGeneration.getState().start({ mcp: { budget, count: 1 } })
    await idle()
    expect(sent).toHaveLength(2)
    expect(budget.result).toMatchObject({ done: 1, failed: 0 })
  }, 30000)

  it('an app batch still retries 500 as before', async () => {
    failWith = (_seed, attempt) => (attempt === 0 ? 500 : null)
    await useGeneration.getState().start()
    await idle()
    expect(sent).toHaveLength(2)
    expect(useGeneration.getState().done).toBe(1)
  }, 20000)

  it('does not queue an MCP order behind a run that started while it was checking', async () => {
    tokenDelayMs = 60
    const budget = new McpBudget(approver(), 100000, () => true)
    const run = useGeneration.getState().start({ mcp: { budget, count: 1 } })
    await until(() => useGeneration.getState().preparing)
    // 확인하는 사이 이어서 생성 등이 시작됐다
    useGeneration.setState({ running: true })
    await run
    useGeneration.setState({ running: false })
    expect(budget.reason).toContain('다른 생성이 시작돼')
    expect(sent).toHaveLength(0)
    expect(useGeneration.getState().queue).toHaveLength(0)
  }, 20000)

  it('counts tokens for an MCP redraw and does not send an overflowing prompt', async () => {
    useCharacters.setState({ slots: [slot()] })
    await useGeneration.getState().start()
    await idle()
    const image = useHistory.getState().items[0]
    expect(image.snap?.cast).toBeDefined()
    sent.length = 0
    counted.length = 0
    tokenTotal = 100000
    const budget = new McpBudget(approver(), 100000, () => true)
    await useGeneration.getState().start({ regenerate: image, redraw: true, mcp: { budget } })
    await idle()
    expect(counted.length).toBeGreaterThan(0)
    expect(sent).toHaveLength(0)
    expect(budget.reason).toContain('토큰 한도')
  }, 20000)
})
