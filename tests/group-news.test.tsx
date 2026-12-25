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

  it('a name another character already brought in is still new for this character (shared outfit names)', () => {
    // 도윤 · 복장 [정장, 작업복], 태호 · 복장 [교복] 을 "그 캐릭터 조합만"으로 가져온 뒤 태호 그룹에 정장을 더한다
    const taeho = (items: [string, string][]): CastCharacter => ({ ...lib(before)[0], id: 502, name: '태호', variations: [{ ...outfit(items), id: 8 }] })
    let p = project()
    p.characters = [p.characters[0], { ...p.characters[1], libraryId: 502 }]
    const start = [...lib(before), taeho([['교복', 'school uniform']])]
    for (const src of groupSources(p, start)) p = applyAxisTemplate(p, groupTemplate(src), { onlyOwner: true }).project
    expect(groupNews(p, start)).toEqual([])
    const later = [...lib(before), taeho([['교복', 'school uniform'], ['정장', 'navy suit']])]
    const news = groupNews(p, later)
    expect(news.map((n) => [n.template.title, n.labels])).toEqual([['태호 · 복장', ['정장']]])
    expect(expandMatrix(p).combos.map((c) => c.label)).not.toContain('태호 · 정장')
    // 넣기는 축 추가와 같은 길 — 태호 태그를 적고 "도윤 조합만"으로 빠졌던 태호 × 정장을 푼다
    const next = applyAxisTemplate(p, news[0].template, { perCharacter: 'all', onlyOwner: true }).project
    expect(expandMatrix(next).combos.map((c) => c.label)).toContain('태호 · 정장')
    expect(next.axes[0].values.find((v) => v.label === '정장')?.perCharacter).toEqual({ c1: 'black suit', c2: 'navy suit' })
    expect(groupNews(next, later)).toEqual([])
    // 사용자가 태호 × 정장을 직접 뺐으면 알리지 않는다
    const axis = p.axes[0]
    const ruled = { ...p, exclusions: [...p.exclusions, { id: 'u', when: { character: ['c2'], [axis.id]: [axis.values.find((v) => v.label === '정장')!.id] } }] }
    expect(groupNews(ruled, later)).toEqual([])
  })

  it('a renamed item (same tags) is not offered as a new value, and 넣기 puts in only what the line names', () => {
    const p = imported()
    // 라이브러리에서 정장을 슈트로 이름만 바꿈 — 넣으면 도윤 · 정장과 같은 그림을 한 번 더 만든다
    expect(groupNews(p, lib([['슈트', 'black suit'], ['작업복', 'overalls']]))).toEqual([])
    const both = lib([['슈트', 'black  Suit'], ['작업복', 'overalls'], ['수영복', 'swim trunks']])
    const news = groupNews(p, both)
    expect(news.map((n) => n.labels)).toEqual([['수영복']])
    const next = applyAxisTemplate(p, news[0].template, { onlyOwner: true }).project
    expect(expandMatrix(next).combos.map((c) => c.label)).toEqual(['도윤 · 정장', '도윤 · 작업복', '도윤 · 수영복', '태호 · 기본 복장'])
    // 프로젝트에서 축 값 이름을 바꿔도 그룹의 정장을 새 값으로 보지 않는다
    const renamed = { ...p, axes: p.axes.map((a) => ({ ...a, values: a.values.map((v) => (v.label === '정장' ? { ...v, label: '검은 정장' } : v)) })) }
    expect(groupNews(renamed, lib(before))).toEqual([])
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
