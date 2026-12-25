/**
 * "뽑아 둔 그림 정리" 방식 — 작업 방식 모델, 그림 넣기·선별, 이름 짓기("캐릭터이름_상황.png")·겹친 이름·금지 문자, 백업 보존.
 */
import { describe, expect, it } from 'vitest'
import { createProject, duplicateProject, normalizeProject } from '../src/project/model'
import {
  addPicks,
  clashNotice,
  cleanNamePart,
  missingName,
  nameSuggestions,
  patchPick,
  pickCounts,
  planSortExport,
  projectMode,
  removePicks,
  sortFolderName
} from '../src/project/sort'
import { forgetAllProjectImages, projectKeptImageIds, useProjects } from '../src/project/store'
import { collectStoreData, normalizeBackupData } from '../src/backup/stores'
import type { Project } from '../src/project/types'

function sortProject(name = '정리'): Project {
  return createProject(name, {}, 1000, 'sort')
}

function named(p: Project, list: { id: number; c?: string; s?: string; mark?: 'kept' | 'dropped'; mime?: string }[]): Project {
  let x = addPicks(p, list.map((l) => ({ id: l.id, source: 'history' as const, ...(l.mime ? { mime: l.mime } : {}) })), 2000).project
  for (const l of list) x = patchPick(x, l.id, { mark: l.mark ?? 'kept', ...(l.c !== undefined ? { character: l.c } : {}), ...(l.s !== undefined ? { situation: l.s } : {}) })
  return x
}

describe('작업 방식', () => {
  it('예전 프로젝트(mode 없음)는 생성해서 고르기, 새 방식은 sort로 만든다', () => {
    const old = createProject('예전')
    expect(old.mode).toBeUndefined()
    expect(projectMode(old)).toBe('generate')
    const p = sortProject()
    expect(projectMode(p)).toBe('sort')
    expect(p.picks).toEqual([])
    expect(projectMode({ mode: 'weird' as never })).toBe('generate')
  })

  it('normalizeProject는 방식·넣은 그림을 지키고 망가진 항목만 뺀다', () => {
    const raw = {
      ...sortProject(),
      picks: [
        { id: 1, mark: 'kept', character: '유나', situation: '웃음', source: 'file', fileName: 'a.png', hash: 'h1', exported: { path: 'x/유나_웃음.png', at: 5 } },
        { id: 1, mark: 'dropped' },
        null,
        { id: 'x' },
        { id: 2, mark: 'nope', character: 3 }
      ]
    } as unknown as Project
    const p = normalizeProject(raw)
    expect(p.mode).toBe('sort')
    expect(p.picks).toHaveLength(2)
    expect(p.picks![0]).toMatchObject({ id: 1, mark: 'kept', character: '유나', situation: '웃음', source: 'file', hash: 'h1', exported: { path: 'x/유나_웃음.png', at: 5 } })
    expect(p.picks![1]).toEqual({ id: 2, added: 0, source: 'history', mark: 'unreviewed' })
    // 예전 프로젝트에는 picks가 생기지 않는다
    expect(normalizeProject(createProject('g')).picks).toBeUndefined()
  })

  it('복제는 설정만 — 넣은 그림은 비운다', () => {
    const p = named(sortProject(), [{ id: 1, c: 'a', s: 'b' }])
    const d = duplicateProject(p)
    expect(d.mode).toBe('sort')
    expect(d.picks).toEqual([])
  })
})

