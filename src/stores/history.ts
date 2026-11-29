import { create } from 'zustand'
import type { HistoryFilter, HistoryMeta } from '../lib/db'
import { makeThumb } from '../lib/image'
import { getStorage } from '../storage'
import { filterToQuery, matchesSearch, searchTerms, searchText, thumbPathFor } from '../storage/history-repo'
import { forgetLegacy, legacyPending } from '../storage/legacy'
import { useSettings } from './settings'
import { forgetAllProjectImages, projectKeptImageIds, useProjects } from '../project/store' // ── Phase 5

/** 한 번에 읽는 장수 (최신순 커서 페이지) */
const PAGE = 90
/**
 * 결과 탭의 최근 목록을 이보다 길게 두지 않는다 — 밤새 생성해도 메모리가 계속 늘지 않게.
 * 넘으면 앞쪽(최신)만 남기고, 더 넘겨 보면 다시 읽는다
 */
export const RECENT_MAX = 300
/** 필터·검색이 바뀔 때마다 늘린다 — 늦게 끝난 이전 조회 결과를 버리는 데 쓴다 */
let generation = 0
let loadingMore: Promise<void> | null = null
/** 최근 목록을 새로 읽거나 줄일 때마다 늘린다 */
let recentGeneration = 0
let loadingRecent: Promise<void> | null = null

/**
 * 메타데이터 고치기(즐겨찾기·저장 표시)는 하나씩 한다 — DB에서 읽어 고쳐 쓰는 사이에 다른 고치기가 끼어들면
 * 한쪽이 다른 쪽의 표시를 덮어 지운다 (예: 저장하는 중에 누른 즐겨찾기)
 */
let writing: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = writing.then(fn, fn)
  writing = run.catch(() => {})
  return run
}

/** 뷰어가 넘겨 보는 목록 — 히스토리 탭(필터 적용)에서 열었는지, 결과 탭(최근 목록)에서 열었는지 */
export type ViewSource = 'history' | 'recent'

type Lists = { items: HistoryMeta[]; recent: HistoryMeta[] }

/** 두 목록에 들어 있는 같은 그림의 사본을 함께 고친다 (없는 목록은 그대로 둔다) */
function patchLists(s: Lists, ids: ReadonlySet<number>, fn: (m: HistoryMeta) => HistoryMeta): Lists {
  const map = (list: HistoryMeta[]): HistoryMeta[] =>
    list.some((m) => ids.has(m.id)) ? list.map((m) => (ids.has(m.id) ? fn(m) : m)) : list
  return { items: map(s.items), recent: map(s.recent) }
}

function withFav(m: HistoryMeta, on: boolean): HistoryMeta {
  const next = { ...m }
  if (on) next.fav = 1
  else delete next.fav
  return next
}

function withSaved(m: HistoryMeta, path: string): HistoryMeta {
  const next = { ...m, saved: path }
  delete next.unsaved
  return next
}

interface HistoryState {
  /** 히스토리 탭 목록 (필터·검색 적용, 최신순으로 조금씩 읽는다) */
  items: HistoryMeta[]
  total: number
  loaded: boolean
  hasMore: boolean
  /** 결과 탭 목록 — 히스토리 필터와 상관없이 최신순 (방금 만든 그림이 늘 맨 앞) */
  recent: HistoryMeta[]
  recentHasMore: boolean
  loadMoreRecent: () => Promise<void>
  /** 뷰어에 열린 이미지 id */
  viewing: number | null
  /** 뷰어가 넘겨 볼 목록 */
  viewFrom: ViewSource
  /** null = 전체 */
  filter: HistoryFilter
  /** 필터·검색 중이면 맞는 장수 */
  matchCount: number | null
  setFilter: (filter: HistoryFilter) => Promise<void>
  /** 지금 필터(없으면 전체)에 맞는 id 전부 (최신순) — 읽어 둔 페이지 밖의 것도 */
  matchingIds: () => Promise<number[]>
  /** 즐겨찾기인 id 전부 — 읽어 둔 페이지 밖까지 고른 선택이 모두 즐겨찾기인지 볼 때 쓴다 (id만 읽는다) */
  favoriteIds: () => Promise<number[]>
  toggleFav: (id: number) => Promise<void>
  /** 여러 장을 즐겨찾기에 넣거나 뺀다. 실제로 바뀐 장의 id를 돌려준다 (되돌리기용) */
  setFav: (ids: number[], on: boolean) => Promise<number[]>
  /** 갤러리에 저장했음을 기록 (path는 Pictures/NAIP 아래 경로) */
  markSaved: (id: number, path: string) => Promise<void>
  init: () => Promise<void>
  loadMore: () => Promise<void>
  add: (meta: HistoryMeta, blob: Blob) => Promise<void>
  remove: (ids: number[]) => Promise<void>
  clear: () => Promise<void>
  /** from을 주지 않으면 지금 넘겨 보는 목록을 그대로 쓴다 */
  view: (id: number | null, from?: ViewSource) => void
  /** 썸네일 파일이 없거나 깨졌을 때 원본으로 다시 만든다 (한 장에 한 번만) */
  repairThumb: (id: number) => Promise<void>
}

