/// <reference types="node" />
/**
 * 0.14 프로젝트 탭 남은 손질 (v014d) —
 * 1. 한 캐릭터의 변형 그룹을 넣어도 그 태그는 그 캐릭터 조합에만 (새 값은 공용 태그를 비우고 그 캐릭터 전용으로)
 * 2. 한글 이름 항목이 프롬프트에서 지어낸 파일 이름 때문에 이름이 다른 있던 값에 합쳐지지 않는다 (괄호 안 파일 이름이
 *    같아 합칠 때는 질문이 그룹 항목 이름을 함께 보인다)
 * 3. "이 그림 채택 · 나머지 탈락"을 되돌리면 거둔 "재생성 필요" 표시도 돌아온다
 * 4. 덮어쓰기가 주 단추가 아니고, 세트·변형 그룹 넣기를 알림의 "되돌리기"로 되돌린다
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
  applyAxisTemplate,
  buildJob,
  classify,
  createProject,
  expandMatrix,
  groupSources,
  groupTemplate,
  missingTemplateValues,
  perCharacterUpdates,
  templateResultText,
  templateTarget,
  undoAxisTemplate,
  type AssetItem,
  type AxisTemplate,
  type CurationMark,
  type Project
} from '../src/project'
import { addImage, adoptRejectRest, emptyItem, rejectHeld, setMarks, undoMarks } from '../src/project/curation'
import { useProjects } from '../src/project/store'
import { insertTemplate, PerCharacterChoice } from '../src/components/project/AxisAddSheet'
import { valueTagText } from '../src/components/project/EditorSheets'
import { useToast } from '../src/stores/toast'

let nextId = 7000
function item(key: string, marks: CurationMark[]): AssetItem {
  let it = emptyItem(key)
  for (const m of marks) {
    const id = nextId++
    it = addImage(it, { id, ts: id }, { fromQueue: false })
    if (m !== 'unreviewed') it = setMarks(it, [id], m)
  }
  return it
}

function lib(id: number, name: string, extra: Partial<CastCharacter> = {}): CastCharacter {
  return { id, name, folderId: null, base: '', additional: '', detail: '', negative: '', variations: [], ...extra }
}

const accessory: VariationGroup = {
  id: 2,
  kind: 'accessory',
  name: '액세서리',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 21, label: '안경', prompt: 'glasses', weight: 1 },
    { id: 22, label: '모자', prompt: 'hat', weight: 1 }
  ]
}
const face: VariationGroup = {
  id: 1,
  kind: 'expression',
  name: '표정',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 11, label: '놀람', prompt: 'surprised, open mouth', weight: 1 },
    { id: 12, label: '윙크', prompt: 'one eye closed', weight: 1 },
    { id: 13, label: '무표정', prompt: '', weight: 1 }
  ]
}

/** 검사관 시나리오: 민지(라이브러리 501) · 하늘(프로젝트 전용 남자) · 유령(라이브러리에서 지운 캐릭터). 표정 축: 기본 · 웃음(민지 전용 적어 둠) */
function probe(): Project {
  const p = createProject('검사', {}, 1000)
  p.id = 'P'
  p.characters = [
    { id: 'c1', libraryId: 501, name: '민지', vibeIds: [], refIds: [] },
    { id: 'c2', libraryId: null, name: '하늘', prompt: 'boy, short hair', vibeIds: [], refIds: [] },
    { id: 'c3', libraryId: 999, name: '유령', vibeIds: [], refIds: [] }
  ]
  p.axes = [
    {
      id: 'ax1',
      kind: 'expression',
      name: '표정',
      target: 'character',
      values: [
        { id: 'v1', label: '기본', slug: 'neutral', prompt: 'expressionless' },
        { id: 'v2', label: '웃음', slug: 'smile', prompt: 'smile, open mouth', perCharacter: { c1: 'smile, blush' } }
      ]
    }
  ]
  p.defaults = { count: 1, target: 1 }
  return p
}

const minji = (p: Project, group: VariationGroup): AxisTemplate =>
  groupTemplate(groupSources(p, [lib(501, '민지', { base: 'girl, black hair', variations: [group] })])[0])

