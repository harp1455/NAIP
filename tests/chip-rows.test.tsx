/// <reference types="node" />
/**
 * 좁은 화면(360px)의 칩 줄 — 가려진 칩이 있으면 끝을 흐려 밀 수 있음을 알리고, 정리 선별의 "이름 빠짐"은 앞쪽에.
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

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { HistoryPane } from '../src/components/Panes'
import { SortPicksView } from '../src/components/project/SortView'
import { hasMoreRight, SCROLL_FADE } from '../src/lib/scrollFade'
import { createProject } from '../src/project/model'
import { useHistory } from '../src/stores/history'

describe('칩 줄 끝 흐림', () => {
  it('오른쪽에 가려진 칩이 있을 때만', () => {
    expect(hasMoreRight({ scrollLeft: 0, clientWidth: 200, scrollWidth: 260 })).toBe(true)
    expect(hasMoreRight({ scrollLeft: 60, clientWidth: 200, scrollWidth: 260 })).toBe(false)
    expect(hasMoreRight({ scrollLeft: 0, clientWidth: 200, scrollWidth: 200 })).toBe(false)
    // 반올림으로 1px 남는 것은 끝으로 친다
    expect(hasMoreRight({ scrollLeft: 59.5, clientWidth: 200, scrollWidth: 260 })).toBe(false)
  })
  it('히스토리 머리 줄의 거르기 칩 줄에 단다', () => {
    useHistory.setState({ items: [], total: 0 })
    const kept = { ...useHistory.getInitialState() }
    Object.assign(useHistory.getInitialState(), useHistory.getState())
    try {
      const html = renderToString(createElement(HistoryPane))
      expect(html).toContain('미저장')
      expect(html).toContain(SCROLL_FADE.replace(/&/g, '&amp;'))
    } finally {
      Object.assign(useHistory.getInitialState(), kept)
    }
  })
})

describe('정리 선별의 보기 칩', () => {
  it('"이름 빠짐"이 즐겨찾기보다 앞 — 360px에서도 보인다', () => {
    const p = createProject('정리', {}, 1, 'sort')
    const html = renderToString(createElement(SortPicksView, { project: p, onExport: () => {} }))
    const missing = html.indexOf('이름 빠짐')
    const fav = html.indexOf('★ 즐겨찾기')
    expect(missing).toBeGreaterThan(0)
    expect(fav).toBeGreaterThan(missing)
    expect(html.indexOf('미선별')).toBeLessThan(missing)
    expect(html).toContain('aria-label="보기"')
  })
})
