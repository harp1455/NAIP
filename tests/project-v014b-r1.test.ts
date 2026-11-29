// 0.14 프로젝트 탭 손질 (검토 후) — 변형 그룹을 다시 넣어도 적어 둔 캐릭터 전용 태그를 말없이 덮어쓰지 않기, 알림 글,
// 캐릭터 시트에서 같은 라이브러리 캐릭터 두 번 고르기 막기, 변형 그룹 축은 캐릭터 프롬프트로,
// "이 그림 채택 · 나머지 탈락"은 목표를 채울 때만, 한꺼번에 탈락시킨 그림은 되돌릴 틈 동안 보관 한도 정리에서 남기기
import { describe, expect, it } from 'vitest'
import type { CastCharacter, VariationGroup } from '../src/nai/cast'
import {
  applyAxisTemplate,
  buildJob,
  createProject,
  expandMatrix,
  groupSources,
  groupTemplate,
  libraryOwner,
  perCharacterToApply,
  perCharacterUpdates,
  templateResultText,
  templateTarget,
  type AssetItem,
  type AxisTemplate,
  type CurationMark,
  type Project
} from '../src/project'
import { addImage, adoptRejectRestCount, deleteProjectQuestion, emptyItem, rejectHeldQuestion, setMarks } from '../src/project/curation'
import { projectKeptImageIds, UNDO_KEEP_MS, useProjects } from '../src/project/store'

let nextId = 9000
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

const faceGroup: VariationGroup = {
  id: 1,
  kind: 'expression',
  name: '표정',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 11, label: '웃음', prompt: 'grin, teeth', weight: 1 },
    { id: 12, label: '울음', prompt: 'crying', weight: 1 },
    { id: 13, label: '윙크', prompt: 'one eye closed', weight: 1 }
  ]
}

/** 민지(A, 라이브러리 501)와 지수(B, 502). 표정 축: 웃음(smile) · 울음(crying, tears) */
function sample(): Project {
  const p = createProject('봄 이벤트', {}, 1000)
  p.id = 'P'
  p.characters = [
    { id: 'A', libraryId: 501, name: '민지', vibeIds: [], refIds: [] },
    { id: 'B', libraryId: 502, name: '지수', vibeIds: [], refIds: [] }
  ]
  p.axes = [
    {
      id: 'e',
      kind: 'expression',
      name: '표정',
      target: 'character',
      values: [
        { id: 's', label: '웃음', slug: 'smile', prompt: 'smile, blush' },
        { id: 'c', label: '울음', slug: 'cry', prompt: 'crying' }
      ]
    }
  ]
  p.defaults = { count: 2, target: 1 }
  return p
}

const jisooFace = (p: Project): AxisTemplate =>
  groupTemplate(groupSources(p, [lib(502, '지수', { variations: [faceGroup] })]).find((x) => x.characterId === 'B')!)
const value = (p: Project, id: string) => p.axes.find((a) => a.id === 'e')!.values.find((v) => v.id === id)!

