/// <reference types="node" />
/**
 * 0.14 프로젝트 탭 남은 손질 (v014d) 검사 1회차 —
 * 1. prompt 칸이 빠진 값(손으로 고친 백업)도 축 편집 목록이 멈추지 않고, 불러올 때 빈 글로 채운다
 * 2. 변형 그룹의 새 값은 "그 캐릭터 조합만" 고를 수 있다 (다른 캐릭터 × 새 값을 제외 규칙으로 — 태그 없는 같은 프롬프트가
 *    값마다 한 벌씩 생성되지 않게). 빠른 시작 세트는 그룹에서 가져와 공용 태그가 빈 값을 채운다
 * 3. 그룹 캐릭터를 빼면 지워지는 전용 태그를 확인 창이 말한다
 * 4. 라이브러리 그룹을 고친 뒤 다시 가져오면 앱이 적은 태그를 "적어 둔 태그"라고 하지 않고, 바꾸기가 주 단추다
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
  characterOwnTags,
  createProject,
  expandMatrix,
  groupSources,
  groupTemplate,
  normalizeProject,
  perCharacterToApply,
  perCharacterUpdates,
  removeCharacter,
  sharedFills,
  templateResultText,
  templateTarget,
  undoAxisTemplate,
  type AssetItem,
  type AxisTemplate,
  type AxisValue,
  type CurationMark,
  type Project
} from '../src/project'
import { addImage, emptyItem, setMarks } from '../src/project/curation'
import { useProjects } from '../src/project/store'
import { insertTemplate, OthersChoice, PerCharacterChoice } from '../src/components/project/AxisAddSheet'
import { removeCharacterText, valueTagText } from '../src/components/project/EditorSheets'
import { useToast } from '../src/stores/toast'

let nextId = 8000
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

const accessory = (glasses = 'glasses'): VariationGroup => ({
  id: 2,
  kind: 'accessory',
  name: '액세서리',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 21, label: '안경', prompt: glasses, weight: 1 },
    { id: 22, label: '모자', prompt: 'hat', weight: 1 }
  ]
})
const face: VariationGroup = {
  id: 1,
  kind: 'expression',
  name: '표정',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 11, label: '미소', prompt: 'smile, closed mouth', weight: 1 },
    { id: 12, label: '깜짝', prompt: 'surprised', weight: 1 },
    { id: 13, label: '윙크', prompt: 'one eye closed', weight: 1 },
    { id: 14, label: '무표정', prompt: '', weight: 1 }
  ]
}

/** 민지(라이브러리 501) · 하늘(프로젝트 전용). 표정 축: 기본 · 웃음(민지 전용 적어 둠) · 놀람 */
function probe(): Project {
  const p = createProject('검사', {}, 1000)
  p.id = 'P'
  p.characters = [
    { id: 'c1', libraryId: 501, name: '민지', vibeIds: [], refIds: [] },
    { id: 'c2', libraryId: null, name: '하늘', prompt: 'boy, short hair', vibeIds: [], refIds: [] }
  ]
  p.axes = [
    {
      id: 'ax1',
      kind: 'expression',
      name: '표정',
      target: 'character',
      values: [
        { id: 'v1', label: '기본', slug: 'neutral', prompt: 'expressionless' },
        { id: 'v2', label: '웃음', slug: 'smile', prompt: 'smile, open mouth', perCharacter: { c1: 'smile, blush' } },
        { id: 'v3', label: '놀람', slug: 'surprised', prompt: 'surprised, open mouth' }
      ]
    }
  ]
  p.defaults = { count: 1, target: 1 }
  return p
}

const minji = (p: Project, group: VariationGroup): AxisTemplate =>
  groupTemplate(groupSources(p, [lib(501, '민지', { base: 'girl, black hair', variations: [group] })])[0])

