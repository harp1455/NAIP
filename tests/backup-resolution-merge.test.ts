/// <reference types="node" />
/**
 * 0.14 C4 — 앱 설정을 "합치기"로 복원할 때 해상도 목록(내 해상도·숨긴 기본 해상도)을 짝으로 합친다.
 * 예전에는 지금 내 해상도는 그대로 두고(백업의 크기는 버리고) 비어 있던 숨김만 백업 것(기본 11개 모두)으로 채워,
 * 고르는 칸이 지금 내 해상도 하나로 줄었다. 백업 파일을 실제로 쓰고 다시 읽는 길(writeNaipBackup → openNaipBackup →
 * normalizeBackupData → planRestore → applyRestorePlan)로 확인한다.
 * 그리고 '히스토리를 담은 백업: 없음' 줄은 히스토리가 한 장도 없으면 보이지 않는다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어들이 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다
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

import { bytesSource, memorySink, openNaipBackup, planRestore, writeNaipBackup, type BackupData } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'
import { lastBackupLines } from '../src/lib/lastBackup'
import { quickSaveOptions } from '../src/lib/save'
import { BUILTIN_RESOLUTIONS, MAX_USER_RESOLUTIONS, resolutionGroups, type UserResolution } from '../src/nai/resolutionList'
import { useSettings } from '../src/stores/settings'

const ALL = BUILTIN_RESOLUTIONS.map((r) => r.key)
const shown = (): string[] => resolutionGroups(useSettings.getState()).flatMap((g) => g.items.map((o) => o.key))

/** 지금 스토어를 백업 파일로 쓰고 다시 읽는다 (다른 휴대폰에서 만든 백업) */
async function backupOf(prefs: { resolutions: UserResolution[]; hidden: string[] }): Promise<BackupData> {
  useSettings.setState({ resolutions: prefs.resolutions, hiddenResolutions: [] })
  for (const k of prefs.hidden) {
    const r = useSettings.getState().setResolutionHidden(k, true)
    expect(r.ok).toBe(true)
  }
  const sink = memorySink()
  await writeNaipBackup(collectStoreData(), sink, { mode: 'light', appVersion: '0.14.0', createdAt: '2026-11-28T00:00:00.000Z' })
  const reader = await openNaipBackup(bytesSource(sink.bytes()))
  const { data } = await reader.readData()
  return normalizeBackupData(data)
}

function restore(incoming: BackupData, mode: 'merge' | 'overwrite'): string[] {
  const plan = planRestore(collectStoreData(), incoming, { mode })
  applyRestorePlan(plan)
  return plan.sections.settings?.notes ?? []
}

beforeEach(() => {
  useSettings.setState({ resolutions: [], hiddenResolutions: [] })
})

