/// <reference types="node" />
/**
 * 변형 그룹 "조합" 모드 — 같은 캐릭터의 조합 그룹끼리 모든 조합(복장 × 표정)을 한 번씩 차례로 쓴다.
 * 예전에는 두 그룹을 순차로 두면 함께 넘어가 대각선 조합만 반복했다 (복장 4 × 표정 4 중 4개).
 */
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import {
  advanceCursors,
  comboCount,
  comboCursorKey,
  comboIndices,
  createDrawState,
  DEFAULT_CAST_OPTIONS,
  fixedSlots,
  liveCursorKeys,
  resolveCast,
  VARIATION_MODES,
  type CastCharacter,
  type CastCursors,
  type VariationGroup
} from '../src/nai/cast'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { comboSequenceNext, variationChipText, variationGroupSummary } from '../src/lib/castSummary'
import { migrateCharacters, useCharacters } from '../src/stores/characters'
import { CharacterEditor } from '../src/components/CharacterEditor'

const items = (labels: string[], base: number) =>
  labels.map((label, i) => ({ id: base + i, label, prompt: label.toLowerCase(), weight: 1 }))
const group = (id: number, labels: string[], p: Partial<VariationGroup> = {}): VariationGroup => ({
  id,
  kind: 'custom',
  name: `g${id}`,
  mode: 'combo',
  fixedId: null,
  items: items(labels, id * 100),
  ...p
})
const OUTFITS = ['정장', '작업복', '잠옷', '수영복']
const FACES = ['평상시', '미소', '화남', '부끄러움']
const doyun = (p: Partial<CastCharacter> = {}): CastCharacter => ({
  id: 7,
  name: '도윤',
  folderId: null,
  base: 'boy',
  additional: '',
  detail: '',
  negative: '',
  variations: [group(1, OUTFITS), group(2, FACES)],
  ...p
})

/** 한 장씩 따로 눌러 뽑는다 (배치마다 저장된 자리를 넘긴다) */
function drawOneByOne(c: CastCharacter, n: number): string[] {
  let cursors: CastCursors = {}
  const out: string[] = []
  for (let i = 0; i < n; i++) {
    const res = resolveCast({ slots: fixedSlots([c.id]), options: DEFAULT_CAST_OPTIONS, characters: [c] }, createDrawState(cursors))
    out.push(res.chars[0].variations.map((v) => v.label).join('+'))
    cursors = advanceCursors(cursors, res.advance) ?? cursors
  }
  return out
}

describe('변형 그룹 조합 모드', () => {
  it('모드 고르기에 "조합"이 있다', () => {
    expect(VARIATION_MODES.map((m) => m.label)).toContain('조합')
  })

  it('곱 순서로 위치를 푼다 — 마지막 그룹이 가장 빨리 바뀌고, 다 돌면 처음으로', () => {
    expect(comboIndices([4, 4], 0)).toEqual([0, 0])
    expect(comboIndices([4, 4], 1)).toEqual([0, 1])
    expect(comboIndices([4, 4], 4)).toEqual([1, 0])
    expect(comboIndices([4, 4], 15)).toEqual([3, 3])
    expect(comboIndices([4, 4], 16)).toEqual([0, 0])
    expect(comboIndices([2, 3, 2], 7)).toEqual([1, 0, 1])
  })

  it('1장씩 16번 누르면 복장 4 × 표정 4의 모든 조합이 한 번씩 나온다 (순차 두 그룹은 대각선 4개만)', () => {
    const combos = drawOneByOne(doyun(), 16)
    expect(new Set(combos).size).toBe(16)
    expect(combos.slice(0, 5)).toEqual(['정장+평상시', '정장+미소', '정장+화남', '정장+부끄러움', '작업복+평상시'])
    // 17번째는 처음 조합으로
    expect(drawOneByOne(doyun(), 17)[16]).toBe('정장+평상시')

    const seq = doyun({ variations: [group(1, OUTFITS, { mode: 'sequential' }), group(2, FACES, { mode: 'sequential' })] })
    expect(new Set(drawOneByOne(seq, 16)).size).toBe(4)
  })

  it('한 배치 안에서도 장마다 다음 조합으로 넘어가고, 다음 배치는 거기서 이어 간다', () => {
    const c = doyun()
    const plan = { slots: fixedSlots([c.id]), options: DEFAULT_CAST_OPTIONS, characters: [c] }
    const state = createDrawState({})
    const first = [0, 1, 2].map(() => resolveCast(plan, state))
    expect(first.map((r) => r.chars[0].variations.map((v) => v.label).join('+'))).toEqual(['정장+평상시', '정장+미소', '정장+화남'])
    expect(first[2].advance[comboCursorKey(c.id)]).toBe(3)
    const next = resolveCast(plan, createDrawState({ [comboCursorKey(c.id)]: 3 }))
    expect(next.chars[0].variations.map((v) => v.label).join('+')).toBe('정장+부끄러움')
  })

  it('다른 모드 그룹은 그대로 — 고정은 고정, 조합 그룹이 하나면 순차와 같다', () => {
    const c = doyun({ variations: [group(1, OUTFITS, { mode: 'fixed', fixedId: 102 }), group(2, FACES)] })
    expect(drawOneByOne(c, 3)).toEqual(['잠옷+평상시', '잠옷+미소', '잠옷+화남'])
    expect(comboCount(c)).toBe(4)
  })

  it('배치마다 한 번만 뽑기를 켜 둔 채 조합으로 바꿔도 장마다 다음 조합으로 간다', () => {
    const c = doyun({ variations: [group(1, OUTFITS, { perBatch: true }), group(2, FACES, { perBatch: true })] })
    const plan = { slots: fixedSlots([c.id]), options: DEFAULT_CAST_OPTIONS, characters: [c] }
    const state = createDrawState({})
    const got = [0, 1].map(() => resolveCast(plan, state).chars[0].variations.map((v) => v.label).join('+'))
    expect(got).toEqual(['정장+평상시', '정장+미소'])
  })

  it('조합 수와 다음 조합을 보여 주고, 패널 단추는 모드와 항목 수를 보인다', () => {
    const c = doyun()
    expect(comboCount(c)).toBe(16)
    expect(comboCount(doyun({ variations: [] }))).toBe(0)
    expect(comboSequenceNext(c, {})).toEqual({ at: 0, total: 16, next: '정장 + 평상시' })
    expect(comboSequenceNext(c, { [comboCursorKey(7)]: 5 })).toEqual({ at: 5, total: 16, next: '작업복 + 미소' })
    expect(comboSequenceNext(doyun({ variations: [] }), {})).toBeNull()
    expect(variationGroupSummary(c.variations[0])).toBe('조합 · 4개')
    expect(variationChipText({ ...c.variations[0], name: '복장' })).toBe('복장: 조합 4개')
    expect(variationChipText({ ...c.variations[0], name: '복장', mode: 'fixed', fixedId: 103 })).toBe('복장: 수영복')
    expect(variationChipText({ ...c.variations[0], name: '복장', mode: 'off' })).toBe('복장: 미사용')
    expect(variationChipText({ ...c.variations[0], name: '복장', items: [] })).toBe('복장: 항목 없음')
  })

  it('조합 자리는 조합 그룹이 있을 때만 쓰인다', () => {
    expect(liveCursorKeys([], [doyun()], DEFAULT_CAST_OPTIONS).has(comboCursorKey(7))).toBe(true)
    const none = doyun({ variations: [group(1, OUTFITS, { mode: 'random' })] })
    expect(liveCursorKeys([], [none], DEFAULT_CAST_OPTIONS).has(comboCursorKey(7))).toBe(false)
  })
})

