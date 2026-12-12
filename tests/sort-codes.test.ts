import { describe, expect, it } from 'vitest'
import { createProject, normalizeProject } from '../src/project/model'
import {
  addPicks,
  assignPickCodes,
  codedPicksByCharacter,
  patchPick,
  pickCodeClashes,
  renumberPickCodes,
  setPickCode
} from '../src/project/sort'
import type { Project } from '../src/project/types'

function project(rows: [number, string, string, ('kept' | 'dropped' | 'unreviewed')?][]): Project {
  let p = createProject('헬스장', {}, 1, 'sort')
  p = addPicks(
    p,
    rows.map(([id]) => ({ id, source: 'history' as const }))
  ).project
  for (const [id, character, situation, mark] of rows) p = patchPick(p, id, { character, situation, mark: mark ?? 'kept' })
  return p
}

const codes = (p: Project): Record<number, string | undefined> => Object.fromEntries((p.picks ?? []).map((x) => [x.id, x.code]))

describe('sort mode image codes', () => {
  it('numbers each character in the order pictures were added', () => {
    const p = assignPickCodes(
      project([
        [1, '도윤', '평상시'],
        [2, '재혁', '평상시'],
        [3, '도윤', '미소'],
        [4, '도윤', '당황'],
        [5, '재혁', '미소'],
        [6, '도윤', '이름만', 'dropped']
      ])
    )
    expect(codes(p)).toEqual({ 1: '01', 2: '01', 3: '02', 4: '03', 5: '02', 6: undefined })
  })

  it('keeps codes once given, and a new picture takes the next free one', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소'], [3, '도윤', '당황']]))
    p = patchPick(p, 2, { mark: 'dropped' })
    p = addPicks(p, [{ id: 9, source: 'history' }]).project
    p = patchPick(p, 9, { character: '도윤', situation: '분노', mark: 'kept' })
    p = assignPickCodes(p)
    // 02는 뺀 그림이 쓰던 번호 — 남긴 그림이 쓰지 않으니 새 그림이 받는다
    expect(codes(p)).toMatchObject({ 1: '01', 3: '03', 9: '02' })
    expect(assignPickCodes(p)).toBe(p)
  })

  it('gives a re-kept picture a new code when its old one was taken', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소']]))
    p = patchPick(p, 2, { mark: 'dropped' })
    p = addPicks(p, [{ id: 3, source: 'history' }]).project
    p = assignPickCodes(patchPick(p, 3, { character: '도윤', situation: '당황', mark: 'kept' }))
    expect(codes(p)[3]).toBe('02')
    p = assignPickCodes(patchPick(p, 2, { mark: 'kept' }))
    expect(codes(p)).toMatchObject({ 1: '01', 2: '03', 3: '02' })
    expect(pickCodeClashes(p)).toEqual([])
  })

  it('follows the pattern and start number', () => {
    let p = project([[1, '도윤', '평상시'], [2, '도윤', '미소']])
    p = { ...p, sortCodes: { pattern: 'GM{n:03}', start: 0 } }
    expect(codes(assignPickCodes(p))).toEqual({ 1: 'GM000', 2: 'GM001' })
  })

  it('renumbers in the current order and reports manual clashes', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소'], [3, '도윤', '당황']]))
    p = setPickCode(p, 3, '01')
    expect(pickCodeClashes(p)).toEqual(['도윤 01'])
    p = renumberPickCodes(patchPick(p, 2, { mark: 'dropped' }))
    expect(codes(p)).toMatchObject({ 1: '01', 3: '02' })
    expect(pickCodeClashes(p)).toEqual([])
  })

  it('groups coded pictures by character in code order', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '재혁', '평상시'], [3, '도윤', '미소']]))
    p = setPickCode(p, 1, '10')
    expect(codedPicksByCharacter(p).map((g) => [g.character, g.picks.map((x) => x.code)])).toEqual([
      ['도윤', ['02', '10']],
      ['재혁', ['01']]
    ])
  })

  it('survives saving and loading (normalizeProject keeps code and remote settings)', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시']]))
    p = { ...p, sortRemote: { pathTemplate: '{character}/{code}', folders: { 도윤: 'GM' } }, remote: { profileId: 'p1', policy: 'skip' } }
    const back = normalizeProject(JSON.parse(JSON.stringify(p)))
    expect(back.picks?.[0].code).toBe('01')
    expect(back.sortRemote?.folders).toEqual({ 도윤: 'GM' })
    expect(back.remote).toEqual({ profileId: 'p1', policy: 'skip' })
    const broken = normalizeProject({ ...JSON.parse(JSON.stringify(p)), sortRemote: 'x', remote: 5 })
    expect(broken.sortRemote).toBeUndefined()
    expect(broken.remote).toBeUndefined()
  })
})