/** 조합마다 캐릭터 프롬프트 (이름 · 축 값 이름 → 보낼 캐릭터 프롬프트) */
function characterPrompts(p: Project): Record<string, string> {
  const out: Record<string, string> = {}
  for (const c of expandMatrix(p).combos) {
    const job = buildJob(p, c)
    out[`${job.character?.name}|${Object.values(job.labels).slice(1).join('|')}`] = job.characterPrompt
  }
  return out
}

describe('1. a variation group gives its tags only to its own character', () => {
  it('the checker scenario: 하늘 no longer gets 민지의 glasses / one eye closed', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none' }).project
    p = applyAxisTemplate(p, minji(p, accessory)).project
    const sent = characterPrompts(p)
    // 고치기 전에는 'boy, short hair, one eye closed, glasses' 였다
    expect(sent['하늘|윙크|안경']).toBe('boy, short hair')
    expect(sent['유령|놀람|모자']).toBe('')
    expect(sent['민지|윙크|안경']).toBe('one eye closed, glasses')
    expect(sent['민지|놀람|모자']).toBe('surprised, open mouth, hat')
    // 있던 값은 다른 캐릭터에게 공용 태그 그대로
    expect(sent['하늘|웃음|안경']).toBe('boy, short hair, smile, open mouth')
    expect(sent['민지|웃음|모자']).toBe('smile, blush, hat')
  })

  it('new values keep an empty shared prompt and the tag as that character’s own prompt', () => {
    const p = probe()
    const r = applyAxisTemplate(p, minji(p, accessory))
    const axis = r.project.axes.find((a) => a.id === r.axisId)!
    expect(axis.values.map((v) => [v.label, v.prompt, v.perCharacter])).toEqual([
      ['안경', '', { c1: 'glasses' }],
      ['모자', '', { c1: 'hat' }]
    ])
    // 태그가 빈 항목(이름만 있는 "무표정")은 공용 빈 값 그대로 — 전용 프롬프트를 만들지 않는다
    const f = applyAxisTemplate(p, minji(p, face)).project.axes[0].values.find((v) => v.label === '무표정')!
    expect(f.prompt).toBe('')
    expect(f.perCharacter).toBeUndefined()
  })

  it('quick-start sets still use shared prompts (no character behind them)', () => {
    const p = probe()
    p.axes = []
    const r = applyAxisTemplate(p, AXIS_TEMPLATES.find((t) => t.id === 'outfit-basic')!)
    expect(r.project.axes[0].values.every((v) => v.prompt && !v.perCharacter)).toBe(true)
  })

  it('a second character importing the same names fills its own slot next to the first one', () => {
    const p = probe()
    p.characters[1] = { id: 'c2', libraryId: 502, name: '지수', vibeIds: [], refIds: [] }
    const mine = minji(p, accessory)
    const hers = groupTemplate(
      groupSources(p, [lib(502, '지수', { variations: [{ ...accessory, items: [{ id: 91, label: '안경', prompt: 'round eyewear', weight: 1 }] }] })])[0]
    )
    const r1 = applyAxisTemplate(p, mine).project
    // 지수의 안경은 지금 비어 있다 (공용 태그가 비어 있다) — 채우는 것이지 덮어쓰는 것이 아니다
    expect(perCharacterUpdates(templateTarget(r1, hers), hers)).toEqual([
      { valueId: expect.any(String), label: '안경', prompt: 'round eyewear', before: '', replace: false }
    ])
    const r2 = applyAxisTemplate(r1, hers).project
    expect(r2.axes.find((a) => a.name === '액세서리')!.values[0].perCharacter).toEqual({ c1: 'glasses', c2: 'round eyewear' })
  })

  it('classify by fragments reads the per-character tag of the character it already matched', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, accessory)).project
    const acc = p.axes.find((a) => a.name === '액세서리')!
    const r = classify(
      p,
      { prompt: 'masterpiece', characterNames: ['민지'], characterPrompts: ['girl, black hair, smile, blush, glasses'] },
      { useFragments: true }
    )
    expect(r.coords[acc.id]).toBe(acc.values[0].id)
    expect(r.coords.ax1).toBe('v2')
    // 하늘에게는 안경 태그가 없으니 안경으로 정하지 않는다
    const h = classify(p, { prompt: '', characterNames: ['하늘'], characterPrompts: ['boy, short hair, glasses'] }, { useFragments: true })
    expect(h.coords[acc.id]).toBeUndefined()
  })

  it('the axis list shows the character’s own tag when the shared one is empty', () => {
    const p = probe()
    expect(valueTagText(p, { prompt: '', perCharacter: { c1: 'glasses' } })).toBe('민지: glasses')
    expect(valueTagText(p, { prompt: 'hat', perCharacter: { c1: 'cap' } })).toBe('hat')
    expect(valueTagText(p, { prompt: '' })).toBe('(빈 프롬프트)')
  })

  it('the toast says the tags are only for that character', () => {
    const base = { axisName: '액세서리', newAxis: true, title: '민지 · 액세서리', added: 2, perApplied: 0, perKept: 0, characterName: '민지' }
    expect(templateResultText({ ...base, ownTags: true })).toBe('민지 · 액세서리 2개를 넣었습니다 · 태그는 민지 조합에만')
    expect(templateResultText({ ...base, newAxis: false, ownTags: true })).toBe('"액세서리" 축에 2개를 더했습니다 · 태그는 민지 조합에만')
  })
})

