/// <reference types="node" />
/**
 * 0.14 점검 마무리 (출연·설정 적용) — 설정 적용 되돌리기의 순서 자리(C5), 그때 출연 설정이 다시 만드는 캐릭터의 폴더,
 * 출연 세트의 "지워진 캐릭터 n개" 세기와 후보가 모두 지워진 뽑기 슬롯.
 * 네트워크는 부르지 않는다.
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

import { applyImport, castCreates, fromSnapshot, type Importable } from '../src/lib/apply'
import type { SettingsSnapshot } from '../src/lib/db'
import { slotSequenceNext } from '../src/lib/castSummary'
import { DEFAULT_CAST_OPTIONS, type CastCharacter, type CastPlan, type CastSlot } from '../src/nai/cast'
import { dropMissing, migrateCharacters, missingInSet, useCharacters, type CastSet } from '../src/stores/characters'
import { castNow, undoChangesCast, undoPromptReplace, usePrompt, usePromptUndo, type Params } from '../src/stores/prompt'

const PARAMS: Params = {
  model: 'nai-diffusion-4-5-full',
  width: 832,
  height: 1216,
  steps: 28,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  variety: false,
  qualityToggle: true,
  ucPreset: 0,
  transparentBackground: false
}

const char = (id: number, name: string, p: Partial<CastCharacter> = {}): CastCharacter => ({
  id,
  name,
  folderId: null,
  base: `girl, ${name}`,
  additional: '',
  detail: '',
  negative: '',
  variations: [],
  ...p
})
const slot = (p: Partial<CastSlot> & { id: number }): CastSlot => ({
  enabled: true,
  mode: 'fixed',
  charId: null,
  candidates: [],
  chance: 50,
  wrap: true,
  center: null,
  ...p
})
const cand = (id: number, kind: 'char' | 'folder' = 'char') => ({ kind, id, weight: 1 })
const st = () => useCharacters.getState()

/** 민지(순차 표정 그룹) · 하늘 · 유령, 순차 슬롯 77은 유령 차례 (자리 2) */
const MINJI = char(1, '민지', {
  variations: [
    {
      id: 60,
      kind: 'expression',
      name: '',
      mode: 'sequential',
      fixedId: null,
      items: [
        { id: 61, label: '웃음', prompt: 'smile', weight: 1 },
        { id: 62, label: '울음', prompt: 'crying', weight: 1 }
      ]
    }
  ]
})
const SEQ = slot({ id: 77, mode: 'sequential', candidates: [cand(1), cand(2), cand(3)] })

function seed(slots: CastSlot[] = [SEQ], cursors: Record<string, number> = { 'slot:77': 2, 'var:1:60': 1 }): void {
  usePromptUndo.setState({ snap: null })
  usePrompt.setState({ base: '1girl', additional: '', detail: '', negative: '', params: PARAMS, seed: '', presets: [], activePresetId: null })
  useCharacters.setState({
    ...migrateCharacters({ characters: [MINJI, char(2, '하늘'), char(3, '유령')], slots }),
    options: { ...DEFAULT_CAST_OPTIONS },
    cursors,
    castSets: [],
    cursorEpoch: 0,
    cursorResets: {}
  })
}

/** 하늘 한 명이 나온 외부 그림 (출연 기록 없음) — "이 그림의 캐릭터"로 고정 슬롯 하나가 된다 */
const IMAGE: Importable = { base: 'x', additional: '', detail: '', negative: '', params: {}, chars: [{ name: '하늘', prompt: 'girl, 하늘', negative: '' }] }
const nextOf = (id: number): string | null | undefined => {
  const s = st()
  const sl = s.slots.find((x) => x.id === id)
  return sl ? slotSequenceNext(sl, s.characters, s.cursors, s.options)?.next : undefined
}

beforeEach(() => seed())

