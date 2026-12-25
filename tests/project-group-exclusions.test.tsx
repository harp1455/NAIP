/// <reference types="node" />
/**
 * 프로젝트 탭 — 변형 그룹의 "조합만" 제외 규칙과 지어낸 파일 이름:
 * 1. 변형 그룹을 "민지 조합만"으로 넣은 뒤, 하늘이 자기 그룹으로 그 값의 전용 태그를 받거나 빠른 시작 세트가 공용 태그를 채우면
 *    앱이 만든 제외 규칙에서 그 부분을 푼다 (하늘 × 미소가 'grin'으로 실제로 만들어진다). 질문·세트 줄·알림이 그렇게 말하고,
 *    되돌리면 원래 규칙으로 돌아간다. 사용자 규칙은 건드리지 않는다
 * 2. 앱이 프롬프트에서 지어낸 파일 이름은 축에 넣은 뒤에도(AxisValue.slugAuto) 같은 값을 찾는 데 쓰지 않는다 — 그룹을 먼저
 *    넣고 표정 기본 세트를 넣어도 "웃음"이 "미소"로 합쳐지지 않고 미소의 빈 공용 태그를 채우지 않는다. 값 편집에서 파일 이름을
 *    고치면 그 표시를 지운다
 * 3. 새 값의 파일 이름은 지어낸 것이든 괄호 안 것이든 축의 파일 이름과 겹치지 않는다. 그룹 안에서는 괄호 안 파일 이름이 먼저다
 * 4. 새 축에 "민지 조합만"으로 넣을 때 더하는 "기본 표정"은 하늘 몫이다 — 민지는 자기 값이 있으니 만들지 않고, 하늘도 자기 태그를
 *    받으면 빠진다 (단추·알림이 그렇게 말한다)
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

import { renderToString } from 'react-dom/server'
import type { CastCharacter, VariationGroup } from '../src/nai/cast'
import {
  AXIS_TEMPLATES,
  addValue,
  appendTemplateLines,
  applyAxisTemplate,
  buildJob,
  createProject,
  exclusionFromDraft,
  expandMatrix,
  groupSources,
  groupTemplate,
  groupValues,
  liftOwnerOnly,
  missingTemplateValues,
  pairExcluded,
  parseValueLines,
  patchedValue,
  perCharacterUpdates,
  sharedFills,
  templatePairs,
  templateResultText,
  templateTarget,
  undoAxisTemplate,
  type AxisTemplate,
  type ExclusionRule,
  type Project
} from '../src/project'
import { useProjects } from '../src/project/store'
import { AxisAddSheet, insertTemplate, OthersChoice, PerCharacterChoice } from '../src/components/project/AxisAddSheet'
import { useCharacters } from '../src/stores/characters'
import { useToast } from '../src/stores/toast'

function lib(id: number, name: string, extra: Partial<CastCharacter> = {}): CastCharacter {
  return { id, name, folderId: null, base: '', additional: '', detail: '', negative: '', variations: [], ...extra }
}
const face = (id: number, items: [string, string][]): VariationGroup => ({
  id,
  kind: 'expression',
  name: '표정',
  mode: 'fixed',
  fixedId: null,
  items: items.map(([label, prompt], i) => ({ id: id * 10 + i, label, prompt, weight: 1 }))
})
const faceM = face(1, [
  ['미소', 'smile, closed mouth'],
  ['윙크', 'one eye closed']
])
const faceH = face(3, [
  ['미소', 'grin'],
  ['윙크', 'one eye closed, tongue out']
])
const libs = [lib(501, '민지', { base: 'girl', variations: [faceM] }), lib(502, '하늘', { base: 'boy', variations: [faceH] })]

function cast(n: 2 | 3 = 2): Project {
  const p = createProject('r2', {}, 1000)
  p.id = 'P'
  p.characters = [
    { id: 'c1', libraryId: 501, name: '민지', vibeIds: [], refIds: [] },
    { id: 'c2', libraryId: 502, name: '하늘', vibeIds: [], refIds: [] },
    ...(n === 3 ? [{ id: 'c3', libraryId: null, name: '유령', vibeIds: [], refIds: [] }] : [])
  ]
  p.defaults = { count: 1, target: 1 }
  return p
}
const tpl = (p: Project, who: string, list: CastCharacter[] = libs): AxisTemplate =>
  groupSources(p, list)
    .map(groupTemplate)
    .find((t) => t.fromGroup?.characterName === who)!
const quick = (id: string): AxisTemplate => AXIS_TEMPLATES.find((t) => t.id === id)!
/** "캐릭터|값" → 보내는 캐릭터 프롬프트 */
const sends = (p: Project): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const c of expandMatrix(p).combos) {
    const j = buildJob(p, c)
    out[`${j.character?.name}|${Object.values(j.labels).slice(1).join('|')}`] = j.characterPrompt
  }
  return out
}
const label = (p: Project, id: string): string => p.axes[0].values.find((v) => v.id === id)?.label ?? '?'
const shape = (p: Project): [string[], string[]][] =>
  p.exclusions.map((r) => [r.when.character ?? [], (r.when[p.axes[0].id] ?? []).map((id) => label(p, id))])

