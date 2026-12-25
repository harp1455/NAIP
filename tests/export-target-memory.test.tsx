/**
 * 내보내기 "저장할 곳"은 프로젝트에 적어 둔다 — 앱을 다시 열어도(화면 상태가 비어도) 마지막으로 고른 곳으로 열린다.
 * 이 기기에서 못 쓰는 곳(브라우저의 갤러리)이나 모르는 값이면 기본값으로
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExportView } from '../src/components/project/ExportView'
import { SortExportView } from '../src/components/project/SortView'
import { normalizeProject } from '../src/project/model'
import { projectExportTarget } from '../src/project/save'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'

const project = (id: string): Project => useProjects.getState().projects.find((p) => p.id === id)!
/** 저장할 곳 단추 중 골라진 것 */
const checked = (html: string): string[] => [...html.matchAll(/role="radio" aria-checked="true"[^>]*>([^<]+)</g)].map((m) => m[1])

beforeEach(() => useProjects.setState({ projects: [], activeId: null, presets: [] }))

describe('export destination', () => {
  it('uses the saved destination when this device offers it, otherwise the first one', () => {
    expect(projectExportTarget({ exportTarget: 'r2' }, ['zip', 'r2'])).toBe('r2')
    expect(projectExportTarget({ exportTarget: 'gallery' }, ['zip', 'r2'])).toBe('zip')
    expect(projectExportTarget({}, ['gallery', 'zip', 'r2'])).toBe('gallery')
  })

  it('is kept in the project data (and unknown values are dropped)', () => {
    const s = useProjects.getState()
    const id = s.create('봄')
    s.patch(id, { exportTarget: 'r2' })
    const saved = JSON.parse(JSON.stringify(project(id))) as Project
    expect(normalizeProject(saved).exportTarget).toBe('r2')
    expect(normalizeProject({ ...saved, exportTarget: 'nas' as never }).exportTarget).toBeUndefined()
  })

  it('both export screens open on the saved destination', () => {
    const s = useProjects.getState()
    const gen = s.create('세트')
    const sort = s.create('정리', {}, 'sort')
    expect(checked(renderToStaticMarkup(<ExportView project={project(gen)} />))).toContain('ZIP 파일 (내려받기)')
    s.patch(gen, { exportTarget: 'r2' })
    s.patch(sort, { exportTarget: 'r2' })
    expect(checked(renderToStaticMarkup(<ExportView project={project(gen)} />))).toEqual(['R2'])
    expect(checked(renderToStaticMarkup(<SortExportView project={project(sort)} />))).toEqual(['R2'])
  })
})