describe('C5 설정 적용 되돌리기와 "순서 처음부터"', () => {
  it('does not bring back a slot position that 순서 처음부터 reset after the apply (same as the slot-delete and cast-set undos)', () => {
    expect(nextOf(77)).toBe('유령')
    expect(applyImport(IMAGE, new Set(['chars']), null).undoable).toBe(true)
    expect(st().slots.map((x) => x.mode)).toEqual(['fixed'])
    // 뽑기 설정 → 순서 처음부터
    st().resetCursors()
    expect(undoPromptReplace()).toBe(true)
    // 슬롯은 돌아오고, 순서는 처음 후보부터 (예전에는 자리 2 — 유령부터)
    expect(st().slots.map((x) => x.id)).toEqual([77])
    expect(st().cursors['slot:77']).toBeUndefined()
    expect(nextOf(77)).toBe('민지')

    // 슬롯 내리기 되돌리기와 같은 결과
    seed()
    const r = st().takeSlots([77])!
    st().resetCursors()
    st().restoreSlots(r)
    expect(st().cursors['slot:77']).toBeUndefined()
  })

  it('still brings the position back when nothing was reset, or when only another sequence was reset', () => {
    applyImport(IMAGE, new Set(['chars']), null)
    undoPromptReplace()
    expect(st().cursors['slot:77']).toBe(2)
    expect(nextOf(77)).toBe('유령')

    // 변형 그룹만 처음부터로 — 슬롯 자리는 그대로 되살린다
    seed()
    applyImport(IMAGE, new Set(['chars']), null)
    st().resetCursors(['var:1:60'])
    undoPromptReplace()
    expect(st().cursors['slot:77']).toBe(2)
    expect(st().cursors['var:1:60']).toBeUndefined()
  })

  it('also respects a reset before 되돌리기 취소 (redo brings back the applied slots from their first candidate)', () => {
    // 설정 적용으로 들어온 순차 슬롯이 그사이 나아간 뒤 되돌리고, 처음부터로 한 다음 되돌리기를 취소한다
    const plan: CastPlan = {
      slots: [slot({ id: 88, mode: 'sequential', candidates: [cand(2), cand(3)] })],
      options: { ...DEFAULT_CAST_OPTIONS },
      characters: []
    }
    const data = { ...IMAGE, cast: plan }
    applyImport(data, new Set(['chars']), null, { castFrom: 'plan' })
    expect(st().slots.map((x) => x.id)).toEqual([88])
    st().commitCursors({ 'slot:88': 1 }, st().cursorEpoch)
    expect(st().cursors['slot:88']).toBe(1)
    undoPromptReplace()
    expect(st().slots.map((x) => x.id)).toEqual([77])
    st().resetCursors()
    expect(undoPromptReplace()).toBe(true)
    expect(st().slots.map((x) => x.id)).toEqual([88])
    expect(st().cursors['slot:88']).toBeUndefined()
  })

  it('keeps no position for a slot that no longer carries one over (random slot), like the other undos', () => {
    seed([slot({ id: 90, mode: 'random', candidates: [cand(1), cand(2)] })], { 'slot:90': 3 })
    applyImport(IMAGE, new Set(['chars']), null)
    expect(undoChangesCast()).toBe(true)
    undoPromptReplace()
    expect(st().slots.map((x) => x.id)).toEqual([90])
    expect(st().cursors['slot:90']).toBeUndefined()
  })

  it('records the reset generation with the snapshot', () => {
    useCharacters.setState({ cursorEpoch: 7 })
    expect(castNow()).toMatchObject({ epoch: 7, cursors: { 'slot:77': 2 } })
  })
})

describe('그때 출연 설정이 다시 만드는 캐릭터의 폴더', () => {
  const snap = (plan: CastPlan): SettingsSnapshot => ({
    base: '1girl',
    additional: '',
    detail: '',
    negative: '',
    params: { ...PARAMS },
    chars: [],
    cast: { plan }
  })

  it('puts a re-created character back where it was: the library root, its folder if it still exists, else 가져온 캐릭터', () => {
    useCharacters.setState({ characters: [char(1, '민지')], folders: [{ id: 40, name: '학생' }], slots: [] })
    const root = char(502, '하늘')
    const inFolder = char(503, '서연', { folderId: 40 })
    const lostFolder = char(504, '하린', { folderId: 41 })
    const plan: CastPlan = {
      slots: [slot({ id: 1, charId: 502 }), slot({ id: 2, charId: 503 }), slot({ id: 3, charId: 504 })],
      options: { ...DEFAULT_CAST_OPTIONS },
      characters: [root, inFolder, lostFolder]
    }
    const data = fromSnapshot(snap(plan))
    expect(castCreates(data, 'plan')).toEqual(['하늘', '서연', '하린'])
    expect(applyImport(data, new Set(['chars']), null).created).toEqual(['하늘', '서연', '하린'])
    const s = st()
    const imported = s.folders.find((f) => f.name === '가져온 캐릭터')!
    expect(s.characters.find((c) => c.id === 502)?.folderId).toBeNull()
    expect(s.characters.find((c) => c.id === 503)?.folderId).toBe(40)
    expect(s.characters.find((c) => c.id === 504)?.folderId).toBe(imported.id)
  })

  it('does not make a 가져온 캐릭터 folder when every re-created character was at the root', () => {
    useCharacters.setState({ characters: [], folders: [], slots: [] })
    const plan: CastPlan = {
      slots: [slot({ id: 1, charId: 502 })],
      options: { ...DEFAULT_CAST_OPTIONS },
      characters: [char(502, '하늘')]
    }
    applyImport(fromSnapshot(snap(plan)), new Set(['chars']), null)
    expect(st().folders).toEqual([])
    expect(st().characters).toEqual([char(502, '하늘')])
  })
})

