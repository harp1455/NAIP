/**
 * 프롬프트 칸 토큰 표시 — 보낼 문장은 치기를 멈춘 뒤 한 번 만들고(조각 치환 소스는 라이브러리가 그대로면 다시 만들지 않는다),
 * 늦게 끝난 옛 계산이 새 결과를 덮지 않는다.
 */
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'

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
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => '',
  normalizeInpaintMask: async () => 'MASK',
  processCharRefImage: async () => 'L',
  processCharRefImageV5: async () => 'B',
  resizeToPngBase64: async () => 'SRC',
  blobToBase64: async () => '',
  toPngBase64: async () => ({ base64: '', width: 1, height: 1 }),
  pngDataUrl: (b: string) => b,
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))

import { fragmentSourceFor, promptTokenTexts } from '../src/stores/generation'
import { fragmentLibrary, useFragments } from '../src/stores/fragments'
import { usePrompt } from '../src/stores/prompt'
import { latestTokenCounter, type TokenCounts, type TokenLists } from '../src/lib/tokens'

const bigLibrary = (): void => {
  const fragments = Array.from({ length: 400 }, (_, i) => ({
    id: i + 1,
    name: `frag${i}`,
    folderId: null,
    content: Array.from({ length: 500 }, (_, j) => `artist ${j} of ${i}, some tag`).join('\n')
  }))
  useFragments.setState({ fragments, folders: [] })
}

describe('조각 치환 소스 — 라이브러리가 그대로면 다시 만들지 않는다', () => {
  it('같은 라이브러리면 같은 소스, 조각을 고치면 새 소스로 고친 줄을 쓴다', () => {
    bigLibrary()
    const a = fragmentSourceFor(fragmentLibrary())
    expect(fragmentSourceFor(fragmentLibrary())).toBe(a)
    expect(a.getLines('frag3')?.[0]).toBe('artist 0 of 3, some tag')

    usePrompt.setState({ base: '1girl, <frag3>', additional: 'smile', detail: '', count: 3 })
    expect(promptTokenTexts()?.positive[0]).toContain('artist 0 of 3, some tag')

    // 조각을 고치면(스토어는 새 배열) 다음 표시는 고친 줄로 센다 — 옛 소스를 붙잡지 않는다
    const f3 = useFragments.getState().fragments.find((f) => f.name === 'frag3')!
    useFragments.getState().saveFragment({ ...f3, content: 'edited line\nsecond' })
    const b = fragmentSourceFor(fragmentLibrary())
    expect(b).not.toBe(a)
    expect(b.getLines('frag3')).toEqual(['edited line', 'second'])
    expect(promptTokenTexts()?.positive[0]).toContain('edited line')
    expect(promptTokenTexts()?.positive[0]).not.toContain('artist 0 of 3')

    // 폴더만 바뀌어도(이름 경로가 바뀐다) 새로 만든다
    const folder = useFragments.getState().addFolder('artists')
    useFragments.getState().saveFragment({ ...useFragments.getState().fragments.find((f) => f.name === 'frag3')!, folderId: folder })
    expect(fragmentSourceFor(fragmentLibrary()).getLines('artists/frag3')).toEqual(['edited line', 'second'])
    useFragments.getState().renameFolder(folder, 'painters')
    expect(fragmentSourceFor(fragmentLibrary()).getLines('painters/frag3')).toEqual(['edited line', 'second'])
  })

  it('큰 라이브러리에서도 글자 하나 고칠 때 드는 일이 작다 (조각을 매번 줄로 나누지 않는다)', () => {
    bigLibrary()
    usePrompt.setState({ base: '1girl, <frag3>, solo', additional: 'smile, <*frag5>', detail: '', count: 20 })
    promptTokenTexts()
    const t0 = performance.now()
    for (let i = 0; i < 20; i++) {
      usePrompt.setState({ additional: `smile ${i}, <*frag5>` })
      promptTokenTexts()
    }
    // 고치기 전에는 한 번에 17~20ms (200,000줄을 매번 나눴다) — 넉넉히 잡아도 그 절반 아래
    expect((performance.now() - t0) / 20).toBeLessThan(8)
    expect(promptTokenTexts()?.positive[0]).toContain('smile 19, artist 0 of 5, some tag')
  })
})

describe('latestTokenCounter — 표시는 마지막으로 만든 문장의 수만', () => {
  const lists = (model: string, ...texts: string[][]): TokenLists => ({ model, lists: texts })
  const deferred = (): { promise: Promise<TokenCounts | null>; resolve: (n: number | null) => void } => {
    let resolve!: (n: number | null) => void
    const promise = new Promise<TokenCounts | null>((r) => (resolve = (n) => r(n === null ? null : { each: [n], total: n })))
    return { promise, resolve }
  }

  it('늦게 끝난 옛 계산은 새 결과를 덮지 않는다', async () => {
    const calls: { texts: readonly string[]; d: ReturnType<typeof deferred> }[] = []
    const shown: (number | null)[][] = []
    const request = latestTokenCounter(
      (_m, texts) => {
        const d = deferred()
        calls.push({ texts, d })
        return d.promise
      },
      (c) => shown.push(c)
    )
    request(lists('m', ['old'], ['neg']))
    request(lists('m', ['new'], ['neg']))
    expect(calls.map((c) => c.texts[0])).toEqual(['old', 'neg', 'new', 'neg'])
    // 새 것이 먼저 끝나고 옛 것이 나중에 끝나도 새 것만 보인다
    calls[2].d.resolve(30)
    calls[3].d.resolve(5)
    await Promise.resolve()
    await Promise.resolve()
    calls[0].d.resolve(10)
    calls[1].d.resolve(5)
    await new Promise((r) => setTimeout(r, 0))
    expect(shown).toEqual([[30, 5]])
  })

  it('같은 문장은 다시 세지 않고(세는 중이면 그 결과를 쓴다), 모델이 바뀌면 다시 센다', async () => {
    let n = 0
    const shown: (number | null)[][] = []
    const request = latestTokenCounter(
      async () => ({ each: [], total: ++n }),
      (c) => shown.push(c)
    )
    request(lists('m', ['a']))
    request(lists('m', ['a']))
    await new Promise((r) => setTimeout(r, 0))
    request(lists('m', ['a']))
    expect(n).toBe(1)
    expect(shown).toEqual([[1]])
    request(lists('v5', ['a']))
    await new Promise((r) => setTimeout(r, 0))
    expect(shown).toEqual([[1], [2]])
  })

  it('만들 수 없으면 비우고, 셀 수 없거나 실패하면 null', async () => {
    const shown: (number | null)[][] = []
    const request = latestTokenCounter(
      async (_m, texts) => {
        if (texts[0] === 'boom') throw new Error('x')
        return texts[0] === 'none' ? null : { each: [], total: 7 }
      },
      (c) => shown.push(c)
    )
    request(lists('m', ['ok'], ['none']))
    await new Promise((r) => setTimeout(r, 0))
    request(null)
    request(lists('m', ['boom'], ['ok']))
    await new Promise((r) => setTimeout(r, 0))
    expect(shown).toEqual([[7, null], [], [null, null]])
  })
})
