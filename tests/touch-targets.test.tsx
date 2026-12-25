/// <reference types="node" />
/** 누르기 쉬운 크기 — 칸 바로 위 접기 머리와 숫자 칸 (손가락으로 칸을 누르려다 머리를 눌러 접히지 않게) */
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
import { Section, Stepper } from '../src/components/ui'

describe('누르기 쉬운 크기', () => {
  it('접기 머리는 40px이고 펼치면 아래 칸과 띄운다, 숫자 칸은 줄 높이 전체를 누를 수 있다', () => {
    const open = renderToString(createElement(Section, { title: '가변', children: createElement('textarea') }))
    expect(open).toMatch(/<div class="flex min-h-10 items-center gap-2 mb-1"><button[^>]*class="flex min-h-10 /)
    const closed = renderToString(createElement(Section, { title: '가변', defaultOpen: false, children: null }))
    expect(closed).not.toContain('mb-1')
    const step = renderToString(createElement(Stepper, { label: '장수', value: 3, min: 1, max: 9, onChange: () => {} }))
    expect(step).toMatch(/<input aria-label="장수"[^>]*class="h-full w-10/)
  })
})