/** 조합마다 보낼 캐릭터 프롬프트 ("하늘|미소|안경" → 프롬프트) */
function sends(p: Project): Record<string, string> {
  const out: Record<string, string> = {}
  for (const c of expandMatrix(p).combos) {
    const job = buildJob(p, c)
    out[`${job.character?.name}|${Object.values(job.labels).slice(1).join('|')}`] = job.characterPrompt
  }
  return out
}

const buttonsOf = (html: string): { cls: string; text: string }[] =>
  [...html.replace(/<!-- -->/g, '').matchAll(/<button[^>]*class="([^"]*)"[^>]*>(.*?)<\/button>/g)].map((m) => ({
    cls: m[1],
    text: m[2]
      .replace(/<[^>]+>/g, ' ')
      .replace(/&quot;/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
  }))

beforeEach(() => {
  useToast.setState({ text: null, action: null })
})

describe('1. an axis value without a prompt field', () => {
  // 고치기 전: v.prompt.trim()에서 TypeError — 축 편집 시트를 열면 화면 전체가 하얗게 멈췄다
  it('the axis list text does not throw', () => {
    const p = probe()
    const bare = { id: 'v9', label: '기본' } as unknown as AxisValue
    expect(valueTagText(p, bare)).toBe('(빈 프롬프트)')
    expect(valueTagText(p, { ...bare, perCharacter: { c1: 'glasses' } })).toBe('민지: glasses')
  })

  it('loading fills a missing or non-text prompt with an empty one and keeps everything else', () => {
    const raw = probe() as unknown as Record<string, unknown>
    const axes = JSON.parse(JSON.stringify(raw.axes)) as Record<string, unknown>[]
    const values = axes[0].values as Record<string, unknown>[]
    delete values[0].prompt
    values[2].prompt = null
    const p = normalizeProject({ ...(raw as unknown as Project), axes: axes as unknown as Project['axes'] })
    expect(p.axes[0].values.map((v) => v.prompt)).toEqual(['', 'smile, open mouth', ''])
    expect(p.axes[0].values[0]).toEqual({ id: 'v1', label: '기본', slug: 'neutral', prompt: '' })
    expect(p.axes[0].values[1].perCharacter).toEqual({ c1: 'smile, blush' })
    // 축이 없던 옛 프로젝트는 그대로 빈 목록
    const old = { ...(raw as unknown as Project) } as Partial<Project> & Pick<Project, 'id' | 'name'>
    delete old.axes
    expect(normalizeProject(old).axes).toEqual([])
  })

  it('a group import onto such a value does not throw either', () => {
    const p = probe()
    delete (p.axes[0].values[2] as Partial<AxisValue>).prompt
    const t = minji(p, { ...face, items: [{ id: 31, label: '놀람', prompt: 'surprised', weight: 1 }] })
    expect(perCharacterUpdates(templateTarget(p, t), t)).toEqual([
      { valueId: 'v3', label: '놀람', prompt: 'surprised', before: '', replace: false }
    ])
  })
})

