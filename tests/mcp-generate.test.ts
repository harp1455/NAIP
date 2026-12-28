/**
 * MCP 생성 요청 — 메인(count)·씬 예약(sceneIds)·다시 생성(regenerateId) 중 하나만 받고, 앱의 start에 같은 주문을 넘기며,
 * 받은 그림 id(imageIds)를 돌려주는지. 실제 보내기·과금 판정은 mcp-budget·generation 시험이 본다.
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

const metas = vi.hoisted(() => new Map<number, unknown>())
vi.mock('../src/lib/db', async (orig) => ({
  ...(await orig<typeof import('../src/lib/db')>()),
  getMeta: async (id: number) => metas.get(id) ?? null
}))

import { MCP_KEYS, mcpHandlersForTests } from '../src/mcp'
import type { McpOrder } from '../src/mcpBudget'
import type { McpCtx } from '../src/mcpCore'
import { RequestError } from '../src/mcpLink'
import { useGeneration } from '../src/stores/generation'
import { useScenes } from '../src/stores/scenes'
import { useSettings } from '../src/stores/settings'
import { tools } from '../mcp/tools.mjs'

const ctx: McpCtx = { ask: async () => {}, approver: { live: () => true, ready: () => true, ask: async () => 'approved' } }
type Opts = Parameters<ReturnType<typeof useGeneration.getState>['start']>[0]

let calls: Opts[] = []
const start = vi.fn(async (opts: Opts) => {
  calls.push(opts)
  const order = opts?.mcp as McpOrder
  order.budget.state = 'free'
  const n = opts?.scenes ? 3 : opts?.regenerate ? 1 : (order.count ?? 0)
  for (let i = 0; i < n; i++) order.budget.images.push(100 + i)
  useGeneration.setState({ done: n, failed: 0, error: null })
})

const scene = (id: number, reserve: number) => ({ id, name: `씬${id}`, folderId: null, prompt: 'x', negative: '', size: null, reserve })

beforeEach(() => {
  calls = []
  metas.clear()
  useSettings.setState({ token: 'pst-test' })
  useGeneration.setState({ running: false, preparing: false, queue: [], start: start as never, error: null })
  useScenes.setState({ scenes: [scene(1, 2), scene(2, 1), scene(3, 0)] as never })
})

const generate = (a: Record<string, unknown>) => mcpHandlersForTests.generate(a, ctx) as Promise<{ data: Record<string, unknown> }>

describe('naip_generate', () => {
  it('처리기 이름이 MCP 서버의 도구 목록과 같다', () => {
    expect([...MCP_KEYS].sort()).toEqual(Object.keys(tools).sort())
  })

  it('메인은 count와 additional을 주문에 넣고 받은 그림 id를 돌려준다', async () => {
    const { data } = await generate({ count: 2, additional: 'smile' })
    expect(calls[0]?.mcp).toMatchObject({ count: 2, additional: 'smile' })
    expect(calls[0]?.scenes).toBeUndefined()
    expect(data).toMatchObject({ billing: 'free', imageIds: [100, 101], completed: true, requested: 2 })
  })

  it('씬은 예약 장수 합을 세고 count 없이 scenes로 넘긴다', async () => {
    const { data } = await generate({ sceneIds: [1, 2, 3] })
    expect(calls[0]?.scenes).toEqual([1, 2, 3])
    expect(calls[0]?.mcp?.count).toBeUndefined()
    expect(data).toMatchObject({ requested: 3, completed: true })
  })

  it('예약이 없거나 20장을 넘거나 없는 씬이면 보내기 전에 거절한다', async () => {
    await expect(generate({ sceneIds: [3] })).rejects.toThrow('예약')
    await expect(generate({ sceneIds: [9] })).rejects.toThrow('9')
    useScenes.setState({ scenes: [scene(1, 15), scene(2, 6)] as never })
    await expect(generate({ sceneIds: [1, 2] })).rejects.toThrow('21')
    expect(calls).toEqual([])
  })

  it('다시 생성은 t2i 기록만, 재추첨은 출연 정보가 있을 때만', async () => {
    metas.set(5, { id: 5, kind: 't2i', snap: { base: 'a', additional: '', detail: '', negative: '', params: {} }, width: 832, height: 1216 })
    metas.set(6, { id: 6, kind: 'i2i', snap: {}, width: 832, height: 1216 })
    const { data } = await generate({ regenerateId: 5 })
    expect((calls[0]?.regenerate as { id: number }).id).toBe(5)
    expect(data.requested).toBe(1)
    await expect(generate({ regenerateId: 5, redraw: true })).rejects.toThrow('재추첨')
    await expect(generate({ regenerateId: 6 })).rejects.toThrow('t2i')
    await expect(generate({ regenerateId: 7 })).rejects.toBeInstanceOf(RequestError)
  })

  it('셋 중 하나만, additional은 메인에서만, redraw는 다시 생성에서만', async () => {
    await expect(generate({})).rejects.toBeInstanceOf(RequestError)
    await expect(generate({ count: 1, sceneIds: [1] })).rejects.toBeInstanceOf(RequestError)
    await expect(generate({ sceneIds: [1], additional: 'x' })).rejects.toBeInstanceOf(RequestError)
    await expect(generate({ count: 1, redraw: true })).rejects.toBeInstanceOf(RequestError)
    expect(calls).toEqual([])
  })

  it('생성 중이거나 계정이 없으면 거절한다', async () => {
    useGeneration.setState({ running: true })
    await expect(generate({ count: 1 })).rejects.toThrow('생성')
    useGeneration.setState({ running: false })
    useSettings.setState({ token: '' })
    await expect(generate({ count: 1 })).rejects.toThrow('계정')
  })
})