beforeEach(() => {
  useToast.setState({ text: null, action: null } as never)
  useCharacters.setState({ characters: libs } as never)
})

describe('"조합만" 제외 규칙은 그 캐릭터가 태그를 받으면 풀린다', () => {
  it('민지 조합만 → 하늘이 자기 그룹으로 전용 태그를 받으면 하늘 × 미소·윙크가 하늘 태그로 만들어진다 (전에는 계속 빠짐)', () => {
    let p = applyAxisTemplate(cast(), tpl(cast(), '민지'), { onlyOwner: true }).project
    // 하늘 × 민지 값, 민지 × 태그 없는 "기본 표정"
    expect(shape(p)).toEqual([
      [['c2'], ['미소', '윙크']],
      [['c1'], ['기본 표정']]
    ])
    expect(p.exclusions[0].ownerOnly).toBe('c1')
    expect(Object.keys(sends(p)).some((k) => k.startsWith('하늘|미소'))).toBe(false)
    const r = applyAxisTemplate(p, tpl(p, '하늘'), { perCharacter: 'all' })
    expect(r.lifted.map((x) => [x.characterId, label(r.project, x.valueId)])).toEqual([
      ['c2', '미소'],
      ['c2', '윙크']
    ])
    // 하늘도 이제 자기 태그가 있어 "기본 표정"은 아무도 만들지 않는다
    expect(shape(r.project)).toEqual([
      [['c1'], ['기본 표정']],
      [['c2'], ['기본 표정']]
    ])
    const s = sends(r.project)
    expect(Object.keys(s).sort()).toEqual(['민지|미소', '민지|윙크', '하늘|미소', '하늘|윙크'])
    expect(s['하늘|미소']).toContain('grin')
    expect(s['하늘|윙크']).toContain('one eye closed, tongue out')
    expect(s['민지|미소']).toContain('smile, closed mouth')
    // 되돌리면 원래 규칙(같은 id) 그대로
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.exclusions).toEqual(p.exclusions)
    expect(back.axes).toEqual(p.axes)
  })

  it('일부만 받으면 규칙을 나눈다 — 하늘 × 윙크, 유령 × 둘은 그대로 빠지고 되돌리면 한 규칙으로', () => {
    const three = cast(3)
    let p = applyAxisTemplate(three, tpl(three, '민지'), { onlyOwner: true }).project
    const original = p.exclusions
    const onlySmile = [libs[0], lib(502, '하늘', { variations: [face(3, [['미소', 'grin']])] })]
    const r = applyAxisTemplate(p, tpl(p, '하늘', onlySmile), { perCharacter: 'all' })
    expect(shape(r.project)).toEqual([
      [['c3'], ['미소', '윙크']],
      [['c2'], ['윙크']],
      [['c1'], ['기본 표정']],
      [['c2'], ['기본 표정']]
    ])
    expect(r.project.exclusions.slice(0, 2).every((x) => x.ownerOnly === 'c1' && x.note === original[0].note)).toBe(true)
    const keys = Object.keys(sends(r.project))
    expect(keys).toContain('하늘|미소')
    expect(keys).not.toContain('하늘|윙크')
    expect(keys.filter((k) => k.startsWith('유령'))).toEqual(['유령|기본 표정'])
    p = undoAxisTemplate(r.project, r.undo)!
    expect(p.exclusions).toEqual(original)
  })

  it('있던 값은 그대로(none)면 풀지 않는다 · 사용자가 만든 규칙은 풀지 않는다', () => {
    const p = applyAxisTemplate(cast(), tpl(cast(), '민지'), { onlyOwner: true }).project
    expect(applyAxisTemplate(p, tpl(p, '하늘'), { perCharacter: 'none' }).project.exclusions).toEqual(p.exclusions)
    const user: Project = { ...p, exclusions: p.exclusions.map(({ ownerOnly: _o, ...r }) => r) }
    const r = applyAxisTemplate(user, tpl(user, '하늘'), { perCharacter: 'all' })
    expect(r.lifted).toEqual([])
    expect(r.project.exclusions).toEqual(user.exclusions)
  })

  it('빠른 시작 세트가 그룹 값의 빈 공용 태그를 채우면 다른 캐릭터 × 그 값을 푼다 (전에는 채워도 하늘 × 윙크가 빠져 있었다)', () => {
    const p = applyAxisTemplate(cast(), tpl(cast(), '민지'), { onlyOwner: true }).project
    const r = applyAxisTemplate(p, quick('expression-more'))
    expect(r.shared).toBe(1)
    expect(r.lifted.map((x) => [x.characterId, label(r.project, x.valueId)])).toEqual([['c2', '윙크']])
    expect(shape(r.project)).toEqual([
      [['c2'], ['미소']],
      [['c1'], ['기본 표정']]
    ])
    expect(sends(r.project)['하늘|윙크']).toContain('one eye closed, smile')
    expect(sends(r.project)['민지|윙크']).toContain('one eye closed')
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.exclusions).toEqual(p.exclusions)
    expect(back.axes).toEqual(p.axes)
  })

  it('나눈 규칙을 그 사이 고쳤거나 지웠으면 되돌리지 않는다 (아무것도 바꾸지 않음)', () => {
    const three = cast(3)
    const p = applyAxisTemplate(three, tpl(three, '민지'), { onlyOwner: true }).project
    const onlySmile = [libs[0], lib(502, '하늘', { variations: [face(3, [['미소', 'grin']])] })]
    const r = applyAxisTemplate(p, tpl(p, '하늘', onlySmile), { perCharacter: 'all' })
    const edited: Project = { ...r.project, exclusions: r.project.exclusions.slice(1) }
    expect(undoAxisTemplate(edited, r.undo)).toBeNull()
    const renamed: Project = { ...r.project, exclusions: r.project.exclusions.map((x, i) => (i ? { ...x, note: '내 규칙' } : x)) }
    expect(undoAxisTemplate(renamed, r.undo)).toBeNull()
    // 순서만 바뀐 것은 같은 규칙
    const reordered: Project = {
      ...r.project,
      exclusions: r.project.exclusions.map((x) => ({ ...x, when: Object.fromEntries(Object.entries(x.when).reverse()) }))
    }
    expect(undoAxisTemplate(reordered, r.undo)?.exclusions).toEqual(p.exclusions)
  })

  it('liftOwnerOnly: 다른 규칙이 통째로 빼는 쌍은 풀렸다고 하지 않는다 · 축이 둘 넘는 규칙은 건드리지 않는다', () => {
    const own: ExclusionRule = { id: 'a', when: { character: ['c2'], ax: ['v1', 'v2'] }, ownerOnly: 'c1' }
    const mine: ExclusionRule = { id: 'b', when: { character: ['c2'], ax: ['v1'] } }
    const wide: ExclusionRule = { id: 'c', when: { character: ['c2'], ax: ['v2'], other: ['o1'] }, ownerOnly: 'c1' }
    const r = liftOwnerOnly([own, mine, wide], 'ax', ['v1', 'v2'], ['c2'])
    expect(r.exclusions.map((x) => x.id)).toEqual(['b', 'c'])
    expect(r.lifted).toEqual([{ characterId: 'c2', valueId: 'v2' }])
    expect(r.change.removed).toEqual([{ rule: own, index: 0 }])
  })

  it('제외 규칙 편집: 고른 값을 그대로 두고 저장하면 앱 표시(ownerOnly)를 두고, 값을 바꾸면 사용자 규칙이 된다', () => {
    const own: ExclusionRule = { id: 'a', when: { character: ['c2'], ax: ['v1', 'v2'] }, note: 'n', ownerOnly: 'c1' }
    expect(exclusionFromDraft('a', { when: { ax: ['v2', 'v1'], character: ['c2'] }, note: '메모만 고침' }, own).ownerOnly).toBe('c1')
    expect(exclusionFromDraft('a', { when: { character: ['c2'], ax: ['v1'] }, note: 'n' }, own).ownerOnly).toBeUndefined()
    expect(exclusionFromDraft('b', { when: { character: ['c2'], ax: ['v1', 'v2'] }, note: '' }, null).ownerOnly).toBeUndefined()
  })

  it('pairExcluded: 캐릭터 × 값을 통째로 빼는 규칙 (ownerOnly만 볼 수도)', () => {
    const p = applyAxisTemplate(cast(), tpl(cast(), '민지'), { onlyOwner: true }).project
    const ax = p.axes[0]
    const smile = ax.values.find((v) => v.label === '미소')!.id
    expect(pairExcluded(p, ax.id, 'c2', smile, true)).toBe(true)
    expect(pairExcluded(p, ax.id, 'c1', smile)).toBe(false)
    const user: Project = { ...p, exclusions: p.exclusions.map(({ ownerOnly: _o, ...r }) => r) }
    expect(pairExcluded(user, ax.id, 'c2', smile)).toBe(true)
    expect(pairExcluded(user, ax.id, 'c2', smile, true)).toBe(false)
  })
})

