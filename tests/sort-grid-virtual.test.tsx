/**
 * 뽑아 둔 그림 정리의 선별 격자 — 보이는 줄만 그리고(수천 장이어도 칸 수십 개), 읽어 둔 meta는 한도까지만 기억한다
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { META_CACHE_MAX, metaCacheSize, rememberMeta } from '../src/components/project/common'
import { pickCellHeight, SortPicksView } from '../src/components/project/SortView'
import { layoutGrid } from '../src/lib/virtual'
import { createProject } from '../src/project/model'
import { addPicks } from '../src/project/sort'
import { useProjects } from '../src/project/store'

beforeEach(() => useProjects.setState({ projects: [], activeId: null, presets: [] }))

describe('sort picks grid', () => {
  it('lays out three columns of 2:3 cells on a phone and only the rows on screen', () => {
    const g = layoutGrid(3000, { width: 366, height: 640 }, 0, { min: 100, gap: 8, cellHeight: pickCellHeight })
    expect(g.cols).toBe(3)
    expect(g.cell).toBe(Math.round(g.size * 1.5) + 26)
    expect(g.end - g.start).toBeLessThan(40)
    expect(g.height).toBe(1000 * (g.cell + 8) - 8)
    // 아래로 내려도 그 근처만
    const far = layoutGrid(3000, { width: 366, height: 640 }, 50_000, { min: 100, gap: 8, cellHeight: pickCellHeight })
    expect(far.start).toBeGreaterThan(600)
    expect(far.end - far.start).toBeLessThan(40)
    expect(far.pos(far.start).top).toBeLessThanOrEqual(50_000)
  })

  it('does not render every picture of a big project', () => {
    const p = addPicks(createProject('정리', {}, 1, 'sort'), Array.from({ length: 3000 }, (_, i) => ({ id: i + 1, source: 'history' as const }))).project
    useProjects.setState({ projects: [p] })
    const html = renderToStaticMarkup(<SortPicksView project={p} onExport={() => {}} />)
    const cells = html.split('aria-label="그림 ').length - 1
    expect(cells).toBeGreaterThan(0)
    expect(cells).toBeLessThan(50)
    expect(html).toContain('전체 3000')
  })

  it('keeps a bounded number of history metas', () => {
    for (let i = 0; i < META_CACHE_MAX + 300; i++) {
      rememberMeta({ id: 10_000 + i, ts: i, thumb: '', width: 1, height: 1, seed: 1, model: 'm', kind: 't2i', prompt: '', negative: '', mime: 'image/png' })
    }
    expect(metaCacheSize()).toBeLessThanOrEqual(META_CACHE_MAX)
  })
})
