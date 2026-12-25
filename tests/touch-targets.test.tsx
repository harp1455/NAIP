/// <reference types="node" />
/**
 * 누르기 쉬운 크기 — 칸 바로 위 접기 머리와 숫자 칸 (손가락으로 칸을 누르려다 머리를 눌러 접히지 않게),
 * 이름 규칙·주소 규칙의 변수 칩(44px)과 크게 보기 정보 칸의 복사 단추(40px)
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
import { ExportView } from '../src/components/project/ExportView'
import { R2ExportPane } from '../src/components/remote/R2Target'
import { Section, Stepper } from '../src/components/ui'
import { createProject } from '../src/project/model'
import { useProjects } from '../src/project/store'

/** {이름} 글자를 단 단추들의 class */
const varChipClasses = (html: string): string[] =>
  [...html.matchAll(/<button type="button"(?: title="[^"]*")? class="([^"]*)"[^>]*>\{[^}<]+\}<\/button>/g)].map((m) => m[1])

describe('누르기 쉬운 크기', () => {
  it('접기 머리는 40px이고 펼치면 아래 칸과 띄운다, 숫자 칸은 줄 높이 전체를 누를 수 있다', () => {
    const open = renderToString(createElement(Section, { title: '가변', children: createElement('textarea') }))
    expect(open).toMatch(/<div class="flex min-h-10 items-center gap-2 mb-1"><button[^>]*class="flex min-h-10 /)
    const closed = renderToString(createElement(Section, { title: '가변', defaultOpen: false, children: null }))
    expect(closed).not.toContain('mb-1')
    const step = renderToString(createElement(Stepper, { label: '장수', value: 3, min: 1, max: 9, onChange: () => {} }))
    expect(step).toMatch(/<input aria-label="장수"[^>]*class="h-full w-10/)
  })

  it('이름 규칙·주소 규칙의 변수 칩은 44px — 짧은 이름도 너비 44px', () => {
    const gen = { ...createProject('봄', {}, 1), axes: [{ id: 'e', kind: 'expression' as const, name: 'e', target: 'character' as const, values: [] }] }
    useProjects.setState({ projects: [gen], presets: [] })
    const exp = varChipClasses(renderToString(createElement(ExportView, { project: gen })))
    expect(exp.length).toBeGreaterThan(10)
    for (const c of exp) expect(c.split(' ')).toEqual(expect.arrayContaining(['h-11', 'min-w-11']))

    const sort = createProject('정리', {}, 1, 'sort')
    useProjects.setState({ projects: [sort], presets: [] })
    const r2 = varChipClasses(renderToString(createElement(R2ExportPane, { project: sort, header: null })))
    expect(r2.length).toBe(5)
    for (const c of r2) expect(c.split(' ')).toEqual(expect.arrayContaining(['h-11', 'min-w-11']))
  })

  it('크게 보기 정보 칸의 복사 단추는 옆의 다른 복사 단추처럼 40px', () => {
    // 정보 칸은 화면에서 눌러야 열려 서버 렌더로는 안 보인다 — 원본의 InfoBlock 단추를 본다
    const src = readFileSync(join(__dirname, '../src/components/ImageViewer.tsx'), 'utf8')
    const block = src.slice(src.indexOf('function InfoBlock'), src.indexOf('export function ImageViewer'))
    const cls = /className="([^"]*)"\s*>\s*<Copy/.exec(block)?.[1] ?? ''
    expect(cls.split(' ')).toContain('h-10')
    expect(cls).not.toMatch(/\bh-[1-9]\b/)
  })
})
