/// <reference types="node" />
/**
 * 0.14 캐릭터 화면 고침 — 슬롯 내리기 되돌리기, 꺼 둔 고정 슬롯, 비중 0 후보 세기, 출연 세트(저장·불러오기·백업),
 * 라이브러리 순서, 새 슬롯·새 캐릭터의 펼침, 접어도 남는 입력란, 저장하지 않은 편집 확인, 지울 때 쓰는 곳 알리기.
 * 네트워크는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어·접힘 기억이 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다
const disk = vi.hoisted(() => {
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
  return m
})

import { renderToString } from 'react-dom/server'
import { bytesSource, memorySink, openNaipBackup, planRestore, writeNaipBackup } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'
import { castSlotsSummary, drawableCount, groupSequenceNext, slotSequenceNext } from '../src/lib/castSummary'
import { reloadSections, setSectionsOpen } from '../src/lib/sections'
import { DEFAULT_CAST_OPTIONS, type CastCharacter, type CastSlot, type VariationGroup } from '../src/nai/cast'
import { useProjects } from '../src/project/store'
import {
  dropMissing,
  migrateCharacters,
  normalizeCastSets,
  useCharacters,
  type CastSet
} from '../src/stores/characters'
import { characterDraftDirty, characterUsage, CharacterEditor } from '../src/components/CharacterEditor'
import { slotSummary, SlotEditor } from '../src/components/SlotEditor'
import { suggestSetName } from '../src/components/CastSetSheet'

const char = (id: number, name: string, p: Partial<CastCharacter> = {}): CastCharacter => ({
  id,
  name,
  folderId: null,
  base: `${name} base`,
  additional: '',
  detail: '',
  negative: '',
  variations: [],
  ...p
})
const slot = (id: number, p: Partial<CastSlot> = {}): CastSlot => ({
  id,
  enabled: true,
  mode: 'fixed',
  charId: null,
  candidates: [],
  chance: 50,
  wrap: true,
  center: null,
  ...p
})
const cand = (id: number | null, weight = 1, kind: 'char' | 'folder' = 'char') => ({ kind, id, weight })

function reset(slots: CastSlot[] = [], characters: CastCharacter[] = [char(1, '민지'), char(2, '하린'), char(3, '도윤')]): void {
  useCharacters.setState({
    folders: [{ id: 10, name: '학생' }],
    characters,
    slots,
    options: { ...DEFAULT_CAST_OPTIONS },
    cursors: {},
    castSets: [],
    cursorEpoch: 0
  } as never)
}
const st = () => useCharacters.getState()

beforeEach(() => {
  disk.clear()
  reloadSections()
  reset()
  useProjects.setState({ projects: [], activeId: null, presets: [] })
})

describe('슬롯 내리기 — 되돌리기 (모두 내리기 · 슬롯 X · 편집의 삭제)', () => {
  it('내린 슬롯을 원래 자리에, 순차 슬롯의 순서 자리와 함께 되돌린다', () => {
    reset([slot(1, { charId: 1 }), slot(2, { mode: 'sequential', candidates: [cand(1), cand(2)] }), slot(3, { charId: 3, center: { x: 0.2, y: 0.5 } })])
    useCharacters.setState({ cursors: { 'slot:2': 5, 'var:1:9': 2 } })
    const r = st().takeSlots([2])!
    expect(st().slots.map((x) => x.id)).toEqual([1, 3])
    expect(st().cursors).toEqual({ 'var:1:9': 2 })
    st().restoreSlots(r)
    expect(st().slots.map((x) => x.id)).toEqual([1, 2, 3])
    expect(st().cursors).toEqual({ 'var:1:9': 2, 'slot:2': 5 })
    // 두 번 눌러도 한 번만
    st().restoreSlots(r)
    expect(st().slots.map((x) => x.id)).toEqual([1, 2, 3])
  })

  it('모두 내리기도 한 번에 되돌린다 (위치 포함)', () => {
    reset([slot(1, { charId: 1 }), slot(2, { mode: 'random', candidates: [cand(2, 3)] }), slot(3, { charId: 3, center: { x: 0.2, y: 0.5 } })])
    const before = JSON.parse(JSON.stringify(st().slots)) as CastSlot[]
    const r = st().takeSlots(st().slots.map((x) => x.id))!
    expect(st().slots).toEqual([])
    st().restoreSlots(r)
    expect(st().slots).toEqual(before)
  })

  it('그사이 순서를 처음부터로 되돌렸으면 자리는 되살리지 않고, 지워진 캐릭터는 빼고 되돌린다', () => {
    reset([slot(1, { charId: 1 }), slot(2, { mode: 'sequential', candidates: [cand(1), cand(3)] })])
    useCharacters.setState({ cursors: { 'slot:2': 4 } })
    const r = st().takeSlots([1, 2])!
    st().resetCursors()
    st().deleteCharacter(1)
    st().restoreSlots(r)
    // 고정 슬롯은 캐릭터가 없어 빠지고, 순차 슬롯의 지워진 후보도 빠진다
    expect(st().slots.map((x) => [x.id, x.candidates.map((c) => c.id)])).toEqual([[2, [3]]])
    expect(st().cursors).toEqual({})
  })

  it('removeSlot·clearSlots는 예전처럼 순서 자리도 지운다', () => {
    reset([slot(1, { mode: 'sequential', candidates: [cand(1)] }), slot(2, { charId: 2 })])
    useCharacters.setState({ cursors: { 'slot:1': 2 } })
    st().removeSlot(1)
    expect(st().cursors).toEqual({})
    st().clearSlots()
    expect(st().slots).toEqual([])
  })
})

describe('라이브러리에서 누르기 — 꺼 둔 고정 슬롯', () => {
  it('꺼 둔 고정 슬롯만 있으면 지우지 않고 켠다 (위치 그대로)', () => {
    reset([slot(5, { charId: 2, enabled: false, center: { x: 0.7, y: 0.5 } })])
    st().toggleFixed(2)
    expect(st().slots).toEqual([slot(5, { charId: 2, enabled: true, center: { x: 0.7, y: 0.5 } })])
    // 켜진 뒤 다시 누르면 내린다, 없으면 새로 올린다
    st().toggleFixed(2)
    expect(st().slots).toEqual([])
    st().toggleFixed(2)
    expect(st().slots.map((x) => [x.mode, x.charId, x.enabled])).toEqual([['fixed', 2, true]])
  })
})

describe('무작위 슬롯 요약 — 비중 0 후보는 세지 않는다', () => {
  it('"무작위 · N명 중"과 접은 요약', () => {
    const chars = [char(1, '긴이름'), char(2, '도윤'), char(3, '서연', { folderId: 10 }), char(4, '하린', { folderId: 10 })]
    const s = slot(1, { mode: 'random', candidates: [cand(1, 2), cand(2, 0), cand(10, 1, 'folder')] })
    expect(drawableCount(s, chars)).toBe(3)
    expect(slotSummary(s, chars, [{ id: 10, name: '학교' }]).sub).toBe('무작위 · 3명 중')
    expect(castSlotsSummary([s], chars)).toBe('무작위 3명')
  })

  it('순차 슬롯·변형 그룹의 다음 차례', () => {
    const chars = [char(1, 'A'), char(2, 'B')]
    const seq = slot(7, { mode: 'sequential', candidates: [cand(1), cand(2)] })
    expect(slotSequenceNext(seq, chars, {})).toEqual({ at: 0, next: 'A' })
    expect(slotSequenceNext(seq, chars, { 'slot:7': 3 })).toEqual({ at: 3, next: 'B' })
    expect(slotSequenceNext({ ...seq, wrap: false }, chars, { 'slot:7': 2 })).toEqual({ at: 2, next: null })
    expect(slotSummary(seq, chars, [], { 'slot:7': 1 }).sub).toBe('순차 · 2명 · 다음 B')
    const g: VariationGroup = {
      id: 9,
      kind: 'expression',
      name: '',
      mode: 'sequential',
      fixedId: null,
      items: ['웃음', '울음', '화남'].map((label, i) => ({ id: i + 1, label, prompt: label, weight: 1 }))
    }
    expect(groupSequenceNext(g, 1, { 'var:1:9': 4 })).toEqual({ at: 4, next: '울음' })
  })
})

describe('출연 세트', () => {
  const setup = (): void =>
    reset([
      slot(1, { charId: 1, center: { x: 0.3, y: 0.5 } }),
      slot(2, { mode: 'random', candidates: [cand(2, 3), cand(3, 1), cand(10, 1, 'folder')] }),
      slot(3, { mode: 'sequential', candidates: [cand(2), cand(3)], wrap: false })
    ])

  it('지금 슬롯·뽑기 설정을 이름 붙여 저장하고, 불러오면 바꾸고, 되돌리기로 돌아간다', () => {
    setup()
    useCharacters.setState({ options: { ...DEFAULT_CAST_OPTIONS, scope: 'batch' }, cursors: { 'slot:3': 1, 'var:1:9': 2 } })
    const id = st().saveCastSet('  교실 셋 ')
    const saved = st().castSets[0]
    expect(saved).toMatchObject({ id, name: '교실 셋', options: { scope: 'batch' } })
    expect(saved.slots).toEqual(st().slots)
    // 지금 슬롯을 바꾼 뒤 불러온다
    st().takeSlots([1, 2, 3])
    st().addSlot({ mode: 'fixed', charId: 3 })
    st().setOptions({ scope: 'image' })
    const before = JSON.parse(JSON.stringify(st().slots)) as CastSlot[]
    const r = st().loadCastSet(id)!
    expect(r).toMatchObject({ dropped: 0, name: '교실 셋' })
    expect(st().slots.map(({ id: _id, ...rest }) => rest)).toEqual(saved.slots.map(({ id: _id, ...rest }) => rest))
    // 슬롯 id는 새로 — 순차는 첫 차례부터, 변형 그룹 자리는 그대로
    expect(st().slots.map((x) => x.id)).not.toEqual(saved.slots.map((x) => x.id))
    expect(st().cursors).toEqual({ 'var:1:9': 2 })
    expect(st().options.scope).toBe('batch')
    // 저장한 세트는 불러와도 그대로
    expect(st().castSets[0]).toEqual(saved)
    st().restoreSlotSetup(r.before)
    expect(st().slots).toEqual(before)
    expect(st().options.scope).toBe('image')
  })

  it('지워진 캐릭터·폴더는 빼고 불러오며 뺀 수를 알린다', () => {
    setup()
    const id = st().saveCastSet('셋')
    st().deleteCharacter(1)
    st().deleteFolder(10, false)
    // 세트는 캐릭터를 지워도 그대로 둔다
    expect(st().castSets[0].slots).toHaveLength(3)
    const r = st().loadCastSet(id)!
    // 고정 슬롯(민지) 하나와 폴더 후보 하나
    expect(r.dropped).toBe(2)
    expect(st().slots.map((x) => [x.mode, x.candidates.map((c) => c.id)])).toEqual([
      ['random', [2, 3]],
      ['sequential', [2, 3]]
    ])
    expect(dropMissing(st().castSets[0].slots, st().characters, st().folders).dropped).toBe(2)
  })

  it('덮어쓰기·이름 바꾸기·지우기와 되돌리기', () => {
    setup()
    const id = st().saveCastSet('셋')
    const first = st().castSets[0]
    st().takeSlots([2, 3])
    st().saveCastSet('', id)
    expect(st().castSets[0]).toMatchObject({ id, name: '셋' })
    expect(st().castSets[0].slots).toHaveLength(1)
    st().putCastSet(first)
    expect(st().castSets[0]).toEqual(first)
    st().renameCastSet(id, '새 이름')
    expect(st().castSets[0].name).toBe('새 이름')
    const other = st().saveCastSet('둘째')
    const del = st().deleteCastSet(id)!
    expect(st().castSets.map((x) => x.id)).toEqual([other])
    st().putCastSet(del.set, del.index)
    expect(st().castSets.map((x) => x.id)).toEqual([id, other])
  })

  it('새 세트 이름은 고정 캐릭터 이름으로, 겹치면 (2)', () => {
    const slots = [slot(1, { charId: 1 }), slot(2, { charId: 2 }), slot(3, { mode: 'random' })]
    const chars = [char(1, '민지'), char(2, '하린')]
    expect(suggestSetName(slots, chars, [])).toBe('민지·하린')
    expect(suggestSetName(slots, chars, [{ name: '민지·하린' }])).toBe('민지·하린 (2)')
    expect(suggestSetName([slot(3, { mode: 'random' })], chars, [{ name: 'x' }])).toBe('세트 2')
  })

  it('깨진 세트 목록은 읽을 수 있는 것만 남기고, 세트가 없던 저장분은 빈 목록으로 연다', async () => {
    expect(normalizeCastSets([null, 3, { id: 5, name: '', slots: [{ mode: 'weird', charId: 'x' }, null], options: { scope: 'batch' } }])).toEqual([
      {
        id: 5,
        name: '이름 없는 세트',
        slots: [expect.objectContaining({ mode: 'fixed', charId: null, candidates: [] })],
        options: { ...DEFAULT_CAST_OPTIONS, scope: 'batch' },
        savedAt: 0
      }
    ])
    // 예전 저장분 (세트 칸 없음) — 앱을 다시 연 것처럼
    disk.set('naip-characters', JSON.stringify({ state: { folders: [], characters: [char(1, 'A')], slots: [], options: DEFAULT_CAST_OPTIONS }, version: 1 }))
    useCharacters.setState({ castSets: [{ id: 1, name: 'stale', slots: [], options: DEFAULT_CAST_OPTIONS, savedAt: 0 }] })
    await useCharacters.persist.rehydrate()
    expect(st().castSets).toEqual([{ id: 1, name: 'stale', slots: [], options: DEFAULT_CAST_OPTIONS, savedAt: 0 }])
    useCharacters.setState({ castSets: [] })
    // 깨진 값이 저장돼 있어도 목록으로
    disk.set('naip-characters', JSON.stringify({ state: { castSets: 'oops' }, version: 1 }))
    await useCharacters.persist.rehydrate()
    expect(st().castSets).toEqual([])
    // 예전 형식(버전 0)도 옮겨진다
    expect(migrateCharacters({ characters: [{ id: 1, name: 'A', prompt: 'a' }] })).not.toHaveProperty('castSets')
  })
})

describe('출연 세트 — 백업', () => {
  it('.naipbackup 으로 내보냈다 되살리면 세트가 그대로 돌아온다', async () => {
    reset([slot(1, { charId: 1, center: { x: 0.4, y: 0.5 } }), slot(2, { mode: 'random', candidates: [cand(2, 2), cand(10, 1, 'folder')] })])
    st().saveCastSet('교실 셋')
    const sets = JSON.parse(JSON.stringify(st().castSets)) as CastSet[]
    const data = collectStoreData()
    expect((data.characters as { castSets?: unknown }).castSets).toEqual(sets)
    const sink = memorySink()
    await writeNaipBackup({ characters: data.characters }, sink, { mode: 'light', appVersion: '0.14.0' })
    reset()
    const reader = await openNaipBackup(bytesSource(sink.bytes()))
    const incoming = normalizeBackupData((await reader.readData()).data)
    applyRestorePlan(planRestore(collectStoreData(), incoming, { mode: 'overwrite' }))
    expect(st().castSets).toEqual(sets)
  })

  it('세트가 없는 예전 백업을 덮어써도 지금 세트를 지우지 않는다', () => {
    reset([slot(1, { charId: 1 })])
    st().saveCastSet('내 세트')
    const old = { characters: { folders: [], characters: [{ id: 1, name: '민지', prompt: '1girl' }], cast: [{ charId: 1, enabled: true, center: null }] } }
    applyRestorePlan(planRestore(collectStoreData(), normalizeBackupData(old as never), { mode: 'overwrite' }))
    expect(st().castSets.map((x) => x.name)).toEqual(['내 세트'])
    expect(st().characters.map((c) => c.base)).toEqual(['1girl'])
  })

  it('합치기: 백업 세트를 더하고, 새 id 를 받은 캐릭터를 세트 안 슬롯도 따라간다', () => {
    reset([], [char(1, '지금 캐릭터')])
    st().saveCastSet('지금 세트')
    const incoming = normalizeBackupData({
      characters: {
        folders: [],
        characters: [char(1, '백업 캐릭터', { base: 'other' }) as never],
        slots: [],
        options: DEFAULT_CAST_OPTIONS,
        castSets: [{ id: 77, name: '지금 세트', slots: [slot(1, { charId: 1 }), slot(2, { mode: 'random', candidates: [cand(1), cand(404)] })], options: DEFAULT_CAST_OPTIONS, savedAt: 1 }]
      }
    } as never)
    let next = 500
    const plan = planRestore(collectStoreData(), incoming, { mode: 'merge', newId: () => ++next })
    applyRestorePlan(plan)
    const moved = st().characters.find((c) => c.name === '백업 캐릭터')!.id
    expect(moved).not.toBe(1)
    const added = st().castSets.find((x) => x.id === 77)!
    expect(added.name).toBe('지금 세트 (2)')
    expect(added.slots.map((x) => [x.charId, x.candidates.map((c) => c.id)])).toEqual([
      [moved, []],
      [null, [moved]]
    ])
  })
})

describe('라이브러리 순서', () => {
  it('보이는 목록 안에서 위·아래로 옮기고, 이름순으로 정렬하고, 되돌린다', () => {
    reset([], [char(1, '하린', { folderId: 10 }), char(2, '도윤'), char(3, '민지', { folderId: 10 }), char(4, '가은'), char(5, '나래', { folderId: 10 })])
    const names = () => st().characters.map((c) => c.name)
    // 폴더 "학생"만 보일 때 민지를 위로 — 하린과 자리를 바꾼다 (폴더 밖 캐릭터 자리는 그대로)
    st().shiftCharacter(3, -1, [1, 3, 5])
    expect(names()).toEqual(['민지', '도윤', '하린', '가은', '나래'])
    // 맨 위에서 위로는 그대로
    st().shiftCharacter(3, -1, [3, 1, 5])
    expect(names()).toEqual(['민지', '도윤', '하린', '가은', '나래'])
    // 폴더 안에서만 이름순 (그 폴더가 차지한 자리 안에서)
    const before = st().sortCharactersByName([3, 1, 5])
    expect(names()).toEqual(['나래', '도윤', '민지', '가은', '하린'])
    // 전부 이름순, 숫자는 크기대로
    st().saveCharacter({ name: '세트10', folderId: null, base: '', additional: '', detail: '', negative: '' })
    st().saveCharacter({ name: '세트9', folderId: null, base: '', additional: '', detail: '', negative: '' })
    st().sortCharactersByName()
    expect(names()).toEqual(['가은', '나래', '도윤', '민지', '세트9', '세트10', '하린'])
    // 되돌리기 — 그 뒤에 더한 캐릭터는 뒤에 그대로
    st().setCharacterOrder(before)
    expect(names()).toEqual(['민지', '도윤', '하린', '가은', '나래', '세트9', '세트10'])
  })
})

describe('펼쳐서 여는 구역 · 접어도 남는 입력란', () => {
  it('다른 슬롯에서 "후보"를 접어 두어도 새 슬롯·빈 슬롯은 후보를 펼쳐서 연다', () => {
    setSectionsOpen(['slot.candidates', 'slot.mode'], false)
    reset([slot(1, { mode: 'random' }), slot(2, { mode: 'random', candidates: [cand(1)] })])
    // 서버 렌더는 스토어의 처음 상태를 읽는다 — 이 시험 동안만 지금 슬롯을 거기에 둔다
    const init = useCharacters.getInitialState()
    const kept = { slots: init.slots, characters: init.characters }
    Object.assign(init, { slots: st().slots, characters: st().characters })
    try {
    const fresh = renderToString(<SlotEditor slotId={1} fresh onClose={() => {}} />)
    expect(fresh).toContain('후보 추가 (캐릭터·폴더)')
    expect(fresh).toContain('후보 중 한 명을 비중에 따라 뽑습니다')
    // 후보가 있는 슬롯은 기억한 접힘 그대로
    const filled = renderToString(<SlotEditor slotId={2} onClose={() => {}} />)
    expect(filled).toContain('후보 1')
    expect(filled).not.toContain('후보 추가 (캐릭터·폴더)')
    } finally {
      Object.assign(init, kept)
    }
  })

  it('"모두 접기" 뒤에도 새 캐릭터는 프롬프트 칸과 변형 그룹을 펼쳐서 연다', () => {
    setSectionsOpen(['charedit.base', 'charedit.additional', 'charedit.detail', 'charedit.negative', 'charedit.variations', 'charedit.sample'], false)
    const html = renderToString(<CharacterEditor initial={{ folderId: null }} onClose={() => {}} />)
    expect(html).toContain('변형 그룹 추가')
    expect(html).not.toMatch(/<div hidden="">/)
    // 있던 캐릭터는 기억한 접힘 그대로 — 다만 입력란은 숨기기만 해서(비우기 되돌리기가 남게) 그대로 있다
    const existing = renderToString(<CharacterEditor initial={char(1, '민지', { detail: 'detailed eyes' })} onClose={() => {}} />)
    expect(existing).not.toContain('변형 그룹 추가')
    expect(existing).toContain('aria-label="캐릭터 디테일 프롬프트"')
    expect(existing).toMatch(/<div hidden="">/)
  })

  it('고정이 빈 캐릭터는 고정을 펼쳐서 연다', () => {
    setSectionsOpen(['charedit.base'], false)
    const html = renderToString(<CharacterEditor initial={char(1, '민지', { base: '' })} onClose={() => {}} />)
    expect(html).toContain('aria-label="캐릭터 고정 프롬프트"')
    // 고정 칸을 감싼 div 가 숨김이 아니다 (다른 칸은 접은 적이 없다)
    expect(html).not.toMatch(/<div hidden="">/)
    // 고정이 있는 캐릭터는 기억한 접힘 그대로
    expect(renderToString(<CharacterEditor initial={char(1, '민지')} onClose={() => {}} />)).toMatch(/<div hidden="">/)
  })
})

describe('캐릭터 편집 — 저장하지 않은 내용 · 지울 때 쓰는 곳', () => {
  const draftOf = (c: CastCharacter) => ({
    name: c.name,
    folderId: c.folderId,
    base: c.base,
    additional: c.additional,
    detail: c.detail,
    negative: c.negative,
    variations: c.variations
  })

  it('있던 캐릭터는 처음 연 내용과 다를 때만, 새 캐릭터는 무언가 적었을 때만', () => {
    const g: VariationGroup = { id: 1, kind: 'outfit', name: '', mode: 'random', fixedId: null, items: [] }
    const c = char(1, '민지', { variations: [g] })
    expect(characterDraftDirty(c, draftOf(c))).toBe(false)
    // 키 순서·perBatch false 는 같은 내용
    expect(characterDraftDirty(c, { ...draftOf(c), variations: [{ items: [], perBatch: false, fixedId: null, mode: 'random', name: '', kind: 'outfit', id: 1 }] })).toBe(false)
    expect(characterDraftDirty(c, { ...draftOf(c), base: 'x' })).toBe(true)
    expect(characterDraftDirty(c, { ...draftOf(c), folderId: 10 })).toBe(true)
    expect(characterDraftDirty(c, { ...draftOf(c), variations: [{ ...g, mode: 'sequential' }] })).toBe(true)
    const blank = { name: '', folderId: 10, base: '', additional: '', detail: '', negative: '', variations: [] }
    expect(characterDraftDirty({ folderId: 10 }, blank)).toBe(false)
    expect(characterDraftDirty({ folderId: null }, blank)).toBe(false)
    expect(characterDraftDirty({}, { ...blank, name: '지아' })).toBe(true)
    expect(characterDraftDirty({}, { ...blank, variations: [g] })).toBe(true)
  })

  it('지우기 확인에 이 캐릭터를 쓰는 프로젝트 이름과 출연 세트 수를 넣는다', () => {
    reset([slot(1, { charId: 2 })])
    st().saveCastSet('셋')
    useProjects.setState({
      projects: [
        { id: 'p1', name: '봄 이벤트', characters: [{ id: 'c1', libraryId: 2, name: '하린', vibeIds: [], refIds: [] }] },
        { id: 'p2', name: '다른 것', characters: [{ id: 'c2', libraryId: 3, name: '도윤', vibeIds: [], refIds: [] }] }
      ] as never
    })
    const lines = characterUsage(2)
    expect(lines[0]).toContain('「봄 이벤트」')
    expect(lines[0]).not.toContain('다른 것')
    expect(lines.join('\n')).toContain('출연 세트 1개')
    expect(characterUsage(1)).toEqual([])
  })
})
