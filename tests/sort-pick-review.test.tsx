/**
 * 뽑아 둔 그림 정리의 선별 — 여러 장에 남김·뺌·이름을 한꺼번에(되돌리기 포함), 한 장씩 볼 때는 화면 가득한 그림
 * (확대·밀어 넘기기)과 아래에서 끌어올리는 이름 패널
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { PickView, SortPicksView } from '../src/components/project/SortView'
import { createProject } from '../src/project/model'
import { addPicks, assignPickCodes, patchPicks, pickSnapshot, projectPicks } from '../src/project/sort'
import { projectKeptImageIds, useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'

function sortProject(): Project {
  return addPicks(createProject('정리', {}, 1, 'sort'), [
    { id: 1, source: 'history', character: '도윤', situation: '웃음', mark: 'kept' },
    { id: 2, source: 'history' },
    { id: 3, source: 'history', character: '유나' }
  ]).project
}
const state = (p: Project): [number, string, string | undefined, string | undefined][] =>
  projectPicks(p).map((x) => [x.id, x.mark, x.character, x.situation])

beforeEach(() => useProjects.setState({ projects: [], activeId: null, presets: [] }))

describe('several picks at once', () => {
  it('names and marks every chosen picture, leaving fields that were left empty', () => {
    const p = patchPicks(sortProject(), [2, 3].map((id) => ({ id, patch: { character: '도윤', mark: 'kept' as const } })))
    expect(state(p)).toEqual([
      [1, 'kept', '도윤', '웃음'],
      [2, 'kept', '도윤', undefined],
      [3, 'kept', '도윤', undefined]
    ])
  })

  it('undo puts back each picture as it was (and a moved code comes back with the character)', () => {
    const before = assignPickCodes(patchPicks(sortProject(), [{ id: 3, patch: { situation: '교실', mark: 'kept' } }]))
    const code = projectPicks(before).find((x) => x.id === 3)!.code
    expect(code).toBeTruthy()
    const snap = pickSnapshot(before, [1, 2, 3])
    const changed = patchPicks(before, [1, 2, 3].map((id) => ({ id, patch: { character: '재혁', mark: 'dropped' as const } })))
    const back = assignPickCodes(patchPicks(changed, snap))
    expect(state(back)).toEqual(state(before))
    expect(projectPicks(back).find((x) => x.id === 3)!.code).toBe(code)
  })

  it('keeps pictures dropped this way out of the history-limit cleanup for the undo window', () => {
    const s = useProjects.getState()
    useProjects.setState({ projects: [{ ...sortProject(), id: 'ps' }] })
    s.patchPicks('ps', [{ id: 1, patch: { mark: 'dropped' } }, { id: 2, patch: { mark: 'dropped' } }])
    expect(state(useProjects.getState().projects[0]).map((x) => x[1])).toEqual(['dropped', 'dropped', 'unreviewed'])
    expect([...projectKeptImageIds()]).toEqual(expect.arrayContaining([1, 2]))
  })

  it('the picks screen offers choosing several', () => {
    const p = sortProject()
    useProjects.setState({ projects: [p] })
    const html = renderToStaticMarkup(<SortPicksView project={p} onExport={() => {}} />)
    expect(html).toMatch(/선택<\/button>/)
  })
})

describe('one picture at a time', () => {
  it('shows the picture full screen with big keep/drop buttons and a pull-up names panel', () => {
    const p = sortProject()
    useProjects.setState({ projects: [p] })
    const html = renderToStaticMarkup(<PickView project={p} order={[1, 2, 3]} id={1} onMove={() => {}} onClose={() => {}} />)
    expect(html).toContain('fixed inset-0')
    expect(html).not.toContain('42vh')
    expect(html).toContain('1/3')
    expect(html).toContain('aria-label="이름 열기"')
    expect(html).toContain('도윤_웃음.png')
    expect(html).toContain('aria-label="캐릭터 이름"')
    expect(html).toMatch(/aria-pressed="true"[^>]*>.*?남김/)
    // 이름이 빠진 남김 그림은 손잡이 줄에 빨갛게
    const missing = patchPicks(p, [{ id: 3, patch: { mark: 'kept' } }])
    useProjects.setState({ projects: [missing] })
    expect(renderToStaticMarkup(<PickView project={missing} order={[1, 2, 3]} id={3} onMove={() => {}} onClose={() => {}} />)).toContain('이름 빠짐')
  })

  it('names the file with the extension it will really get (a JPG stays .jpg, metadata removal makes .png)', () => {
    const jpg = addPicks(createProject('정리', {}, 1, 'sort'), [{ id: 7, source: 'file', mime: 'image/jpeg', character: '도윤', situation: '교실', mark: 'kept' }]).project
    useProjects.setState({ projects: [jpg] })
    const view = (p: Project): string => renderToStaticMarkup(<PickView project={p} order={[7]} id={7} onMove={() => {}} onClose={() => {}} />)
    expect(view(jpg)).toContain('도윤_교실.jpg')
    expect(view(jpg)).not.toContain('도윤_교실.png')
    expect(view({ ...jpg, exportStripMeta: true })).toContain('도윤_교실.png')
  })
})