describe('화면: 제외를 푼다고 미리·뒤에 말한다', () => {
  it('하늘의 질문 줄마다 "바꾸면 제외됐던 하늘 조합도 만듦", 알림은 "제외됐던 하늘 × 미소·윙크 조합도 만듭니다"', () => {
    const p = applyAxisTemplate(cast(), tpl(cast(), '민지'), { onlyOwner: true }).project
    useProjects.setState({ projects: [p], activeId: p.id } as never)
    const t = tpl(p, '하늘')
    const html = renderToString(<PerCharacterChoice project={p} template={t} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '').replace(/&quot;/g, '"')
    expect(html.match(/바꾸면 제외됐던 하늘 조합도 만듦/g)).toHaveLength(2)
    expect(insertTemplate(p, t, { perCharacter: 'all' })).toBeTruthy()
    const toast = useToast.getState() as unknown as { text: string; action: { run: () => void } }
    expect(toast.text).toBe('"표정" 축에 하늘 전용 태그 2개를 넣었습니다 · 제외됐던 하늘 × 미소·윙크 조합도 만듭니다 · 하늘 조합에서 태그 없는 "기본 표정" 뺌')
    expect(shape(useProjects.getState().projects[0])).toEqual([
      [['c1'], ['기본 표정']],
      [['c2'], ['기본 표정']]
    ])
    toast.action.run()
    expect(useProjects.getState().projects[0].exclusions).toEqual(p.exclusions)
  })

  it('세트 줄: 채우는 값과 풀리는 조합을 말한다', () => {
    const p = applyAxisTemplate(cast(), tpl(cast(), '민지'), { onlyOwner: true }).project
    const html = renderToString(<AxisAddSheet project={p} onAdded={() => {}} onClose={() => {}} />).replace(/<!-- -->/g, '').replace(/&quot;/g, '"')
    expect(html).toContain('공용 태그가 빈 1개(윙크)는 세트 태그로 채움 · 제외됐던 하늘 × 윙크 조합도 만듦')
  })

  it('새 축에 "민지 조합만": "기본 표정"은 하늘 몫이고 민지는 자기 값만이라고 단추·알림이 말한다', () => {
    const p = cast()
    useProjects.setState({ projects: [p], activeId: p.id } as never)
    const t = tpl(p, '민지')
    const html = renderToString(<OthersChoice project={p} template={t} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '').replace(/&quot;/g, '"')
    expect(html).toContain('태그 없는 "기본 표정" 값을 더해 하늘 조합은 거기서 한 벌만 만듭니다 (민지 조합은 자기 값만 · 나머지는 제외 규칙)')
    insertTemplate(p, t, { onlyOwner: true })
    expect((useToast.getState() as unknown as { text: string }).text).toBe(
      '민지 · 표정 2개를 넣었습니다 · 민지 조합만 만듭니다 (하늘 조합은 태그 없는 "기본 표정"만)'
    )
    // 민지 × 기본 표정은 만들지 않는다 (말한 그대로)
    expect(Object.keys(sends(useProjects.getState().projects[0])).sort()).toEqual(['민지|미소', '민지|윙크', '하늘|기본 표정'])
  })

  it('templateResultText: lifted', () => {
    expect(
      templateResultText({ axisName: '표정', newAxis: false, title: '표정 추가 세트', added: 5, perApplied: 0, perKept: 0, sharedFilled: 1, lifted: '하늘 × 윙크' })
    ).toBe('"표정" 축에 5개를 더했습니다 · 공용 태그가 빈 1개는 세트 태그로 채웠습니다 · 제외됐던 하늘 × 윙크 조합도 만듭니다')
  })
})

