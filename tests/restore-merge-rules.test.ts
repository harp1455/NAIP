/// <reference types="node" />
/**
 * 합치기 복원의 규칙 — 같은 항목 알아보기(실행 상태·모양만 다른 값, 같은 .nais 두 번), 조각 이름(<이름> 이 찾는 것),
 * 미리보기 수(주 목록 기준), 활성 프리셋·프로토콜 프리셋, 덮어쓰기+합치기에서 끊기는 연결 경고.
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

import { bytesSource, importNais3, memorySink, planRestore, previewRestore, readNaisArchive, writeNaipBackup, type BackupData } from '../src/backup'
import { stableNais3Id } from '../src/backup/nais3/import'
import type { BackupItem, DataSectionId } from '../src/backup/types'
import { applyRestorePlan, collectStoreData, normalizeBackupData, normalizeCharactersSection } from '../src/backup/stores'
import { confirmLine, removedGroups, sectionLine, summaryLine } from '../src/components/BackupSheet'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { useCharacters } from '../src/stores/characters'
import { fragmentSourceFrom, type FragFolder, type Fragment } from '../src/stores/fragments'
import { useProjects } from '../src/project/store'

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

describe('합치기: 조각 이름 — 지금 <이름> 이 백업 조각으로 바뀌지 않는다', () => {
  const lines = (plan: ReturnType<typeof planRestore>, path: string): string[] | null =>
    fragmentSourceFrom({ folders: list(plan, 'fragments', 'folders') as unknown as FragFolder[], fragments: list(plan, 'fragments', 'fragments') as unknown as Fragment[] }).getLines(path)

  it('다른 폴더에 같은 이름이 있으면 백업의 맨 조각 이름을 바꾸고 알린다', () => {
    const plan = planRestore(
      { fragments: { folders: [{ id: 1, name: 'A' }], fragments: [{ id: 10, name: 'hair', folderId: 1, content: 'black hair' }] } },
      { fragments: { folders: [], fragments: [{ id: 20, name: 'hair', folderId: null, content: 'blonde hair' }] } },
      { mode: 'merge' }
    )
    expect(list(plan, 'fragments', 'fragments').map((f) => f.name)).toEqual(['hair', 'hair (2)'])
    expect(lines(plan, 'hair')).toEqual(['black hair'])
    expect(lines(plan, 'a/hair')).toEqual(['black hair'])
    expect(lines(plan, 'hair (2)')).toEqual(['blonde hair'])
    expect(plan.sections.fragments!.notes.join('\n')).toContain('<hair> 는 지금 기기의 다른 조각으로 치환됩니다')
  })

  it('대소문자만 다른 이름도 겹친 것으로 본다', () => {
    const plan = planRestore(
      { fragments: { folders: [], fragments: [{ id: 10, name: 'Hair', folderId: null, content: 'black hair' }] } },
      { fragments: { folders: [], fragments: [{ id: 20, name: 'hair', folderId: null, content: 'blonde hair' }] } },
      { mode: 'merge' }
    )
    expect(list(plan, 'fragments', 'fragments').map((f) => f.name)).toEqual(['Hair', 'hair (2)'])
    expect(lines(plan, 'hair')).toEqual(['black hair'])
    expect(plan.sections.fragments!.stats.renamed).toBe(1)
  })

  it('빈 기기에 합치면 백업 그대로 (백업 안에서 겹치는 이름은 바꾸지 않는다)', () => {
    const backup = {
      folders: [{ id: 1, name: 'A' }],
      fragments: [
        { id: 10, name: 'hair', folderId: 1, content: 'black hair' },
        { id: 11, name: 'hair', folderId: null, content: 'blonde hair' }
      ]
    }
    const plan = planRestore({}, { fragments: backup }, { mode: 'merge' })
    expect(plan.sections.fragments!.result).toEqual(backup)
    expect(plan.sections.fragments!.notes).toEqual([])
  })
})

describe('합치기: 프롬프트·에셋 프로젝트의 그 밖의 값', () => {
  it('활성 프리셋이 없던(null) 지금 프롬프트에 백업의 활성 프리셋을 붙이지 않는다', () => {
    const plan = planRestore(
      { prompt: { base: 'mine, 1boy', activePresetId: null }, presets: { presets: [{ id: 7, name: '내 것', base: 'mine' }] } },
      { prompt: { base: 'theirs', activePresetId: 50 }, presets: { presets: [{ id: 50, name: 'Theirs', base: 'theirs' }] } },
      { mode: 'merge' }
    )
    expect(plan.sections.prompt!.result).toMatchObject({ base: 'mine, 1boy', activePresetId: null })
    // 덮어쓰기는 백업 것 그대로
    const over = planRestore({ prompt: { activePresetId: null }, presets: { presets: [] } }, { prompt: { activePresetId: 50 }, presets: { presets: [{ id: 50, name: 'Theirs' }] } }, { mode: 'overwrite' })
    expect(over.sections.prompt!.result.activePresetId).toBe(50)
  })

  it('백업의 프로토콜 프리셋도 더한다 (같은 id 는 지금 것)', () => {
    const preset = (id: string, name: string): Record<string, unknown> => ({ id, name, settings: {} })
    const plan = planRestore(
      { projects: { projects: [], protocolPresets: [preset('mine', '내 것')] } },
      { projects: { projects: [], protocolPresets: [preset('a', '크랙용'), preset('b', '바베용'), { ...preset('mine', '바뀐 이름') }] } },
      { mode: 'merge' }
    )
    expect(list(plan, 'projects', 'protocolPresets').map((p) => p.name)).toEqual(['내 것', '크랙용', '바베용'])
    useProjects.setState({ protocolPresets: [] })
    applyRestorePlan(plan)
    expect(useProjects.getState().protocolPresets.map((p) => p.name)).toEqual(['내 것', '크랙용', '바베용'])
    // 프로토콜 프리셋이 없는 예전 백업을 덮어써도 지금 것은 그대로라 "사라지는 것"으로 세지 않는다
    const old = planRestore({ projects: { projects: [], protocolPresets: [preset('mine', '내 것')] } }, { projects: { projects: [] } }, { mode: 'overwrite' })
    expect(old.sections.projects!.stats.removed).toBe(0)
  })
})

describe('미리보기 수는 주 목록 기준', () => {
  const folders = [
    { id: 1, name: 'a' },
    { id: 2, name: 'b' },
    { id: 3, name: 'c' }
  ]
  const char = (id: number, name: string): BackupItem => ({ id, name, folderId: 1, base: name, additional: '', detail: '', negative: '', variations: [] })

  it('같은 폴더 3개와 새 캐릭터 2명: 더할 것 2개, 같은 것 0개', () => {
    const preview = previewRestore({ characters: { folders, characters: [] } }, { characters: { folders, characters: [char(11, 'A'), char(12, 'B')] } })
    const ch = preview.find((p) => p.section === 'characters')!
    expect(ch).toMatchObject({ incoming: 2, current: 0, adds: 2, identical: 0, idConflicts: 0 })
    expect(sectionLine(ch, 'merge')).toBe('더할 것 2개')
    expect(ch.others.find((o) => o.label === '폴더')).toMatchObject({ incoming: 3, current: 3, adds: 0 })
  })

  it('덮어쓰기의 "사라지는 것"은 주 목록과 딸린 목록을 나눠 센다', () => {
    const preview = previewRestore({ characters: { folders, characters: [char(11, 'A')] } }, { characters: { folders: [], characters: [char(12, 'B')] } })
    const ch = preview.find((p) => p.section === 'characters')!
    expect(ch).toMatchObject({ removedOnOverwrite: 1, newItems: 1 })
    expect(sectionLine(ch, 'overwrite')).toBe('지금 1개 → 백업 1개 (사라지는 것 1개, 폴더 3개)')
  })

  it('프로젝트는 없고 변환·프로토콜 프리셋만 든 백업도 무엇이 더해지는지 보인다', () => {
    const incoming: BackupData = { projects: { projects: [], presets: [{ id: 'cv', name: '변환' }], protocolPresets: [{ id: 'pp', name: '크랙용', settings: {} }] } }
    const preview = previewRestore({ projects: { projects: [], presets: [], protocolPresets: [] } }, incoming)
    const pr = preview.find((p) => p.section === 'projects')!
    expect(pr).toMatchObject({ incoming: 0, current: 0, adds: 0 })
    expect(pr.others.map((o) => [o.label, o.incoming, o.adds])).toEqual([
      ['변환 프리셋', 1, 1],
      ['프로토콜 프리셋', 1, 1]
    ])
    expect(sectionLine(pr, 'merge')).toBe('변환 프리셋 1개·프로토콜 프리셋 1개도 더함')
  })

  describe('확인·결과 화면도 미리보기와 같은 수를 쓴다', () => {
    /** 미리보기 줄, 확인 화면 줄, 결과 화면 줄 (결과 화면의 항목은 계획의 섹션 수를 그대로 받는다 — app.ts applyRestoreHeld) */
    const lines = (cur: BackupData, inc: BackupData, mode: 'merge' | 'overwrite', id: DataSectionId = 'characters') => {
      const p = previewRestore(cur, inc).find((x) => x.section === id)!
      const s = planRestore(cur, inc, { mode }).sections[id]!
      return { preview: sectionLine(p, mode), confirm: confirmLine(id, s), summary: summaryLine(s), removed: removedGroups(id, s), notes: s.notes }
    }

    it('같은 폴더 3개와 새 캐릭터 2명: 세 화면 모두 2개 더함, 같은 것 없음', () => {
      const l = lines({ characters: { folders, characters: [] } }, { characters: { folders, characters: [char(11, 'A'), char(12, 'B')] } }, 'merge')
      expect(l.preview).toBe('더할 것 2개')
      // 예전: 확인 "2개 더함, 같은 것 3개" — 같은 폴더 3개를 같은 캐릭터로 셌다
      expect(l.confirm).toBe('2개 더함')
      expect(l.summary).toBe('합침 (2개 더함)')
    })

    it('새 폴더 1개와 새 캐릭터 2명: 폴더는 이름을 붙여 따로', () => {
      const l = lines(
        { characters: { folders: folders.slice(0, 2), characters: [] } },
        { characters: { folders, characters: [char(11, 'A'), char(12, 'B')] } },
        'merge'
      )
      expect(l.preview).toBe('더할 것 2개 · 폴더 1개도 더함')
      // 예전: 확인 "3개 더함"
      expect(l.confirm).toBe('2개 더함, 폴더 1개도 더함')
      expect(l.summary).toBe('합침 (2개 더함, 폴더 1개도 더함)')
    })

    it('덮어쓰기의 사라지는 것: 캐릭터와 폴더를 나눠 이름을 보인다', () => {
      const l = lines({ characters: { folders, characters: [char(11, 'A')] } }, { characters: { folders: [], characters: [char(12, 'B')] } }, 'overwrite')
      expect(l.preview).toBe('지금 1개 → 백업 1개 (사라지는 것 1개, 폴더 3개)')
      expect(l.confirm).toBe('지금 1개 → 백업 1개')
      // 예전: "사라지는 것 4개: A, a, b, c"
      expect(l.removed).toEqual([
        { label: null, names: ['A'] },
        { label: '폴더', names: ['a', 'b', 'c'] }
      ])
      expect(l.summary).toBe('덮어씀 (1개)')
    })

    it('변환·프로토콜 프리셋만 더하고 같은 id 의 프리셋은 지금 것을 유지', () => {
      const l = lines(
        { projects: { projects: [{ id: 'p', name: '지금' }], presets: [{ id: 'cv0', name: '지금 변환' }], protocolPresets: [] } },
        {
          projects: {
            projects: [{ id: 'p', name: '지금' }],
            presets: [{ id: 'cv0', name: '다른 폰 변환' }, { id: 'cv', name: '변환' }],
            protocolPresets: [{ id: 'pp', name: '크랙용', settings: {} }]
          }
        },
        'merge',
        'projects'
      )
      expect(l.preview).toBe('같은 것 1개 · 변환 프리셋 1개·프로토콜 프리셋 1개도 더함')
      expect(l.confirm).toBe('같은 것 1개, 변환 프리셋 1개·프로토콜 프리셋 1개도 더함')
      expect(l.summary).toBe('합침 (같은 것 1개, 변환 프리셋 1개·프로토콜 프리셋 1개도 더함)')
      expect(l.notes).toContain('에셋 프로젝트: 같은 id 가 이미 있는 변환 프리셋 1개는 지금 것을 유지합니다 (덮어쓰기를 고르면 백업 것으로 바뀝니다)')
    })
  })
})

