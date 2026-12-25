/// <reference types="node" />
/**
 * 복원이 설정·씬·조각·바이브·레퍼런스·프로젝트를 앱을 열 때와 같은 모양으로 넣는지 — 손으로 고친 백업의 형식이 틀린 칸과
 * 모르는 키는 넣지 않고(그 칸은 지금 값), 앱을 열 때 하는 정리(저장 이름 번호, 지난 저장 이름, 바이브 인코딩 칸)도 같이 한다.
 * 예전에는 백업 값을 검사 없이 스토어에 펼쳐(`as never`) 글자여야 할 칸에 숫자가 들어가도 그대로 저장됐다.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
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

import { planRestore } from '../src/backup'
import { applyRestorePlan, normalizeBackupData } from '../src/backup/stores'
import type { BackupData } from '../src/backup/types'
import { useProjects } from '../src/project/store'
import { useRefs } from '../src/stores/refs'
import { useScenes } from '../src/stores/scenes'
import { useSettings } from '../src/stores/settings'
import { sampleData } from './helpers/sample'

function restore(patch: Partial<Record<keyof BackupData, unknown>>): ReturnType<typeof applyRestorePlan> {
  const data = { ...sampleData(), ...patch } as unknown as BackupData
  return applyRestorePlan(planRestore({}, normalizeBackupData(data), { mode: 'overwrite' }))
}

beforeEach(() => {
  useSettings.setState({ delayMin: 1.1, delayMax: 1.3, autoSave: false, saveBase: 'char', nameCounters: {}, tagSource: 'both' })
})

describe('설정 섹션 복원', () => {
  it('형식이 틀린 칸은 지금 값을 두고, 모르는 키는 넣지 않는다', () => {
    restore({ settings: { delayMin: '3', delayMax: 2, autoSave: 'yes', tagSource: 5, junk: 1, streaming: false } })
    const s = useSettings.getState() as unknown as Record<string, unknown>
    expect(s.delayMin).toBe(1.1)
    expect(s.delayMax).toBe(2)
    expect(s.autoSave).toBe(false)
    expect(s.tagSource).toBe('both')
    expect(s.streaming).toBe(false)
    expect('junk' in s).toBe(false)
    expect(typeof s.patch).toBe('function')
  })

  it('앱을 열 때처럼 저장 이름 번호를 정리하고, 지난 저장 이름은 글이 아니면 없음으로', () => {
    restore({ saveFolders: { saveFolders: ['a'], saveFolder: 'a', nameCounters: { 'a/alice': 3, 'a/naip_20261128_185636042': 2, bad: 'x' }, saveBase: 42 } })
    const s = useSettings.getState()
    expect(s.nameCounters).toEqual({ 'a/alice': 3 })
    expect(s.saveBase).toBeNull()
    restore({ saveFolders: { saveFolders: ['a'], saveFolder: 'a', saveBase: null } })
    expect(useSettings.getState().saveBase).toBeNull()
    restore({ saveFolders: { saveFolders: ['a'], saveFolder: 'a', saveBase: '민호' } })
    expect(useSettings.getState().saveBase).toBe('민호')
  })
})

describe('그 밖의 섹션 복원', () => {
  it('씬 섹션의 모르는 키는 넣지 않는다 (목록은 그대로)', () => {
    const r = restore({ scenes: { ...sampleData().scenes, extra: { x: 1 } } })
    expect(r.applied).toContain('scenes')
    const s = useScenes.getState() as unknown as Record<string, unknown>
    expect('extra' in s).toBe(false)
    expect(useScenes.getState().scenes.map((x) => x.id)).toEqual([51, 52, 53])
  })

  it('바이브·레퍼런스는 그림·인코딩 칸이 늘 있다 (불러올 때처럼)', () => {
    restore({
      vibes: { vibes: [{ id: 91, name: 'v', strength: 0.5, infoExtracted: 1, enabled: true, image: 7 }] },
      charRefs: { charRefs: [{ id: 92, name: 'r', type: 'character', strength: 1, fidelity: 1, enabled: true }] }
    })
    const [v] = useRefs.getState().vibes
    expect(v).toMatchObject({ id: 91, image: '', encodings: {} })
    expect(() => v.encodings['nai-diffusion-4-5-full|1']).not.toThrow()
    expect(useRefs.getState().charRefs[0]).toMatchObject({ id: 92, image: '' })
  })

  it('프로젝트의 고른 프로젝트는 없음(null)으로도 되돌린다', () => {
    useProjects.setState({ activeId: 'gone' })
    restore({ projects: { projects: [], activeId: null, presets: [] } })
    expect(useProjects.getState().activeId).toBeNull()
  })

  it('복원 경로에 형식 검사를 건너뛰는 as never가 남지 않는다', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/backup/stores.ts', import.meta.url)), 'utf8')
    expect(src).not.toMatch(/as never/)
  })
})