describe('2a. other characters × new group values', () => {
  it('the checker scenario: with "민지 조합만", 하늘 gets no tagless duplicate combos', () => {
    const before = (() => {
      let p = probe()
      p = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none' }).project
      return sends(applyAxisTemplate(p, minji(p, accessory())).project)
    })()
    const haneulBefore = Object.entries(before).filter(([k]) => k.startsWith('하늘|'))
    // 고치기 전(묻지 않음): 하늘 14조합에 프롬프트는 4가지 — 10조합은 같은 프롬프트를 값 이름만 바꿔 다시 생성
    expect(haneulBefore).toHaveLength(14)
    expect(new Set(haneulBefore.map(([, v]) => v)).size).toBe(4)

    let p = probe()
    p = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none', onlyOwner: true }).project
    const acc = applyAxisTemplate(p, minji(p, accessory()), { onlyOwner: true })
    p = acc.project
    const s = sends(p)
    const haneul = Object.entries(s).filter(([k]) => k.startsWith('하늘|'))
    // 하늘: 표정 기본·웃음·놀람·무표정(태그 없는 그룹 항목은 공용) × 새 축의 빈 값 "기본 액세서리"뿐
    expect(haneul.map(([k]) => k).sort()).toEqual(['하늘|기본|기본 액세서리', '하늘|놀람|기본 액세서리', '하늘|무표정|기본 액세서리', '하늘|웃음|기본 액세서리'].sort())
    expect(new Set(haneul.map(([, v]) => v)).size).toBe(haneul.length)
    // 민지: 표정 7 × 액세서리 2 (안경 · 모자 — 자기 값이 있으니 태그 없는 "기본 액세서리"는 덤으로 만들지 않는다)
    expect(Object.keys(s).filter((k) => k.startsWith('민지|'))).toHaveLength(7 * 2)
    expect(s['민지|윙크|기본 액세서리']).toBeUndefined()
    expect(s['민지|윙크|안경']).toBe('one eye closed, glasses')
    expect(acc.othersBase).toBe(p.axes[1].values[2].id)
    expect(p.axes[1].values.map((v) => [v.label, v.prompt])).toEqual([
      ['안경', ''],
      ['모자', ''],
      ['기본 액세서리', '']
    ])
    expect(p.exclusions).toHaveLength(3)
    expect(p.exclusions[0].when.character).toEqual(['c2'])
    expect(p.exclusions[0].note).toBe('민지 · 표정: 태그가 민지 전용이라 다른 캐릭터 조합은 뺌')
    expect(acc.baseExcluded!.when).toEqual({ character: ['c1'], [p.axes[1].id]: [acc.othersBase] })
    expect(acc.baseExcluded!.note).toBe('민지 · 액세서리: 민지 조합에서 태그 없는 "기본 액세서리" 뺌 (자기 값이 있음)')
  })

  it('without the choice nothing is excluded (the old behaviour, 하늘 combos stay tagless)', () => {
    const p = probe()
    const r = applyAxisTemplate(p, minji(p, accessory()))
    expect(r.excluded).toBeUndefined()
    expect(r.project.exclusions).toEqual([])
    expect(sends(r.project)['하늘|기본|안경']).toBe('boy, short hair, expressionless')
  })

  it('only tagged new values are excluded — not existing values, empty items or the kept "기본" value', () => {
    const p = probe()
    const r = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none', onlyOwner: true })
    const axis = r.project.axes[0]
    const ids = (labels: string[]): string[] => labels.map((l) => axis.values.find((v) => v.label === l)!.id)
    expect(r.excluded!.when).toEqual({ character: ['c2'], ax1: ids(['미소', '깜짝', '윙크']) })
    const s = sends(r.project)
    expect(s['하늘|무표정']).toBe('boy, short hair')
    expect(s['하늘|웃음']).toBe('boy, short hair, smile, open mouth')
    expect(s['하늘|미소']).toBeUndefined()
    expect(s['민지|미소']).toBe('smile, closed mouth')
  })

  it('a value that received the other characters’ earlier images is not excluded (they would leave the matrix)', () => {
    const p = probe()
    p.axes = []
    p.items['character:c1'] = item('character:c1', ['adopted'])
    p.items['character:c2'] = item('character:c2', ['hold'])
    // 지금까지의 그림을 첫 값(안경)에 둔다 → 하늘·안경에 그림이 있다
    const r = applyAxisTemplate(p, minji(p, accessory()), { onlyOwner: true })
    const axis = r.project.axes[0]
    expect(r.excluded!.when[axis.id]).toEqual([axis.values[1].id])
    expect(expandMatrix(r.project).combos.some((c) => c.coords[axis.id] === axis.values[0].id && c.coords.character === 'c2')).toBe(true)
    expect(expandMatrix(r.project).combos.some((c) => c.coords[axis.id] === axis.values[1].id && c.coords.character === 'c2')).toBe(false)
    expect(r.othersBase).toBeUndefined()
    // 빈 값(기본 액세서리)에 두면 안경·모자 둘 다 뺀다
    const k = applyAxisTemplate(p, minji(p, accessory()), { onlyOwner: true, keepExisting: true })
    const ka = k.project.axes[0]
    expect(k.excluded!.when[ka.id]).toEqual([ka.values[1].id, ka.values[2].id])
    expect(undoAxisTemplate(k.project, k.undo)!.items).toEqual(p.items)
  })

  it('undo removes the exclusion together with the values', () => {
    const p = probe()
    const r = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none', onlyOwner: true })
    expect(r.project.exclusions).toHaveLength(1)
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.exclusions).toEqual([])
    expect(back.axes).toEqual(p.axes)
  })

  it('the question: "민지 조합만" is the main button, "하늘 조합도" is plain', () => {
    const p = probe()
    const html = renderToString(<OthersChoice project={p} template={minji(p, face)} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '')
    const b = buttonsOf(html)
    expect(b.map((x) => x.text)).toEqual([
      '민지 조합만 만들기 하늘 × 새 값은 제외 규칙으로 뺍니다 (설정의 제외 규칙에서 지울 수 있음)',
      '하늘 조합도 만들기 이 태그 없이 · 값 편집에서 캐릭터별 태그를 적을 수 있습니다',
      '취소'
    ])
    expect(b.filter((x) => x.cls.includes('bg-accent')).map((x) => x.text.split(' ')[0])).toEqual(['민지'])
    expect(html).toContain('새 값 3개(미소·깜짝·윙크)의 태그는 민지 전용입니다. 하늘 조합도 만들까요?')
    // 질문을 먼저 하는 길이라 앞 단계 안내도 그렇게 말한다
    const per = renderToString(
      <PerCharacterChoice
        project={p}
        template={minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }, ...face.items] })}
        onPick={() => {}}
        onCancel={() => {}}
      />
    ).replace(/<!-- -->/g, '')
    expect(per).toContain('새 값 4개도 태그는 민지 전용입니다 (하늘 조합을 만들지는 다음에 묻습니다).')
  })

  it('a new axis with nothing to carry: the question says the others get one tagless "기본" value', () => {
    const p = probe()
    const html = renderToString(<OthersChoice project={p} template={minji(p, accessory())} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '')
    expect(buttonsOf(html)[0].text).toBe('민지 조합만 만들기 태그 없는 "기본 액세서리" 값을 더해 하늘 조합은 거기서 한 벌만 만듭니다 (민지 조합은 자기 값만 · 나머지는 제외 규칙)')
  })

  it('insertTemplate with onlyOwner: toast names who was left out, undo restores', () => {
    const s = useProjects.getState()
    const id = s.create('제외')
    useProjects.setState((st) => ({ projects: st.projects.map((x) => (x.id === id ? { ...probe(), id } : x)) }))
    const p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(insertTemplate(p, minji(p, accessory()), { onlyOwner: true })).toBeTruthy()
    const now = () => useProjects.getState().projects.find((x) => x.id === id)!
    expect(now().exclusions).toHaveLength(2)
    expect(useToast.getState().text).toBe('민지 · 액세서리 2개를 넣었습니다 · 민지 조합만 만듭니다 (하늘 조합은 태그 없는 "기본 액세서리"만)')
    useToast.getState().action!.run()
    expect(now().exclusions).toEqual([])
    expect(now().axes).toEqual(p.axes)
  })

  it('toast text: the empty value for the others and values kept for earlier images are named', () => {
    const base = { axisName: '액세서리', newAxis: true, title: '민지 · 액세서리', added: 2, perApplied: 0, perKept: 0, characterName: '민지', ownTags: true }
    expect(templateResultText({ ...base, othersOut: '하늘', othersBase: '기본 액세서리' })).toBe(
      '민지 · 액세서리 2개를 넣었습니다 · 민지 조합만 만듭니다 (하늘 조합은 태그 없는 "기본 액세서리"만)'
    )
    // 있던 빈 값을 그 캐릭터 조합에서 뺐으면 그것도 말한다
    expect(templateResultText({ ...base, newAxis: false, othersOut: '하늘', baseOut: '기본 액세서리' })).toBe(
      '"액세서리" 축에 2개를 더했습니다 · 민지 조합만 만듭니다 (하늘 조합은 제외 규칙으로 뺌) · 민지 조합에서 태그 없는 "기본 액세서리" 뺌'
    )
    expect(templateResultText({ ...base, othersOut: '하늘', othersKept: '안경' })).toBe(
      '민지 · 액세서리 2개를 넣었습니다 · 민지 조합만 만듭니다 (하늘 조합은 제외 규칙으로 뺌 · 지금까지의 그림이 있는 안경만 둠)'
    )
    expect(templateResultText({ ...base, newAxis: false, othersOut: '하늘·유령' })).toBe(
      '"액세서리" 축에 2개를 더했습니다 · 민지 조합만 만듭니다 (하늘·유령 조합은 제외 규칙으로 뺌)'
    )
  })
})

