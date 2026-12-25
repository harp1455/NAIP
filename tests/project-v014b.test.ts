// 0.14 프로젝트 탭 손질 — 지운 라이브러리 캐릭터 경고, 빠른 선별(이 그림 채택 · 나머지 탈락, 보류만 남은 것 탈락)과 되돌리기,
// 제외 규칙·덮어쓰기 시트의 저장하지 않은 내용, 변수 칩, 캐릭터 변형 그룹에서 축 가져오기
import { describe, expect, it } from 'vitest'
import type { CastCharacter, VariationGroup } from '../src/nai/cast'
import {
  AXIS_TEMPLATES,
  appendTemplateVar,
  applyAxisTemplate,
  buildJob,
  createProject,
  exclusionDirty,
  exclusionFromDraft,
  expandMatrix,
  groupSources,
  groupTemplate,
  groupValues,
  heldOnlyCombos,
  itemStatus,
  missingTemplateValues,
  overrideDirty,
  overrideDraftOf,
  overrideFromDraft,
  parseValueLines,
  perCharacterUpdates,
  slugFromPrompt,
  splitLabelSlug,
  templateCarry,
  templateLines,
  templateTarget,
  type AssetItem,
  type Axis,
  type ComboOverride,
  type CurationMark,
  type Project
} from '../src/project'
import { characterWarnings } from '../src/project/batches'
import {
  addImage,
  adoptRejectRest,
  describeMarkUndo,
  emptyItem,
  heldOnly,
  rejectHeld,
  setMarks,
  setRepresentative,
  undoMarks
} from '../src/project/curation'
import { useProjects } from '../src/project/store'

let nextId = 1
function item(key: string, marks: CurationMark[]): AssetItem {
  let it = emptyItem(key)
  for (const m of marks) {
    const id = nextId++
    it = addImage(it, { id, ts: id }, { fromQueue: false })
    if (m !== 'unreviewed') it = setMarks(it, [id], m)
  }
  return it
}
const marksOf = (it: AssetItem): CurationMark[] => it.images.map((i) => i.mark)

function lib(id: number, name: string, extra: Partial<CastCharacter> = {}): CastCharacter {
  return { id, name, folderId: null, base: '', additional: '', detail: '', negative: '', variations: [], ...extra }
}

function sample(): Project {
  const p = createProject('봄 이벤트', {}, 1000)
  p.id = 'P'
  p.characters = [
    { id: 'A', libraryId: 501, name: '민지', vibeIds: [], refIds: [] },
    { id: 'B', libraryId: null, name: '하늘', prompt: 'boy', vibeIds: [], refIds: [] }
  ]
  const face: Axis = {
    id: 'e',
    kind: 'expression',
    name: '표정',
    target: 'character',
    values: [
      { id: 'n', label: '기본', slug: 'neutral', prompt: 'closed mouth' },
      { id: 's', label: '웃음', slug: 'smile', prompt: 'smile' }
    ]
  }
  p.axes = [face]
  p.defaults = { count: 2, target: 1 }
  return p
}

// ── 1. 생성 계획: 라이브러리에서 지운 캐릭터를 넣기 전에 알린다 ───────────────────

describe('characterWarnings (plan warns before enqueue)', () => {
  const jobsOf = (p: Project) => expandMatrix(p).combos.map((c) => buildJob(p, c))

  it('names a project character whose library entry was deleted', () => {
    const p = sample()
    const w = characterWarnings(p.characters, jobsOf(p), [lib(999, '다른 캐릭터')])
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ code: 'characters', level: 'warn' })
    expect(w[0].message).toContain('"민지"')
    expect(w[0].message).not.toContain('하늘')
  })

  it('is silent when the library character exists and has a prompt', () => {
    const p = sample()
    expect(characterWarnings(p.characters, jobsOf(p), [lib(501, '민지', { base: 'girl, black hair' })])).toEqual([])
  })

  it('warns about a character with an empty library caption and no project prompt', () => {
    const p = sample()
    const w = characterWarnings(p.characters, jobsOf(p), [lib(501, '민지')])
    expect(w.map((x) => x.message)).toEqual([expect.stringContaining('프롬프트가 빈 캐릭터: "민지"')])
  })

  it("notes that a library character's variable field goes into every combination", () => {
    const p = sample()
    const w = characterWarnings(p.characters, jobsOf(p), [lib(501, '민지', { base: 'girl, black hair', additional: ' smile,\n sitting ' })])
    expect(w).toEqual([
      { code: 'characters', level: 'info', message: expect.stringContaining('가변 칸도 모든 조합에 붙습니다: "민지"(smile, sitting)') }
    ])
    // 행렬에 없는 캐릭터·0장 작업은 알리지 않는다
    expect(characterWarnings(p.characters, jobsOf(p).map((j) => ({ ...j, count: 0 })), [lib(501, '민지', { additional: 'smile' })])).toEqual([])
  })

  it('only looks at characters that are in this plan', () => {
    const p = sample()
    const onlyB = jobsOf(p).filter((j) => j.character?.id === 'B')
    expect(characterWarnings(p.characters, onlyB, [])).toEqual([])
    // 0장 작업도 넣지 않는다
    expect(characterWarnings(p.characters, jobsOf(p).map((j) => ({ ...j, count: 0 })), [])).toEqual([])
  })
})

