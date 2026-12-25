/**
 * 뽑아 둔 그림 정리 — 그림을 넣을 때 미리 채우는 것: 상황 이름(뽑힌 변형·프로젝트 조합·씬 이름)과
 * 결과·히스토리에서 골라 넣은 그림의 처음 선별(남김). 정리 화면의 변환 프리셋·넣기 설정이 보이는지도 본다
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { HistoryMeta } from '../src/lib/db'
import { createProject } from '../src/project/model'
import { addPicks } from '../src/project/sort'
import { metaSituation, pickFromMeta } from '../src/project/sort-import'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { addHistoryToProject } from '../src/components/project/AddToProjectSheet'
import { SortExportView, SortSettings } from '../src/components/project/SortView'

function meta(id: number, extra: Partial<HistoryMeta> = {}): HistoryMeta {
  return { id, ts: id, thumb: '', width: 832, height: 1216, seed: 1, model: 'm', kind: 't2i', prompt: '', negative: '', mime: 'image/png', ...extra }
}

const castMeta = (id: number): HistoryMeta =>
  meta(id, {
    sceneName: '교실',
    sent: {
      prompt: '',
      negative: '',
      chars: [
        { name: '', prompt: 'x', negative: '' },
        { name: '도윤', prompt: 'y', negative: '' }
      ],
      cast: {
        chars: [
          { slotId: 1, charId: 1, variations: [{ group: '복장', label: '교복' }] },
          { slotId: 2, charId: 2, variations: [{ group: '복장', label: '정장' }, { group: '표정', label: '미소' }] }
        ]
      }
    }
  })

/** 생성해서 고르기 프로젝트 — 캐릭터 축과 의상·표정 축 */
function generateProject(): Project {
  const p = createProject('세트', {}, 1)
  return {
    ...p,
    id: 'g1',
    characters: [{ id: 'c1', name: '서준', libraryId: null, vibeIds: [], refIds: [] }],
    axes: [
      { id: 'a1', kind: 'outfit', name: '의상', target: 'character', values: [{ id: 'v1', label: '작업복', prompt: '' }] },
      { id: 'a2', kind: 'expression', name: '표정', target: 'character', values: [{ id: 'v2', label: '화남', prompt: '' }] }
    ]
  }
}

describe('situation names filled in when adding pictures', () => {
  it('uses the variations drawn for the named character, then the combination, then the scene name', () => {
    expect(metaSituation(castMeta(1))).toBe('정장_미소')
    const g = generateProject()
    const tagged = meta(2, { sceneName: '교실', project: { projectId: 'g1', key: 'k', coords: { character: 'c1', a1: 'v1', a2: 'v2' } } })
    expect(metaSituation(tagged, [g])).toBe('작업복_화남')
    // 프로젝트가 지워졌으면 씬 이름
    expect(metaSituation(tagged, [])).toBe('교실')
    expect(metaSituation(meta(3))).toBeUndefined()
    // 조합의 캐릭터 이름도 채운다
    expect(pickFromMeta(tagged, [g])).toMatchObject({ id: 2, character: '서준', situation: '작업복_화남' })
    expect(pickFromMeta(castMeta(1), [])).toMatchObject({ character: '도윤', situation: '정장_미소' })
    expect(pickFromMeta(meta(3), [])).toEqual({ id: 3, source: 'history', width: 832, height: 1216, mime: 'image/png' })
  })

  it('addPicks keeps the filled-in situation and the starting mark', () => {
    const p = addPicks(createProject('정리', {}, 1, 'sort'), [
      { id: 1, source: 'history', character: '도윤', situation: ' 정장_미소 ', mark: 'kept' },
      { id: 2, source: 'history' }
    ]).project
    expect(p.picks!.map((x) => [x.id, x.mark, x.character, x.situation])).toEqual([
      [1, 'kept', '도윤', '정장_미소'],
      [2, 'unreviewed', undefined, undefined]
    ])
  })
})

describe('pictures chosen in the results or history tab', () => {
  beforeEach(() => useProjects.setState({ projects: [], activeId: null, presets: [] }))

  it('start as kept, unless the project setting is off', async () => {
    const s = useProjects.getState()
    const id = s.create('정리', {}, 'sort')
    const text = await addHistoryToProject(id, [1], [castMeta(1)])
    expect(text).toContain('(남김)')
    expect(useProjects.getState().projects[0].picks!.map((x) => [x.mark, x.character, x.situation])).toEqual([['kept', '도윤', '정장_미소']])
    s.patch(id, { sortAddKept: false })
    await addHistoryToProject(id, [5], [meta(5)])
    expect(useProjects.getState().projects[0].picks!.map((x) => x.mark)).toEqual(['kept', 'unreviewed'])
  })

  it('the setting is shown in the sort project settings, and the export screen offers presets', () => {
    const s = useProjects.getState()
    const id = s.create('정리', {}, 'sort')
    const p = useProjects.getState().projects.find((x) => x.id === id)!
    const settings = renderToStaticMarkup(<SortSettings project={p} onPicks={() => {}} />)
    expect(settings).toContain('골라 넣은 그림은 남김으로')
    const exportView = renderToStaticMarkup(<SortExportView project={p} />)
    expect(exportView).toContain('aria-label="변환 프리셋"')
    expect(exportView).toContain('변환 안 함 (원본 형식)')
    expect(exportView).toContain('프리셋 관리')
    expect(exportView).toContain('원본 형식 그대로 저장합니다')
  })
})
