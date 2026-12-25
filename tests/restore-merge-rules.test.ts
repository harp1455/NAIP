/// <reference types="node" />
/**
 * 합치기 복원의 규칙 — 같은 항목 알아보기(실행 상태·모양만 다른 값, 같은 .nais 두 번).
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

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

import { bytesSource, importNais3, memorySink, planRestore, readNaisArchive, writeNaipBackup, type BackupData } from '../src/backup'
import { stableNais3Id } from '../src/backup/nais3/import'
import type { BackupItem, DataSectionId } from '../src/backup/types'
import { applyRestorePlan, collectStoreData, normalizeBackupData, normalizeCharactersSection } from '../src/backup/stores'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { useCharacters } from '../src/stores/characters'

type Obj = Record<string, unknown>
const list = (plan: ReturnType<typeof planRestore>, section: DataSectionId, key: string): Obj[] => plan.sections[section]!.result[key] as Obj[]

const scene = (id: number, name: string, reserve: number, prompt = 'shower'): BackupItem => ({ id, name, folderId: null, prompt, negative: '', size: null, reserve })

describe('합치기: 실행 상태만 다른 항목은 같은 것 (예약 수·켜짐·캐시)', () => {
  it('예약 수만 다른 씬은 복제하지 않고 지금 예약을 그대로 둔다', () => {
    const plan = planRestore({ scenes: { folders: [], scenes: [scene(70, '샤워씬', 0)] } }, { scenes: { folders: [], scenes: [scene(70, '샤워씬', 10)] } }, { mode: 'merge' })
    expect(list(plan, 'scenes', 'scenes').map((s) => [s.id, s.name, s.reserve])).toEqual([[70, '샤워씬', 0]])
    expect(plan.sections.scenes!.stats).toMatchObject({ identical: 1, added: 0, renamed: 0, idConflicts: 0 })
    expect(plan.warnings).toEqual([])
  })

  it('내용이 다른 씬은 예전처럼 새 id 로 더하고, 함께 들어오는 예약을 알린다', () => {
    const plan = planRestore(
      { scenes: { folders: [], scenes: [scene(70, '샤워씬', 0)] } },
      { scenes: { folders: [], scenes: [scene(70, '샤워씬', 10, 'bath')] } },
      { mode: 'merge', newId: () => 900 }
    )
    expect(list(plan, 'scenes', 'scenes').map((s) => [s.id, s.name, s.reserve])).toEqual([
      [70, '샤워씬', 0],
      [900, '샤워씬 (2)', 10]
    ])
    expect(plan.warnings.join('\n')).toContain('씬 예약이 0장에서 10장으로 늘어납니다')
  })

  it('켜짐·인코딩 캐시·썸네일만 다른 바이브와 레퍼런스는 원본째 복제하지 않는다', () => {
    const vibe = { id: 5, name: '화풍', image: 'IMG', thumb: 'T1', strength: 0.6, infoExtracted: 1, enabled: false, encodings: { 'nai-diffusion-4-5-full|1': 'ENC' } }
    const ref = { id: 6, name: '얼굴', image: 'REF', thumb: 'T1', type: 'character', strength: 1, fidelity: 1, enabled: true }
    const plan = planRestore(
      { vibes: { vibes: [vibe] }, charRefs: { charRefs: [ref] } },
      { vibes: { vibes: [{ ...vibe, enabled: true, encodings: {}, thumb: 'T2' }] }, charRefs: { charRefs: [{ ...ref, enabled: false, thumb: 'T2' }] } },
      { mode: 'merge' }
    )
    expect(list(plan, 'vibes', 'vibes')).toEqual([vibe])
    expect(list(plan, 'charRefs', 'charRefs')).toEqual([ref])
    // 백업에만 있는 모델의 인코딩 캐시는 지금 바이브에 더한다 (다시 인코딩하면 2 Anlas) — 같은 모델은 지금 것
    const cached = planRestore(
      { vibes: { vibes: [vibe] } },
      { vibes: { vibes: [{ ...vibe, encodings: { 'nai-diffusion-4-5-full|1': 'OLD', 'nai-diffusion-4-5-curated|1': 'CUR' } }] } },
      { mode: 'merge' }
    )
    expect(list(cached, 'vibes', 'vibes')).toEqual([{ ...vibe, encodings: { 'nai-diffusion-4-5-full|1': 'ENC', 'nai-diffusion-4-5-curated|1': 'CUR' } }])
    expect(cached.sections.vibes!.stats).toMatchObject({ identical: 1, added: 0 })
    // 세기처럼 사용자가 정한 값이 다르면 여전히 다른 항목
    const strength = planRestore({ vibes: { vibes: [vibe] } }, { vibes: { vibes: [{ ...vibe, strength: 0.9 }] } }, { mode: 'merge' })
    expect(list(strength, 'vibes', 'vibes')).toHaveLength(2)
  })
})

describe('합치기: 같은 .nais 를 두 번 가져와도 두 배가 되지 않는다', () => {
  const fixture = (): Uint8Array => new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/nais3/workspace.nais', import.meta.url))))
  const open = async (): Promise<BackupData> => {
    const { data } = await importNais3(await readNaisArchive(bytesSource(fixture())), { stableIds: true })
    return normalizeBackupData(data)
  }

  it('행마다 늘 같은 id 라 두 번째 합치기는 모두 "같은 것"이고 씬 예약도 그대로다', async () => {
    const first = await open()
    const again = await open()
    // 컬렉션 항목은 그대로 같은 id (출연 슬롯은 옮길 때마다 새 id 지만 합치기는 지금 출연을 그대로 둔다)
    expect({ ...again, characters: { ...again.characters, slots: [] } }).toEqual({ ...first, characters: { ...first.characters, slots: [] } })
    const ids = (first.characters!.characters as Obj[]).map((c) => c.id as number)
    expect(ids.every((id) => id >= 2 ** 50 && Number.isSafeInteger(id))).toBe(true)
    // 다른 표의 같은 행 id 는 다른 id
    expect(stableNais3Id('character_folders', 1)).not.toBe(stableNais3Id('character_prompts', 1))

    const once = planRestore({}, first, { mode: 'merge' })
    const current: BackupData = {}
    for (const [id, s] of Object.entries(once.sections)) (current as Record<string, unknown>)[id] = s!.result
    current.characters = normalizeCharactersSection(current.characters) as BackupData['characters']
    const twice = planRestore(current, again, { mode: 'merge' })
    for (const id of ['presets', 'characters', 'fragments', 'scenes', 'vibes', 'charRefs'] as const) {
      expect([id, twice.sections[id]!.stats.added, twice.sections[id]!.stats.renamed]).toEqual([id, 0, 0])
      expect(twice.sections[id]!.result).toEqual(current[id])
    }
    expect(twice.warnings).toEqual([])
  })
})

describe('합치기: 에디터가 남긴 perBatch: false 로 캐릭터·출연 세트가 복제되지 않는다', () => {
  it('지금 기기에서 만든 백업을 바로 합치면 모두 "같은 것"', async () => {
    const { setStorageForTests } = await import('../src/storage')
    const app = await import('../src/backup/app')
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    const options = { allowDuplicates: false, scope: 'image' as const, perScene: false, autoCountTags: false }
    const group = { id: 3, kind: 'outfit' as const, name: '복장', mode: 'random' as const, fixedId: null, perBatch: false, items: [{ id: 4, label: '교복', prompt: 'uniform', weight: 1 }] }
    const doyun = { id: 1, name: '도윤', folderId: null, base: '1boy', additional: '', detail: '', negative: '', variations: [group] }
    const slot = { id: 9, enabled: true, mode: 'fixed' as const, charId: 1, candidates: [], chance: 50, wrap: true, center: null }
    useCharacters.setState({ folders: [], characters: [doyun], slots: [slot], options, castSets: [{ id: 8, name: '세트 A', slots: [slot], options, savedAt: 1 }] })

    const sink = memorySink()
    await writeNaipBackup(collectStoreData(), sink, { mode: 'light', appVersion: '0.18.0' })
    const src = await app.openRestoreSource({ name: 'mine.naipbackup', source: bytesSource(sink.bytes()) })
    const plan = await app.planFor(src, { mode: 'merge', sections: {}, history: 'skip', originals: false })
    expect(plan.sections.characters!.stats).toMatchObject({ added: 0, renamed: 0, idConflicts: 0 })
    applyRestorePlan(plan)
    expect(useCharacters.getState().characters.map((c) => c.name)).toEqual(['도윤'])
    expect(useCharacters.getState().castSets.map((c) => c.name)).toEqual(['세트 A'])
  })
})