describe('2. Korean item names are not merged by a slug made up from the prompt', () => {
  const korean: VariationGroup = {
    id: 3,
    kind: 'expression',
    name: '표정',
    mode: 'fixed',
    fixedId: null,
    items: [
      { id: 31, label: '미소', prompt: 'smile, closed mouth', weight: 1 },
      { id: 32, label: '깜짝', prompt: 'surprised', weight: 1 }
    ]
  }
  function withBasicSet(): Project {
    const p = probe()
    p.axes = []
    return applyAxisTemplate(p, AXIS_TEMPLATES.find((t) => t.id === 'expression-basic')!).project
  }

  it('the checker probe: 미소 / 깜짝 become their own values instead of rewriting 웃음 / 놀람', () => {
    const p = withBasicSet()
    const t = minji(p, korean)
    const axis = templateTarget(p, t)!
    // 고치기 전: missing = [], updates = [웃음 → smile, closed mouth, 놀람 → surprised]
    expect(missingTemplateValues(axis, t).map((v) => v.label)).toEqual(['미소', '깜짝'])
    expect(perCharacterUpdates(axis, t)).toEqual([])
    const r = applyAxisTemplate(p, t)
    const values = r.project.axes[0].values
    expect(values.filter((v) => ['미소', '깜짝'].includes(v.label)).map((v) => [v.label, v.slug])).toEqual([
      ['미소', 'smile_2'],
      ['깜짝', 'surprised_2']
    ])
    expect(values.find((v) => v.label === '웃음')).toEqual(axis.values.find((v) => v.label === '웃음'))
  })

  it('an explicit slug in parentheses still matches, and the question names the group item', () => {
    const p = withBasicSet()
    const t = minji(p, { ...korean, items: [{ id: 33, label: '미소 (smile)', prompt: 'smile, closed mouth', weight: 1 }] })
    expect(missingTemplateValues(templateTarget(p, t), t)).toEqual([])
    expect(perCharacterUpdates(templateTarget(p, t), t)).toEqual([
      expect.objectContaining({ label: '웃음', from: '미소', prompt: 'smile, closed mouth', replace: false })
    ])
    const html = renderToString(<PerCharacterChoice project={p} template={t} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '')
    expect(html).toContain('← 그룹의 &quot;미소&quot;')
  })

  it('a same-name match does not repeat the name', () => {
    const p = probe()
    const t = minji(p, { ...face, items: [{ id: 41, label: '웃음', prompt: 'grin', weight: 1 }] })
    expect(perCharacterUpdates(templateTarget(p, t), t)[0].from).toBeUndefined()
  })
})

