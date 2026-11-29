/// <reference types="node" />
/**
 * 결과 탭·히스토리·저장 — 결과 탭이 히스토리 필터와 상관없이 방금 만든 그림을 보이는지, 뷰어가 연 곳의 목록에서 넘기는지,
 * "모두 선택"이 읽어 둔 페이지 밖까지 고르는지, 여러 장 즐겨찾기, 일부 실패 뒤 남은 장만 저장, 기본 이름의 번호 열쇠,
 * 바로 저장. 갤러리 저장은 흉내 낸다 (실제 파일·API 없음).
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어가 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

/** 갤러리에 저장한 이름 (폴더/이름) 과, 한 번 실패시킬 파일 이름 */
const gallery = vi.hoisted(() => ({ names: [] as string[], failOnce: new Set<string>() }))
vi.mock('../src/lib/native', async (importOriginal) => {
  const m = await importOriginal<typeof import('../src/lib/native')>()
  return {
    ...m,
    saveToGallery: vi.fn(async (_blob: Blob, fileName: string, folder?: string) => {
      await new Promise((r) => setTimeout(r, 1))
      if (gallery.failOnce.delete(fileName)) throw new Error('잠깐 실패')
      gallery.names.push(`${folder ? `${folder}/` : ''}${fileName}`)
    })
  }
})

import type { HistoryMeta } from '../src/lib/db'
import * as db from '../src/lib/db'
import { quickSave, quickSaveOptions, quickSaveOrOpen, saveImages, type SaveOptions } from '../src/lib/save'
import { ignoreReleaseClick } from '../src/lib/clickGuard'
import { assignName, cleanNameCounters, isDefaultName, startPlan } from '../src/lib/saveNames'
import { setStorageForTests, type Storage } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { allFavorite, RECENT_MAX, useHistory } from '../src/stores/history'
import { useSaver } from '../src/stores/saver'
import { useSettings } from '../src/stores/settings'
import { useToast } from '../src/stores/toast'

const THUMB = 'data:image/jpeg;base64,/9j/AAAA'

function meta(id: number, patch: Partial<HistoryMeta> = {}): HistoryMeta {
  return {
    id,
    ts: id,
    thumb: THUMB,
    width: 832,
    height: 1216,
    seed: 1000 + id,
    model: 'nai-diffusion-4-5-full',
    kind: 't2i',
    prompt: `1girl, prompt ${id}`,
    negative: 'lowres',
    mime: 'image/png',
    unsaved: 1,
    ...patch
  }
}

function png(): Blob {
  return new Blob([new Uint8Array(4).fill(7)], { type: 'image/png' })
}

async function fresh(n: number, patch: (i: number) => Partial<HistoryMeta> = () => ({})): Promise<Storage> {
  const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  for (let i = 1; i <= n; i++) await s.history.add(meta(i, patch(i)), png())
  useSettings.setState({ historyLimit: 0, nameCounters: {}, saveBase: null, saveFolder: '', stripMeta: false })
  useHistory.setState({ viewing: null, viewFrom: 'history' })
  await useHistory.getState().init()
  return s
}

beforeEach(() => {
  gallery.names.length = 0
  gallery.failOnce.clear()
})

