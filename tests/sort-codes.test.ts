import { describe, expect, it } from 'vitest'
import { createProject, duplicateProject, normalizeProject } from '../src/project/model'
import {
  addPicks,
  assignPickCodes,
  codedPicksByCharacter,
  patchPick,
  pickCodeClashes,
  removePicks,
  renumberPickCodes,
  setPickCode
} from '../src/project/sort'
import { useProjects } from '../src/project/store'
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

  it('keeps codes once given; a dropped picture keeps its code and a new picture takes the next number', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소'], [3, '도윤', '당황']]))
    p = patchPick(p, 2, { mark: 'dropped' })
    p = addPicks(p, [{ id: 9, source: 'history' }]).project
    p = patchPick(p, 9, { character: '도윤', situation: '분노', mark: 'kept' })
    p = assignPickCodes(p)
    // 02는 뺀 그림이 쓰던 번호 — 이미 올린 주소일 수 있어 다른 그림에 주지 않는다
    expect(codes(p)).toMatchObject({ 1: '01', 2: '02', 3: '03', 9: '04' })
    expect(assignPickCodes(p)).toBe(p)
    // 다시 남기면 쓰던 번호 그대로
    p = assignPickCodes(patchPick(p, 2, { mark: 'kept' }))
    expect(codes(p)).toMatchObject({ 1: '01', 2: '02', 3: '03', 9: '04' })
  })

  it('gives a re-kept picture a new code when its old one was handed over by hand', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소']]))
    p = patchPick(p, 2, { mark: 'dropped' })
    p = addPicks(p, [{ id: 3, source: 'history' }]).project
    p = assignPickCodes(patchPick(p, 3, { character: '도윤', situation: '당황', mark: 'kept' }))
    expect(codes(p)[3]).toBe('03')
    // 바꿔 넣을 그림에 뺀 그림의 코드를 직접 주면 뺀 그림은 코드를 내려놓는다
    p = assignPickCodes(setPickCode(p, 3, '02'))
    expect(codes(p)).toMatchObject({ 1: '01', 2: undefined, 3: '02' })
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

  it('a picture moved to another character takes a new number there and does not take the code of a picture already there', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '서준', '평상시'], [3, '서준', '미소']]))
    expect(codes(p)).toEqual({ 1: '01', 2: '01', 3: '02' })
    p = assignPickCodes(patchPick(p, 1, { character: '서준' }))
    expect(codes(p)).toEqual({ 1: '03', 2: '01', 3: '02' })
    // 도윤 01은 비워 둔다 — 새 도윤 그림은 02부터
    p = addPicks(p, [{ id: 4, source: 'history' }]).project
    p = assignPickCodes(patchPick(p, 4, { character: '도윤', situation: '울음', mark: 'kept' }))
    expect(codes(p)[4]).toBe('02')
    // 되돌리면 쓰던 도윤 01을 되찾고, 서준 03은 다른 그림에 주지 않는다
    p = assignPickCodes(patchPick(p, 1, { character: '도윤' }))
    expect(codes(p)).toMatchObject({ 1: '01', 2: '01', 3: '02', 4: '02' })
    p = addPicks(p, [{ id: 5, source: 'history' }]).project
    p = assignPickCodes(patchPick(p, 5, { character: '서준', situation: '울음', mark: 'kept' }))
    expect(codes(p)[5]).toBe('04')
    // 이름 대소문자·공백만 바뀌면 같은 캐릭터라 코드를 그대로 둔다
    const same = patchPick(p, 1, { character: ' 도윤 ' })
    expect(codes(same)[1]).toBe('01')
  })

  it('codes of pictures taken out of the project are not given to new pictures, and come back with the same picture', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소']]))
    p = removePicks(p, [1])
    expect(p.retiredCodes).toEqual([{ character: '도윤', code: '01', id: 1 }])
    p = addPicks(p, [{ id: 9, source: 'history' }]).project
    p = assignPickCodes(patchPick(p, 9, { character: '도윤', situation: '울음', mark: 'kept' }))
    // 예전 '평상시' 주소(도윤/01)를 다른 그림(울음)이 받지 않는다
    expect(codes(p)).toEqual({ 2: '02', 9: '03' })
    expect(assignPickCodes(p)).toBe(p)
    // 같은 그림을 다시 넣으면 쓰던 코드를 되찾는다
    p = addPicks(p, [{ id: 1, source: 'history' }]).project
    p = assignPickCodes(patchPick(p, 1, { character: '도윤', situation: '평상시', mark: 'kept' }))
    expect(codes(p)).toMatchObject({ 1: '01', 2: '02', 9: '03' })
    expect(p.retiredCodes).toBeUndefined()
  })

  it('a kept picture given a retired code by hand frees it, and renumbering clears retired codes', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시'], [2, '도윤', '미소']]))
    p = removePicks(p, [1])
    p = assignPickCodes(setPickCode(p, 2, '01'))
    expect(codes(p)).toEqual({ 2: '01' })
    expect(p.retiredCodes).toBeUndefined()
    p = removePicks(p, [2])
    p = addPicks(p, [{ id: 3, source: 'history' }, { id: 4, source: 'history' }]).project
    p = patchPick(patchPick(p, 3, { character: '도윤', situation: 'a', mark: 'kept' }), 4, { character: '도윤', situation: 'b', mark: 'dropped' })
    p = setPickCode(p, 4, '07')
    p = renumberPickCodes(patchPick(p, 4, { mark: 'kept' }))
    expect(codes(p)).toEqual({ 3: '01', 4: '02' })
    expect(p.retiredCodes).toBeUndefined()
  })

  it('pictures deleted from history give up their codes the same way', () => {
    const s = useProjects.getState()
    const id = s.create('정리', {}, 'sort')
    s.addPicks(id, [{ id: 31, source: 'history' }, { id: 32, source: 'history' }])
    s.patchPick(id, 31, { character: '도윤', situation: '평상시', mark: 'kept' })
    s.patchPick(id, 32, { character: '도윤', situation: '미소', mark: 'kept' })
    s.assignPickCodes(id)
    s.forgetImages([31])
    const p = useProjects.getState().projects.find((x) => x.id === id)!
    expect(p.picks!.map((x) => [x.id, x.code])).toEqual([[32, '02']])
    expect(p.retiredCodes).toEqual([{ character: '도윤', code: '01', id: 31 }])
    s.remove(id)
  })

  it('survives saving and loading (normalizeProject keeps code and remote settings)', () => {
    let p = assignPickCodes(project([[1, '도윤', '평상시']]))
    p = { ...p, sortRemote: { pathTemplate: '{character}/{code}', folders: { 도윤: 'GM' } }, remote: { profileId: 'p1', policy: 'skip' } }
    const back = normalizeProject(JSON.parse(JSON.stringify(p)))
    expect(back.picks?.[0].code).toBe('01')
    expect(back.sortRemote?.folders).toEqual({ 도윤: 'GM' })
    expect(back.remote).toEqual({ profileId: 'p1', policy: 'skip' })
    const broken = normalizeProject({ ...JSON.parse(JSON.stringify(p)), sortRemote: 'x', remote: 5, retiredCodes: 'x' })
    expect(broken.sortRemote).toBeUndefined()
    expect(broken.remote).toBeUndefined()
    expect(broken.retiredCodes).toBeUndefined()
    const retired = normalizeProject(
      JSON.parse(JSON.stringify({ ...p, retiredCodes: [{ character: '도윤', code: '03', id: 7 }, { character: '', code: '04', id: 8 }, { code: '05' }, null] }))
    )
    expect(retired.retiredCodes).toEqual([{ character: '도윤', code: '03', id: 7 }])
    expect(duplicateProject(retired).retiredCodes).toBeUndefined()
  })
})
