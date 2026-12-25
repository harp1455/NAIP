/// <reference types="node" />
/**
 * 토큰 세기 워커 — V4·V4.5(T5) 사전(1MB)은 화면 스레드가 아니라 워커에서 읽고 센다 (V5 Qwen과 같이).
 * 한동안 세지 않으면 워커를 내려 사전 메모리를 돌려준다.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  const m = new Map<string, string>()
  const g = globalThis as Record<string, unknown>
  g.localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  g.window ??= globalThis
  g.document = { baseURI: 'https://localhost/' }
  // t5.worker.ts는 워커 전역의 onmessage·postMessage를 쓴다
  g.onmessage = null
  g.postMessage = () => {}

  interface Msg {
    id: number
    base: string
    texts: string[]
  }
  class FakeWorker {
    static made: FakeWorker[] = []
    url: string
    posted: Msg[] = []
    terminated = false
    onmessage: ((e: { data: unknown }) => void) | null = null
    onerror: ((e: { message: string }) => void) | null = null
    constructor(url: URL | string) {
      this.url = String(url)
      FakeWorker.made.push(this)
    }
    postMessage(msg: Msg): void {
      this.posted.push(msg)
      // 글자 수 + EOS(1)를 센 것으로 돌려준다
      queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, counts: msg.texts.map((t) => t.length + 1) } }))
    }
    terminate(): void {
      this.terminated = true
    }
  }
  g.Worker = FakeWorker
  return { FakeWorker }
})

import { countPromptTokens } from '../src/lib/tokens'
import { countTokens, loadTokenizer } from '../src/nai/tokenizer'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('V4·V4.5 토큰 수는 워커에서 센다', () => {
  // 워커를 내리는 시계는 가짜로 (5분을 기다리지 않게)
  beforeEach(() => void vi.useFakeTimers())
  it('화면 스레드는 T5 사전을 읽지 않고, 워커가 센 값으로 합계를 낸다 (EOS는 한 번만)', async () => {
    const fetchSpy = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    const before = fake.FakeWorker.made.length
    const r = await countPromptTokens('nai-diffusion-4-5-full', ['1girl', '', 'solo, smile'], true)
    expect(fetchSpy).not.toHaveBeenCalled()
    const worker = fake.FakeWorker.made[before]
    expect(worker.url).toContain('t5.worker')
    // 빈 칸은 보내지 않는다. 사전 위치는 페이지 기준 주소로
    expect(worker.posted[0]).toMatchObject({ base: 'https://localhost/', texts: ['1girl', 'solo, smile'] })
    expect(r).toEqual({ each: [5, 0, 11], total: 17 })
  })

  it('V5는 Qwen 워커로 따로 센다', async () => {
    const before = fake.FakeWorker.made.length
    const r = await countPromptTokens('nai-diffusion-5-full', ['abc'], true)
    expect(fake.FakeWorker.made[before].url).toContain('qwen.worker')
    expect(fake.FakeWorker.made[before].posted[0].base).toBe('https://localhost/qwen35/')
    expect(r).toEqual({ each: [4], total: 4 })
  })

  it('5분 동안 세지 않으면 워커를 내리고, 다음에 셀 때 새로 만든다', async () => {
    await countPromptTokens('nai-diffusion-4-5-curated', ['a'], true)
    const first = fake.FakeWorker.made.filter((w) => w.url.includes('t5.worker')).at(-1)!
    vi.advanceTimersByTime(4 * 60 * 1000)
    await countPromptTokens('nai-diffusion-4-5-curated', ['b'], true)
    vi.advanceTimersByTime(4 * 60 * 1000)
    // 마지막으로 센 뒤 5분이 아직 안 됐다 — 그대로 쓴다
    expect(first.terminated).toBe(false)
    expect(first.posted.at(-1)?.texts).toEqual(['b'])
    vi.advanceTimersByTime(60 * 1000 + 1)
    expect(first.terminated).toBe(true)
    await countPromptTokens('nai-diffusion-4-5-curated', ['c'], true)
    const next = fake.FakeWorker.made.filter((w) => w.url.includes('t5.worker')).at(-1)!
    expect(next).not.toBe(first)
    expect(next.posted[0].texts).toEqual(['c'])
  })

})

describe('T5 워커', () => {
  it('넘겨받은 페이지 주소에서 사전을 읽어 웹과 같은 규칙으로 센다', async () => {
    const vocab = readFileSync(new URL('../public/t5_vocab.json', import.meta.url))
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(String(url))
        return new Response(vocab)
      })
    )
    const sent: unknown[] = []
    vi.stubGlobal('postMessage', (m: unknown) => sent.push(m))
    await import('../src/lib/t5.worker')
    const handler = (globalThis as { onmessage: ((e: { data: unknown }) => Promise<void>) | null }).onmessage!
    const texts = ['1girl, {{solo}}, 1.2::smile::, highres', 'masterpiece']
    await handler({ data: { id: 7, base: 'https://localhost/', texts } })
    expect(urls).toEqual(['https://localhost/t5_vocab.json'])
    const v = await loadTokenizer()
    expect(sent).toEqual([{ id: 7, counts: texts.map((t) => countTokens(t, v)) }])
    expect(countTokens('masterpiece', v)).toBeGreaterThan(1)
  })
})