describe('그림 넣기 · 선별', () => {
  it('같은 그림(같은 id, 같은 파일 내용)은 건너뛰고 캐릭터 이름을 미리 채운다', () => {
    let r = addPicks(sortProject(), [
      { id: 1, source: 'history', character: ' 유나 ' },
      { id: 2, source: 'history' },
      { id: 1, source: 'history' },
      { id: 3, source: 'file', hash: 'abc', fileName: 'x.png' },
      { id: 4, source: 'file', hash: 'abc', fileName: 'y.png' }
    ])
    expect(r.added).toBe(3)
    expect(r.duplicates).toBe(2)
    expect(r.project.picks![0]).toMatchObject({ id: 1, character: '유나', mark: 'unreviewed' })
    r = addPicks(r.project, [{ id: 2, source: 'history' }, { id: 9, source: 'file', hash: 'abc' }])
    expect(r.added).toBe(0)
    expect(r.duplicates).toBe(2)
  })

  it('이름은 앞뒤 공백을 떼고 비우면 지운다, 이름 빠진 남김을 센다', () => {
    let p = named(sortProject(), [{ id: 1, c: '유나', s: '' }, { id: 2, c: ' 미나 ', s: ' 잠옷 ' }, { id: 3, mark: 'dropped' }])
    expect(p.picks![1]).toMatchObject({ character: '미나', situation: '잠옷' })
    expect(missingName(p.picks![0])).toBe(true)
    expect(missingName(p.picks![2])).toBe(false)
    expect(pickCounts(p)).toEqual({ total: 3, unreviewed: 0, kept: 2, dropped: 1, missing: 1, ready: 1 })
    p = patchPick(p, 2, { character: '   ' })
    expect(p.picks![1].character).toBeUndefined()
    const same = patchPick(p, 2, { situation: '잠옷' })
    expect(same).toBe(p)
    expect(removePicks(p, [3]).picks!.map((x) => x.id)).toEqual([1, 2])
  })

  it('이름 칩 — 이 프로젝트에서 많이 쓴 이름 먼저, 그다음 라이브러리 이름', () => {
    const p = named(sortProject(), [{ id: 1, c: '미나', s: '웃음' }, { id: 2, c: '유나', s: '웃음' }, { id: 3, c: '유나', s: '울음' }])
    const s = nameSuggestions(p, ['하루', '유나'])
    expect(s.characters).toEqual(['유나', '미나', '하루'])
    expect(s.situations).toEqual(['웃음', '울음'])
  })
})

describe('내보내기 이름', () => {
  it('남김이고 두 이름이 다 있는 것만, 넣은 순서대로 "캐릭터_상황.png"', () => {
    const p = named(sortProject('봄 세트'), [
      { id: 1, c: '유나', s: '웃음' },
      { id: 2, c: '유나', s: '' },
      { id: 3, c: '미나', s: '교실', mark: 'dropped' },
      { id: 4, c: '미나', s: '교실', mime: 'image/jpeg' }
    ])
    const withUnreviewed = addPicks(p, [{ id: 5, source: 'history' }]).project
    const plan = planSortExport(withUnreviewed)
    expect(plan.folder).toBe('봄 세트')
    // 변환 프리셋이 없으면 원본 형식 그대로 (JPG는 .jpg), 메타데이터 지우기·PNG 프리셋이면 모두 .png
    expect(plan.entries.map((e) => e.path)).toEqual(['봄 세트/유나_웃음.png', '봄 세트/미나_교실.jpg'])
    expect(plan.entries.map((e) => e.convert)).toEqual([false, false])
    expect(planSortExport(withUnreviewed, { ext: 'png' }).entries.map((e) => [e.path, e.convert])).toEqual([
      ['봄 세트/유나_웃음.png', false],
      ['봄 세트/미나_교실.png', true]
    ])
    expect(plan.skipped).toEqual({ unreviewed: 1, dropped: 1, missing: 1 })
  })

  it('같은 이름은 _2, _3 (대소문자 무시) — 겹친 이름을 미리 알린다', () => {
    const p = named(sortProject('x'), [
      { id: 1, c: 'Yuna', s: 'smile' },
      { id: 2, c: 'yuna', s: 'SMILE' },
      { id: 3, c: 'Yuna', s: 'smile' },
      { id: 4, c: 'Yuna', s: 'cry' }
    ])
    const plan = planSortExport(p)
    expect(plan.entries.map((e) => e.fileName)).toEqual(['Yuna_smile.png', 'yuna_SMILE_2.png', 'Yuna_smile_3.png', 'Yuna_cry.png'])
    expect(plan.entries.map((e) => e.renamed)).toEqual([false, true, true, false])
    expect(plan.clashes).toEqual([{ base: 'Yuna_smile', count: 3 }])
    expect(clashNotice(plan)).toContain('_2, _3')
    expect(clashNotice(planSortExport(named(sortProject(), [{ id: 1, c: 'a', s: 'b' }])))).toBeNull()
  })

  it('파일 이름에 쓸 수 없는 글자는 _로, 폴더 이름도 정리한다', () => {
    expect(cleanNamePart(' 유나/미나:*? ')).toBe('유나_미나___')
    expect(cleanNamePart('a​b')).toBe('ab')
    const p = named({ ...sortProject('봄/세트'), sortFolder: '  ' }, [{ id: 1, c: 'a<b>', s: 'c|d' }])
    expect(sortFolderName(p)).toBe('봄_세트')
    const plan = planSortExport(p, { folder: 'out:1' })
    expect(plan.entries[0].path).toBe('out_1/a_b__c_d.png')
    expect(sortFolderName({ name: '이름', sortFolder: '새 폴더' })).toBe('새 폴더')
  })

  it('기기에 있는 같은 이름은 피하고, 그 그림이 지난번에 쓴 파일이면 다시 쓴다', () => {
    let p = named(sortProject('f'), [{ id: 1, c: 'a', s: 'b' }, { id: 2, c: 'a', s: 'c' }])
    p = { ...p, picks: p.picks!.map((x) => (x.id === 1 ? { ...x, exported: { path: 'f/a_b.png', at: 1 } } : x)) }
    const plan = planSortExport(p, { existing: ['f/a_b.png', 'F/A_C.png'] })
    expect(plan.entries.map((e) => [e.path, e.own, e.renamed])).toEqual([
      ['f/a_b.png', true, false],
      ['f/a_c_2.png', false, true]
    ])
    expect(clashNotice(plan)).toContain('기기에 있는 파일')
  })
})