describe('2b. a quick set after a group fills the empty shared tag of the group’s values', () => {
  it('the checker probe P6: 하늘 · 윙크 gets the set’s tag, 민지 keeps her own', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none' }).project
    const more = AXIS_TEMPLATES.find((t) => t.id === 'expression-more')!
    expect(sharedFills(p.axes[0], more).map((f) => [f.label, f.prompt])).toEqual([['윙크', 'one eye closed, smile']])
    const r = applyAxisTemplate(p, more)
    expect(r.shared).toBe(1)
    const wink = r.project.axes[0].values.find((v) => v.label === '윙크')!
    expect(wink.prompt).toBe('one eye closed, smile')
    expect(wink.perCharacter).toEqual({ c1: 'one eye closed' })
    const s = sends(r.project)
    // 고치기 전: 'boy, short hair' (윙크 태그 없음)
    expect(s['하늘|윙크']).toBe('boy, short hair, one eye closed, smile')
    expect(s['민지|윙크']).toBe('one eye closed')
    // 되돌리면 빈 공용 태그로
    const back = undoAxisTemplate(r.project, r.undo)!
    expect(back.axes).toEqual(p.axes)
  })

  it('a shared tag the user left empty (not from a group) is not filled', () => {
    const p = probe()
    p.axes[0].values.push({ id: 'v4', label: '윙크', prompt: '', perCharacter: { c1: 'wink' } })
    expect(sharedFills(p.axes[0], AXIS_TEMPLATES.find((t) => t.id === 'expression-more')!)).toEqual([])
  })

  it('undo leaves a shared tag edited after the set alone', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, face), { perCharacter: 'none' }).project
    const r = applyAxisTemplate(p, AXIS_TEMPLATES.find((t) => t.id === 'expression-more')!)
    const edited = {
      ...r.project,
      axes: r.project.axes.map((a) => ({ ...a, values: a.values.map((v) => (v.label === '윙크' ? { ...v, prompt: 'wink' } : v)) }))
    }
    // 더한 값은 없앨 수 있으니 되돌리되, 고친 공용 태그는 그대로
    const back = undoAxisTemplate(edited, r.undo)!
    expect(back.axes[0].values.find((v) => v.label === '윙크')!.prompt).toBe('wink')
  })

  it('toast text', () => {
    const base = { axisName: '표정', newAxis: false, title: '표정 추가 세트', perApplied: 0, perKept: 0 }
    expect(templateResultText({ ...base, added: 5, sharedFilled: 1 })).toBe('"표정" 축에 5개를 더했습니다 · 공용 태그가 빈 1개는 세트 태그로 채웠습니다')
    expect(templateResultText({ ...base, added: 0, sharedFilled: 1 })).toBe('"표정" 축의 공용 태그가 빈 1개는 세트 태그로 채웠습니다')
  })
})

