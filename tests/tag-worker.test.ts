/// <reference types="node" />
/**
 * 태그 자동완성 워커 — 지난 검색은 워커에 쌓지 않고(가장 새 것만 계산), 한동안 쓰지 않으면 워커를 내려
 * 태그 표 메모리를 돌려준다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const g = globalThis as Record<string, unknown>
  g.document = { baseURI: 'https://localhost/' }
  interface Msg {
    id: number
    base: string
    query: string
  }
  class FakeWorker {
    static made: FakeWorker[] = []
    posted: Msg[] = []
    terminated = false
    onmessage: ((e: { data: unknown }) => void) | null = null
    onerror: (() => void) | null = null
    constructor(readonly url: URL | string) {
      FakeWorker.made.push(this)
    }
    postMessage(msg: Msg): void {
      this.posted.push(msg)
    }
    /** 워커가 검색을 끝낸 것처럼 답한다 */
    answer(msg: Msg): void {
      this.onmessage?.({ data: { id: msg.id, hits: [{ tag: msg.query, category: 'g', counts: {}, tier: 0 }] } })
    }
    terminate(): void {
      this.terminated = true
    }
  }
  g.Worker = FakeWorker
  return { FakeWorker }
})

import { searchTags, TAG_WORKER_IDLE_MS } from '../src/lib/tags'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

const lastWorker = (): InstanceType<typeof fake.FakeWorker> => fake.FakeWorker.made.at(-1)!
const tags = (hits: { tag: string }[]): string[] => hits.map((h) => h.tag)

describe('태그 자동완성 워커', () => {
  it('계산 중에 들어온 검색은 가장 새 것만 보내고, 그 사이 것은 빈 결과로 끝낸다', async () => {
    const a = searchTags('bl', 'both')
    const w = lastWorker()
    expect(w.posted.map((m) => m.query)).toEqual(['bl'])
    expect(w.posted[0].base).toBe('https://localhost/tags/')

    const b = searchTags('blu', 'both')
    const c = searchTags('blue', 'both')
    // 앞 검색이 끝나기 전에는 워커에 더 보내지 않는다
    expect(w.posted).toHaveLength(1)
    expect(await b).toEqual([])

    w.answer(w.posted[0])
    expect(tags(await a)).toEqual(['bl'])
    // 끝나면 기다리던 가장 새 검색 하나만 보낸다 ('blu'는 계산하지 않음)
    expect(w.posted.map((m) => m.query)).toEqual(['bl', 'blue'])
    w.answer(w.posted[1])
    expect(tags(await c)).toEqual(['blue'])
  })

  it('5분 동안 검색하지 않으면 워커를 내리고, 다음 검색에 새로 만든다', async () => {
    const p = searchTags('red', 'danbooru')
    const w = lastWorker()
    w.answer(w.posted.at(-1)!)
    await p
    vi.advanceTimersByTime(TAG_WORKER_IDLE_MS - 1000)
    expect(w.terminated).toBe(false)

    // 검색하면 시계가 다시 돈다
    const q = searchTags('reds', 'danbooru')
    expect(lastWorker()).toBe(w)
    vi.advanceTimersByTime(TAG_WORKER_IDLE_MS)
    // 계산 중에는 내리지 않는다
    expect(w.terminated).toBe(false)
    w.answer(w.posted.at(-1)!)
    await q
    vi.advanceTimersByTime(TAG_WORKER_IDLE_MS)
    expect(w.terminated).toBe(true)

    const r = searchTags('green', 'danbooru')
    const next = lastWorker()
    expect(next).not.toBe(w)
    expect(next.posted.map((m) => m.query)).toEqual(['green'])
    next.answer(next.posted[0])
    expect(tags(await r)).toEqual(['green'])
  })

  it('워커가 죽으면 기다리던 검색은 빈 결과, 다음 검색은 새 워커로', async () => {
    const a = searchTags('cat', 'both')
    const w = lastWorker()
    const b = searchTags('cats', 'both')
    w.onerror?.()
    expect(await a).toEqual([])
    expect(await b).toEqual([])
    const c = searchTags('dog', 'both')
    const next = lastWorker()
    expect(next).not.toBe(w)
    next.answer(next.posted[0])
    expect(tags(await c)).toEqual(['dog'])
  })

  it('끔이거나 빈 검색이면 워커를 만들지 않는다', async () => {
    const before = fake.FakeWorker.made.length
    expect(await searchTags('blue', 'off')).toEqual([])
    expect(await searchTags('  ', 'both')).toEqual([])
    expect(fake.FakeWorker.made.length).toBe(before)
  })
})
