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

import { planRestore, type BackupData } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'
import { expandMatrix } from '../src/project/matrix'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { useCharacters } from '../src/stores/characters'
import { useScenes } from '../src/stores/scenes'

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

afterEach(() => {
  ls.failKeys.clear()
})