describe('저장소 · 백업', () => {
  it('방식 바꾸기, 넣은 그림 보관 한도 보호, 히스토리에서 지운 그림 빼기', () => {
    const s = useProjects.getState()
    const id = s.create('정리', {}, 'sort')
    expect(projectMode(useProjects.getState().projects.find((p) => p.id === id)!)).toBe('sort')
    expect(s.addPicks(id, [{ id: 11, source: 'history' }, { id: 12, source: 'history' }, { id: 13, source: 'history' }])).toEqual({ added: 3, duplicates: 0 })
    s.patchPick(id, 12, { mark: 'dropped' })
    const keep = projectKeptImageIds()
    expect(keep.has(11)).toBe(true)
    expect(keep.has(12)).toBe(false)
    s.markPicksExported(id, [{ id: 12, path: 'x/a_b.png' }])
    expect(projectKeptImageIds().has(12)).toBe(true)
    s.forgetImages([11])
    expect(useProjects.getState().projects.find((p) => p.id === id)!.picks!.map((x) => x.id)).toEqual([12, 13])
    // 방식을 바꿔도 넣은 그림은 그대로
    s.setMode(id, 'generate')
    const g = useProjects.getState().projects.find((p) => p.id === id)!
    expect(projectMode(g)).toBe('generate')
    expect(g.picks).toHaveLength(2)
    s.setMode(id, 'sort')

    // 백업에 그대로 담기고 다시 읽어도 남는다
    const data = normalizeBackupData(JSON.parse(JSON.stringify(collectStoreData())))
    const backed = (data.projects as unknown as { projects: Project[] }).projects.find((p) => p.id === id)!
    const restored = normalizeProject(backed)
    expect(restored.mode).toBe('sort')
    expect(restored.picks!.map((x) => [x.id, x.mark])).toEqual([
      [12, 'dropped'],
      [13, 'unreviewed']
    ])
    forgetAllProjectImages()
    expect(useProjects.getState().projects.find((p) => p.id === id)!.picks).toEqual([])
  })

  it('NAIS3 내보내기는 이 프로젝트도 NAIP 전용 데이터로 알리고 오류 없이 넘어간다', async () => {
    const { naipToNais3 } = await import('../src/backup/nais3/export')
    const p = named(sortProject('정리'), [{ id: 1, c: '유나', s: '웃음' }])
    const plan = naipToNais3({ projects: { projects: [p], activeId: null, presets: [] } } as never)
    expect(plan.lost.some((l) => /NAIP 전용/.test(JSON.stringify(l)) && /프로젝트/.test(JSON.stringify(l)))).toBe(true)
    expect(JSON.stringify(plan.output.tables)).not.toContain('유나')
  })
})

describe('ZIP로 내보낸 경로', () => {
  it('ZIP 안 경로는 기기의 같은 이름 파일을 자기 것으로 보지 않는다 (덮어쓰지 않고 _2), 갤러리로 쓴 것은 자기 것', async () => {
    const { markPicksExported } = await import('../src/project/sort')
    const base = named(sortProject('f'), [{ id: 1, c: '유나', s: '웃음' }])
    const zipped = normalizeProject(JSON.parse(JSON.stringify(markPicksExported(base, [{ id: 1, path: 'f/유나_웃음.png', zip: true }]))))!
    expect(zipped.picks![0].exported?.zip).toBe(true)
    expect(planSortExport(zipped, { folder: 'f', existing: ['f/유나_웃음.png'] }).entries[0].path).toBe('f/유나_웃음_2.png')
    const gallery = markPicksExported(base, [{ id: 1, path: 'f/유나_웃음.png' }])
    expect(planSortExport(gallery, { folder: 'f', existing: ['f/유나_웃음.png'] }).entries[0].path).toBe('f/유나_웃음.png')
  })
})