describe('re-importing a variation group never silently overwrites per-character prompts', () => {
  it('perCharacterUpdates tells a fill (shared prompt) from a replace (own per-character prompt)', () => {
    const p = sample()
    value(p, 's').perCharacter = { B: 'grin, teeth, blush' }
    const t = jisooFace(p)
    expect(perCharacterUpdates(templateTarget(p, t), t)).toEqual([
      { valueId: 's', label: '웃음', prompt: 'grin, teeth', before: 'grin, teeth, blush', replace: true }
    ])
    // 울음은 공용 프롬프트가 같아서 바꿀 것이 없다
    value(p, 'c').prompt = 'crying, tears'
    expect(perCharacterUpdates(templateTarget(p, t), t).map((u) => [u.label, u.replace, u.before])).toEqual([
      ['웃음', true, 'grin, teeth, blush'],
      ['울음', false, 'crying, tears']
    ])
  })

  it('the checker scenario: a hand-edited per-character prompt survives the default re-import', () => {
    const p = sample()
    value(p, 's').perCharacter = { B: 'grin, teeth, blush' }
    const r = applyAxisTemplate(p, jisooFace(p))
    // 기본(fill)은 적어 둔 전용 프롬프트를 그대로 둔다 — 고치기 전에는 'grin, teeth'로 덮어썼다
    expect(value(r.project, 's').perCharacter).toEqual({ B: 'grin, teeth, blush' })
    expect(r.perCharacter).toBe(0)
    // 새 값(윙크)은 더한다
    expect(r.project.axes[0].values.map((v) => v.label)).toEqual(['웃음', '울음', '윙크'])
  })

  it('mode all overwrites (after the user said yes), mode none leaves every existing value alone', () => {
    const p = sample()
    value(p, 's').perCharacter = { B: 'grin, teeth, blush' }
    value(p, 'c').prompt = 'crying, tears'
    const t = jisooFace(p)
    const all = applyAxisTemplate(p, t, { perCharacter: 'all' })
    expect(value(all.project, 's').perCharacter).toEqual({ B: 'grin, teeth' })
    expect(value(all.project, 'c').perCharacter).toEqual({ B: 'crying' })
    expect(all.perCharacter).toBe(2)
    const fill = applyAxisTemplate(p, t, { perCharacter: 'fill' })
    expect(value(fill.project, 's').perCharacter).toEqual({ B: 'grin, teeth, blush' })
    expect(value(fill.project, 'c').perCharacter).toEqual({ B: 'crying' })
    const none = applyAxisTemplate(p, t, { perCharacter: 'none' })
    expect(value(none.project, 's')).toEqual(value(p, 's'))
    expect(value(none.project, 'c')).toEqual(value(p, 'c'))
    expect(none.perCharacter).toBe(0)
    expect(none.added).toHaveLength(1)
    // 공용 프롬프트와 민지 조합은 어느 쪽이든 그대로
    for (const r of [all, fill, none]) {
      expect(value(r.project, 's').prompt).toBe('smile, blush')
      const job = expandMatrix(r.project).combos.map((c) => buildJob(r.project, c)).find((j) => j.character?.id === 'A' && j.labels.e === '웃음')!
      expect(job.characterPrompt).toContain('smile, blush')
    }
  })

  it('perCharacterToApply picks what each choice changes', () => {
    const ups = [
      { valueId: 'a', label: 'a', prompt: 'x', before: 'y', replace: true },
      { valueId: 'b', label: 'b', prompt: 'x', before: 'y', replace: false }
    ]
    expect(perCharacterToApply(ups, 'all').map((u) => u.valueId)).toEqual(['a', 'b'])
    expect(perCharacterToApply(ups, 'fill').map((u) => u.valueId)).toEqual(['b'])
    expect(perCharacterToApply(ups, 'none')).toEqual([])
  })

  it('an empty per-character entry counts as none (same as the value editor)', () => {
    const p = sample()
    value(p, 's').perCharacter = { B: '  ' }
    const t = jisooFace(p)
    expect(perCharacterUpdates(templateTarget(p, t), t)[0]).toMatchObject({ valueId: 's', replace: false, before: 'smile, blush' })
  })
})

describe('templateResultText (toast after a set or group is put in)', () => {
  const base = { axisName: '표정', newAxis: false, title: '지수 · 표정', characterName: '지수' }

  it('never says "0개를 더했습니다"', () => {
    const only = templateResultText({ ...base, added: 0, perApplied: 1, perKept: 0 })
    expect(only).not.toContain('0개')
    expect(only).toBe('"표정" 축에 지수 전용 태그 1개를 넣었습니다')
  })

  it('says what was added, changed and left alone', () => {
    expect(templateResultText({ ...base, added: 2, perApplied: 0, perKept: 0 })).toBe('"표정" 축에 2개를 더했습니다 (있던 값은 그대로)')
    expect(templateResultText({ ...base, added: 1, perApplied: 1, perKept: 1 })).toBe(
      '"표정" 축에 1개를 더했습니다 · 지수 전용 태그 1개를 넣었습니다 · 있던 값 1개는 그대로'
    )
    expect(templateResultText({ ...base, added: 1, perApplied: 0, perKept: 2 })).toBe('"표정" 축에 1개를 더했습니다 · 있던 값 2개는 그대로')
    expect(templateResultText({ ...base, added: 0, perApplied: 0, perKept: 0 })).toBe('"표정" 축은 그대로입니다')
  })

  it('new axis and kept images', () => {
    expect(templateResultText({ ...base, newAxis: true, added: 6, perApplied: 0, perKept: 0, title: '표정 기본 세트' })).toBe(
      // 알림에 "되돌리기" 단추가 붙어 "눌러서 고칠 수 있습니다"는 뺐다 (v014d)
      '표정 기본 세트 6개를 넣었습니다'
    )
    expect(templateResultText({ ...base, newAxis: true, added: 2, perApplied: 0, perKept: 0, title: '의상 기본 세트', keepLabel: '기본 의상' })).toBe(
      '의상 기본 세트 2개를 넣었습니다 · 지금까지의 그림은 "기본 의상"에'
    )
  })
})

