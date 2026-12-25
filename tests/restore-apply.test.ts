/// <reference types="node" />
/**
 * 복원 적용 — 스토어에 넣는 순간의 일: 이 기기의 대기열 장수를 지우지 않기, 저장 공간이 모자랄 때 섹션마다 멈추고 되돌리기,
 * 확인한 뒤 바뀐 지금 데이터(뒤에서 도는 내보내기 기록)를 지우지 않기, 복원 중 생성 막기, 합친 히스토리의 그림을
 * 다음 실행에 프로젝트로 끌어오지 않기.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어들이 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다. failKeys 의 키는 쓰기가 한도로 실패한다.
// zustand persist 기본 저장소는 window.localStorage 라 window 도 둔다 (캐릭터·장면 스토어도 실제로 저장하게)
const ls = vi.hoisted(() => {
  const m = new Map<string, string>()
  const failKeys = new Set<string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (failKeys.has(k)) {
        const e = new Error('The quota has been exceeded.')
        e.name = 'QuotaExceededError'
        throw e
      }
      m.set(k, String(v))
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).window = { localStorage: (globalThis as Record<string, unknown>).localStorage }
  return { m, failKeys }
})

import { bytesSource, historyExportPort, memorySink, planRestore, writeNaipBackup, type BackupData } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'
import type { HistoryMeta } from '../src/lib/db'
import { expandMatrix } from '../src/project/matrix'
import { ADOPT_FLOOR_KEY, adoptCutoff } from '../src/project/queue'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { restoreBlocker } from '../src/components/BackupSheet'
import { holdForRestore, isRestoring, RESTORING_NOTE } from '../src/lib/restoring'
import { setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createHistoryRepo } from '../src/storage/history-repo'
import { migrate } from '../src/storage/schema'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useCharacters } from '../src/stores/characters'
import { useGeneration } from '../src/stores/generation'
import { useScenes } from '../src/stores/scenes'
import { useSettings } from '../src/stores/settings'
import { useToast } from '../src/stores/toast'

/** 캐릭터 하나·표정 하나인 프로젝트를 만들고 그 조합 키를 돌려준다 */
function makeProject(name: string): { id: string; key: string } {
  const s = useProjects.getState()
  const id = s.create(name)
  s.addCharacter(id, { name: '도윤', libraryId: 7 })
  const axisId = s.addAxis(id, 'expression')!
  s.addValue(id, axisId, { label: '웃음', prompt: 'smile' })
  const project = useProjects.getState().projects.find((p) => p.id === id)!
  return { id, key: expandMatrix(project).combos[0].key }
}

const projectOf = (id: string): Project => useProjects.getState().projects.find((p) => p.id === id)!

beforeEach(() => {
  ls.failKeys.clear()
  useProjects.setState({ projects: [], activeId: null })
})

describe('restore keeps the queue counts of this device', () => {
  it('a merge restore keeps queued and generating counts of same-id projects (saved queue not picked yet)', () => {
    const { id, key } = makeProject('도윤 표정')
    // 앱을 열 때 loadResume 이 저장된 배치의 보내지 않은 장을 대기로 셌고, 한 장은 지금 그리는 중
    useProjects.getState().markQueued(id, [{ key, count: 4 }])
    useProjects.getState().markStarted(id, key)
    const other = JSON.parse(JSON.stringify({ ...projectOf(id), id: 'from-other-phone', name: '다른 폰' })) as Project
    const backup: BackupData = { projects: { projects: [projectOf(id), other], activeId: null } as never }
    const plan = planRestore(collectStoreData(), normalizeBackupData(backup), { mode: 'merge' })
    applyRestorePlan(plan)
    expect(projectOf(id).items[key]).toMatchObject({ queued: 3, generating: 1 })
    // 백업에서 새로 들어온 프로젝트는 이 기기의 대기열과 상관없다
    expect(projectOf('from-other-phone').items[key]).toMatchObject({ queued: 0, generating: 0 })
  })

  it('an overwrite restore keeps them too, even when the backup has no item for that combination', () => {
    const { id, key } = makeProject('도윤 표정')
    const empty = JSON.parse(JSON.stringify(projectOf(id))) as Project
    useProjects.getState().markQueued(id, [{ key, count: 12 }])
    const backup: BackupData = { projects: { projects: [{ ...empty, items: {} }], activeId: id } as never }
    applyRestorePlan(planRestore(collectStoreData(), normalizeBackupData(backup), { mode: 'overwrite' }))
    expect(projectOf(id).items[key]).toMatchObject({ key, images: [], queued: 12, generating: 0 })
  })
})