describe('result tab list', () => {
  it('shows a new image first whatever filter the history tab is on', async () => {
    await fresh(5, (i) => (i <= 2 ? { fav: 1, sceneId: 7 } : {}))
    const h = useHistory.getState
    for (const [k, filter] of [
      [100, { fav: true }],
      [101, { sceneId: 7 }],
      [102, { search: 'nothing matches this' }]
    ] as const) {
      await h().setFilter(filter)
      const before = h().items.map((m) => m.id)
      await h().add(meta(k), png())
      // 히스토리 탭 목록은 필터를 따르고, 결과 탭 목록은 새 그림이 맨 앞
      expect(h().items.map((m) => m.id)).toEqual(before)
      expect(h().recent[0].id).toBe(k)
    }
    expect(h().recent.map((m) => m.id)).toEqual([102, 101, 100, 5, 4, 3, 2, 1])
    expect(h().total).toBe(8)
  })

  it('keeps a just-saved image on the result tab when the history shows only unsaved ones', async () => {
    await fresh(3)
    const h = useHistory.getState
    await h().setFilter({ unsaved: true })
    await h().add(meta(50), png())
    expect(h().items[0].id).toBe(50)
    // 자동 저장이 바로 표시한다 → 미저장 목록에서는 빠지지만 결과 탭에는 "저장됨"으로 남는다
    await h().markSaved(50, 'NAIP/x.png')
    expect(h().items.map((m) => m.id)).not.toContain(50)
    expect(h().recent[0]).toMatchObject({ id: 50, saved: 'NAIP/x.png' })
    expect(h().recent[0].unsaved).toBeUndefined()
  })

  it('pages past the first 90 and stays bounded during long runs', async () => {
    await fresh(250)
    const h = useHistory.getState
    expect(h().recent).toHaveLength(90)
    expect(h().recentHasMore).toBe(true)
    // 빠르게 두 번 불려도 한 페이지만
    await Promise.all([h().loadMoreRecent(), h().loadMoreRecent()])
    expect(h().recent).toHaveLength(180)
    await h().loadMoreRecent()
    expect(h().recent).toHaveLength(250)
    expect(h().recentHasMore).toBe(false)
    expect(new Set(h().recent.map((m) => m.id)).size).toBe(250)

    // 밤새 생성: 결과 탭 목록은 한도 안에서 최신 것만 남긴다 (나머지는 넘겨 보면 다시 읽는다)
    await h().setFilter({ fav: true })
    for (let i = 0; i < 60; i++) await h().add(meta(1000 + i), png())
    expect(h().recent.length).toBeLessThanOrEqual(RECENT_MAX)
    expect(h().recent[0].id).toBe(1059)
    expect(h().recentHasMore).toBe(true)
    const cut = h().recent.length
    await h().loadMoreRecent()
    expect(h().recent.length).toBe(cut + 90)
    expect(new Set(h().recent.map((m) => m.id)).size).toBe(h().recent.length)
  })

  it('does not trim the list the viewer is paging through', async () => {
    await fresh(RECENT_MAX)
    const h = useHistory.getState
    while (h().recentHasMore) await h().loadMoreRecent()
    h().view(h().recent[RECENT_MAX - 1].id, 'recent')
    await h().add(meta(5000), png())
    expect(h().recent).toHaveLength(RECENT_MAX + 1)
    expect(h().recent.some((m) => m.id === h().viewing)).toBe(true)
  })

  it('lets the viewer page within the list it was opened from', async () => {
    await fresh(4)
    const h = useHistory.getState
    await h().setFilter({ unsaved: true })
    h().view(4, 'recent')
    h().view(3) // 넘겨 보기 — 목록은 그대로
    expect(h().viewFrom).toBe('recent')
    // 결과 탭에서 연 뷰어는 저장해도 그 장에 머문다
    await h().markSaved(3, 'NAIP/a.png')
    expect(h().viewing).toBe(3)
    // 히스토리(미저장만)에서 연 뷰어는 저장하면 다음 장으로
    h().view(2, 'history')
    await h().markSaved(2, 'NAIP/b.png')
    expect(h().viewing).toBe(1)
    expect(h().viewFrom).toBe('history')
  })
})