describe('지어낸 파일 이름은 넣은 뒤에도 같은 값을 찾는 데 쓰지 않는다', () => {
  it('그룹 먼저(미소 → smile) 그 다음 표정 기본 세트: 웃음을 더하고(smile_2) 미소를 채우지 않는다 (전에는 웃음을 미소로 보고 채움)', () => {
    let p = applyAxisTemplate(cast(), tpl(cast(), '민지')).project
    const smile = p.axes[0].values.find((v) => v.label === '미소')!
    expect(smile).toMatchObject({ slug: 'smile', slugAuto: true })
    const qs = quick('expression-basic')
    const target = templateTarget(p, qs)
    expect(missingTemplateValues(target, qs).map((v) => v.label)).toContain('웃음')
    expect(sharedFills(target, qs)).toEqual([])
    p = applyAxisTemplate(p, qs).project
    const vals = p.axes[0].values
    expect(vals.find((v) => v.label === '미소')!.prompt).toBe('')
    expect(vals.find((v) => v.label === '웃음')!.slug).toBe('smile_2')
    expect(vals.find((v) => v.label === '웃음')!.slugAuto).toBeUndefined()
    const files = vals.map((v) => v.slug ?? v.label)
    expect(new Set(files).size).toBe(files.length)
  })

  it('그룹 먼저 그 다음 "여러 줄 추가"의 세트 불러오기 칩: 웃음 줄도 smile_2 — 값을 더해도 파일 이름이 겹치지 않는다 (전에는 smile/smile)', () => {
    let p = applyAxisTemplate(cast(), tpl(cast(), '민지')).project
    const axis = p.axes[0]
    expect(axis.values.find((v) => v.label === '미소')).toMatchObject({ slug: 'smile', slugAuto: true })
    const text = appendTemplateLines('', axis, quick('expression-basic'))
    const lines = parseValueLines(text)
    expect(lines.find((v) => v.label === '웃음')!.slug).toBe('smile_2')
    // 겹치지 않는 것은 세트의 파일 이름 그대로
    expect(lines.find((v) => v.label === '울음')!.slug).toBe('cry')
    // 칸의 "N개 추가"와 같이 줄마다 addValue
    for (const v of lines) p = addValue(p, axis.id, v).project
    const files = p.axes[0].values.map((v) => v.slug ?? v.label)
    expect(new Set(files).size).toBe(files.length)
    // 다시 눌러도 같은 줄이 또 들어가지 않는다
    expect(appendTemplateLines(text, axis, quick('expression-basic'))).toBe(text)
  })

  it('세트 불러오기 칩: 바꾼 파일 이름이 칸에 이미 적은 줄의 파일 이름과도 겹치지 않게 (smile_2가 있으면 smile_3)', () => {
    const axis = { values: [{ label: '미소', slug: 'smile', slugAuto: true }] }
    const out = appendTemplateLines('활짝 (smile_2): grin', axis, quick('expression-basic'))
    expect(out.startsWith('활짝 (smile_2): grin\n')).toBe(true)
    expect(parseValueLines(out).find((v) => v.label === '웃음')!.slug).toBe('smile_3')
  })

  it('값 편집에서 파일 이름을 고치면 slugAuto를 지운다 (같은 이름이면 둔다)', () => {
    const v = { id: 'v', label: '미소', slug: 'smile', slugAuto: true as const, prompt: '' }
    expect(patchedValue(v, { prompt: 'x' }).slugAuto).toBe(true)
    expect(patchedValue(v, { slug: 'smile' }).slugAuto).toBe(true)
    expect(patchedValue(v, { slug: 'grin' }).slugAuto).toBeUndefined()
    expect(patchedValue(v, { slug: undefined }).slugAuto).toBeUndefined()
    const p = applyAxisTemplate(cast(), tpl(cast(), '민지')).project
    useProjects.setState({ projects: [p], activeId: p.id } as never)
    const id = p.axes[0].values[0].id
    useProjects.getState().patchValue(p.id, p.axes[0].id, id, { slug: 'smile' })
    expect(useProjects.getState().projects[0].axes[0].values[0].slugAuto).toBe(true)
    useProjects.getState().patchValue(p.id, p.axes[0].id, id, { slug: 'grin' })
    expect(useProjects.getState().projects[0].axes[0].values[0].slugAuto).toBeUndefined()
  })

  it('괄호 안 파일 이름이 같아 같은 값으로 보면 이름을 짝지어 보인다 ("미소←웃음")', () => {
    const p = cast()
    p.axes = [
      { id: 'ax', kind: 'expression', name: '표정', target: 'character', values: [{ id: 'v1', label: '미소', slug: 'smile', prompt: '', groupTags: { c1: 'smile' }, perCharacter: { c1: 'smile' } }] }
    ]
    const qs = quick('expression-basic')
    expect(templatePairs(p.axes[0], qs)).toEqual([{ label: '웃음', to: '미소' }])
    expect(sharedFills(p.axes[0], qs)).toEqual([{ valueId: 'v1', label: '미소', from: '웃음', prompt: 'smile, open mouth' }])
    const html = renderToString(<AxisAddSheet project={p} onAdded={() => {}} onClose={() => {}} />).replace(/<!-- -->/g, '').replace(/&quot;/g, '"')
    expect(html).toContain('공용 태그가 빈 1개(미소←웃음)는 세트 태그로 채움')
    // 채우지 않는 짝(공용 태그가 이미 있는 값)도 이름을 보인다
    p.axes[0].values[0] = { id: 'v1', label: '미소', slug: 'smile', prompt: 'smile' }
    const html2 = renderToString(<AxisAddSheet project={p} onAdded={() => {}} onClose={() => {}} />).replace(/<!-- -->/g, '').replace(/&quot;/g, '"')
    expect(html2).toContain('같은 파일 이름이라 있는 값으로 봄: 웃음→미소')
  })
})

