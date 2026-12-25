import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('project store when localStorage is full', () => {
  it('keeps working in memory and warns instead of throwing out of every action', async () => {
    const kept = new Map<string, string>()
    let full = false
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => {
        if (full) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
        kept.set(k, v)
      },
      removeItem: (k: string) => void kept.delete(k),
      clear: () => kept.clear(),
      key: () => null,
      length: 0
    })
    vi.resetModules()
    const { flushProjectsStorage, useProjects } = await import('../src/project/store')
    const { useToast } = await import('../src/stores/toast')
    const s = useProjects.getState()
    const id = s.create('큰 프로젝트')
    s.markQueued(id, [{ key: 'k', count: 2 }])
    flushProjectsStorage()
    full = true
    // 생성 대기열의 진행 알림(markStarted)·멈출 때 돌려주기(releaseQueued)가 오류로 대기열을 멈추게 하지 않는다
    // (쓰기는 모아서 한다 — 모은 것을 쓸 때도 오류를 던지지 않는다)
    expect(() => {
      useProjects.getState().markStarted(id, 'k')
      useProjects.getState().releaseQueued(id, 'k', 1)
      useProjects.getState().setRedo(id, 'k', true)
      flushProjectsStorage()
    }).not.toThrow()
    const item = useProjects.getState().projects[0].items.k
    expect(item).toMatchObject({ queued: 0, generating: 1, redo: true })
    expect(useToast.getState()).toMatchObject({ error: true, text: expect.stringContaining('저장하지 못했습니다') })
  })
})

describe('project store writes', () => {
  it('writes the projects once after a burst of changes instead of once per change', async () => {
    vi.useFakeTimers()
    try {
      const writes: string[] = []
      vi.stubGlobal('localStorage', {
        getItem: () => null,
        setItem: (k: string, v: string) => void writes.push(`${k}:${v.length}`),
        removeItem: () => {},
        clear: () => {},
        key: () => null,
        length: 0
      })
      vi.resetModules()
      const { useProjects, PROJECTS_WRITE_DELAY_MS, PROJECTS_WRITE_MAX_WAIT_MS } = await import('../src/project/store')
      const s = useProjects.getState()
      const id = s.create('묶어 쓰기')
      s.markQueued(id, [{ key: 'k', count: 3 }])
      for (let i = 0; i < 3; i++) {
        useProjects.getState().markStarted(id, 'k')
        useProjects.getState().addImage(id, 'k', { id: 10 + i, ts: 10 + i, seed: i, width: 8, height: 8, mime: 'image/png' })
      }
      expect(writes).toEqual([])
      vi.advanceTimersByTime(PROJECTS_WRITE_DELAY_MS)
      expect(writes).toHaveLength(1)

      // 바뀐 것이 없는 set(지운 그림이 어느 프로젝트에도 없음 — 보관 한도 정리)은 쓰지 않는다
      const before = useProjects.getState().projects
      useProjects.getState().forgetImages([999])
      expect(useProjects.getState().projects).toBe(before)
      useProjects.getState().setMarks(id, 'nope', [1], 'adopted')
      vi.advanceTimersByTime(PROJECTS_WRITE_MAX_WAIT_MS * 2)
      expect(writes).toHaveLength(1)

      // 쉬지 않고 바뀌어도(내보내기 기록) 최대 대기 시간마다 한 번은 쓴다
      for (let t = 0; t < PROJECTS_WRITE_MAX_WAIT_MS * 3; t += 100) {
        useProjects.getState().setRedo(id, 'k', t % 200 === 0)
        vi.advanceTimersByTime(100)
      }
      expect(writes.length).toBeGreaterThanOrEqual(3)
      expect(writes.length).toBeLessThanOrEqual(5)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a change that is not written yet when the store reloads', async () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
      clear: () => kept.clear(),
      key: () => null,
      length: 0
    })
    vi.resetModules()
    const { flushProjectsStorage, useProjects } = await import('../src/project/store')
    const id = useProjects.getState().create('다시 읽기')
    expect(kept.size).toBe(0)
    await useProjects.persist.rehydrate()
    expect(useProjects.getState().projects.map((p) => p.id)).toEqual([id])
    flushProjectsStorage()
    expect(JSON.parse(kept.get('naip-projects')!).state.projects[0].name).toBe('다시 읽기')
  })
})