describe('a variation group axis puts its tags in the character prompt', () => {
  const accessory: VariationGroup = { id: 7, kind: 'accessory', name: '액세서리', mode: 'fixed', fixedId: null, items: [{ id: 71, label: '안경', prompt: 'glasses', weight: 1 }] }

  it('accessory / custom groups make a custom axis with target character', () => {
    const p = sample()
    const t = groupTemplate(groupSources(p, [lib(501, '민지', { base: 'girl, brown hair', variations: [accessory] })])[0])
    expect(t.kind).toBe('custom')
    const r = applyAxisTemplate(p, t)
    const axis = r.project.axes.find((a) => a.id === r.axisId)!
    expect(axis).toMatchObject({ kind: 'custom', name: '액세서리', target: 'character' })
    const job = expandMatrix(r.project).combos.map((c) => buildJob(r.project, c)).find((j) => j.character?.id === 'A')!
    expect(job.characterPrompt).toContain('glasses')
    expect(job.prompt).not.toContain('glasses')
  })

  it('joining an existing axis keeps that axis target', () => {
    const p = sample()
    p.axes.push({ id: 'x', kind: 'custom', name: '액세서리', target: 'base', values: [] })
    const t = groupTemplate(groupSources(p, [lib(501, '민지', { variations: [accessory] })])[0])
    const r = applyAxisTemplate(p, t)
    expect(r.axisId).toBe('x')
    expect(r.project.axes.find((a) => a.id === 'x')!.target).toBe('base')
  })
})

describe('one library character per project', () => {
  it('libraryOwner finds another project character with the same library id', () => {
    const p = sample()
    expect(libraryOwner(p, 501)?.name).toBe('민지')
    expect(libraryOwner(p, 501, 'A')).toBeUndefined()
    expect(libraryOwner(p, null)).toBeUndefined()
    expect(libraryOwner(p, 999)).toBeUndefined()
  })

  it('store.patchCharacter will not point a second character at the same library id', () => {
    const s = useProjects.getState()
    const id = s.create('중복')
    const a = s.addCharacter(id, { name: '민지', libraryId: 501 })!
    const b = s.addCharacter(id, { name: '직접' })!
    // 같은 라이브러리 캐릭터를 한 번 더 넣지 않는다
    expect(s.addCharacter(id, { name: '민지 2', libraryId: 501 })).toBeNull()
    s.patchCharacter(id, b, { libraryId: 501, prompt: 'solo' })
    let p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(p.characters.find((c) => c.id === b)).toMatchObject({ libraryId: null, prompt: 'solo' })
    // 자기 자신은 그대로 둘 수 있고, 다른 라이브러리 캐릭터로는 바꿀 수 있다
    s.patchCharacter(id, a, { libraryId: 501 })
    s.patchCharacter(id, b, { libraryId: 502 })
    p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(p.characters.map((c) => c.libraryId)).toEqual([501, 502])
    s.remove(id)
  })
})

