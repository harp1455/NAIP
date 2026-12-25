/// <reference types="node" />
/**
 * 디렉터 툴 — 요청은 시트 밖(스토어)에서 돌아, 시트를 닫아도(뒤로 가기·X·끌어내리기) 끊지 않고 끝까지 받아
 * 히스토리에 넣고 알림으로 알린다. 끊는 것은 사용자가 누른 취소뿐. 요청 크기는 보낼 그림에서 읽는다.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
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
})

const calls = vi.hoisted(() => ({
  pending: [] as { resolve: (b: Blob) => void; reject: (e: unknown) => void; signal?: AbortSignal; opts?: unknown }[],
  added: [] as { meta: Record<string, unknown>; blob: Blob }[],
  toasts: [] as { text: string; error: boolean }[],
  latest: [] as number[]
}))

vi.mock('../src/nai/client', () => {
  const wait = (opts: unknown, signal?: AbortSignal): Promise<Blob> =>
    new Promise((resolve, reject) => {
      calls.pending.push({ resolve, reject, signal, opts })
      signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    })
  return {
    augmentImage: vi.fn((_t: string, opts: unknown, signal?: AbortSignal) => wait(opts, signal)),
    upscaleImage: vi.fn((_t: string, _image: Blob, signal?: AbortSignal) => wait(null, signal))
  }
})
vi.mock('../src/lib/image', () => ({
  loadImage: async (src: Blob) => ({ naturalWidth: src.size * 10, naturalHeight: src.size * 20 }),
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  blobToBase64: async () => 'SRC',
  pickImageFiles: async () => [],
  toPngBase64: async () => ({ base64: '', width: 1, height: 1 })
}))
vi.mock('../src/stores/history', () => ({
  useHistory: { getState: () => ({ add: async (meta: Record<string, unknown>, blob: Blob) => void calls.added.push({ meta, blob }) }) }
}))
vi.mock('../src/stores/generation', () => {
  const state = { running: false, setLatest: (id: number) => void calls.latest.push(id) }
  return { useGeneration: Object.assign((sel: (s: typeof state) => unknown) => sel(state), { getState: () => state }) }
})
vi.mock('../src/stores/settings', () => {
  const state = { token: 'tok', subscription: null, refreshSubscription: async () => {} }
  return { useSettings: Object.assign((sel: (s: typeof state) => unknown) => sel(state), { getState: () => state }) }
})
vi.mock('../src/stores/toast', () => ({ toast: (text: string, error = false) => void calls.toasts.push({ text, error }) }))
// 서버 렌더링은 스토어의 처음 상태를 읽는다 — 시험에서는 훅이 지금 상태를 읽게 한다
vi.mock('zustand', async () => {
  const actual = await vi.importActual<typeof import('zustand')>('zustand')
  type Init = import('zustand').StateCreator<unknown>
  const make = (init: Init): unknown => {
    const api = actual.createStore<unknown>()(init)
    const hook = (selector: (s: unknown) => unknown = (s) => s): unknown => selector(api.getState())
    return Object.assign(hook, api)
  }
  return { ...actual, create: (init?: Init) => (init ? make(init) : make) }
})

import { renderToString } from 'react-dom/server'
import { DirectorSheet } from '../src/components/DirectorSheet'
import { useDirector } from '../src/stores/director'

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  calls.pending.length = 0
  calls.added.length = 0
  calls.toasts.length = 0
  calls.latest.length = 0
  useDirector.setState({ open: false, image: null, busy: false, note: null })
})

describe('디렉터 툴 요청', () => {
  it('처리 중에 시트를 닫아도 끊지 않고 받아 히스토리에 넣고 알림으로 알림', async () => {
    const src = new Blob([new Uint8Array(3)], { type: 'image/png' })
    useDirector.getState().show(src)
    const running = useDirector.getState().run({ tool: 'bg-removal', label: '배경 제거' })
    await flush()
    expect(useDirector.getState().busy).toBe(true)
    expect(calls.pending).toHaveLength(1)
    // 요청 크기는 보낼 그림에서 읽는다
    expect(calls.pending[0].opts).toMatchObject({ method: 'bg-removal', width: 30, height: 60 })

    useDirector.getState().close()
    expect(calls.pending[0].signal?.aborted).toBe(false)

    const out = new Blob([new Uint8Array(6)], { type: 'image/png' })
    calls.pending[0].resolve(out)
    await running
    expect(calls.added).toHaveLength(1)
    expect(calls.added[0].meta).toMatchObject({ kind: 'director', model: 'director:bg-removal', width: 60, height: 120 })
    expect(calls.latest).toHaveLength(1)
    expect(calls.toasts).toEqual([{ text: '배경 제거 완료 — 히스토리에 저장했습니다', error: false }])
    expect(useDirector.getState().busy).toBe(false)
    // 같은 그림을 올려 둔 채였으니 결과가 작업 이미지로
    expect(useDirector.getState().image).toBe(out)
  })

  it('시트를 연 채 끝나면 알림 대신 시트에 적음', async () => {
    useDirector.getState().show(new Blob([new Uint8Array(2)]))
    const running = useDirector.getState().run({ tool: 'upscale', label: '업스케일' })
    await flush()
    calls.pending[0].resolve(new Blob([new Uint8Array(4)]))
    await running
    expect(calls.toasts).toEqual([])
    expect(useDirector.getState().note).toEqual({ error: false, text: '업스케일 완료 — 히스토리에 저장했습니다' })
  })

  it('취소를 누를 때만 끊고, 처리 중에 또 실행해도 두 번 보내지 않음', async () => {
    useDirector.getState().show(new Blob([new Uint8Array(2)]))
    const running = useDirector.getState().run({ tool: 'lineart', label: '선화' })
    await flush()
    await useDirector.getState().run({ tool: 'lineart', label: '선화' })
    expect(calls.pending).toHaveLength(1)
    useDirector.getState().cancel()
    await running
    expect(calls.pending[0].signal?.aborted).toBe(true)
    expect(calls.added).toHaveLength(0)
    expect(calls.toasts).toEqual([])
    expect(useDirector.getState().busy).toBe(false)
  })

  it('그사이 다른 그림을 올렸으면 결과로 바꾸지 않음', async () => {
    useDirector.getState().show(new Blob([new Uint8Array(2)]))
    const running = useDirector.getState().run({ tool: 'sketch', label: '스케치' })
    await flush()
    useDirector.getState().close()
    const other = new Blob([new Uint8Array(5)])
    useDirector.getState().show(other)
    calls.pending[0].resolve(new Blob([new Uint8Array(4)]))
    await running
    expect(useDirector.getState().image).toBe(other)
    expect(calls.added).toHaveLength(1)
  })

  it('실패는 닫혀 있으면 오류 알림으로', async () => {
    useDirector.getState().show(new Blob([new Uint8Array(2)]))
    const running = useDirector.getState().run({ tool: 'declutter', label: '정리' })
    await flush()
    useDirector.getState().close()
    calls.pending[0].reject(new Error('Anlas가 부족합니다'))
    await running
    expect(calls.toasts).toEqual([{ text: '정리: Anlas가 부족합니다', error: true }])
  })

  it('처리 중이면 닫아도 저장한다고 알림', () => {
    useDirector.setState({ open: true, image: new Blob([new Uint8Array(2)]), busy: true, note: null })
    const busy = renderToString(<DirectorSheet />).replace(/<!-- -->/g, '')
    expect(busy).toContain('취소 · 처리 중…')
    expect(busy).toContain('창을 닫아도 끝까지 받아 히스토리에 저장합니다')
    useDirector.setState({ busy: false })
    const idle = renderToString(<DirectorSheet />).replace(/<!-- -->/g, '')
    expect(idle).toContain('업스케일 실행 · 1 Anlas')
  })
})