// ── 2. 빠른 선별 ─────────────────────────────────────────────────────────────

describe('adoptRejectRest / rejectHeld / undoMarks', () => {
  it('adopts one image and rejects every undecided other, keeping earlier adoptions', () => {
    const it0 = item('k1', ['adopted', 'unreviewed', 'hold', 'unreviewed', 'rejected'])
    const pick = it0.images[1].id
    const { item: next, undo } = adoptRejectRest(it0, pick)
    expect(marksOf(next)).toEqual(['adopted', 'adopted', 'rejected', 'rejected', 'rejected'])
    expect(next.images[0].slot).toBe(1)
    expect(next.images[1].slot).toBe(2)
    expect(undo.changes).toHaveLength(3)
    expect(describeMarkUndo([undo])).toBe('채택 1 · 탈락 2장')
    // 그림은 지우지 않는다
    expect(next.images.map((i) => i.id)).toEqual(it0.images.map((i) => i.id))
  })

  it('undo restores the previous marks and the representative, and drops the slot', () => {
    let it0 = item('k2', ['hold', 'unreviewed', 'unreviewed'])
    it0 = setRepresentative(it0, it0.images[0].id)
    const { item: next, undo } = adoptRejectRest(it0, it0.images[2].id)
    expect(next.representative).toBeUndefined()
    const back = undoMarks(next, undo)
    expect(marksOf(back)).toEqual(['hold', 'unreviewed', 'unreviewed'])
    expect(back.images.every((i) => i.slot === undefined)).toBe(true)
    expect(back.representative).toBe(it0.images[0].id)
  })

  it('undo leaves images the user changed again in the meantime', () => {
    const it0 = item('k3', ['unreviewed', 'unreviewed', 'unreviewed'])
    const { item: next, undo } = adoptRejectRest(it0, it0.images[0].id)
    // 사용자가 그 사이 한 장을 다시 채택했다
    const changed = setMarks(next, [it0.images[1].id], 'adopted')
    const back = undoMarks(changed, undo)
    expect(marksOf(back)).toEqual(['unreviewed', 'adopted', 'unreviewed'])
  })

  it('rejectHeld only acts on combos where nothing but holds is left', () => {
    const held = item('h', ['adopted', 'hold', 'hold', 'rejected'])
    const open = item('o', ['hold', 'unreviewed'])
    expect(heldOnly(held)).toBe(true)
    expect(heldOnly(open)).toBe(false)
    expect(heldOnly(undefined)).toBe(false)
    expect(itemStatus(held, 2)).toBe('review')
    const r = rejectHeld(held)
    expect(marksOf(r.item)).toEqual(['adopted', 'rejected', 'rejected', 'rejected'])
    // 목표 2에 채택 1 — 고를 그림이 없으니 재생성 필요
    expect(itemStatus(r.item, 2)).toBe('redo')
    expect(rejectHeld(open).item).toBe(open)
    expect(marksOf(undoMarks(r.item, r.undo))).toEqual(['adopted', 'hold', 'hold', 'rejected'])
  })

  it('heldOnlyCombos picks combos stuck in review with only holds left', () => {
    const p = sample()
    p.items.a = item('a', ['hold', 'hold', 'rejected'])
    p.items.b = item('b', ['adopted', 'hold'])
    p.items.c = item('c', ['hold', 'unreviewed'])
    p.items.d = item('d', ['rejected'])
    const combos = ['a', 'b', 'c', 'd', 'none'].map((key) => ({ key, target: 1 }))
    expect(heldOnlyCombos(p, combos)).toEqual({ keys: ['a'], holds: 2 })
    // 목표가 2면 b도 아직 고를 조합
    expect(heldOnlyCombos(p, combos.map((c) => ({ ...c, target: 2 })))).toEqual({ keys: ['a', 'b'], holds: 3 })
  })

  it('store actions change several combos in one go and undo them', () => {
    const s = useProjects.getState()
    const id = s.create('빠른 선별')
    const a = item('A', ['hold', 'hold'])
    const b = item('B', ['unreviewed', 'hold'])
    const c = item('C', ['unreviewed', 'unreviewed'])
    s.patch(id, {})
    useProjects.setState((st) => ({ projects: st.projects.map((p) => (p.id === id ? { ...p, items: { A: a, B: b, C: c } } : p)) }))
    const undos = useProjects.getState().rejectHeld(id, ['A', 'B', 'C', 'missing'])
    expect(undos.map((u) => u.key)).toEqual(['A'])
    let p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(marksOf(p.items.A)).toEqual(['rejected', 'rejected'])
    expect(marksOf(p.items.B)).toEqual(['unreviewed', 'hold'])
    const u2 = useProjects.getState().adoptRejectRest(id, 'C', c.images[1].id)
    p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(marksOf(p.items.C)).toEqual(['rejected', 'adopted'])
    useProjects.getState().undoMarks(id, [...undos, u2!])
    p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(marksOf(p.items.A)).toEqual(['hold', 'hold'])
    expect(marksOf(p.items.C)).toEqual(['unreviewed', 'unreviewed'])
    // 바꿀 것이 없으면 null
    expect(useProjects.getState().adoptRejectRest(id, 'A', 123456)).toBeNull()
    useProjects.getState().remove(id)
  })
})