describe('출연 세트 — 지워진 캐릭터 세기와 빈 뽑기 슬롯', () => {
  const SET: CastSet = {
    id: 3001,
    name: '교실 넷',
    // 서연(3)이 순차 슬롯과 무작위 슬롯 두 곳에 — 무작위 슬롯은 서연뿐
    slots: [slot({ id: 1, mode: 'sequential', candidates: [cand(2), cand(3)] }), slot({ id: 2, mode: 'random', candidates: [cand(3)] })],
    options: { ...DEFAULT_CAST_OPTIONS },
    savedAt: 1
  }

  it('counts a deleted character once even when it sits in two slots', () => {
    seed([])
    useCharacters.setState({ castSets: [SET] })
    st().deleteCharacter(3)
    expect(missingInSet(SET, st().characters, st().folders)).toEqual({ missing: 1, emptied: 1 })
    expect(dropMissing(SET.slots, st().characters, st().folders).dropped).toBe(1)
  })

  it('loading leaves out a draw slot whose candidates were all deleted, and says so; 되돌리기 still works', () => {
    seed()
    useCharacters.setState({ castSets: [SET] })
    st().deleteCharacter(3)
    const r = st().loadCastSet(3001)!
    expect(r).toMatchObject({ dropped: 1, emptied: 1, name: '교실 넷' })
    expect(st().slots.map((x) => [x.mode, x.candidates.map((c) => c.id)])).toEqual([['sequential', [2]]])
    st().restoreSlotSetup(r.before)
    expect(st().slots.map((x) => x.id)).toEqual([77])
  })

  it('keeps slots that still draw someone, and a slot that was saved empty on purpose', () => {
    seed([])
    const set: CastSet = {
      ...SET,
      slots: [
        // 확률 슬롯은 후보가 없으면 고정 캐릭터(하늘)를 뽑는다 — 남긴다
        slot({ id: 1, mode: 'chance', charId: 2, candidates: [cand(3)] }),
        // 폴더가 남아 있는 무작위 슬롯
        slot({ id: 2, mode: 'random', candidates: [cand(3), cand(10, 'folder')] }),
        // 처음부터 비어 있던 슬롯 (지운 것이 없다)
        slot({ id: 3, mode: 'random', candidates: [] })
      ]
    }
    useCharacters.setState({ castSets: [set], folders: [{ id: 10, name: '학생' }] })
    st().deleteCharacter(3)
    const r = st().loadCastSet(3001)!
    expect(r).toMatchObject({ dropped: 1, emptied: 0 })
    expect(st().slots.map((x) => [x.mode, x.charId, x.candidates.map((c) => c.id)])).toEqual([
      ['chance', 2, []],
      ['random', null, [10]],
      ['random', null, []]
    ])
  })

  it('counts a deleted folder and a deleted fixed character apart; a chance slot falling back to a deleted character empties', () => {
    seed([])
    const set: CastSet = {
      ...SET,
      slots: [
        slot({ id: 1, charId: 3 }),
        slot({ id: 2, mode: 'random', candidates: [cand(3), cand(10, 'folder')] }),
        slot({ id: 3, mode: 'chance', charId: 3, candidates: [] })
      ]
    }
    st().deleteCharacter(3)
    // 폴더 10도 없다 — 캐릭터 3과 폴더 10 둘, 고정 슬롯은 캐릭터째 빠지고 무작위·확률 슬롯은 빈 슬롯이라 뺀다
    expect(dropMissing(set.slots, st().characters, [], { dropEmptied: true })).toMatchObject({ dropped: 2, emptied: 2 })
    // 되돌리기(dropEmptied 없음)는 빈 슬롯도 그대로 되살린다
    expect(dropMissing(set.slots, st().characters, []).slots.map((x) => x.id)).toEqual([2, 3])
    expect(dropMissing(set.slots, st().characters, [], { dropEmptied: true }).slots).toEqual([])
  })
})