const repaired = new Set<number>()

/**
 * ── Phase 5: 넣는 중인 그림과, 프로젝트 분류 표시가 있는데 아직 그 프로젝트에 들어가지 않은 그림 (id → 프로젝트 id, 표시가
 * 없으면 null). 보관 한도 정리에서 지우지 않는다 — 생성한 프로젝트 그림은 add가 끝난 뒤에야 조합에 들어가는데
 * (projectItemLanded), 그 사이 따로 넣은 그림(디렉터 도구 결과 등)의 정리가 그것을 지우면 과금한 그림이 사라지고
 * 조합은 지운 그림을 가리킨다
 */
const fresh = new Map<number, string | null>()

/** 정리에서 지우지 않을 방금 넣은 그림. 조합에 들어갔거나(그 뒤로는 projectKeptImageIds가 정한다) 프로젝트가 지워진 것은 거둔다 */
function freshKeep(): number[] {
  const { projects } = useProjects.getState()
  const out: number[] = []
  for (const [id, projectId] of fresh) {
    if (projectId !== null) {
      const p = projects.find((x) => x.id === projectId)
      if (!p || Object.values(p.items).some((i) => i.images.some((img) => img.id === id))) {
        fresh.delete(id)
        continue
      }
    }
    out.push(id)
  }
  return out
}