// ── 3. 제외 규칙 · 덮어쓰기 시트 — 저장하지 않은 내용 ─────────────────────────────

describe('exclusion / override drafts', () => {
  it('exclusion: new empty draft is clean, any condition or note is dirty', () => {
    expect(exclusionDirty(null, { when: {}, note: '' })).toBe(false)
    expect(exclusionDirty(null, { when: { e: [] }, note: '  ' })).toBe(false)
    expect(exclusionDirty(null, { when: { e: ['s'] }, note: '' })).toBe(true)
    expect(exclusionDirty(null, { when: {}, note: '메모' })).toBe(true)
  })

  it('exclusion: same rule in another order is clean; a changed value is dirty', () => {
    const rule = { id: 'r', when: { e: ['s', 'n'], character: ['A'] }, note: '메모' }
    expect(exclusionDirty(rule, { when: { character: ['A'], e: ['n', 's'] }, note: '메모 ' })).toBe(false)
    expect(exclusionDirty(rule, { when: { character: ['A'], e: ['n'] }, note: '메모' })).toBe(true)
    expect(exclusionFromDraft('x', { when: { e: ['s'], character: [] }, note: ' 노트 ' })).toEqual({ id: 'x', when: { e: ['s'] }, note: '노트' })
  })

  it('override: round-trips the stored override and spots edits', () => {
    const o: ComboOverride = { id: 'o', match: { e: 's' }, prompt: 'sunset', width: 1216, height: 832, count: 3 }
    const d = overrideDraftOf(o)
    expect(overrideFromDraft('o', d)).toEqual(o)
    expect(overrideDirty(o, d)).toBe(false)
    expect(overrideDirty(o, { ...d, prompt: 'sunset ' })).toBe(false)
    expect(overrideDirty(o, { ...d, target: '2' })).toBe(true)
    expect(overrideDirty(o, { ...d, match: { e: 's', character: '' } })).toBe(false)
    expect(overrideDirty(o, { ...d, match: {} })).toBe(true)
    expect(overrideDirty(null, overrideDraftOf(null))).toBe(false)
    expect(overrideDirty(null, { ...overrideDraftOf(null), negative: 'bad' })).toBe(true)
  })
})

// ── 4. 내보내기 변수 칩 ──────────────────────────────────────────────────────

describe('appendTemplateVar', () => {
  it('adds the separator only when the text does not already end with one', () => {
    expect(appendTemplateVar('', 'index', '_')).toBe('{index}')
    expect(appendTemplateVar('{character}_', 'index', '_')).toBe('{character}_{index}')
    expect(appendTemplateVar('{character}', 'index', '_')).toBe('{character}_{index}')
    expect(appendTemplateVar('{project}/', 'character', '-')).toBe('{project}/{character}')
  })
})

// ── 5. 캐릭터 변형 그룹에서 축 가져오기 ──────────────────────────────────────

