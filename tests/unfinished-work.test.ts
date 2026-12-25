/// <reference types="node" />
/**
 * 앱이 죽어 끝나지 못한 파일 쓰기(백업·ZIP)와 복원을 다음 실행에 알리기 — 실행은 모듈을 새로 읽어(vi.resetModules) 흉내 낸다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const ls = vi.hoisted(() => {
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
  return m
})

type Mod = typeof import('../src/lib/unfinished')

/** 새 실행 (앱을 다시 연 것) */
async function run(): Promise<Mod> {
  vi.resetModules()
  return import('../src/lib/unfinished')
}

beforeEach(() => {
  ls.clear()
})

describe('unfinished file writes and restores', () => {
  it('tells about a backup file the previous run never finished, once', async () => {
    const a = await run()
    a.noteWriting('naip-backup-2026-12-24.naipbackup')
    const done = a.noteWriting('도윤.zip')
    a.doneWriting(done)
    // 이번 실행에서 쓰는 중인 것은 알리지 않는다
    expect(a.takeLeftoverNotice()).toBeNull()
    const b = await run()
    const text = b.takeLeftoverNotice()
    expect(text).toContain('"naip-backup-2026-12-24.naipbackup"')
    expect(text).not.toContain('도윤.zip')
    expect(text).toContain('지우고 다시 만드세요')
    expect(b.takeLeftoverNotice()).toBeNull()
    expect(ls.has('naip-unfinished')).toBe(false)
  })

  it('keeps the unfinished restore for the backup screen until dismissed, but tells at start only once', async () => {
    const a = await run()
    a.noteRestoring('other.naipbackup', '2026-12-24T10:00:00.000Z')
    expect(a.leftoverRestore()).toBeNull()
    const b = await run()
    expect(b.takeLeftoverNotice()).toContain('지난 복원(other.naipbackup)이 끝나지 않았습니다')
    expect(b.leftoverRestore()).toMatchObject({ file: 'other.naipbackup', safetyAt: '2026-12-24T10:00:00.000Z' })
    const c = await run()
    expect(c.takeLeftoverNotice()).toBeNull()
    expect(c.leftoverRestore()).not.toBeNull()
    c.dismissLeftoverRestore()
    expect(c.leftoverRestore()).toBeNull()
  })

  it('a restore that ends in the same run (even with an error) leaves nothing behind', async () => {
    const a = await run()
    a.noteRestoring('x.naipbackup')
    a.doneRestoring()
    const b = await run()
    expect(b.takeLeftoverNotice()).toBeNull()
    expect(b.leftoverRestore()).toBeNull()
  })

  it('a finished restore in this run does not clear one left over from an earlier run', async () => {
    const a = await run()
    a.noteRestoring('old.naipbackup')
    const b = await run()
    b.doneRestoring()
    expect(b.leftoverRestore()).toMatchObject({ file: 'old.naipbackup' })
  })
})