describe('selection and favourites', () => {
  it('"select all" gets every matching id, not just the loaded page', async () => {
    await fresh(250, (i) => (i % 2 ? { fav: 1 } : {}))
    const h = useHistory.getState
    await h().setFilter({ fav: true })
    expect(h().items).toHaveLength(90)
    const ids = await h().matchingIds()
    expect(ids).toHaveLength(125)
    expect(ids[0]).toBe(249)
    await h().setFilter(null)
    expect(await h().matchingIds()).toHaveLength(250)
  })

  it('favourites many images at once and can undo it', async () => {
    const s = await fresh(250, (i) => (i % 5 === 0 ? { fav: 1 } : {}))
    const h = useHistory.getState
    const all = await h().matchingIds()
    const changed = await h().setFav(all, true)
    expect(changed).toHaveLength(200)
    expect(await s.history.count({ fav: true })).toBe(250)
    expect(h().items.every((m) => m.fav)).toBe(true)
    expect(h().recent.every((m) => m.fav)).toBe(true)
    // 되돌리기: 원래 즐겨찾기였던 50장은 그대로
    await h().setFav(changed, false)
    expect(await s.history.count({ fav: true })).toBe(50)
    expect((await s.history.get(10))!.fav).toBe(1)
    expect((await s.history.get(11))!.fav).toBeUndefined()
    // 다른 필드는 그대로
    expect((await s.history.get(11))!.unsaved).toBe(1)
  })

  it('knows a "select all" past the loaded page is all favourites, so the star button can remove them', async () => {
    await fresh(250, (i) => (i % 2 ? { fav: 1 } : {}))
    const h = useHistory.getState
    await h().setFilter({ fav: true })
    const selected = new Set(await h().matchingIds())
    expect(selected.size).toBe(125)
    expect(h().items.length).toBeLessThan(selected.size)
    // 페이지 밖 장의 즐겨찾기 여부를 모르면 "넣기"로 둔다
    expect(allFavorite(selected, h().items, null)).toBe(false)
    const favIds = new Set(await h().favoriteIds())
    expect(favIds.size).toBe(125)
    expect(allFavorite(selected, h().items, favIds)).toBe(true)
    // 즐겨찾기가 아닌 장이 하나라도 (읽어 둔 페이지 밖에) 섞이면 "넣기"
    expect(allFavorite(new Set([...selected, 2]), h().items, favIds)).toBe(false)
    // 모두 빼고 되돌리기
    const changed = await h().setFav([...selected], false)
    expect(changed).toHaveLength(125)
    expect(await h().favoriteIds()).toEqual([])
    expect(allFavorite(selected, h().items, new Set(await h().favoriteIds()))).toBe(false)
    await h().setFav(changed, true)
    expect(await h().favoriteIds()).toHaveLength(125)
    // 읽어 둔 장은 화면의 표시를 따른다 (DB 목록을 아직 다시 읽지 않았어도)
    expect(allFavorite(new Set([h().items[0].id]), h().items, new Set())).toBe(true)
    expect(allFavorite(new Set(), h().items, favIds)).toBe(false)
  })

  it('toggles a favourite from the stored record, keeping marks the on-screen copy lacks', async () => {
    const s = await fresh(3)
    const h = useHistory.getState
    // 프로젝트 분류처럼 DB에만 붙은 표시 (화면 목록의 사본에는 없다)
    const stored = (await s.history.get(2))!
    await s.history.put({ ...stored, project: { projectId: 'p1', key: 'a', coords: { x: 'y' } } })
    expect(h().items.find((m) => m.id === 2)!.project).toBeUndefined()
    await h().toggleFav(2)
    const after = (await s.history.get(2))!
    expect(after.fav).toBe(1)
    expect(after.project).toEqual({ projectId: 'p1', key: 'a', coords: { x: 'y' } })
  })

  it('toggles a favourite of an image that only the result tab shows', async () => {
    const s = await fresh(3)
    const h = useHistory.getState
    await h().setFilter({ fav: true })
    await h().add(meta(9), png())
    expect(h().items.some((m) => m.id === 9)).toBe(false)
    await h().toggleFav(9)
    expect((await s.history.get(9))!.fav).toBe(1)
    expect(h().recent[0]).toMatchObject({ id: 9, fav: 1 })
  })
})