const faceGroup: VariationGroup = {
  id: 1,
  kind: 'expression',
  name: '표정',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 11, label: '웃음', prompt: 'smile, open mouth', weight: 1 },
    { id: 12, label: '울음 (cry)', prompt: 'crying, tears', weight: 1 },
    { id: 13, label: '', prompt: '1.2::wide-eyed::, surprised', weight: 1 },
    { id: 14, label: '', prompt: '', weight: 1 },
    { id: 15, label: 'wink', prompt: 'one eye closed', weight: 1 },
    { id: 16, label: '웃음', prompt: 'grin', weight: 1 }
  ]
}
const outfitGroup: VariationGroup = {
  id: 2,
  kind: 'outfit',
  name: '',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: 21, label: '교복', prompt: 'school uniform, red ribbon', weight: 1 },
    { id: 22, label: '사복', prompt: 'casual', weight: 1 }
  ]
}
const poseGroup: VariationGroup = { id: 3, kind: 'pose', name: '자세', mode: 'random', fixedId: null, items: [{ id: 31, label: '앉기', prompt: 'sitting', weight: 1 }] }
const emptyGroup: VariationGroup = { id: 4, kind: 'custom', name: '빈 그룹', mode: 'off', fixedId: null, items: [{ id: 41, label: '', prompt: '', weight: 1 }] }