export const useHistory = create<HistoryState>()((set, get) => ({
  items: [],
  total: 0,
  loaded: false,
  hasMore: false,
  recent: [],
  recentHasMore: false,
  viewing: null,
  viewFrom: 'history',
  filter: null,
  matchCount: null,
  setFilter: async (filter) => {
    const gen = ++generation
    const { history } = await getStorage()
    const q = filterToQuery(filter)
    const [items, count, total] = await Promise.all([
      history.list(q, PAGE),
      filter ? history.count(q) : null,
      filter ? null : history.count({})
    ])
    // 입력이 바뀌는 사이에 늦게 도착한 결과는 버린다
    if (gen !== generation) return
    set({ filter, items, matchCount: count, hasMore: items.length === PAGE, ...(total !== null ? { total } : {}) })
  },
  matchingIds: async () => (await getStorage()).history.ids(filterToQuery(get().filter)),
  favoriteIds: async () => (await getStorage()).history.ids({ fav: true }),
  // 화면의 사본이 아니라 DB의 것을 고친다 — 사본에는 없는 표시(프로젝트 분류 등)를 지우지 않게,
  // 목록 밖(필터·페이지 밖)의 그림도 기록되게
  toggleFav: (id) =>
    exclusive(async () => {
      const { history } = await getStorage()
      const meta = await history.get(id)
      if (!meta) return
      const on = !meta.fav
      await history.put(withFav(meta, on))
      set((s) => patchLists(s, new Set([id]), (m) => withFav(m, on)))
    }),
  setFav: (ids, on) =>
    exclusive(async () => {
      const { history } = await getStorage()
      const changed: number[] = []
      // 수천 장이어도 한꺼번에 읽지 않는다
      for (let i = 0; i < ids.length; i += 200) {
        const metas = await history.getMany(ids.slice(i, i + 200))
        const next = metas.filter((m) => !!m.fav !== on).map((m) => withFav(m, on))
        await history.putMany(next)
        for (const m of next) changed.push(m.id)
      }
      if (changed.length) set((s) => patchLists(s, new Set(changed), (m) => withFav(m, on)))
      return changed
    }),
  markSaved: (id, path) =>
    exclusive(async () => {
      const { history } = await getStorage()
      const meta = await history.get(id)
      if (!meta) return
      await history.put(withSaved(meta, path))
      const f = get().filter
      set((s) => {
        const lists = patchLists(s, new Set([id]), (m) => withSaved(m, path))
        if (!(f && 'unsaved' in f)) return lists
        // 미저장만 보는 중이면 저장한 그림은 히스토리 목록에서 빠진다. 그 목록에서 크게 보고 있었다면 다음 그림으로 넘어간다
        // (결과 탭의 최근 목록에는 그대로 남는다)
        const i = s.items.findIndex((m) => m.id === id)
        if (i < 0) return lists
        const rest = s.items.filter((m) => m.id !== id)
        return {
          ...lists,
          items: rest,
          matchCount: s.matchCount !== null ? Math.max(0, s.matchCount - 1) : null,
          viewing:
            s.viewing === id && s.viewFrom === 'history' ? (rest[Math.min(i, rest.length - 1)]?.id ?? null) : s.viewing
        }
      })
    }),
  init: async () => {
    const gen = ++generation
    ++recentGeneration
    const { history } = await getStorage()
    const [items, total] = await Promise.all([history.list({}, PAGE), history.count({})])
    if (gen !== generation) return
    // 처음에는 필터가 없으니 두 목록이 같은 첫 페이지로 시작한다
    set({
      items,
      total,
      loaded: true,
      hasMore: items.length < total,
      recent: items,
      recentHasMore: items.length < total,
      filter: null,
      matchCount: null
    })
  },
  loadMore: async () => {
    // 스크롤이 빨라 여러 번 불려도 한 번에 하나씩
    if (loadingMore) return loadingMore
    const { items, filter, hasMore } = get()
    const last = items[items.length - 1]
    if (!hasMore || !last) return
    const gen = generation
    loadingMore = (async () => {
      const { history } = await getStorage()
      const more = await history.list(filterToQuery(filter), PAGE, last.id)
      if (gen !== generation) return
      set((s) => ({ items: [...s.items, ...more], hasMore: more.length === PAGE }))
    })().finally(() => {
      loadingMore = null
    })
    return loadingMore
  },
  loadMoreRecent: async () => {
    if (loadingRecent) return loadingRecent
    const { recent, recentHasMore } = get()
    const last = recent[recent.length - 1]
    if (!recentHasMore || !last) return
    const gen = recentGeneration
    loadingRecent = (async () => {
      const { history } = await getStorage()
      const more = await history.list({}, PAGE, last.id)
      if (gen !== recentGeneration) return
      set((s) => ({ recent: [...s.recent, ...more], recentHasMore: more.length === PAGE }))
    })().finally(() => {
      loadingRecent = null
    })
    return loadingRecent
  },
  add: async (meta, blob) => {
    meta = { ...meta, unsaved: 1 }
    fresh.set(meta.id, meta.project?.projectId ?? null)
    let stored = false
    try {
      await (await getStorage()).history.add(meta, blob)
      stored = true
      const f = get().filter
      const matches =
        !f ||
        'unsaved' in f ||
        ('sceneId' in f && f.sceneId === meta.sceneId) ||
        ('search' in f && matchesSearch(searchText(meta), searchTerms(f.search)))
      set((s) => {
        // 결과 탭 목록에는 필터와 상관없이 늘 넣는다. 너무 길어지면 앞쪽만 남긴다 (그 목록을 뷰어로 넘겨 보는 중이면 그대로)
        let recent = [meta, ...s.recent]
        let recentHasMore = s.recentHasMore
        if (recent.length > RECENT_MAX && !(s.viewing !== null && s.viewFrom === 'recent')) {
          recent = recent.slice(0, RECENT_MAX - PAGE)
          recentHasMore = true
          recentGeneration++ // 줄이기 전의 끝에서 이어 읽던 결과는 버린다
        }
        return {
          items: matches ? [meta, ...s.items] : s.items,
          recent,
          recentHasMore,
          total: s.total + 1,
          matchCount: matches && s.matchCount !== null ? s.matchCount + 1 : s.matchCount
        }
      })
      // 보관 한도를 넘으면 즐겨찾기를 뺀 오래된 것부터 정리.
      // ── Phase 5: 프로젝트 그림(탈락 제외)·내보낸 그림은 자동으로 지우지 않는다 — 사용자가 직접 지울 때만
      const limit = useSettings.getState().historyLimit
      const over = limit > 0 ? get().total - limit : 0
      if (over > 0) {
        // 방금 넣은 그림도 지우지 않는다 — 프로젝트 그림은 이 함수가 끝난 뒤에야 프로젝트에 들어가고,
        // 남길 그림이 한도를 다 채웠을 때 가장 오래된 "지울 수 있는" 그림이 바로 이것이다 (그때는 한도를 잠시 넘긴다).
        // 동시에 넣는 다른 그림(넣는 중이거나 아직 조합에 들어가지 않은 프로젝트 그림)도 남긴다
        const keep = projectKeptImageIds()
        keep.add(meta.id)
        for (const id of freshKeep()) keep.add(id)
        const ids = await (await getStorage()).history.oldestIds(over, keep)
        if (ids.length) await get().remove(ids)
      }
    } finally {
      // 프로젝트 그림은 조합에 들어갈 때까지 남겨 둔다 (freshKeep이 거둔다)
      if (!meta.project || !stored) fresh.delete(meta.id)
    }
  },
  remove: async (ids) => {
    await (await getStorage()).history.remove(ids)
    // 이전 히스토리 옮기기가 끝나기 전이면 예전 저장소에서도 지운다 — 다음 옮기기에서 되살아나지 않게
    await forgetLegacy(ids).catch((e: unknown) => console.warn('이전 히스토리에서 지우지 못했습니다', e))
    useProjects.getState().forgetImages(ids) // ── Phase 5: 지운 그림을 프로젝트 조합에서도 뺀다
    const gone = new Set(ids)
    set((s) => {
      const removed = s.items.filter((m) => gone.has(m.id)).length
      return {
        items: s.items.filter((m) => !gone.has(m.id)),
        recent: s.recent.some((m) => gone.has(m.id)) ? s.recent.filter((m) => !gone.has(m.id)) : s.recent,
        total: Math.max(0, s.total - ids.length),
        matchCount: s.matchCount !== null ? Math.max(0, s.matchCount - removed) : null,
        viewing: s.viewing !== null && gone.has(s.viewing) ? null : s.viewing
      }
    })
  },
  clear: async () => {
    const { history } = await getStorage()
    // 옮기기가 끝나기 전이면 지금 히스토리에 있는(옮겨진) 장만 예전 저장소에서도 지운다. 아직 옮기지 않은 장은 남긴다
    const moved = (await legacyPending()) ? await history.ids({}) : []
    await history.clear()
    if (moved.length) await forgetLegacy(moved).catch((e: unknown) => console.warn('이전 히스토리에서 지우지 못했습니다', e))
    forgetAllProjectImages() // ── Phase 5
    recentGeneration++
    set({ items: [], recent: [], recentHasMore: false, total: 0, hasMore: false, viewing: null, matchCount: get().filter ? 0 : null })
  },
  view: (id, from) => set((s) => ({ viewing: id, viewFrom: from ?? s.viewFrom })),
  repairThumb: async (id) => {
    if (repaired.has(id)) return
    repaired.add(id)
    const meta = get().items.find((m) => m.id === id) ?? get().recent.find((m) => m.id === id)
    if (!meta) return
    try {
      const { history, files } = await getStorage()
      const original = await history.readOriginal(meta.id, meta.mime)
      if (!original) return
      const thumb = await makeThumb(original)
      const path = thumbPathFor(meta.id, 'image/jpeg')
      await files.write(path, thumb)
      const url = await history.setThumb(meta.id, path)
      // 같은 주소면 웹뷰가 깨진 그림을 기억하고 있을 수 있어 덧붙인다
      const shown = url.startsWith('blob:') ? url : `${url}?v=${Date.now()}`
      set((s) => patchLists(s, new Set([id]), (m) => ({ ...m, thumb: shown })))
    } catch {
      /* 원본도 없으면 그대로 둔다 */
    }
  }
}))