describe('restore when the app storage is full', () => {
  const char = (id: number, name: string) => ({ id, name, folderId: null, base: '', additional: '', detail: '', negative: '', variations: [] })
  const scene = (id: number, name: string) => ({ id, name, prompt: '', count: 1, reserve: 0 })

  it('a section whose save throws is rolled back, reported, and the later sections still go in', () => {
    useCharacters.setState({ characters: [char(1, 'Mine')] as never })
    useScenes.setState({ scenes: [] as never })
    const backup = normalizeBackupData({
      characters: { folders: [], characters: [char(2, 'Alice'), char(3, 'Bob')] } as never,
      scenes: { scenes: [scene(9, '해변')] } as never
    })
    ls.failKeys.add('naip-characters')
    const r = applyRestorePlan(planRestore(collectStoreData(), backup, { mode: 'overwrite' }))
    expect(r.failed).toEqual([{ section: 'characters', detail: '저장 공간 부족' }])
    expect(r.applied).toEqual(['scenes'])
    // 기기에 저장된 것(넣기 전)과 화면이 같다
    expect(useCharacters.getState().characters.map((c) => c.name)).toEqual(['Mine'])
    expect(useScenes.getState().scenes.map((s) => s.name)).toEqual(['해변'])
  })

  it('the project store (which swallows save errors) is reported as not restored instead of a false success', () => {
    makeProject('지금 것')
    const before = useProjects.getState().projects
    const other = JSON.parse(JSON.stringify({ ...before[0], id: 'other', name: '다른 폰' })) as Project
    ls.failKeys.add('naip-projects')
    const r = applyRestorePlan(planRestore(collectStoreData(), normalizeBackupData({ projects: { projects: [other], activeId: null } as never }), { mode: 'merge' }))
    expect(r.applied).toEqual([])
    expect(r.failed).toEqual([{ section: 'projects', detail: '저장 공간 부족' }])
    expect(useProjects.getState().projects.map((p) => p.name)).toEqual(['지금 것'])
    ls.failKeys.clear()
    // 저장이 되면 그대로 들어간다
    const ok = applyRestorePlan(planRestore(collectStoreData(), normalizeBackupData({ projects: { projects: [other], activeId: null } as never }), { mode: 'merge' }))
    expect(ok).toMatchObject({ applied: ['projects'], failed: [] })
    expect(JSON.parse(ls.m.get('naip-projects')!).state.projects.map((p: Project) => p.name)).toEqual(['지금 것', '다른 폰'])
  })
})

async function backupFile(data: BackupData) {
  const sink = memorySink()
  await writeNaipBackup(data, sink, { mode: 'light', appVersion: '0.18.0' })
  const app = await import('../src/backup/app')
  return { app, src: await app.openRestoreSource({ name: 'other.naipbackup', source: bytesSource(sink.bytes()) }) }
}

