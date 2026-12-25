import { create } from 'zustand'
import type { HistoryFilter, HistoryMeta } from '../lib/db'
import { makeThumb } from '../lib/image'
import { getStorage } from '../storage'
import { filterToQuery, matchesSearch, searchTerms, searchText, thumbPathFor } from '../storage/history-repo'
import { forgetLegacy, legacyPending } from '../storage/legacy'
import { useSettings } from './settings'
import { toast } from './toast'
import { forgetAllProjectImages, projectKeptImageIds, UNDO_KEEP_MS, useProjects } from '../project/store' // ── Phase 5
import type { Project } from '../project/types'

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
 * 한쪽이 다른 쪽의 표시를 덮어 지운다 (예: 저장하는 중에 누른 즐겨찾기).
 * 보관 한도 정리(add)도 이 차례에 든다 — 즐겨찾기 빼기를 쓰는 도중에 정리가 끼어들면 방금 뺀 그림을 지운다.
 * 안에서 다시 exclusive를 기다리면 멈추므로, 이 안에서는 toggleFav·setFav·markSaved를 부르지 않는다
 */
let writing: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = writing.then(fn, fn)
  writing = run.catch(() => {})
  return run
}

/**
 * 메타데이터 하나를 읽고-고쳐-쓰기를 즐겨찾기·저장 표시와 같은 차례에서 한다 (project/assign.ts 분류 표시).
 * 이 차례 밖에서 읽고 쓰면 그 사이에 누른 즐겨찾기나 남긴 저장 표시를 옛 meta로 덮어 지운다
 */