/**
 * 고른 장이 모두 즐겨찾기인지 (여러 장 별 단추가 "빼기"인지 "넣기"인지).
 * 읽어 둔 장은 화면의 것으로, 읽어 두지 않은 장(모두 선택으로 페이지 밖까지 고른 것)은 favIds로 본다 — favIds를 아직 모르면 false
 */
export function allFavorite(selected: ReadonlySet<number>, loaded: readonly HistoryMeta[], favIds: ReadonlySet<number> | null): boolean {
  if (!selected.size) return false
  const shown = new Map<number, boolean>()
  for (const m of loaded) if (selected.has(m.id)) shown.set(m.id, !!m.fav)
  for (const id of selected) {
    const fav = shown.get(id) ?? favIds?.has(id)
    if (!fav) return false
  }
  return true
}

/** 방금 받은 원본의 object URL (최근 40장) — 파일을 다시 읽지 않고 바로 띄운다 */
const primed = new Map<number, string>()

/** 방금 받은 원본을 캐시에 미리 넣어, 결과 화면이 썸네일로 깜빡이지 않고 바로 보이게 한다 */
export function primeImageUrl(id: number, blob: Blob): void {
  if (primed.has(id)) return
  primed.set(id, URL.createObjectURL(blob))
  while (primed.size > 40) {
    const [oldId, oldUrl] = primed.entries().next().value as [number, string]
    URL.revokeObjectURL(oldUrl)
    primed.delete(oldId)
  }
}

/** 원본 이미지 주소 — 휴대폰은 파일 주소(웹뷰가 디스크에서 바로 읽는다), 브라우저는 object URL */
export async function imageUrl(id: number, mime: string): Promise<string | null> {
  const hit = primed.get(id)
  if (hit) return hit
  const url = await (await getStorage()).history.originalUrl(id, mime)
  return url || null
}
