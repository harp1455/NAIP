/**
 * 정리의 "히스토리에서 넣기" — 히스토리 탭처럼 조건에 맞는 것 모두 선택·꾹 눌러 범위, 그리고 오늘 만든 것·씬 거르기
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 서버 그리기에서도 저장소의 지금 값을 읽게 (씬 목록)
vi.mock('zustand', async () => {
  const actual = await vi.importActual<typeof import('zustand')>('zustand')
  type Init = import('zustand').StateCreator<unknown>
  const make = (init: Init): unknown => {
    const api = actual.createStore<unknown>()(init)
    const hook = (selector: (s: unknown) => unknown = (s) => s): unknown => selector(api.getState())
    return Object.assign(hook, api)
  }
  return { ...actual, create: (init?: Init) => (init ? make(init) : make) }
})
import { renderToStaticMarkup } from 'react-dom/server'
import { HistoryPickSheet } from '../src/components/project/SortView'
import { createProject } from '../src/project/model'
import { NO_PICK_FILTER, pickHistoryQuery } from '../src/project/sort-import'
import { useProjects } from '../src/project/store'
import { getStorage, setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useScenes } from '../src/stores/scenes'

const DAY = 24 * 60 * 60 * 1000
const now = new Date(2026, 11, 25, 15, 0).getTime()
const midnight = new Date(2026, 11, 25, 0, 0).getTime()

beforeEach(async () => {
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useProjects.setState({ projects: [], activeId: null, presets: [] })
})

describe('history pick filters', () => {
  it('maps search, favourites, today and scene to a history query', () => {
    expect(pickHistoryQuery(NO_PICK_FILTER, now)).toEqual({})
    expect(pickHistoryQuery({ search: ' smile ', fav: true, today: true, sceneId: 3 }, now)).toEqual({ search: 'smile', fav: true, sceneId: 3, from: midnight })
  })

  it('finds every match (not just the loaded page) for "select all"', async () => {
    const { history } = await getStorage()
    const meta = (id: number, ts: number, extra = {}) => ({ id, ts, thumb: '', width: 8, height: 8, seed: 1, model: 'm', kind: 't2i' as const, prompt: `p${id} smile`, negative: '', mime: 'image/png', ...extra })
    for (let i = 0; i < 70; i++) await history.add(meta(100 + i, now - DAY - i), new Blob([new Uint8Array([1])]))
    await history.add(meta(500, midnight + 10, { sceneId: 2, sceneName: '교실' }), new Blob([new Uint8Array([1])]))
    await history.add(meta(501, midnight + 20), new Blob([new Uint8Array([1])]))
    expect(await history.ids(pickHistoryQuery({ ...NO_PICK_FILTER, today: true }, now))).toEqual([501, 500])
    expect(await history.ids(pickHistoryQuery({ ...NO_PICK_FILTER, sceneId: 2 }, now))).toEqual([500])
    expect((await history.ids(pickHistoryQuery({ ...NO_PICK_FILTER, search: 'smile' }, now))).length).toBe(72)
    // 한 페이지(60장)보다 많아도 전부
    expect((await history.list(pickHistoryQuery(NO_PICK_FILTER, now), 60)).length).toBe(60)
  })

  it('the sheet offers select-all, today and the scene filter', () => {
    useScenes.setState({ scenes: [{ id: 2, name: '교실', folderId: null, prompt: '', negative: '', size: null, reserve: 0 }] })
    const p = createProject('정리', {}, 1, 'sort')
    useProjects.setState({ projects: [p] })
    const html = renderToStaticMarkup(<HistoryPickSheet project={p} onClose={() => {}} />)
    expect(html).toContain('aria-label="조건에 맞는 것 모두 선택"')
    expect(html).toContain('오늘 만든 것')
    expect(html).toContain('씬: 교실')
    expect(html).toContain('꾹 누르면 마지막으로 누른 칸부터 거기까지')
  })
})
