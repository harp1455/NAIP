/// <reference types="node" />
/**
 * 위에서 끌어내리는 결과 — 결과 줄이 보이는 때, 줄의 글, 놓았을 때 열림, 덮개의 내용.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
  const m = new Map<string, string>()
  const store = {
    failWrites: false,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (store.failWrites) throw new Error('QuotaExceededError')
      m.set(k, String(v))
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).localStorage = store
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return store
})


import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { pullStripText, RESULT_PULL_PX, ResultPull, settlePull, useResultPull } from '../src/components/ResultPull'
import { useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { useResultSeen } from '../src/stores/resultSeen'

beforeEach(() => {
  mem.clear()
})

const idle = { running: false, done: 0, failed: 0, total: 0 }

describe('결과 줄의 글', () => {
  it('생성 중도 아니고 안 본 그림도 없으면 줄을 보이지 않는다', () => {
    expect(pullStripText(idle, 0)).toBeNull()
  })
  it('안 본 그림이 있으면 그 수', () => {
    expect(pullStripText(idle, 3)).toBe('새 결과 3장')
  })
  it('생성 중이면 지금 만드는 장 / 전체 (실패한 장도 지나간 것으로)', () => {
    expect(pullStripText({ running: true, done: 1, failed: 1, total: 4 }, 0)).toBe('3/4 생성 중')
    expect(pullStripText({ running: true, done: 4, failed: 0, total: 4 }, 2)).toBe('4/4 생성 중 · 새 결과 2장')
  })
})

describe('놓았을 때 열림', () => {
  it('누르면(끌지 않음) 바뀐다', () => {
    expect(settlePull(false, false, 0)).toBe(true)
    expect(settlePull(true, false, 0)).toBe(false)
  })
  it('닫힌 채 끌어내리면 RESULT_PULL_PX를 넘어야 열린다', () => {
    expect(settlePull(false, true, RESULT_PULL_PX)).toBe(false)
    expect(settlePull(false, true, RESULT_PULL_PX + 1)).toBe(true)
  })
  it('열린 채 밀어 올리면 RESULT_PULL_PX를 넘어야 닫힌다', () => {
    expect(settlePull(true, true, -RESULT_PULL_PX)).toBe(true)
    expect(settlePull(true, true, -RESULT_PULL_PX - 1)).toBe(false)
  })
})

/** 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 상태를 거기에 둔다 */
function withStores<T>(run: () => T): T {
  const stores = [useHistory, useGeneration, useResultSeen, useResultPull] as const
  const kept = stores.map((s) => ({ ...s.getInitialState() }))
  stores.forEach((s) => Object.assign(s.getInitialState(), s.getState()))
  try {
    return run()
  } finally {
    stores.forEach((s, i) => Object.assign(s.getInitialState(), kept[i]))
  }
}
const render = (enabled = true): string =>
  withStores(() => renderToString(createElement(ResultPull, { enabled, children: createElement('p', null, '프롬프트 칸') })))
const meta = (id: number) => ({ id, ts: id, thumb: 'data:image/jpeg;base64,AA', width: 832, height: 1216, seed: 1, model: 'm', kind: 't2i', prompt: '', negative: '', mime: 'image/png' }) as never

describe('결과 끌어내리기 화면', () => {
  it('넓은 화면(enabled 아님)에서는 감싼 것만 그린다', () => {
    useHistory.setState({ recent: [meta(2000)] })
    useResultSeen.setState({ seenId: 1000 })
    const html = render(false)
    expect(html).toBe('<p>프롬프트 칸</p>')
  })
  it('안 본 그림이 없고 생성 중도 아니면 줄도 덮개도 없다 — 프롬프트만', () => {
    useHistory.setState({ recent: [meta(900)] })
    useResultSeen.setState({ seenId: 1000 })
    useResultPull.setState({ open: false })
    const html = render()
    expect(html).toContain('프롬프트 칸')
    expect(html).not.toContain('result-strip')
    expect(html).not.toContain('result-pull')
  })
  it('안 본 그림이 있으면 줄에 그 수와 "끌어내려 보기"', () => {
    useHistory.setState({ recent: [meta(1002), meta(1001), meta(900)] })
    useResultSeen.setState({ seenId: 1000 })
    const html = render()
    expect(html).toContain('data-testid="result-strip"')
    expect(html).toContain('새 결과 2장')
    expect(html).toContain('끌어내려 보기')
  })
  it('프로젝트로 만든 그림·크게 보기로 본 그림은 "새 결과"로 세지 않는다', () => {
    useHistory.setState({
      recent: [{ ...(meta(1003) as object), project: { projectId: 'p', key: 'k', coords: {} } } as never, meta(1002), meta(1001)]
    })
    useResultSeen.setState({ seenId: 1000, viewed: new Set([1002]) })
    try {
      expect(render()).toContain('새 결과 1장')
    } finally {
      useResultSeen.setState({ viewed: new Set() })
    }
  })
  it('열려 있으면 결과 화면과 "위로 밀어 프롬프트로"가 덮고, 프롬프트 칸은 그 아래 그대로 있다', () => {
    useHistory.setState({ recent: [] })
    useResultPull.setState({ open: true })
    try {
      const html = render()
      expect(html).toContain('data-testid="result-pull"')
      expect(html).toContain('위로 밀어 프롬프트로')
      expect(html).toContain('아직 결과가 없어요')
      expect(html).toContain('프롬프트 칸')
    } finally {
      useResultPull.setState({ open: false })
    }
  })
})
