/// <reference types="node" />
/**
 * 생성 막대·결과 탭 화면 — 숫자 칸을 비우고 새로 칠 수 있다, 단추가 바뀐 직후의 탭은 버린다, 중지는 "멈추는 중",
 * 생성 단추·해상도 목록의 Anlas 표시, 토큰이 없을 때의 한 줄, 묻는 창, 대기열이 있을 때 보낼 문장 안내,
 * 결과 탭에서 고른 지난 그림과 새 그림 칩. 서버 렌더링한 HTML로 본다 (브라우저 없이).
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

// 서버 렌더링은 스토어의 처음 상태를 읽는다 — 시험에서는 훅이 지금 상태를 읽게 한다 (구독은 필요 없다)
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
import { GenerateBar, SWAP_GUARD_MS, tapTooSoon } from '../src/components/GenerateBar'
import { PaidAskDialog } from '../src/components/PaidAskDialog'
import { PreviewPane, usePickHeld } from '../src/components/Panes'
import { ResolutionSelect } from '../src/components/ResolutionSelect'
import { SendPreviewSheet } from '../src/components/SendPreviewSheet'
import { stepperCommit, stepperTyped } from '../src/components/ui'
import type { HistoryMeta } from '../src/lib/db'
import { BUILTIN_RESOLUTIONS, exceedsFreeArea } from '../src/nai/resolutionList'
import { estimateCurrent, useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { usePaidAsk } from '../src/stores/paidAsk'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useSettings } from '../src/stores/settings'

const text = (html: string): string => html.replace(/<!-- -->/g, '')
const bar = (): string => text(renderToString(<GenerateBar openParams={() => {}} />))

const opus = { tier: 'opus', anlasFixed: 1000, anlasPurchased: 0, usage: { percent: 50, isNegative: false, timeUntilNextPercent: 60 } }

function meta(id: number): HistoryMeta {
  return { id, ts: id, thumb: '', width: 8, height: 8, seed: id, model: 'm', kind: 't2i', prompt: 'p', negative: '', mime: 'image/png' }
}

beforeEach(() => {
  useSettings.setState({ token: 'pst-test', secretsLoaded: true, subscription: null, delayMin: 1, delayMax: 2 })
  usePrompt.setState({
    base: '1girl',
    additional: '',
    detail: '',
    negative: '',
    seed: '',
    count: 1,
    params: withParamDefaults({ model: 'nai-diffusion-4-5-full', width: 832, height: 1216, steps: 23 })
  })
  useGeneration.setState({
    running: false,
    preparing: false,
    stopping: false,
    phase: 'idle',
    total: 0,
    done: 0,
    failed: 0,
    error: null,
    queue: [],
    preview: null,
    latestId: null,
    pinned: false,
    newSincePin: 0
  })
  usePaidAsk.setState({ pending: null, off: false })
})

describe('number fields can be cleared while typing', () => {
  it('an empty field is not turned into the minimum (so "20" does not become "120")', () => {
    // 고치기 전: 지우자마자 1이 되어 뒤에 친 20이 붙었다
    expect(stepperTyped('', 1, 999)).toBeNull()
    expect(stepperTyped('2', 1, 999)).toBe(2)
    expect(stepperTyped('20', 1, 999)).toBe(20)
  })
  it('caps at the maximum right away, and fixes values under the minimum when leaving the field', () => {
    expect(stepperTyped('123', 1, 50)).toBe(50)
    expect(stepperTyped('0', 1, 50)).toBeNull()
    expect(stepperCommit('0', 28, 1, 50)).toBe(1)
    expect(stepperCommit('', 28, 1, 50)).toBe(28)
    expect(stepperCommit('23', 28, 1, 50)).toBe(23)
    // 비중처럼 0을 받는 칸은 0도 바로 반영한다
    expect(stepperTyped('0', 0, 99)).toBe(0)
  })
})

describe('the generate button', () => {
  it('ignores a tap right after it turned into stop / +', () => {
    expect(tapTooSoon(1000, 1000 + SWAP_GUARD_MS - 1)).toBe(true)
    expect(tapTooSoon(1000, 1000 + SWAP_GUARD_MS)).toBe(false)
    // 막대가 생성이 켜지는 것을 보지 못했으면(0) 막지 않는다
    expect(tapTooSoon(0, 5)).toBe(false)
  })

  it('shows the cost when the batch costs Anlas, like the scene button', () => {
    usePrompt.setState({ count: 20 })
    const cost = estimateCurrent().total
    expect(cost).toBeGreaterThan(0)
    expect(bar()).toContain(`생성 · ${cost.toLocaleString()} Anlas`)
    // 무료면 그대로 "생성"
    useSettings.setState({ subscription: opus as never })
    expect(estimateCurrent().total).toBe(0)
    expect(bar()).not.toContain('Anlas</button>')
    expect(bar()).not.toMatch(/생성 · \d/)
  })

  it('reads "중지 2/5" — the word first, so it is not read as "stopped at 2/5"', () => {
    useGeneration.setState({ running: true, stopping: false, phase: 'generating', total: 5, done: 1, failed: 0 })
    const html = bar()
    expect(html).toMatch(/>중지<\/span><span[^>]*>2\/5<\/span>/)
    expect(html).not.toMatch(/2\/5<\/span><span[^>]*>중지/)
  })

  it('says it is stopping after the image being received', () => {
    useGeneration.setState({ running: true, stopping: true, phase: 'generating', total: 5, done: 1 })
    const html = bar()
    expect(html).toContain('멈추는 중')
    expect(html).toContain('이 장을 받은 뒤 멈춥니다')
    useGeneration.setState({ stopping: false, phase: 'asking' })
    expect(bar()).toContain('유료 확인 대기')
  })

  it('장 사이 간격·지난 배치 장당 시간은 생성 중에만, 쉬는 동안은 요청 횟수·실패 안내만 (없으면 줄도 없다)', () => {
    usePrompt.setState({ count: 5 })
    useGeneration.setState({ failed: 2, lastBatch: { count: 3, perImageMs: 400, waitMs: 300, downloadMs: 50, processMs: 50, gapMs: 1000, sentBytes: 1, receivedBytes: 1 } })
    const idle = bar()
    expect(idle).not.toContain('장 사이 간격')
    expect(idle).not.toContain('지난 배치 장당')
    expect(idle).toContain('1장씩 5번 요청 · 실패 2장</p>')
    usePrompt.setState({ count: 1 })
    expect(bar()).toContain('>실패 2장</p>')
    usePrompt.setState({ count: 3 })
    useGeneration.setState({ failed: 0 })
    expect(bar()).toContain('>1장씩 3번 요청</p>')
    // 안내할 것이 없으면 빈 줄을 그리지 않는다
    usePrompt.setState({ count: 1 })
    expect(bar()).not.toContain('text-center text-[11px]')
    useGeneration.setState({ running: true, phase: 'generating', total: 5, done: 1, failed: 0 })
    const running = bar()
    expect(running).toContain('생성 중 · ')
    expect(running).toContain('장 사이 간격 1.0~2.0초')
    expect(running).not.toContain('지난 배치 장당')
  })

  it('with no token, a small line opens the settings tab (not a red cost)', () => {
    useSettings.setState({ token: '' })
    expect(bar()).toContain('설정 열기')
    useSettings.setState({ token: 'pst-test' })
    expect(bar()).not.toContain('설정 열기')
    // 토큰을 읽기 전에는 띄우지 않는다
    useSettings.setState({ token: '', secretsLoaded: false })
    expect(bar()).not.toContain('설정 열기')
  })
})

describe('resolution list marks sizes that cost Anlas', () => {
  it('adds "· Anlas" only to sizes over the free area', () => {
    const html = text(renderToString(<ResolutionSelect width={832} height={1216} onPick={() => {}} />)).replace(/&#x27;/g, "'")
    const paid = BUILTIN_RESOLUTIONS.filter((r) => exceedsFreeArea(r.width, r.height))
    const free = BUILTIN_RESOLUTIONS.filter((r) => !exceedsFreeArea(r.width, r.height))
    expect(paid.length).toBeGreaterThan(0)
    for (const r of paid) expect(html).toContain(`${r.text} · Anlas`)
    for (const r of free) expect(html).toContain(`>${r.text}</option>`)
  })
})

describe('asking before spending Anlas', () => {
  it('a press question offers 다시 묻지 않기, a mid-run one does not', () => {
    usePaidAsk.setState({
      pending: { kind: 'press', title: 'Anlas가 듭니다', message: '20장에 약 340 Anlas가 듭니다. 생성할까요?', ok: '생성', cancel: '취소', resolve: () => {} }
    })
    let html = text(renderToString(<PaidAskDialog />))
    expect(html).toContain('Anlas가 듭니다')
    expect(html).toContain('다시 묻지 않기')
    usePaidAsk.setState({
      pending: { kind: 'guard', title: 'V5 게이지를 다 썼습니다', message: '이 장부터…', ok: '유료로 계속', cancel: '멈춤', resolve: () => {} }
    })
    html = text(renderToString(<PaidAskDialog />))
    expect(html).toContain('유료로 계속')
    expect(html).toContain('멈춤')
    expect(html).not.toContain('다시 묻지 않기')
  })
})

describe('send preview while other batches are running or waiting', () => {
  it('warns that sequential picks will have moved on', () => {
    const note = '생성 중·대기 중인 배치가 있습니다'
    expect(text(renderToString(<SendPreviewSheet onClose={() => {}} />))).not.toContain(note)
    useGeneration.setState({ running: true })
    expect(text(renderToString(<SendPreviewSheet onClose={() => {}} />))).toContain(note)
    useGeneration.setState({ running: false, queue: [{ id: 1, label: 'x', count: 2 }] })
    expect(text(renderToString(<SendPreviewSheet onClose={() => {}} />))).toContain(note)
  })
})

describe('the result tab while generating', () => {
  beforeEach(() => {
    useHistory.setState({ recent: [meta(3), meta(2), meta(1)], total: 3, recentHasMore: false })
  })

  it('a picked older image stays, with a chip for the new ones; the stream preview does not cover it', () => {
    useGeneration.setState({ latestId: 1, pinned: true, newSincePin: 2, running: true, phase: 'generating', preview: { seq: 1, url: 'blob:x', step: 5, total: 23 } })
    const html = text(renderToString(<PreviewPane />))
    expect(html).toContain('새 그림 2장 · 최신 보기')
    expect(html).toContain('seed 1')
    expect(html).not.toContain('생성 중 미리보기')
    // 미리보기는 위의 작은 표시로 (누르면 다시 크게)
    expect(html).toContain('미리보기 · 5/23단계')
    // 단추들도 그대로 보인다
    expect(html).toContain('즐겨찾기')
  })

  it('new images are not counted as seen while a picked older image is shown', () => {
    // 결과 탭·끌어내린 결과가 본 것으로 치는 것을 멈춘다 (useMarkSeenWhile(보임 && !usePickHeld()))
    useGeneration.setState({ latestId: 1, pinned: true, newSincePin: 2 })
    expect(usePickHeld()).toBe(true)
    // 가장 새 그림을 따라가는 중이면 보인 것으로 친다
    useGeneration.setState({ latestId: 3, pinned: false, newSincePin: 0 })
    expect(usePickHeld()).toBe(false)
    // 고른 그림이 지워졌으면 가장 새 그림이 보인다
    useGeneration.setState({ latestId: 99, pinned: true })
    expect(usePickHeld()).toBe(false)
  })

  it('following the newest image, the stream preview can be closed to see the finished image', () => {
    useGeneration.setState({ latestId: 3, pinned: false, running: true, phase: 'generating', preview: { seq: 1, url: 'blob:x', step: 5, total: 23 } })
    const html = text(renderToString(<PreviewPane />))
    expect(html).toContain('생성 중 미리보기')
    expect(html).toContain('완성 그림 보기')
    expect(html).not.toContain('최신 보기')
  })
})
