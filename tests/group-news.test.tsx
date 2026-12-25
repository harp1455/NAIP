/// <reference types="node" />
/**
 * 가져온 변형 그룹에 새 항목이 생기면 행렬 위에 한 줄로 알린다 — 축 값은 그룹을 복사한 것이라 라이브러리에 복장을 더해도
 * 행렬에는 들어가지 않는다. 넣기는 축 추가와 같은 길, 닫으면 그 항목들은 다시 알리지 않는다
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
})

// 서버 렌더는 스토어의 처음 상태를 읽으니 지금 상태를 읽게 (r2-export.test와 같은 방법)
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
import type { CastCharacter, VariationGroup } from '../src/nai/cast'
import { AXIS_TEMPLATES, applyAxisTemplate, createProject, expandMatrix, groupNews, groupSources, groupTemplate, type Project } from '../src/project'
import { GroupNewsCard } from '../src/components/project/AxisAddSheet'
import { setSectionsOpen } from '../src/lib/sections'
import { useCharacters } from '../src/stores/characters'

const outfit = (items: [string, string][]): VariationGroup => ({
  id: 7,
  kind: 'outfit',
  name: '복장',
  mode: 'fixed',
  fixedId: null,
  items: items.map(([label, prompt], i) => ({ id: 70 + i, label, prompt, weight: 1 }))
})
const lib = (items: [string, string][]): CastCharacter[] => [
  { id: 501, name: '도윤', folderId: null, base: 'man', additional: '', detail: '', negative: '', variations: [outfit(items)] }
]
const before: [string, string][] = [
  ['정장', 'black suit'],
  ['작업복', 'overalls']
]
const after: [string, string][] = [...before, ['수영복', 'swim trunks']]

function project(): Project {
  const p = createProject('봇', {}, 1)
  p.id = 'N'
  p.characters = [
    { id: 'c1', libraryId: 501, name: '도윤', vibeIds: [], refIds: [] },
    { id: 'c2', libraryId: null, name: '태호', vibeIds: [], refIds: [] }
  ]
  return p
}
const imported = (): Project => {
  const p = project()
  return applyAxisTemplate(p, groupTemplate(groupSources(p, lib(before))[0]), { onlyOwner: true }).project
}

beforeEach(() => {
  useCharacters.setState({ characters: lib(after) } as never)
})

describe('group news', () => {
  it('a value added to an imported group is reported, nothing else', () => {
    // 가져오기 전에는 알리지 않는다 (축 추가에서 고른다)
    expect(groupNews(project(), lib(after))).toEqual([])
    const p = imported()
    expect(groupNews(p, lib(before))).toEqual([])
    const news = groupNews(p, lib(after))
    expect(news.map((n) => [n.template.title, n.axisName, n.labels])).toEqual([['도윤 · 복장', '복장', ['수영복']]])
    // 빠른 시작 세트로 만든 축(그룹에서 가져온 값이 없음)은 이 그룹과 이어져 있지 않다
    const quick = applyAxisTemplate(project(), AXIS_TEMPLATES.find((t) => t.id === 'outfit-basic')!).project
    expect(groupNews(quick, lib(after))).toEqual([])
  })

  it('putting it in goes the axis-add way: the new outfit becomes a 도윤 combo', () => {
    const p = imported()
    const n = groupNews(p, lib(after))[0]
    const next = applyAxisTemplate(p, n.template, { onlyOwner: true }).project
    expect(expandMatrix(next).combos.map((c) => c.label)).toEqual(['도윤 · 정장', '도윤 · 작업복', '도윤 · 수영복', '태호 · 기본 복장'])
    expect(groupNews(next, lib(after))).toEqual([])
  })

  it('the matrix shows one line with 넣기, and a closed line stays closed for those values', () => {
    const p = imported()
    const html = renderToString(<GroupNewsCard project={p} />).replace(/<!-- -->/g, '')
    expect(html).toContain('도윤 · 복장에 새 값 1개')
    expect(html).toContain('(수영복)')
    expect(html).toContain('넣기')
    expect(html).toContain('aria-label="이 알림 닫기"')
    setSectionsOpen([`notice:group-news:${p.id}:${groupNews(p, lib(after))[0].template.id}:수영복`], false)
    expect(renderToString(<GroupNewsCard project={p} />)).toBe('')
    // 또 새 항목이 생기면 다시 알린다
    useCharacters.setState({ characters: lib([...after, ['잠옷', 'pajamas']]) } as never)
    expect(renderToString(<GroupNewsCard project={p} />).replace(/<!-- -->/g, '')).toContain('새 값 2개 <span class="text-dim">(수영복·잠옷)')
  })
})