describe('restore applies to the data as it is when it starts, not when it was confirmed', () => {
  beforeEach(async () => {
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  })

  it('keeps export records written in the background between the confirm screen and the apply', async () => {
    const { id, key } = makeProject('도윤')
    const s = useProjects.getState()
    s.addImage(id, key, { id: 501, ts: 1, seed: 1, width: 832, height: 1216, mime: 'image/png' })
    s.setMarks(id, key, [501], 'adopted')
    const other = JSON.parse(JSON.stringify({ ...projectOf(id), id: 'other', name: '다른 폰', items: {} })) as Project
    const { app, src } = await backupFile({ projects: { projects: [other], activeId: null } as never })
    const choice = { mode: 'merge' as const, sections: {}, history: 'skip' as const, originals: false }
    const plan = await app.planFor(src, choice)
    // 확인 화면을 보는 동안 뒤에서 도는 갤러리 내보내기가 한 장을 내보냈다
    useProjects.getState().markExported(id, [{ key, imageId: 501, path: 'NAIP/도윤/A001.png', bytes: 10 }], { 'folder:NAIP/도윤': 1 }, { onDevice: true })
    const summary = await app.applyRestore(src, plan, { safety: false, choice })
    expect(summary.applied.map((a) => a.section)).toEqual(['projects'])
    // 결과 화면이 미리보기와 같은 주 목록 수를 쓰도록 목록마다의 수도 넘긴다
    expect(summary.applied[0].byList?.projects).toMatchObject({ added: 1 })
    expect(projectOf(id).items[key].images[0].exported).toMatchObject({ path: 'NAIP/도윤/A001.png' })
    expect(projectOf(id).exportCounters).toEqual({ 'folder:NAIP/도윤': 1 })
    expect(projectOf('other').name).toBe('다른 폰')
  })

  it('says so when the re-planned sections differ from what was confirmed', async () => {
    makeProject('지금 것')
    const { app, src } = await backupFile({ projects: { projects: [], activeId: null } as never })
    const choice = { mode: 'overwrite' as const, sections: {}, history: 'skip' as const, originals: false }
    const plan = await app.planFor(src, choice)
    makeProject('확인 뒤에 만든 것')
    const summary = await app.applyRestore(src, plan, { safety: false, choice })
    expect(summary.warnings.some((w) => w.includes('확인한 뒤 지금 데이터가 바뀌어') && w.includes('에셋 프로젝트'))).toBe(true)
  })

  it('reports a section it could not save in the summary', async () => {
    makeProject('지금 것')
    const other = JSON.parse(JSON.stringify({ ...projectOf(useProjects.getState().projects[0].id), id: 'other', name: '다른 폰' })) as Project
    const { app, src } = await backupFile({ projects: { projects: [other], activeId: null } as never })
    const choice = { mode: 'merge' as const, sections: {}, history: 'skip' as const, originals: false }
    const plan = await app.planFor(src, choice)
    ls.failKeys.add('naip-projects')
    const summary = await app.applyRestore(src, plan, { safety: false, choice })
    expect(summary.failed).toEqual(['projects'])
    expect(summary.applied).toEqual([])
    expect(summary.skipped).toContainEqual(expect.objectContaining({ section: 'projects', reason: '저장 공간 부족' }))
    expect(summary.warnings.some((w) => w.includes('저장 공간이 모자라'))).toBe(true)
  })
})