describe('새 값의 파일 이름은 겹치지 않는다', () => {
  it('그룹 안: 괄호 안 파일 이름이 먼저, 지어낸 것이 비켜 간다 · 영문 이름과 괄호 안 이름이 겹치면 _2', () => {
    const g = face(9, [
      ['미소', 'smile, closed mouth'],
      ['웃음2 (smile)', 'smile, teeth'],
      ['grin', 'grin'],
      ['활짝 (grin)', 'grin, wide']
    ])
    expect(groupValues(g)).toEqual([
      { label: '미소', slug: 'smile_2', slugAuto: true, prompt: 'smile, closed mouth' },
      { label: '웃음2', slug: 'smile', prompt: 'smile, teeth' },
      { label: 'grin', slug: 'grin_2', prompt: 'grin' },
      { label: '활짝', slug: 'grin', prompt: 'grin, wide' }
    ])
  })

  it('표정 기본 세트 위에 한글 이름·괄호 이름이 섞인 그룹: 파일 이름이 모두 다르다 (전에는 smile_2가 둘)', () => {
    let p = applyAxisTemplate(cast(), quick('expression-basic')).project
    const t = groupTemplate(
      groupSources(p, [
        lib(501, '민지', {
          variations: [
            face(1, [
              ['미소', 'smile, closed mouth'],
              ['깜짝', 'surprised'],
              ['웃음2 (smile)', 'smile, teeth']
            ])
          ]
        })
      ])[0]
    )
    const target = templateTarget(p, t)
    // 괄호 안 smile은 웃음(smile)과 같은 값 — 그 캐릭터 전용 태그를 바꿀지 묻는다
    expect(perCharacterUpdates(target, t).map((u) => [u.label, u.from])).toEqual([['웃음', '웃음2']])
    p = applyAxisTemplate(p, t, { perCharacter: 'none' }).project
    const vals = p.axes[0].values.map((v) => [v.label, v.slug])
    expect(vals.slice(-2)).toEqual([
      ['미소', 'smile_2'],
      ['깜짝', 'surprised_2']
    ])
    const files = p.axes[0].values.map((v) => v.slug ?? v.label)
    expect(new Set(files).size).toBe(files.length)
  })
})