describe('"이 그림 채택 · 나머지 탈락" only when it meets the target', () => {
  it('target 1: any undecided image with others to reject', () => {
    const it = item('k', ['unreviewed', 'hold', 'rejected'])
    expect(adoptRejectRestCount(it, it.images[0].id, 1)).toBe(1)
    // 남은 것이 없으면 없다
    const lone = item('k', ['unreviewed', 'rejected'])
    expect(adoptRejectRestCount(lone, lone.images[0].id, 1)).toBe(0)
  })

  it('target 2: hidden with nothing adopted (would end below target), shown for the second adopt', () => {
    const it = item('k', ['unreviewed', 'unreviewed', 'hold'])
    expect(adoptRejectRestCount(it, it.images[0].id, 2)).toBe(0)
    const one = setMarks(it, [it.images[1].id], 'adopted')
    expect(adoptRejectRestCount(one, one.images[0].id, 2)).toBe(1)
    // 이미 채택한 그림에서 "나머지 탈락" — 목표를 채웠을 때만
    expect(adoptRejectRestCount(one, one.images[1].id, 2)).toBe(0)
    const two = setMarks(one, [one.images[0].id], 'adopted')
    expect(adoptRejectRestCount(two, two.images[1].id, 2)).toBe(1)
  })

  it('does not adopt past the target', () => {
    const it = item('k', ['adopted', 'unreviewed', 'unreviewed'])
    expect(adoptRejectRestCount(it, it.images[1].id, 1)).toBe(0)
    expect(adoptRejectRestCount(it, it.images[0].id, 1)).toBe(2)
  })
})

describe('bulk reject: question text and the undo window', () => {
  it('rejectHeldQuestion names the history limit only when it is on', () => {
    const one = rejectHeldQuestion(1, 2, 0)
    expect(one).toContain('보류 2장을 모두 탈락으로 바꿀까요?')
    expect(one).toContain('되돌리기')
    expect(one).not.toContain('보관 한도')
    const many = rejectHeldQuestion(3, 5, 1000)
    expect(many).toContain('보류만 남은 조합 3개의 보류 5장')
    expect(many).toContain('히스토리 보관 한도(1,000장)')
  })

  it('deleteProjectQuestion: with a history limit it says the images lose the project hold (true: removing drops them from the keep set)', () => {
    const off = deleteProjectQuestion('표정 시트', 0, 0)
    expect(off).toContain('"표정 시트" 프로젝트를 삭제할까요?')
    expect(off).toContain('만든 그림은 히스토리에 그대로 남습니다')
    expect(off).not.toContain('보관 한도')
    const on = deleteProjectQuestion('표정 시트', 3, 1000)
    expect(on).not.toContain('그대로 남습니다')
    expect(on).toContain('히스토리 보관 한도(1,000장)가 켜져 있어, 삭제한 뒤에는 이 그림들도 한도를 넘을 때 오래된 것부터 정리될 수 있습니다')
    expect(on).toContain('즐겨찾기')
    expect(on).toContain('이 프로젝트의 그림 3장이 아직 대기·생성 중입니다.')
    // 말한 그대로: 지운 프로젝트의 그림은 정리에서 남기는 그림이 아니다 (아무것도 저절로 지우지는 않는다)
    const s = useProjects.getState()
    const id = s.create('지울 프로젝트')
    const kept = item('K', ['adopted', 'unreviewed'])
    useProjects.setState((st) => ({ projects: st.projects.map((p) => (p.id === id ? { ...p, items: { K: kept } } : p)) }))
    for (const img of kept.images) expect(projectKeptImageIds().has(img.id)).toBe(true)
    useProjects.getState().remove(id)
    for (const img of kept.images) expect(projectKeptImageIds().has(img.id)).toBe(false)
  })

  it('images rejected in bulk stay out of history pruning until the undo window ends', () => {
    const s = useProjects.getState()
    const id = s.create('되돌릴 틈')
    const held = item('H', ['hold', 'hold'])
    const pick = item('C', ['unreviewed', 'unreviewed'])
    useProjects.setState((st) => ({ projects: st.projects.map((p) => (p.id === id ? { ...p, items: { H: held, C: pick } } : p)) }))
    const before = Date.now()
    s.rejectHeld(id, ['H'])
    s.adoptRejectRest(id, 'C', pick.images[0].id)
    const rejected = [...held.images.map((i) => i.id), pick.images[1].id]
    const kept = projectKeptImageIds()
    for (const r of rejected) expect(kept.has(r)).toBe(true)
    // 되돌릴 틈이 지나면 다른 탈락 그림처럼 정리될 수 있다
    const later = projectKeptImageIds(useProjects.getState(), before + UNDO_KEEP_MS + 1000)
    for (const r of rejected) expect(later.has(r)).toBe(false)
    expect(later.has(pick.images[0].id)).toBe(true)
    s.remove(id)
  })
})