describe('no generation starts while a restore is being applied', () => {
  it('holds generation for the whole apply and releases it after', async () => {
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    const { app, src } = await backupFile({ scenes: { scenes: [] } as never })
    const choice = { mode: 'merge' as const, sections: {}, history: 'skip' as const, originals: false }
    const plan = await app.planFor(src, choice)
    const seen: boolean[] = []
    let marked = false
    await app.applyRestore(src, plan, {
      safety: false,
      choice,
      onPhase: (phase) => {
        seen.push(isRestoring())
        // 스토어를 바꾸기 시작한 뒤에는 "복원 중" 표시가 남아 있다 (앱이 죽으면 다음 실행에 알린다)
        if (phase === 'finish') marked = JSON.parse(ls.m.get('naip-unfinished') ?? '{}').restore?.file === 'other.naipbackup'
      }
    })
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(Boolean)).toBe(true)
    expect(isRestoring()).toBe(false)
    expect(marked).toBe(true)
    expect(ls.m.has('naip-unfinished')).toBe(false)
  })

  it('start and resume refuse with a note while held', async () => {
    useSettings.setState({ token: 'pst-test-token-not-real-0000' })
    const release = holdForRestore()
    try {
      await useGeneration.getState().start()
      expect(useGeneration.getState().running).toBe(false)
      expect(useToast.getState()).toMatchObject({ text: RESTORING_NOTE, error: true })
      useToast.getState().hide()
      await useGeneration.getState().resume([], false)
      expect(useToast.getState().text).toBe(RESTORING_NOTE)
      expect(await useGeneration.getState().enqueueBatches([{ id: 1, plan: [] } as never])).toBe(false)
    } finally {
      release()
    }
    expect(isRestoring()).toBe(false)
  })

  it('the restore screen is blocked while generating (also while the press is being checked), exporting or uploading', () => {
    const none = { generating: false, preparing: false, exporting: false, uploading: false }
    expect(restoreBlocker(none)).toBeNull()
    expect(restoreBlocker({ ...none, preparing: true })).toBe('생성 중에는 복원할 수 없습니다.')
    expect(restoreBlocker({ ...none, generating: true })).toBe('생성 중에는 복원할 수 없습니다.')
    expect(restoreBlocker({ ...none, exporting: true })).toContain('내보내기')
    expect(restoreBlocker({ ...none, uploading: true })).toContain('R2 올리기')
  })
})

describe('pictures merged in from another device are not pulled into a kept project on the next start', () => {
  const T = 1_700_000_000_000

  it('raises the adopt floor past the restored pictures, and the next start uses it', async () => {
    const { id, key } = makeProject('p1')
    // 다른 기기: 같은 프로젝트 id 로 분류된 그림 3장
    const driver = await createSqlJsDriver()
    await migrate(driver)
    const files = memoryFileStore()
    const repo = createHistoryRepo(driver, files)
    const png = new Uint8Array(64).map((_, i) => i)
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    for (let i = 1; i <= 3; i++) {
      const meta = { id: T + i, ts: T + i, thumb: '', width: 8, height: 8, seed: i, model: 'm', kind: 't2i', prompt: 'p', negative: '', mime: 'image/png', project: { projectId: id, key, coords: {} } }
      await repo.add(meta as unknown as HistoryMeta, new Blob([png as BlobPart], { type: 'image/png' }))
    }
    const sink = memorySink()
    await writeNaipBackup({}, sink, { mode: 'full', appVersion: '0.18.0', history: historyExportPort({ driver, files }) })
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    const app = await import('../src/backup/app')
    const src = await app.openRestoreSource({ name: 'other.naipbackup', source: bytesSource(sink.bytes()) })
    const choice = { mode: 'merge' as const, sections: {}, history: 'merge' as const, originals: true }
    const summary = await app.applyRestore(src, await app.planFor(src, choice), { safety: false, choice })
    expect(summary.history).toMatchObject({ added: 3 })
    expect(Number(ls.m.get(ADOPT_FLOOR_KEY))).toBeGreaterThanOrEqual(T + 3)
    // 이번 실행의 찾기는 앱을 연 때의 값을 쓴다 (늦게 돌아도 지난 실행에 빠진 그림을 놓치지 않게)
    useProjects.setState({ projects: [{ ...projectOf(id), createdAt: T - 1000 }] })
    expect(adoptCutoff()).toBe(T - 1001)
    // 다음 실행: 복원으로 들어온 그림보다 새 것만 찾는다
    vi.resetModules()
    const q = await import('../src/project/queue')
    const st = await import('../src/project/store')
    st.useProjects.setState({ projects: [{ ...projectOf(id), createdAt: T - 1000 }] })
    expect(q.adoptCutoff()).toBeGreaterThanOrEqual(T + 3)
  })
})

afterEach(() => {
  ls.failKeys.clear()
})