describe('save names', () => {
  it('tells default names apart from user numbers', () => {
    expect(isDefaultName('NAIP_20261128_185636042_12345')).toBe(true)
    expect(isDefaultName('char_01')).toBe(false)
    expect(isDefaultName('NAIP_20261128_1856_1')).toBe(false)
  })

  it('drops number keys that older versions added for default names', () => {
    expect(
      cleanNameCounters({
        '/naip_20261128_185636042': 1000,
        'A/naip_20261128_185636043': 1001,
        '/naip_20261128_185636044_31337': 2,
        'a/alice': 3,
        '/naip': 4,
        'b/x': 'junk',
        'c/y': -1
      })
    ).toEqual({ 'a/alice': 3, '/naip': 4 })
    expect(cleanNameCounters(null)).toEqual({})
    expect(cleanNameCounters([1, 2])).toEqual({})
  })

  it('loads old settings without the stray keys', async () => {
    // (setState 가 naip-settings 를 다시 쓰므로 먼저)
    useSettings.setState({ saveBase: null })
    localStorage.setItem(
      'naip-settings',
      JSON.stringify({
        state: { autoSave: true, nameCounters: { '/naip_20261128_185636042': 1000, 'a/alice': 3 }, saveFolder: 'a' },
        version: 0
      })
    )
    await useSettings.persist.rehydrate()
    const s = useSettings.getState()
    expect(s.nameCounters).toEqual({ 'a/alice': 3 })
    expect(s.autoSave).toBe(true)
    expect(s.saveFolder).toBe('a')
    // 예전 설정에는 마지막 이름이 없다 — 첫 바로 저장은 저장 시트를 연다
    expect(s.saveBase).toBeNull()
  })

  it('numbers in order, widens the number and records only user names', () => {
    const auto = { folder: 'A', mode: 'auto' as const, base: 'char' }
    const plan = startPlan(auto, { 'A/char': 98 }, 3)
    expect([1, 2, 3].map((id) => assignName({ id, seed: 1, mime: 'image/png' }, auto, plan))).toEqual([
      'char_099',
      'char_100',
      'char_101'
    ])
    expect(plan.counters.get(3)).toEqual({ key: 'A/char', n: 101 })

    const blank = { folder: '', mode: 'auto' as const, base: '' }
    const p2 = startPlan(blank, {}, 1)
    expect(isDefaultName(assignName({ id: Date.UTC(2026, 10, 28), seed: 42, mime: 'image/png' }, blank, p2))).toBe(true)
    expect(p2.counters.size).toBe(0)

    const manual = { folder: '', mode: 'manual' as const, base: '', names: { 1: 'alice_07', 2: 'Alice_07', 3: '' } }
    const p3 = startPlan(manual, {}, 3)
    const names = [1, 2, 3].map((id) => assignName({ id, seed: 5, mime: 'image/png' }, manual, p3))
    expect(names.slice(0, 2)).toEqual(['alice_07', 'Alice_07_2'])
    expect(isDefaultName(names[2])).toBe(true)
    // 겹쳐서 _2를 붙인 이름과 기본 이름은 번호로 남기지 않는다
    expect([...p3.counters.values()]).toEqual([{ key: '/alice', n: 7 }])
  })
})