export function historyWrite<T>(fn: () => Promise<T>): Promise<T> {
  return exclusive(fn)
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

/**
 * 즐겨찾기에서 뺀 그림이 보관 한도 정리로 지워질 수 있는 장수. next = 다음 생성 한 장의 정리에서 (되돌릴 틈이 지난 뒤),
 * max = 생성을 이어 가면 결국 (프로젝트가 남기는 그림 등 늘 남기는 것만 빼고 모두 — 틈 동안 들어온 그림만큼 한꺼번에 지워질 수 있다).
 * 한도가 꺼져 있거나 다음 생성에 남는 자리가 있으면 둘 다 0
 */
export interface PruneRisk {
  next: number
  max: number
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
  /** 즐겨찾기를 뒤집고 바뀐 뒤의 상태를 돌려준다 (그림이 없으면 null) */
  toggleFav: (id: number) => Promise<boolean | null>
  /** 여러 장을 즐겨찾기에 넣거나 뺀다. 실제로 바뀐 장의 id를 돌려준다 (되돌리기용) */
  setFav: (ids: number[], on: boolean) => Promise<number[]>
  /**
   * ids를 즐겨찾기에서 빼면(뺐으면) 그중 몇 장이 보관 한도 정리로 지워질 수 있는지 (PruneRisk) —
   * 뺀 뒤 되돌릴 틈(UNFAV_KEEP_MS) 동안 남겨 두는 것은 셈하지 않는다 (그 틈이 지난 뒤의 장수). 한도가 꺼져 있거나 남는 자리가 있으면 0
   */
  pruneRisk: (ids: number[]) => Promise<PruneRisk>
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

/**
 * 즐겨찾기에서 뺀 그림 (id → 이때까지 남김, ms). 뺀 뒤 되돌릴 틈 동안은 보관 한도 정리에서 지우지 않는다 —
 * 한도가 차 있으면 다음 생성(돌고 있는 생성의 다음 장)에서 바로 지워져, 알림의 "되돌리기"나 별을 다시 눌러도 그림이 없다.
 * 그동안 이 그림들은 한도 장수에도 세지 않는다 — 대신 새로 들어온 그림이 지워지지 않게 (그 사이에는 한도를 잠시 넘긴다).
 * 프로젝트의 한꺼번에 탈락(UNDO_KEEP_MS)과 같은 시간. 기억만 (앱을 다시 열면 비어 있다)
 */
const unfavKept = new Map<number, number>()
export const UNFAV_KEEP_MS = UNDO_KEEP_MS

function keepUnfav(ids: readonly number[], on: boolean, now = Date.now()): void {
  for (const id of ids) {
    if (on) unfavKept.delete(id)
    else unfavKept.set(id, now + UNFAV_KEEP_MS)
  }
}

/** 되돌릴 틈 안에 있는 뺀 그림 (지난 것은 거둔다) */
function heldUnfav(now = Date.now()): number[] {
  const out: number[] = []
  for (const [id, until] of unfavKept) {
    if (until > now) out.push(id)
    else unfavKept.delete(id)
  }
  return out
}

/**
 * 보관 한도 정리에서 지우지 않을 그림 — 프로젝트가 남기는 그림(projectKeptImageIds), 넣는 중이거나 아직 조합에 들어가지 않은
 * 그림(freshKeep), 방금 즐겨찾기에서 뺀 그림
 */
export function cleanupKeep(now = Date.now()): Set<number> {
  const keep = projectKeptImageIds(undefined, now)
  for (const id of freshKeep()) keep.add(id)
  for (const id of heldUnfav(now)) keep.add(id)
  return keep
}

/**
 * 다음 정리(over장, 오래된 것부터)에서 target 중 몇 장이 지워지는지 — oldestIds와 같은 규칙(즐겨찾기·keep 제외)으로,
 * target은 즐겨찾기가 아닌 것으로 친다 (빼기 전에 물을 때도 쓰게). ids는 순서 상관없이 히스토리의 모든 id
 */
export function countPruned(
  ids: readonly number[],
  favs: ReadonlySet<number>,
  target: ReadonlySet<number>,
  keep: ReadonlySet<number>,
  over: number
): number {
  if (over <= 0 || !target.size) return 0
  const asc = [...ids].sort((a, b) => a - b)
  let taken = 0
  let hit = 0
  for (const id of asc) {
    if (taken >= over) break
    if (keep.has(id) || (favs.has(id) && !target.has(id))) continue
    taken++
    if (target.has(id)) hit++
  }
  return hit
}

/**
 * 다음 생성 한 장이 보관 한도 정리로 지울 장수 — add 의 정리와 같은 규칙 (즐겨찾기·남길 그림 제외, 오래된 것부터).
 * limit·projects 를 주면 그 값으로 센다: 복원하기 전에 복원 뒤를 미리 셀 때 (설정을 덮어써 한도가 바뀌거나,
 * 프로젝트를 덮어써 그 그림을 남기던 프로젝트가 사라진다). 한도가 없으면 0
 */
export async function nextPruneCount(opts: { limit?: number; projects?: readonly Project[] } = {}): Promise<number> {
  return (await nextPruneIds(opts)).length
}

/** nextPruneCount 가 세는 그림들의 id */
async function nextPruneIds(opts: { limit?: number; projects?: readonly Project[] }): Promise<number[]> {
  const limit = opts.limit ?? useSettings.getState().historyLimit
  if (!(limit > 0)) return []
  const { history } = await getStorage()
  const now = Date.now()
  const held = heldUnfav(now)
  // add 는 넣은 뒤의 장수로 센다 (+1), 되돌릴 틈 안의 뺀 그림은 세지 않는다
  const over = (await history.count({})) + 1 - limit - held.length
  if (over <= 0) return []
  const keep = projectKeptImageIds(opts.projects ? { projects: [...opts.projects] } : undefined, now)
  for (const id of freshKeep()) keep.add(id)
  for (const id of held) keep.add(id)
  return history.oldestIds(over, keep)
}

/**
 * 보관 한도를 limit 로 바꾸면 다음 생성 때 지워질 장수와 그중 갤러리에 저장하지 않은 장수 — 설정에서 한도를 낮추기 전에 묻는다
 * (예전에는 말없이 바뀌고, 다음 생성 한 장에서 수백 장이 원본째 지워졌다)
 */
export async function limitPruneRisk(limit: number): Promise<{ total: number; unsaved: number }> {
  const ids = await nextPruneIds({ limit })
  if (!ids.length) return { total: 0, unsaved: 0 }
  const { history } = await getStorage()
  let unsaved = 0
  for (let i = 0; i < ids.length; i += 200) for (const m of await history.getMany(ids.slice(i, i + 200))) if (!m.saved) unsaved++
  return { total: ids.length, unsaved }
}

/** 보관 한도를 낮추기 전에 물을 글 (지워질 그림이 없으면 null). 셀 수 없으면 risk = null */
export function limitQuestion(limit: number, risk: { total: number; unsaved: number } | null): string | null {
  const n = (v: number): string => v.toLocaleString('ko-KR')
  if (risk && !risk.total) return null
  const what = risk
    ? `다음 생성 때 즐겨찾기와 프로젝트 그림(탈락 제외)을 뺀 오래된 이미지 ${n(risk.total)}장이 원본째 앱에서 지워집니다${risk.unsaved ? ` (그중 갤러리에 저장하지 않은 것 ${n(risk.unsaved)}장)` : ''}.`
    : '지워질 장수를 셀 수 없습니다. 한도를 넘는 오래된 이미지는 다음 생성 때 원본째 앱에서 지워집니다.'
  return [`히스토리 보관 한도를 ${n(limit)}장으로 낮출까요?`, what, '지운 그림은 되돌릴 수 없습니다.'].join('\n')
}

/** 여러 장 빼기 전에 물어야 하는지 — 지워질 수 있는 장이 있거나 셀 수 없을 때 (risk = null) */
export function shouldAskUnfav(risk: PruneRisk | null): boolean {
  return risk === null || risk.max > 0
}

/** 여러 장 즐겨찾기 빼기 전에 물을 글 — 뺀 그림이 보관 한도 정리로 지워질 수 있을 때 (셀 수 없으면 risk = null) */
export function unfavQuestion(count: number, risk: PruneRisk | null, limit: number): string {
  const n = (v: number): string => v.toLocaleString('ko-KR')
  const why =
    risk === null
      ? `보관 한도(${n(limit)}장)가 켜져 있어, 뺀 그림은 한도를 넘으면 오래된 것부터 지워질 수 있습니다.`
      : risk.next <= 0
        ? `보관 한도가 ${n(limit)}장이라 생성을 이어 가면 이 중 최대 ${n(risk.max)}장이 오래된 것부터 지워질 수 있습니다.`
        : risk.max > risk.next
          ? `보관 한도가 ${n(limit)}장이라 이 중 ${n(risk.next)}장은 다음 생성 때, 생성을 이어 가면 최대 ${n(risk.max)}장까지 지워질 수 있습니다.`
          : `보관 한도가 ${n(limit)}장이라 이 중 ${n(risk.next)}장은 다음 생성 때 지워질 수 있습니다.`
  // 되돌리기 단추는 잠깐(히스토리 탭의 알림, 6초) 뜬다 — 그 뒤에는 되돌릴 틈 동안 다시 즐겨찾기에 넣어야 남는다
  return [
    `선택한 ${n(count)}장을 즐겨찾기에서 뺄까요?`,
    why,
    `뺀 뒤 잠깐 뜨는 "되돌리기"로 되돌릴 수 있습니다. 놓쳐도 ${Math.round(UNFAV_KEEP_MS / 60_000)}분 동안은 지우지 않으니 그 안에 다시 즐겨찾기에 넣으면 남습니다.`
  ].join('\n')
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
      if (!meta) return null
      const on = !meta.fav
      await history.put(withFav(meta, on))
      keepUnfav([id], on)
      set((s) => patchLists(s, new Set([id]), (m) => withFav(m, on)))
      return on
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
        keepUnfav(next.map((m) => m.id), on)
      }
      if (changed.length) set((s) => patchLists(s, new Set(changed), (m) => withFav(m, on)))
      return changed
    }),
  pruneRisk: async (ids) => {
    const none: PruneRisk = { next: 0, max: 0 }
    const limit = useSettings.getState().historyLimit
    if (!(limit > 0) || !ids.length) return none
    const { history } = await getStorage()
    // 다음 생성은 한 장을 더 넣고 한도까지 줄인다 (넣은 장 자신은 남긴다)
    const over = (await history.count({})) + 1 - limit
    if (over <= 0) return none
    // 되돌릴 틈이 지난 뒤를 센다 — 늘 남기는 것(프로젝트가 남기는 그림, 넣는 중인 그림)만 남기고,
    // 뺀 그림을 잠시 남겨 두는 것은 셈하지 않는다 (지금 고른 것도, 앞서 뺀 것도 그때는 풀려 있다)
    const keep = projectKeptImageIds()
    for (const id of freshKeep()) keep.add(id)
    const target = new Set(ids)
    const [all, favs] = await Promise.all([history.ids({}), history.ids({ fav: true })])
    const next = countPruned(all, new Set(favs), target, keep, over)
    // 생성을 이어 가면 늘 남기는 것을 뺀 고른 그림은 모두 언젠가 정리된다
    let max = 0
    for (const id of all) if (target.has(id) && !keep.has(id)) max++
    return { next, max }
  },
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
      const thumbUrl = await (await getStorage()).history.add(meta, blob)
      stored = true
      // 휴대폰은 방금 쓴 썸네일 파일 주소로 — 목록이 data: 썸네일 글을 들고 있지 않게 (다시 읽은 목록과 같은 모양)
      if (thumbUrl) meta = { ...meta, thumb: thumbUrl }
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
      // 정리가 실패해도 그림은 이미 저장됐다 — add를 실패로 끝내면 생성이 받은(과금한) 그림을 못 넣은 것으로 보고 멈춘다
      if (limit > 0) {
        // 즐겨찾기 고치기와 차례로 한다 — 여러 장 빼기가 쓰는 도중에 정리가 "남길 그림"을 먼저 읽고 방금 뺀 행을 그 뒤에 고르면
        // 되돌릴 틈 안의 그림을 지운다 (휴대폰은 DB 호출이 한 스레드에서 하나씩 돌아 그 틈이 넓다).
        // 함께 들어온 다른 그림의 정리와도 겹치지 않는다 (같은 장을 두 번 지우고 장수를 두 번 빼지 않게)
        await exclusive(async () => {
          // 되돌릴 틈 안의 뺀 그림은 세지 않는다 — 그것들 때문에 방금 들어온 그림이 대신 지워지지 않게
          const over = get().total - limit - heldUnfav().length
          if (over <= 0) return
          // 방금 넣은 그림도 지우지 않는다 — 프로젝트 그림은 이 함수가 끝난 뒤에야 프로젝트에 들어가고,
          // 남길 그림이 한도를 다 채웠을 때 가장 오래된 "지울 수 있는" 그림이 바로 이것이다 (그때는 한도를 잠시 넘긴다).
          // 동시에 넣는 다른 그림(넣는 중이거나 아직 조합에 들어가지 않은 프로젝트 그림)과, 방금 즐겨찾기에서 뺀 그림
          // (되돌릴 틈 동안)도 남긴다
          const keep = cleanupKeep()
          keep.add(meta.id)
          const ids = await (await getStorage()).history.oldestIds(over, keep)
          if (ids.length) await get().remove(ids)
          // 한꺼번에 여러 장을 지웠으면 알린다 (한도를 낮춘 뒤 첫 생성 등) — 한 장씩 밀려나는 것은 조용히
          if (ids.length > 1) toast(`보관 한도(${limit.toLocaleString('ko-KR')}장)를 넘어 오래된 이미지 ${ids.length.toLocaleString('ko-KR')}장을 앱에서 지웠습니다`)
        }).catch((e: unknown) => console.warn('보관 한도 정리 실패', e))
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
    for (const id of ids) unfavKept.delete(id)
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
    unfavKept.clear()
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

/**
 * 한 장 즐겨찾기를 뒤집는다 (뷰어·결과 탭의 별). 뺐는데 보관 한도가 차 있어 그 그림이 정리될 수 있으면 say로 알린다 —
 * 모르는 사이에 지워지지 않게 (뺀 뒤 잠깐은 지우지 않으니 그 안에 다시 누르면 남는다)
 */
export async function toggleFavNoted(id: number, say: (text: string, error?: boolean) => void): Promise<void> {
  try {
    const on = await useHistory.getState().toggleFav(id)
    if (on !== false) return
    const risk = await useHistory.getState().pruneRisk([id]).catch((): PruneRisk => ({ next: 0, max: 0 }))
    if (risk.max > 0) {
      const limit = useSettings.getState().historyLimit.toLocaleString('ko-KR')
      const when = risk.next > 0 ? '다음 생성 때' : '생성을 이어 가면'
      say(`즐겨찾기에서 뺐습니다 — 보관 한도가 ${limit}장이라 ${when} 지워질 수 있습니다`)
    }
  } catch (e) {
    say(`즐겨찾기를 바꾸지 못했습니다: ${(e as Error).message}`, true)
  }
}

/**
 * 방금 받은 원본의 object URL (최근 PRIMED_MAX장) — 파일을 다시 읽지 않고 바로 띄운다. URL이 살아 있는 동안 원본(장당 1~2MB)이
 * 메모리에 남으므로 지금 장과 그 앞 장 정도만 둔다 (휴대폰은 그 밖의 원본을 파일 주소로 바로 띄운다)
 */
const primed = new Map<number, string>()
export const PRIMED_MAX = 3

/** 방금 받은 원본을 캐시에 미리 넣어, 결과 화면이 썸네일로 깜빡이지 않고 바로 보이게 한다 */
export function primeImageUrl(id: number, blob: Blob): void {
  if (primed.has(id)) return
  primed.set(id, URL.createObjectURL(blob))
  while (primed.size > PRIMED_MAX) {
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
