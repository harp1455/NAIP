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
import type { PickedImage } from '../src/project/types'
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
  it('"이름 빠짐"은 전체 바로 다음 — 수가 네 자리여도 360px에서 보인다 (화면 측정은 smoke.browser.cjs)', () => {
    // 1200장: 미선별 400 · 남김 600(그중 이름 빠짐 120) · 뺌 200
    const picks: PickedImage[] = Array.from({ length: 1200 }, (_, i) => {
      const mark = i < 400 ? 'unreviewed' : i < 1000 ? 'kept' : 'dropped'
      return { id: i + 1, added: 1, source: 'history', mark, ...(mark === 'kept' && i >= 520 ? { character: '가', situation: '나' } : {}) }
    })
    const p = { ...createProject('정리', {}, 1, 'sort'), picks }
    const html = renderToString(createElement(SortPicksView, { project: p, onExport: () => {} }))
    const group = html.slice(html.indexOf('aria-label="보기"'))
    const chips = [...group.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]).slice(0, 6)
    expect(chips).toEqual(['전체 1200', '이름 빠짐 120', '미선별 400', '남김 600', '뺌 200', '★ 즐겨찾기 0'])
    // 수가 있으면 칩의 기본 색(text-dim)을 이기는 빨간색
    expect(group).toMatch(/aria-label="이름 빠짐 120"[^>]*class="[^"]*!text-danger/)
  })
})
