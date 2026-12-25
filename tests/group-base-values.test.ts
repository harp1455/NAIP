/// <reference types="node" />
/**
 * 변형 그룹을 "조합만"으로 가져올 때 앱이 다른 캐릭터 몫으로 더하는 태그 없는 빈 값("기본 복장")은 자기 값이 있는 캐릭터에게
 * 주지 않는다 — 도윤(복장 3·표정 4) · 태호(복장 2·표정 3)를 가져오면 32개가 아니라 12 + 6 = 18개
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
})

import type { CastCharacter, VariationGroup, VariationKind } from '../src/nai/cast'
import {
  applyAxisTemplate,
  createProject,
  estimateJobs,
  expandMatrix,
  groupSources,
  groupTemplate,
  planJobs,
  planWarnings,
  undoAxisTemplate,
  type AxisTemplate,
  type Project
} from '../src/project'
import { addImage, emptyItem } from '../src/project/curation'

const group = (id: number, kind: VariationKind, name: string, labels: string[]): VariationGroup => ({
  id,
  kind,
  name,
  mode: 'fixed',
  fixedId: null,
  items: labels.map((label, i) => ({ id: id * 10 + i, label, prompt: `${label} tag`, weight: 1 }))
})
const libs: CastCharacter[] = [
  {
    id: 501,
    name: '도윤',
    folderId: null,
    base: 'man',
    additional: '',
    detail: '',
    negative: '',
    variations: [group(1, 'outfit', '복장', ['정장', '작업복', '잠옷']), group(2, 'expression', '표정', ['무표정', '웃음', '화남', '울음'])]
  },
  {
    id: 502,
    name: '태호',
    folderId: null,
    base: 'boy',
    additional: '',
    detail: '',
    negative: '',
    variations: [group(3, 'outfit', '복장', ['교복', '체육복']), group(4, 'expression', '표정', ['미소', '찡그림', '놀람'])]
  }
]

function cast(): Project {
  const p = createProject('봇 이미지', {}, 1)
  p.id = 'X'
  p.characters = [
    { id: 'd', libraryId: 501, name: '도윤', vibeIds: [], refIds: [] },
    { id: 't', libraryId: 502, name: '태호', vibeIds: [], refIds: [] }
  ]
  p.defaults = { count: 4, target: 1 }
  return p
}
const tpl = (p: Project, title: string): AxisTemplate =>
  groupSources(p, libs)
    .map(groupTemplate)
    .find((t) => t.title === title)!

describe('base values for imported characters', () => {
  it('the reviewer scenario: four "조합만" imports make 18 combos, none of them tagless', () => {
    let p = cast()
    for (const title of ['도윤 · 복장', '도윤 · 표정', '태호 · 복장', '태호 · 표정']) p = applyAxisTemplate(p, tpl(p, title), { onlyOwner: true }).project
    const combos = expandMatrix(p).combos
    expect(combos).toHaveLength(12 + 6)
    expect(combos.some((c) => c.label.includes('기본'))).toBe(false)
    const plan = planJobs(p, 'all')
    expect(plan.tagless).toBeUndefined()
    expect(planWarnings(plan, estimateJobs(plan.jobs, { isOpus: false, secondsPerImage: 1 })).map((w) => w.code)).not.toContain('tagless')
  })

  it('while only 도윤 is imported, 태호 keeps the one tagless base combo (and the plan says so)', () => {
    let p = cast()
    p = applyAxisTemplate(p, tpl(p, '도윤 · 복장'), { onlyOwner: true }).project
    expect(expandMatrix(p).combos.map((c) => c.label)).toEqual(['도윤 · 정장', '도윤 · 작업복', '도윤 · 잠옷', '태호 · 기본 복장'])
    expect(planJobs(p, 'all').tagless).toEqual({ combos: 1, labels: ['기본 복장'] })
  })

  it('a base value that holds the character’s earlier pictures is kept for that character', () => {
    let p = cast()
    // 축 없이 만든 그림이 있다 → 지금까지의 그림을 "기본 복장"에 둔다
    p.items['character:d'] = addImage(emptyItem('character:d'), { id: 1, ts: 1 }, { fromQueue: false })
    const r = applyAxisTemplate(p, tpl(p, '도윤 · 복장'), { onlyOwner: true, keepExisting: true })
    p = r.project
    expect(r.baseExcluded).toBeUndefined()
    expect(expandMatrix(p).combos.map((c) => c.label)).toContain('도윤 · 기본 복장')
  })

  it('the base exclusion is undone with the import', () => {
    let p = cast()
    p = applyAxisTemplate(p, tpl(p, '도윤 · 복장'), { onlyOwner: true }).project
    const r = applyAxisTemplate(p, tpl(p, '태호 · 복장'), { onlyOwner: true })
    expect(r.baseExcluded?.when.character).toEqual(['t'])
    expect(expandMatrix(r.project).combos.some((c) => c.label === '태호 · 기본 복장')).toBe(false)
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.exclusions).toEqual(p.exclusions)
    expect(expandMatrix(back).combos.map((c) => c.label)).toContain('태호 · 기본 복장')
  })

  it('never takes the last values away — a user rule already leaving out the character’s own values keeps the base', () => {
    let p = cast()
    p = applyAxisTemplate(p, tpl(p, '도윤 · 복장'), { onlyOwner: true }).project
    // 태호 × 모든 복장을 사용자가 빼 둠 (기본 복장 빼고)
    const axis = p.axes[0]
    const own = axis.values.filter((v) => v.label !== '기본 복장').map((v) => v.id)
    p = { ...p, exclusions: [...p.exclusions, { id: 'u', when: { character: ['t'], [axis.id]: own } }] }
    const t = groupSources(p, [libs[0], { ...libs[1], variations: [group(3, 'outfit', '복장', ['정장'])] }]).map(groupTemplate).find((x) => x.title === '태호 · 복장')!
    const r = applyAxisTemplate(p, t, { perCharacter: 'all' })
    expect(r.baseExcluded).toBeUndefined()
    expect(expandMatrix(r.project).combos.map((c) => c.label)).toContain('태호 · 기본 복장')
  })
})