describe('3. undoing "이 그림 채택 · 나머지 탈락" brings back 재생성 필요', () => {
  it('the checker probe: redo true → adopt → undo gives redo true again', () => {
    const it0 = { ...item('k', ['unreviewed', 'unreviewed', 'hold']), redo: true }
    const r = adoptRejectRest(it0, it0.images[0].id)
    expect(r.item.redo).toBeUndefined()
    const back = undoMarks(r.item, r.undo)
    expect(back.redo).toBe(true)
    expect(back.images.map((i) => i.mark)).toEqual(['unreviewed', 'unreviewed', 'hold'])
  })

  it('keeps an earlier adoption: the flag comes back when only images adopted before are adopted', () => {
    const it0 = { ...item('k', ['adopted', 'unreviewed', 'unreviewed']), redo: true }
    const r = adoptRejectRest(it0, it0.images[1].id)
    expect(undoMarks(r.item, r.undo).redo).toBe(true)
  })

  it('does not bring the flag back when another image was adopted in the meantime', () => {
    const it0 = { ...item('k', ['unreviewed', 'unreviewed', 'unreviewed']), redo: true }
    const r = adoptRejectRest(it0, it0.images[0].id)
    // 사이에 탈락한 그림 하나를 사용자가 다시 채택
    const later = setMarks(r.item, [it0.images[2].id], 'adopted')
    const back = undoMarks(later, r.undo)
    expect(back.redo).toBeUndefined()
  })

  it('no flag before, no flag after; bulk reject never touches it', () => {
    const it0 = item('k', ['unreviewed', 'unreviewed'])
    const r = adoptRejectRest(it0, it0.images[0].id)
    expect(r.undo.redo).toBeUndefined()
    expect(undoMarks(r.item, r.undo).redo).toBeUndefined()
    const held = { ...item('h', ['hold', 'hold']), redo: true }
    const rh = rejectHeld(held)
    expect(rh.item.redo).toBe(true)
    expect(rh.undo.redo).toBeUndefined()
  })

  it('store: setRedo → adoptRejectRest → undoMarks', () => {
    const s = useProjects.getState()
    const id = s.create('재생성')
    const it0 = item('character:x', ['unreviewed', 'unreviewed'])
    useProjects.setState((st) => ({ projects: st.projects.map((p) => (p.id === id ? { ...p, items: { [it0.key]: it0 } } : p)) }))
    s.setRedo(id, it0.key, true)
    const undo = s.adoptRejectRest(id, it0.key, it0.images[0].id)!
    const now = () => useProjects.getState().projects.find((p) => p.id === id)!.items[it0.key]
    expect(now().redo).toBeUndefined()
    s.undoMarks(id, [undo])
    expect(now().redo).toBe(true)
  })
})

describe('4a. overwriting typed tags is never the main button', () => {
  const render = (p: Project, t: AxisTemplate): { primary: string[]; buttons: string[] } => {
    const html = renderToString(<PerCharacterChoice project={p} template={t} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '')
    const buttons = [...html.matchAll(/<button[^>]*class="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => ({ cls: m[1], text: m[2].replace(/<[^>]+>/g, '') }))
    return { primary: buttons.filter((b) => b.cls.includes('bg-accent')).map((b) => b.text), buttons: buttons.map((b) => b.text) }
  }

  it('typed tag + new values: "있던 값은 그대로" is primary and first, overwrite last and plain', () => {
    const p = probe()
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }, ...face.items] })
    const r = render(p, t)
    expect(r.primary).toEqual(['있던 값은 그대로 · 새 값 3개만 더하기'])
    expect(r.buttons).toEqual(['있던 값은 그대로 · 새 값 3개만 더하기', '적어 둔 1개도 덮어쓰고 모두 바꾸기 (1개)', '취소'])
  })

  it('typed tag + a fill: "두고 … 만 바꾸기" is primary', () => {
    const p = probe()
    p.axes[0].values.push({ id: 'v3', label: '놀람', slug: 'surprised', prompt: 'surprised' })
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }, { id: 52, label: '놀람', prompt: 'surprised, open mouth', weight: 1 }] })
    const r = render(p, t)
    expect(r.primary).toEqual(['적어 둔 전용 태그 1개는 두고 1개만 바꾸기'])
    expect(r.buttons[r.buttons.length - 2]).toBe('적어 둔 1개도 덮어쓰고 모두 바꾸기 (2개)')
  })

  it('only an overwrite on offer: no primary button at all', () => {
    const p = probe()
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }] })
    expect(render(p, t).primary).toEqual([])
  })

  it('nothing typed: changing to the group tags stays the main button', () => {
    const p = probe()
    delete p.axes[0].values[1].perCharacter
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }, ...face.items] })
    expect(render(p, t).primary).toEqual(['민지 태그로 바꾸기 (1개)'])
  })
})

