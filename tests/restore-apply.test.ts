/// <reference types="node" />
/**
 * 복원 적용 — 스토어에 넣는 순간의 일: 이 기기의 대기열 장수를 지우지 않기, 저장 공간이 모자랄 때 섹션마다 멈추고 되돌리기,
 * 확인한 뒤 바뀐 지금 데이터(뒤에서 도는 내보내기 기록)를 지우지 않기, 복원 중 생성 막기, 합친 히스토리의 그림을
 * 다음 실행에 프로젝트로 끌어오지 않기.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어들이 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다. failKeys 의 키는 쓰기가 한도로 실패한다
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
  return { m, failKeys }
})

import { planRestore, type BackupData } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'
import { expandMatrix } from '../src/project/matrix'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'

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

afterEach(() => {
  ls.failKeys.clear()
})