describe('saving to the gallery', () => {
  const load = (ids: number[]): Promise<HistoryMeta[]> => db.getMetas(ids)

  it('after a partial failure, saves only the rest under the names it planned first', async () => {
    const s = await fresh(3)
    const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: 'char' }
    const plan = startPlan(opts, useSettings.getState().nameCounters, 3)
    const done = new Map<number, string>()
    gallery.failOnce.add('char_02.png')
    const first = await saveImages([1, 2, 3], opts, plan, done, { load })
    expect(first?.message).toBe('잠깐 실패')
    expect(done.has(2)).toBe(false)
    // 다시 누르면 남은 장만 — 이미 저장한 장을 새 번호로 또 저장하지 않는다
    const second = await saveImages([1, 2, 3], opts, plan, done, { load })
    expect(second).toBeNull()
    expect([...gallery.names].sort()).toEqual(['char_01.png', 'char_02.png', 'char_03.png'])
    expect(done.get(2)).toBe('char_02.png')
    expect(useSettings.getState().nameCounters).toEqual({ '/char': 3 })
    expect((await s.history.get(2))!.saved).toBe('char_02.png')
  })

  it('saves with an empty name without adding number keys', async () => {
    await fresh(3)
    const opts: SaveOptions = { folder: 'A', strip: false, mode: 'auto', base: '' }
    const failure = await saveImages([1, 2, 3], opts, startPlan(opts, {}, 3), new Map(), { load })
    expect(failure).toBeNull()
    expect(gallery.names).toHaveLength(3)
    expect(gallery.names.every((n) => /^A\/NAIP_\d{8}_\d{9}_\d+\.png$/.test(n))).toBe(true)
    expect(useSettings.getState().nameCounters).toEqual({})
  })

  it('reports images deleted while saving and saves the others', async () => {
    const s = await fresh(3)
    await s.history.remove([2])
    const gone: number[] = []
    const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: 'x' }
    const done = new Map<number, string>()
    expect(await saveImages([1, 2, 3], opts, startPlan(opts, {}, 3), done, { load, onGone: (id) => gone.push(id) })).toBeNull()
    expect(gone).toEqual([2])
    expect([...done.values()]).toEqual(['x_01.png', 'x_02.png'])
  })

  it('skips images without an original file and saves the rest', async () => {
    const s = await fresh(4)
    // 0.13.0 옮기기에서 건너뛴 장처럼 기록만 있고 원본 파일이 없다
    await s.files.remove(['images/2.png'])
    const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: 'm' }
    const missing: number[] = []
    const done = new Map<number, string>()
    const failure = await saveImages([1, 2, 3, 4], opts, startPlan(opts, {}, 4), done, { load, onMissing: (id) => missing.push(id) })
    expect(failure).toBeNull()
    expect(missing).toEqual([2])
    expect([...done.keys()].sort()).toEqual([1, 3, 4])
    expect((await s.history.get(2))!.unsaved).toBe(1)
    // 건너뛰라는 말이 없으면 멈추고 알린다
    const strict = await saveImages([2], opts, startPlan(opts, {}, 1), new Map(), { load })
    expect(strict?.message).toBe('원본 파일이 없는 그림입니다')
  })

  it('quick save uses the last sheet settings and keeps counting', async () => {
    await fresh(4)
    expect(quickSaveOptions()).toBeNull()
    useSettings.setState({ saveBase: 'char', saveFolder: 'A', stripMeta: false, nameCounters: { 'A/char': 4 } })
    const opts = quickSaveOptions()!
    expect(opts).toMatchObject({ folder: 'A', base: 'char', strip: false })
    const [m1, m2, m3] = await db.getMetas([1, 2, 3])
    expect(await quickSave(m1, opts)).toBe('A/char_05.png')
    expect(await quickSave(m2, opts)).toBe('A/char_06.png')
    // 두 번 눌러도 한 번만
    const twice = await Promise.all([quickSave(m3, opts), quickSave(m3, opts)])
    expect(twice).toEqual(['A/char_07.png', null])
    expect(gallery.names).toEqual(['A/char_05.png', 'A/char_06.png', 'A/char_07.png'])
    expect(useSettings.getState().nameCounters).toEqual({ 'A/char': 7 })
    // 이름을 비운 설정이면 기본 이름, 번호는 그대로
    useSettings.setState({ saveBase: '' })
    const [m4] = await db.getMetas([4])
    expect(await quickSave(m4, quickSaveOptions()!)).toMatch(/^A\/NAIP_\d{8}_\d{9}_1004\.png$/)
    expect(useSettings.getState().nameCounters).toEqual({ 'A/char': 7 })

    // 복원한 백업의 값이 이상하면 바로 저장하지 않고 저장 시트를 연다. 쓸 수 없는 글자는 걷어 낸다
    useSettings.setState({ saveBase: 42 as never })
    expect(quickSaveOptions()).toBeNull()
    useSettings.setState({ saveBase: 'a/b' })
    expect(quickSaveOptions()!.base).toBe('a_b')
  })

  it('the quick save button opens the sheet the first time, for a saved image and on long press', async () => {
    await fresh(2)
    const [m1, m2] = await db.getMetas([1, 2])
    useSaver.getState().close()
    await quickSaveOrOpen(m1)
    expect(useSaver.getState().ids).toEqual([1])
    useSaver.getState().close()

    useSettings.setState({ saveBase: 'q', saveFolder: '' })
    await quickSaveOrOpen(m1)
    expect(useSaver.getState().ids).toBeNull()
    expect(useToast.getState().text).toBe('저장했습니다: q_01.png')
    // 이미 저장한 장은 또 저장하지 않고 저장 시트로
    await quickSaveOrOpen({ ...m1, saved: 'q_01.png' })
    expect(useSaver.getState().ids).toEqual([1])
    useSaver.getState().close()
    await quickSaveOrOpen(m2, true)
    expect(useSaver.getState().ids).toEqual([2])
    useSaver.getState().close()
    expect(gallery.names).toEqual(['q_01.png'])
  })

  it('quick save reports a missing original instead of saving', async () => {
    const s = await fresh(1)
    await s.files.remove(['images/1.png'])
    useSettings.setState({ saveBase: 'c' })
    const [m] = await db.getMetas([1])
    await expect(quickSave(m, quickSaveOptions()!)).rejects.toThrow('원본 파일이 없는 그림입니다')
    expect(gallery.names).toEqual([])
    expect(useSettings.getState().nameCounters).toEqual({})
  })
})