describe('3. removing the character a group belongs to', () => {
  it('the confirm names the per-character tags it removes and the values left without any tag', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, accessory())).project
    expect(characterOwnTags(p, 'c1')).toEqual({ labels: ['웃음', '안경', '모자'], bare: ['안경', '모자'] })
    expect(characterOwnTags(p, 'c2')).toEqual({ labels: [], bare: [] })
    const text = removeCharacterText(p, p.characters[0])
    expect(text).toContain('민지 전용 태그 3개(웃음·안경·모자)도 지워집니다 — 그중 2개(안경·모자)는 공용 태그가 비어 있어 태그 없는 값이 됩니다.')
    expect(removeCharacterText(p, p.characters[1])).not.toContain('전용 태그')
  })

  it('removeCharacter drops the group marks with the per-character tags', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, accessory())).project
    const after = removeCharacter(p, 'c1')
    const acc = after.axes.find((a) => a.name === '액세서리')!
    expect(acc.values.map((v) => [v.prompt, v.perCharacter, v.groupTags])).toEqual([
      ['', {}, undefined],
      ['', {}, undefined]
    ])
  })
})

describe('4. re-importing a group after it was edited in the library', () => {
  it('the checker probe: the app-written tag is not "typed", and the sync is the main button', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, accessory())).project
    const t = minji(p, accessory('round glasses'))
    const ups = perCharacterUpdates(templateTarget(p, t), t)
    // 고치기 전: replace: true ("적어 둔 민지 전용 태그를 덮어씀")
    expect(ups).toEqual([{ valueId: expect.any(String), label: '안경', prompt: 'round glasses', before: 'glasses', replace: false, group: true }])
    // 기본(fill)으로 바뀐다 — 사용자가 적은 글이 아니니
    expect(perCharacterToApply(ups, 'fill')).toHaveLength(1)
    const html = renderToString(<PerCharacterChoice project={p} template={t} onPick={() => {}} onCancel={() => {}} />).replace(/<!-- -->/g, '')
    expect(html).toContain('전에 그룹에서 넣은 태그를 새 태그로')
    expect(html).not.toContain('덮어씀')
    const b = buttonsOf(html)
    expect(b.filter((x) => x.cls.includes('bg-accent')).map((x) => x.text)).toEqual(['그룹의 새 태그로 바꾸기 (1개)'])
  })

  it('the sync writes the new tag and its group mark; undo puts both back', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, accessory())).project
    const r = applyAxisTemplate(p, minji(p, accessory('round glasses')))
    const glasses = r.project.axes[1].values[0]
    expect([glasses.perCharacter, glasses.groupTags]).toEqual([{ c1: 'round glasses' }, { c1: 'round glasses' }])
    // 다시 가져와도 같은 질문이 남지 않는다
    const t = minji(r.project, accessory('round glasses'))
    expect(perCharacterUpdates(templateTarget(r.project, t), t)).toEqual([])
    expect(undoAxisTemplate(r.project, r.undo)!.axes).toEqual(p.axes)
  })

  it('a tag the user changed after the import is still "typed" and not overwritten by default', () => {
    let p = probe()
    p = applyAxisTemplate(p, minji(p, accessory())).project
    p = {
      ...p,
      axes: p.axes.map((a) => ({ ...a, values: a.values.map((v) => (v.label === '안경' ? { ...v, perCharacter: { c1: 'glasses, red frames' } } : v)) }))
    }
    const t = minji(p, accessory('round glasses'))
    expect(perCharacterUpdates(templateTarget(p, t), t)).toEqual([
      { valueId: expect.any(String), label: '안경', prompt: 'round glasses', before: 'glasses, red frames', replace: true }
    ])
    expect(applyAxisTemplate(p, t).project.axes[1].values[0].perCharacter).toEqual({ c1: 'glasses, red frames' })
  })

  it('older per-character tags without a group mark stay "typed"', () => {
    const p = probe()
    const t = minji(p, { ...face, items: [{ id: 51, label: '웃음', prompt: 'smile', weight: 1 }] })
    expect(perCharacterUpdates(templateTarget(p, t), t)[0].replace).toBe(true)
  })
})