describe('합치기: 해상도 목록은 줄지 않는다 (C4)', () => {
  it('백업 휴대폰이 기본 11개를 모두 숨겼어도 지금 보이는 크기는 그대로, 백업의 내 해상도는 더한다', async () => {
    const incoming = await backupOf({ resolutions: [{ name: 'phone', width: 768, height: 1344 }], hidden: ALL })
    expect((incoming.settings as { hiddenResolutions: string[] }).hiddenResolutions).toHaveLength(ALL.length)
    // 이 휴대폰: 내 해상도 704×1408, 숨긴 것 없음
    useSettings.setState({ resolutions: [{ width: 704, height: 1408 }], hiddenResolutions: [] })
    const before = shown()
    const notes = restore(incoming, 'merge')
    const s = useSettings.getState()
    expect(s.resolutions).toEqual([{ width: 704, height: 1408 }, { name: 'phone', width: 768, height: 1344 }])
    expect(s.hiddenResolutions).toEqual([])
    expect(shown()).toEqual([...before, '768x1344'])
    expect(shown()).toHaveLength(ALL.length + 2)
    // 지금 숨김을 지켰다고 알린다 (덮어쓰기를 고르면 백업 값)
    expect(notes.join(' ')).toContain('지금 값을 유지한 항목')
  })

  it('지금 내 해상도가 비어 있어도 백업의 숨김으로 기본 해상도를 가리지 않는다', async () => {
    const incoming = await backupOf({ resolutions: [{ width: 768, height: 1344 }], hidden: ALL })
    useSettings.setState({ resolutions: [], hiddenResolutions: [] })
    restore(incoming, 'merge')
    expect(useSettings.getState().resolutions).toEqual([{ width: 768, height: 1344 }])
    expect(shown()).toHaveLength(ALL.length + 1)
  })

  it('지금 숨긴 것은 그대로 숨기고, 같은 크기는 한 번만 (지금 이름 그대로)', async () => {
    const incoming = await backupOf({
      resolutions: [
        { name: '백업 이름', width: 704, height: 1408 },
        { width: 960, height: 1536 }
      ],
      hidden: ALL.slice(0, 3)
    })
    useSettings.setState({ resolutions: [{ name: '내 이름', width: 704, height: 1408 }], hiddenResolutions: [ALL[5]] })
    const before = shown()
    restore(incoming, 'merge')
    const s = useSettings.getState()
    expect(s.resolutions).toEqual([
      { name: '내 이름', width: 704, height: 1408 },
      { width: 960, height: 1536 }
    ])
    expect(s.hiddenResolutions).toEqual([ALL[5]])
    for (const k of before) expect(shown()).toContain(k)
  })

  it('합쳐도 내 해상도는 50개까지 (지금 것 먼저) — 못 넣은 수를 알린다', async () => {
    const mine = Array.from({ length: MAX_USER_RESOLUTIONS - 1 }, (_, i) => ({ width: 512 + 64 * (i % 10), height: 512 + 64 * Math.floor(i / 10) }))
    const incoming = await backupOf({
      resolutions: [
        { width: 1216, height: 640 },
        { width: 1280, height: 640 },
        { width: 1344, height: 640 }
      ],
      hidden: []
    })
    useSettings.setState({ resolutions: mine, hiddenResolutions: [] })
    const notes = restore(incoming, 'merge')
    const s = useSettings.getState()
    expect(s.resolutions).toHaveLength(MAX_USER_RESOLUTIONS)
    expect(s.resolutions.slice(0, mine.length)).toEqual(mine)
    expect(s.resolutions[mine.length]).toEqual({ width: 1216, height: 640 })
    expect(notes.join(' ')).toContain('백업의 해상도 2개는 더하지 않습니다')
  })

  it('해상도 목록이 없는 예전 백업은 지금 목록을 건드리지 않는다', async () => {
    const incoming = await backupOf({ resolutions: [], hidden: [] })
    const old = { ...(incoming.settings as Record<string, unknown>) }
    delete old.resolutions
    delete old.hiddenResolutions
    useSettings.setState({ resolutions: [{ width: 704, height: 1408 }], hiddenResolutions: [ALL[0]] })
    restore({ ...incoming, settings: old } as BackupData, 'merge')
    expect(useSettings.getState().resolutions).toEqual([{ width: 704, height: 1408 }])
    expect(useSettings.getState().hiddenResolutions).toEqual([ALL[0]])
  })

  it('덮어쓰기는 백업 그대로 (그 휴대폰의 목록) — 고르는 칸은 비지 않는다', async () => {
    const incoming = await backupOf({ resolutions: [{ width: 768, height: 1344 }], hidden: ALL })
    useSettings.setState({ resolutions: [{ width: 704, height: 1408 }], hiddenResolutions: [] })
    restore(incoming, 'overwrite')
    expect(useSettings.getState().resolutions).toEqual([{ width: 768, height: 1344 }])
    expect(shown()).toEqual(['768x1344'])
  })
})