describe('save sheet opened by a long press', () => {
  /** 손가락·마우스로 누른 click은 detail 1, 키보드로 누른 click은 detail 0 */
  const click = (detail: number): Event => {
    const e = new Event('click', { cancelable: true, bubbles: true })
    Object.defineProperty(e, 'detail', { value: detail })
    return e
  }
  /** window 대신 — 붙인 듣개를 (capture까지 맞춰) 그대로 부르고 떼어 낸다 */
  function fakeWindow(): EventTarget & { count: () => number } {
    const on = new Map<string, Set<EventListener>>()
    const key = (type: string, capture: unknown): string => `${type}:${capture === true || (capture as { capture?: boolean })?.capture === true}`
    return {
      addEventListener: (type: string, fn: EventListener, capture?: unknown) => {
        const k = key(type, capture)
        on.set(k, (on.get(k) ?? new Set()).add(fn))
      },
      removeEventListener: (type: string, fn: EventListener, capture?: unknown) => void on.get(key(type, capture))?.delete(fn),
      dispatchEvent: (e: Event) => {
        for (const fn of on.get(key(e.type, true)) ?? []) fn(e)
        return !e.defaultPrevented
      },
      count: () => [...on.values()].reduce((n, set) => n + set.size, 0)
    } as EventTarget & { count: () => number }
  }

  it('ignores the click of the finger that opened it, and takes the next tap', () => {
    const win = fakeWindow()
    const dispose = ignoreReleaseClick(win)
    // 꾹 누르는 동안 열렸다 → 손을 떼는 click은 버린다
    const release = click(1)
    win.dispatchEvent(release)
    expect(release.defaultPrevented).toBe(true)
    // 키보드로 누른 것은 그대로
    const key = click(0)
    win.dispatchEvent(key)
    expect(key.defaultPrevented).toBe(false)
    // 새로 누르면 받는다
    win.dispatchEvent(new Event('pointerdown'))
    const tap = click(1)
    win.dispatchEvent(tap)
    expect(tap.defaultPrevented).toBe(false)
    dispose()
    expect(win.count()).toBe(0)
  })

  it('stops guarding once the sheet closes', () => {
    const win = fakeWindow()
    ignoreReleaseClick(win)()
    expect(win.count()).toBe(0)
    const later = click(1)
    win.dispatchEvent(later)
    expect(later.defaultPrevented).toBe(false)
  })
})