describe('조합 모드 저장', () => {
  beforeEach(() => {
    useCharacters.setState({ characters: [], slots: [], cursors: {}, cursorEpoch: 0, cursorResets: {} })
  })

  it('저장분·백업에서 읽어도 조합 모드가 남는다', () => {
    const data = migrateCharacters({ version: 1, folders: [], characters: [doyun()], slots: [] })
    expect(data.characters[0].variations.map((g) => g.mode)).toEqual(['combo', 'combo'])
  })

  it('그림이 나오면 조합 자리를 넘기고, 조합 그룹을 다른 모드로 바꾸면 처음으로 되돌린다', () => {
    const s = useCharacters.getState()
    s.saveCharacter(doyun())
    useCharacters.getState().commitCursors({ [comboCursorKey(7)]: 3 }, 0)
    expect(useCharacters.getState().cursors[comboCursorKey(7)]).toBe(3)
    const c = useCharacters.getState().characters[0]
    useCharacters.getState().saveCharacter({ ...c, variations: c.variations.map((g) => ({ ...g, mode: 'random' as const })) })
    expect(useCharacters.getState().cursors[comboCursorKey(7)]).toBeUndefined()
  })

  it('조합 그룹 하나만 바꿔도(남은 그룹이 조합이면) 자리는 그대로, "처음부터"는 조합 자리만', () => {
    useCharacters.getState().saveCharacter(doyun({ variations: [...doyun().variations, group(3, ['a', 'b'], { mode: 'sequential' })] }))
    useCharacters.getState().commitCursors({ [comboCursorKey(7)]: 5, 'var:7:3': 1 }, 0)
    const c = useCharacters.getState().characters[0]
    useCharacters.getState().saveCharacter({ ...c, variations: c.variations.map((g) => (g.id === 1 ? { ...g, mode: 'fixed' as const } : g)) })
    expect(useCharacters.getState().cursors).toEqual({ [comboCursorKey(7)]: 5, 'var:7:3': 1 })
    useCharacters.getState().resetCursors([comboCursorKey(7)])
    expect(useCharacters.getState().cursors).toEqual({ 'var:7:3': 1 })
  })

  it('캐릭터를 지우면 조합 자리도 지운다', () => {
    useCharacters.getState().saveCharacter(doyun())
    useCharacters.getState().commitCursors({ [comboCursorKey(7)]: 2 }, 0)
    useCharacters.getState().deleteCharacter(7)
    expect(useCharacters.getState().cursors).toEqual({})
  })
})

describe('캐릭터 편집의 조합 안내', () => {
  it('조합 그룹 카드에 조합 수를, 하나뿐이면 함께 곱할 수 있다는 것을 알린다', () => {
    const two = renderToString(createElement(CharacterEditor, { initial: doyun(), onClose: () => {}, focusGroup: 1 }))
    expect(two).toContain('조합 16가지 — 16장이면 모두 한 번씩 나옵니다')
    const one = doyun({ variations: [group(1, OUTFITS), group(2, FACES, { mode: 'random' })] })
    const html = renderToString(createElement(CharacterEditor, { initial: one, onClose: () => {}, focusGroup: 1 }))
    expect(html).toContain('항목 4개 — 다른 그룹도 조합으로 두면 함께 곱합니다')
  })
})
