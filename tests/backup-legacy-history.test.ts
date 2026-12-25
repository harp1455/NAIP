/// <reference types="node" />
/**
 * 예전 히스토리 옮기기를 "나중에"로 미룬 채 백업할 때 — 그 장들은 예전 저장소에만 있어 백업에 들어가지 않으므로,
 * 히스토리를 담은 백업으로 치지 않는다 (히스토리 백업 알림이 꺼지지 않게).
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

import { recordedSections } from '../src/components/BackupSheet'
import { readLastBackup, recordBackup, resetLastBackupCache } from '../src/lib/lastBackup'

const FULL = ['settings', 'projects', 'history', 'historyOriginals'] as const

beforeEach(() => {
  localStorage.clear()
  resetLastBackupCache()
})

describe('backup with legacy history still waiting to be moved', () => {
  it('does not count as a history backup', () => {
    recordBackup('2026-12-01T00:00:00.000Z', 'full', recordedSections([...FULL], 0))
    recordBackup('2026-12-20T00:00:00.000Z', 'full', recordedSections([...FULL], 1800))
    expect(readLastBackup()).toMatchObject({
      at: '2026-12-20T00:00:00.000Z',
      projectsAt: '2026-12-20T00:00:00.000Z',
      historyAt: '2026-12-01T00:00:00.000Z'
    })
  })

  it('counts as usual once nothing is left to move', () => {
    expect(recordedSections([...FULL], 0)).toEqual([...FULL])
    expect(recordedSections([...FULL], 3)).toEqual(['settings', 'projects'])
  })
})
