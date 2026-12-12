/**
 * 본 그림 기준 — 결과 줄·결과 탭 숫자가 "아직 안 본 그림"을 센다.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { unseenCount, useResultSeen } from '../src/stores/resultSeen'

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