describe('합치기: 바로 저장 이름(saveBase)은 이 기기 것 그대로 (C4)', () => {
  /** 다른 휴대폰: 저장 창에서 'otherphone' 이름으로 저장한 적이 있다 */
  async function otherPhone(): Promise<BackupData> {
    useSettings.setState({ saveBase: 'otherphone', saveFolder: '', stripMeta: true })
    return backupOf({ resolutions: [], hidden: [] })
  }

  it('이 기기에서 저장 창으로 저장한 적이 없으면(null) 합쳐도 null — 첫 바로 저장은 저장 창을 연다', async () => {
    const incoming = await otherPhone()
    expect((incoming.settings as { saveBase: unknown }).saveBase).toBe('otherphone')
    useSettings.setState({ saveBase: null, saveFolder: '', stripMeta: false })
    const notes = restore(incoming, 'merge')
    expect(useSettings.getState().saveBase).toBeNull()
    expect(quickSaveOptions()).toBeNull()
    expect(notes.join(' ')).toContain('지금 값을 유지한 항목')
  })

  it('이 기기의 이름이 있으면 그것 그대로', async () => {
    const incoming = await otherPhone()
    useSettings.setState({ saveBase: 'mine' })
    restore(incoming, 'merge')
    expect(useSettings.getState().saveBase).toBe('mine')
  })

  it('덮어쓰기는 백업 것 (그 휴대폰의 이름)', async () => {
    const incoming = await otherPhone()
    useSettings.setState({ saveBase: null })
    restore(incoming, 'overwrite')
    expect(useSettings.getState().saveBase).toBe('otherphone')
  })

  it('saveBase 가 없는 예전 백업은 지금 값을 건드리지 않는다', async () => {
    const incoming = await otherPhone()
    const old = { ...(incoming.settings as Record<string, unknown>) }
    delete old.saveBase
    useSettings.setState({ saveBase: 'mine' })
    const notes = restore({ ...incoming, settings: old } as BackupData, 'merge')
    expect(useSettings.getState().saveBase).toBe('mine')
    expect(notes.join(' ')).not.toContain('지금 값을 유지한 항목')
  })

  it('다른 설정값은 예전처럼 비어 있을 때만 백업 것으로 채운다 (saveBase 만 예외)', () => {
    const plan = planRestore(
      { settings: { saveBase: null, otherNull: null, otherList: [], kept: 1 } } as unknown as BackupData,
      { settings: { saveBase: 'otherphone', otherNull: 'b', otherList: ['x'], kept: 2 } } as unknown as BackupData,
      { mode: 'merge' }
    )
    expect(plan.sections.settings?.result).toEqual({ saveBase: null, otherNull: 'b', otherList: ['x'], kept: 1 })
  })
})

describe('마지막 백업 줄: 담을 히스토리가 없으면 "히스토리를 담은 백업: 없음"을 보이지 않는다', () => {
  const now = new Date(2026, 10, 29, 15, 0)
  const at = new Date(2026, 10, 29, 9, 0).toISOString()

  it('히스토리 0장이면 첫 줄만', () => {
    expect(lastBackupLines({ at, mode: 'light' }, now, 0)).toEqual(['마지막 백업: 11월 29일 (오늘) · 가벼운 백업'])
    expect(lastBackupLines({ at, mode: 'light', historyAt: new Date(2026, 10, 2).toISOString() }, now, 0)).toEqual([
      '마지막 백업: 11월 29일 (오늘) · 가벼운 백업'
    ])
  })

  it('히스토리가 있거나 장수를 모르면 그대로 알린다', () => {
    expect(lastBackupLines({ at, mode: 'light' }, now, 3)).toEqual(['마지막 백업: 11월 29일 (오늘) · 가벼운 백업', '히스토리를 담은 백업: 없음'])
    expect(lastBackupLines({ at, mode: 'light' }, now)).toEqual(['마지막 백업: 11월 29일 (오늘) · 가벼운 백업', '히스토리를 담은 백업: 없음'])
    expect(lastBackupLines({}, now, 0)).toEqual(['아직 백업하지 않았습니다'])
  })
})