describe('4b. undo a set / group import', () => {
  it('undo restores an overwritten typed tag and removes the added values', () => {
    const p = probe()
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }, ...face.items] })
    const r = applyAxisTemplate(p, t, { perCharacter: 'all' })
    expect(r.project.axes[0].values[1].perCharacter).toEqual({ c1: 'smile' })
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.axes).toEqual(p.axes)
  })

  it('a new axis that carried the earlier images: undo removes the axis and moves the images back', () => {
    const p = probe()
    p.items['ax1:v1|character:c1'] = item('ax1:v1|character:c1', ['adopted', 'rejected'])
    p.exportCounters = { 'combination:ax1:v1|character:c1': 3 }
    const r = applyAxisTemplate(p, minji(p, accessory), { keepExisting: true })
    expect(Object.keys(r.project.items)).not.toContain('ax1:v1|character:c1')
    expect(Object.values(r.undo.moved)).toEqual(['ax1:v1|character:c1'])
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.axes).toEqual(p.axes)
    expect(back.items).toEqual(p.items)
    expect(back.exportCounters).toEqual(p.exportCounters)
  })

  it('a per-character tag edited after the import stays as edited', () => {
    const p = probe()
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }] })
    const r = applyAxisTemplate(p, t, { perCharacter: 'all' })
    const edited = { ...r.project, axes: r.project.axes.map((a) => ({ ...a, values: a.values.map((v) => (v.id === 'v2' ? { ...v, perCharacter: { c1: 'smile, wink' } } : v)) })) }
    expect(undoAxisTemplate(edited, r.undo)!.axes[0].values[1].perCharacter).toEqual({ c1: 'smile, wink' })
  })

  it('refuses (changes nothing) when new images, a queue or other value edits would clash', () => {
    const p = probe()
    const r = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none' })
    const wink = r.undo.added[1]
    // 새 값의 조합에 그림이 생겼다 — 값을 지우면 그 그림이 행렬에서 빠진다
    const withImage = { ...r.project, items: { [`ax1:${wink}|character:c1`]: item(`ax1:${wink}|character:c1`, ['unreviewed']) } }
    expect(undoAxisTemplate(withImage, r.undo)).toBeNull()
    // 생성 대기 중
    const queued = { ...r.project, items: { [`ax1:${wink}|character:c2`]: { ...emptyItem(`ax1:${wink}|character:c2`), queued: 2 } } }
    expect(undoAxisTemplate(queued, r.undo)).toBeNull()
    // 사이에 축에 값을 더 넣었다
    const more = { ...r.project, axes: r.project.axes.map((a) => ({ ...a, values: [...a.values, { id: 'zz', label: '졸림', prompt: 'sleepy' }] })) }
    expect(undoAxisTemplate(more, r.undo)).toBeNull()
    // 축을 지웠다
    expect(undoAxisTemplate({ ...r.project, axes: [] }, r.undo)).toBeNull()
  })

  it('store: insertAxisTemplate + undoAxisTemplate; applyAxisTemplate still returns the axis id', () => {
    const s = useProjects.getState()
    const id = s.create('되돌리기')
    const axisId = s.applyAxisTemplate(id, 'outfit-basic')
    expect(typeof axisId).toBe('string')
    const r = s.insertAxisTemplate(id, 'expression-basic')!
    const now = () => useProjects.getState().projects.find((p) => p.id === id)!
    expect(now().axes).toHaveLength(2)
    expect(s.undoAxisTemplate(id, r.undo)).toBe(true)
    expect(now().axes.map((a) => a.id)).toEqual([axisId])
    // 두 번째 되돌리기는 할 것이 없다 (축이 없다)
    expect(s.undoAxisTemplate(id, r.undo)).toBe(false)
  })

  it('insertTemplate shows a 되돌리기 action that undoes the group import', () => {
    const s = useProjects.getState()
    const id = s.create('알림')
    useProjects.setState((st) => ({ projects: st.projects.map((x) => (x.id === id ? { ...probe(), id } : x)) }))
    const p = useProjects.getState().projects.find((x) => x.id === id)!
    const t = minji(p, accessory)
    expect(insertTemplate(p, t)).toBeTruthy()
    const toast = useToast.getState()
    expect(toast.text).toBe('민지 · 액세서리 2개를 넣었습니다 · 태그는 민지 조합에만')
    expect(toast.action?.label).toBe('되돌리기')
    toast.action!.run()
    expect(useProjects.getState().projects.find((x) => x.id === id)!.axes).toEqual(p.axes)
    expect(useToast.getState().text).toBe('민지 · 액세서리을(를) 넣기 전으로 되돌렸습니다')
  })
})

beforeEach(() => {
  useToast.setState({ text: null, action: null })
})