describe('axis from a character variation group', () => {
  it('slugFromPrompt makes a file-safe slug from the first tag', () => {
    expect(slugFromPrompt('smile, open mouth')).toBe('smile')
    expect(slugFromPrompt('1.2::v-shaped eyebrows::, frown')).toBe('v_shaped_eyebrows')
    expect(slugFromPrompt('{{school uniform}}')).toBe('school_uniform')
    expect(slugFromPrompt('웃는 얼굴')).toBeUndefined()
    expect(slugFromPrompt('')).toBeUndefined()
  })

  it('splitLabelSlug matches the paste path (parseValueLines)', () => {
    expect(splitLabelSlug('울음 (cry)')).toEqual({ label: '울음', slug: 'cry' })
    expect(splitLabelSlug(' 웃음 ')).toEqual({ label: '웃음' })
    expect(splitLabelSlug('(cry)')).toEqual({ label: '(cry)' })
    expect(parseValueLines('울음 (cry): crying\n웃음: smile')).toEqual([
      { label: '울음', slug: 'cry', prompt: 'crying' },
      { label: '웃음', prompt: 'smile' }
    ])
  })

  it('groupValues turns items into values with names, slugs and prompts', () => {
    // 프롬프트에서 지어낸 파일 이름은 slugAuto (같은 값을 찾을 때 보지 않는다 — v014d)
    expect(groupValues(faceGroup)).toEqual([
      { label: '웃음', slug: 'smile', slugAuto: true, prompt: 'smile, open mouth' },
      { label: '울음', slug: 'cry', prompt: 'crying, tears' },
      { label: '1.2::wide-eyed::', slug: 'wide_eyed', slugAuto: true, prompt: '1.2::wide-eyed::, surprised' },
      { label: 'wink', prompt: 'one eye closed' },
      { label: '웃음 2', slug: 'grin', slugAuto: true, prompt: 'grin' }
    ])
  })

  it('groupSources lists library groups of project characters with items', () => {
    const p = sample()
    const library = [lib(501, '민지', { variations: [faceGroup, emptyGroup, outfitGroup, poseGroup] })]
    const src = groupSources(p, library)
    expect(src.map((x) => `${x.characterName}:${x.group.id}`)).toEqual(['민지:1', '민지:2', '민지:3'])
    const t = groupTemplate(src[1])
    expect(t).toMatchObject({ kind: 'outfit', title: '민지 · 복장', axisName: '복장', fromGroup: { characterId: 'A', strictName: false } })
    expect(groupTemplate(src[2])).toMatchObject({ kind: 'action', axisName: '자세', fromGroup: { strictName: true } })
    // 라이브러리에서 지운 캐릭터는 없다
    expect(groupSources(p, [])).toEqual([])
  })

  it('adds only missing values to the same-kind axis and keeps existing ones', () => {
    const p = sample()
    const src = groupSources(p, [lib(501, '민지', { variations: [faceGroup] })])[0]
    const t = groupTemplate(src)
    expect(templateTarget(p, t)?.id).toBe('e')
    const r = applyAxisTemplate(p, t)
    const axis = r.project.axes.find((a) => a.id === 'e')!
    expect(axis.values.map((v) => v.label)).toEqual(['기본', '웃음', '울음', '1.2::wide-eyed::', 'wink', '웃음 2'])
    // "웃음"은 이미 있다 — 공용 프롬프트는 그대로, 민지 것이 다르면 민지 전용으로
    const smile = axis.values.find((v) => v.id === 's')!
    expect(smile.prompt).toBe('smile')
    expect(smile.perCharacter).toEqual({ A: 'smile, open mouth' })
    expect(r.perCharacter).toBe(1)
    // 한 번 더 넣으면 바뀌는 것이 없다
    const again = groupTemplate(groupSources(r.project, [lib(501, '민지', { variations: [faceGroup] })])[0])
    expect(missingTemplateValues(r.project.axes[0], again)).toEqual([])
    expect(perCharacterUpdates(r.project.axes[0], again)).toEqual([])
  })

  it('a second character with the same outfit names gets per-character prompts', () => {
    const p = sample()
    p.characters[1] = { id: 'B', libraryId: 502, name: '지수', vibeIds: [], refIds: [] }
    const library = [
      lib(501, '민지', { variations: [outfitGroup] }),
      lib(502, '지수', { variations: [{ ...outfitGroup, id: 9, items: [{ id: 91, label: '교복', prompt: 'school uniform, blue necktie', weight: 1 }] }] })
    ]
    const [mine, hers] = groupSources(p, library).map(groupTemplate)
    const r1 = applyAxisTemplate(p, mine)
    const outfit = r1.project.axes.find((a) => a.kind === 'outfit')!
    expect(outfit.name).toBe('복장')
    // 새 값의 태그는 민지 전용, 공용 태그는 비어 있다 (v014d — 지수 조합에 민지의 리본이 붙지 않게)
    expect(outfit.values.map((v) => [v.label, v.slug, v.prompt, v.perCharacter])).toEqual([
      ['교복', 'school_uniform', '', { A: 'school uniform, red ribbon' }],
      ['사복', 'casual', '', { A: 'casual' }]
    ])
    const r2 = applyAxisTemplate(r1.project, hers)
    expect(r2.added).toEqual([])
    const uniform = r2.project.axes.find((a) => a.kind === 'outfit')!.values[0]
    expect(uniform.prompt).toBe('')
    expect(uniform.perCharacter).toEqual({ A: 'school uniform, red ribbon', B: 'school uniform, blue necktie' })
    // 행렬에서 지수의 교복 조합은 전용 프롬프트를 쓴다
    const job = expandMatrix(r2.project).combos.map((c) => buildJob(r2.project, c)).find((j) => j.character?.id === 'B' && j.labels[outfit.id] === '교복')!
    expect(job.characterPrompt).toContain('blue necktie')
  })

  it('pose / custom groups only join an axis with the same name', () => {
    const p = sample()
    p.axes.push({ id: 'act', kind: 'action', name: '동작', target: 'character', values: [{ id: 'w', label: '걷기', prompt: 'walking' }] })
    const pose = groupTemplate(groupSources(p, [lib(501, '민지', { variations: [poseGroup] })])[0])
    expect(templateTarget(p, pose)).toBeUndefined()
    const r = applyAxisTemplate(p, pose)
    expect(r.project.axes.map((a) => a.name)).toEqual(['표정', '동작', '자세'])
    // 빠른 시작 세트는 예전처럼 같은 종류의 첫 축
    expect(templateTarget(p, AXIS_TEMPLATES[0])?.id).toBe('e')
  })

  it('asks where existing images go when the group makes a new keyed axis (same as sets)', () => {
    const p = sample()
    p.items['character:A|e:s'] = item('character:A|e:s', ['adopted', 'unreviewed'])
    const t = groupTemplate(groupSources(p, [lib(501, '민지', { variations: [outfitGroup] })])[0])
    expect(templateCarry(p, t)).toMatchObject({ images: 2, adopted: 1, label: '교복' })
    const kept = applyAxisTemplate(p, t, { keepExisting: true })
    expect(kept.project.axes.find((a) => a.kind === 'outfit')!.values.map((v) => v.label)).toEqual(['기본 복장', '교복', '사복'])
  })

  it('templateLines leaves out an empty slug', () => {
    expect(templateLines([{ label: 'wink', prompt: 'one eye closed' }, { label: '울음', slug: 'cry', prompt: 'crying' }])).toBe(
      'wink: one eye closed\n울음 (cry): crying'
    )
  })
})