describe('일부 덮어쓰기 + 일부 합치기: 끊기는 연결 경고', () => {
  const current = (): BackupData => ({
    characters: { folders: [], characters: [{ id: 1, name: 'A', folderId: null }] },
    // 999 는 복원 전에도 없는 캐릭터 — 복원 때문에 끊기는 것이 아니라 세지 않는다
    scenes: { folders: [], scenes: [{ ...scene(5, '씬', 0), cast: [1, 999] }] },
    projects: { projects: [{ id: 'p', name: '프로젝트', characters: [{ id: 'pc', libraryId: 1 }] }] }
  })
  const incoming = (): BackupData => ({
    characters: { folders: [], characters: [{ id: 2, name: 'B', folderId: null }] },
    scenes: { folders: [], scenes: [] },
    projects: { projects: [] }
  })

  it('합친 섹션에 남는 지금 항목이 덮어쓴 섹션에서 사라지는 것을 가리키면 알린다', () => {
    const merged = planRestore(current(), incoming(), { mode: 'selective', sections: { characters: 'overwrite', scenes: 'merge', projects: 'merge' } })
    const skipped = planRestore(current(), incoming(), { mode: 'selective', sections: { characters: 'overwrite' } })
    expect(merged.warnings).toEqual(skipped.warnings)
    expect(merged.warnings).toHaveLength(2)
    expect(merged.warnings[0]).toContain('지금 씬 중 1곳이')
    expect(merged.warnings[1]).toContain('지금 에셋 프로젝트 중 1곳이')
  })

  it('모두 합치면 경고가 없다 (복원 전부터 없던 대상을 가리키는 연결도 세지 않는다)', () => {
    expect(planRestore(current(), incoming(), { mode: 'merge' }).warnings).toEqual([])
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
