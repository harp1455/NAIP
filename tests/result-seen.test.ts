/**
 * 본 그림 기준 — 결과 줄·결과 탭 숫자가 "아직 안 본 그림"을 센다.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { unseenCount, useResultSeen } from '../src/stores/resultSeen'
import { projectImageIdSet } from '../src/project/imageUse'
import { createProject } from '../src/project/model'

const ids = (...xs: number[]): { id: number }[] => xs.map((id) => ({ id }))

beforeEach(() => useResultSeen.setState({ seenId: 1000 }))

describe('안 본 그림 수', () => {
  it('앱을 연 뒤에 나온 그림만 센다 (예전 히스토리 그림은 세지 않는다)', () => {
    expect(useResultSeen.getInitialState().seenId).toBeGreaterThan(Date.now() - 60_000)
    expect(unseenCount(ids(1003, 1002, 1001, 999, 500), 1000)).toBe(3)
  })
  it('그림이 없거나 모두 지웠으면 0', () => {
    expect(unseenCount([], 1000)).toBe(0)
    expect(unseenCount(ids(999), 1000)).toBe(0)
  })
  it('보면 그 그림까지 본 것으로 — 기준은 줄어들지 않는다', () => {
    useResultSeen.getState().markSeen(1002)
    expect(useResultSeen.getState().seenId).toBe(1002)
    useResultSeen.getState().markSeen(900)
    expect(useResultSeen.getState().seenId).toBe(1002)
    useResultSeen.getState().markSeen(undefined)
    expect(useResultSeen.getState().seenId).toBe(1002)
  })
})

describe('다른 곳에서 본 그림·프로젝트 그림', () => {
  it('크게 보기로 본 장만 뺀다 — 그보다 오래된 다른 장은 그대로 안 본 것', () => {
    useResultSeen.setState({ seenId: 1000, viewed: new Set() })
    useResultSeen.getState().markViewed(1002)
    const { seenId, viewed } = useResultSeen.getState()
    expect(seenId).toBe(1000)
    expect(unseenCount(ids(1003, 1002, 1001), seenId, (m) => viewed.has(m.id))).toBe(2)
    // 기준보다 오래된 장은 기억하지 않는다
    useResultSeen.getState().markViewed(900)
    expect(useResultSeen.getState().viewed.has(900)).toBe(false)
  })
  it('결과를 보면(기준이 올라가면) 그 아래의 본 장 기록은 거둔다', () => {
    useResultSeen.setState({ seenId: 1000, viewed: new Set([1001, 1005]) })
    useResultSeen.getState().markSeen(1003)
    expect([...useResultSeen.getState().viewed]).toEqual([1005])
  })
  it('프로젝트에 든 그림(생성한 조합·정리에 넣은 그림)은 프로젝트에서 본다 — 세지 않는다', () => {
    const p = createProject('정리', {}, 1, 'sort')
    const g = createProject('표정', {}, 1)
    const set = projectImageIdSet([
      { ...p, picks: [{ id: 1002, added: 1, source: 'file', mark: 'unreviewed' }] },
      { ...g, items: { k: { key: 'k', images: [{ id: 1003, ts: 1, mark: 'unreviewed' }], queued: 0, generating: 0, failed: 0 } } }
    ])
    expect([...set].sort()).toEqual([1002, 1003])
    expect(unseenCount(ids(1004, 1003, 1002, 1001), 1000, (m) => set.has(m.id))).toBe(2)
  })
})
