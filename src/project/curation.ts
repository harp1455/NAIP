/**
 * 선별 도우미 — 조합별로 그림을 모으고, 채택/보류/탈락 표시, 대표 이미지, 교체(버전), 개수·상태 계산.
 * 모두 새 객체를 돌려주는 순수 함수다 (저장소는 store.ts가 이 함수들로 상태를 바꾼다).
 */
import { pathKey } from './template'
import { CURATION_LABEL, type AssetImage, type AssetItem, type AssetStatus, type CurationMark } from './types'

export function emptyItem(key: string): AssetItem {
  return { key, images: [], queued: 0, generating: 0, failed: 0 }
}

export interface CurationCounts {
  total: number
  unreviewed: number
  adopted: number
  hold: number
  rejected: number
}

export function curationCounts(item: AssetItem | undefined): CurationCounts {
  const c: CurationCounts = { total: 0, unreviewed: 0, adopted: 0, hold: 0, rejected: 0 }
  for (const img of item?.images ?? []) {
    c.total++
    c[img.mark]++
  }
  return c
}

/** 진행률 = 채택 / 목표 (0~1, 목표를 넘겨 채택해도 1) */
export function progressOf(adopted: number, target: number): number {
  if (target <= 0) return 1
  return Math.min(1, Math.max(0, adopted / target))
}

/**
 * 조합의 상태. 우선순위: 생성 중 → 생성 대기 → 재생성 필요(사용자 표시) → 채택/내보내기 완료(목표 달성)
 * → 선별 필요(미선별·보류가 남음) → 미생성(그림 없음) / 재생성 필요(다 골랐는데 목표 미달 또는 실패만 있음).
 * device: 이 프로젝트의 저장할 곳이 휴대폰 갤러리 (save.exportsToDevice) — 그때는 갤러리에 저장한 것만 내보내기 완료로
 * (ZIP으로만 받은 그림은 휴대폰에 파일이 없다). 아니면(ZIP·R2로 받는 프로젝트) ZIP으로 받은 것도 완료
 */
export function itemStatus(item: AssetItem | undefined, target: number, device = false): AssetStatus {
  if (!item) return 'pending'
  if (item.generating > 0) return 'generating'
  if (item.queued > 0) return 'queued'
  if (item.redo) return 'redo'
  const c = curationCounts(item)
  const goal = Math.max(1, target)
  if (c.adopted >= goal) {
    const adopted = item.images.filter((i) => i.mark === 'adopted')
    return adopted.every((i) => i.exported && !(device && i.exported.zip)) ? 'exported' : 'adopted'
  }
  if (c.unreviewed > 0 || c.hold > 0) return 'review'
  if (c.total === 0) return item.failed > 0 ? 'redo' : 'pending'
  return 'redo'
}

/** 키를 가진 것들을 조합 키별로 모은다 (처음 나온 순서 유지) */
export function groupByCombination<T>(list: readonly T[], keyOf: (x: T) => string | undefined): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const x of list) {
    const key = keyOf(x)
    if (key === undefined) continue
    const arr = out.get(key)
    if (arr) arr.push(x)
    else out.set(key, [x])
  }
  return out
}

export type NewAssetImage = Omit<AssetImage, 'mark' | 'slot' | 'version' | 'replaces' | 'supersededBy' | 'exported'> & {
  mark?: CurationMark
}

/**
 * 생성된 그림을 조합에 넣는다 (같은 id가 이미 있으면 그대로). 성공한 장은 실패 하나를 상쇄하고,
 * 생성 중·대기 장수를 하나 줄인다 (리드가 시작/끝을 따로 알리지 않아도 맞게)
 */
export function addImage(item: AssetItem, image: NewAssetImage, opts: { fromQueue?: boolean } = {}): AssetItem {
  if (item.images.some((i) => i.id === image.id)) return item
  const next: AssetItem = {
    ...item,
    images: [...item.images, { ...image, mark: image.mark ?? 'unreviewed' }],
    failed: Math.max(0, item.failed - 1)
  }
  if (opts.fromQueue !== false) {
    if (next.generating > 0) next.generating--
    else if (next.queued > 0) next.queued--
  }
  if (image.mark === 'adopted') return assignSlots(next, [image.id])
  return next
}

/** 비어 있는 가장 작은 채택 칸 */
function freeSlot(images: readonly AssetImage[]): number {
  const used = new Set(images.filter((i) => i.mark === 'adopted' && i.slot).map((i) => i.slot!))
  let n = 1
  while (used.has(n)) n++
  return n
}

/** 칸이 없는 채택 그림에 칸을 준다 */
function assignSlots(item: AssetItem, ids: readonly number[]): AssetItem {
  const images = item.images.map((i) => ({ ...i }))
  for (const id of ids) {
    const img = images.find((i) => i.id === id)
    if (!img || img.mark !== 'adopted' || img.slot) continue
    img.slot = freeSlot(images)
    img.version ??= 1
  }
  return { ...item, images }
}

/**
 * 채택/보류/탈락/미선별 표시. 채택하면 빈 칸을 받고, 채택을 풀면 칸을 내놓는다
 * (칸의 이미지 코드는 item.codes에 남아 다음에 그 칸을 받는 그림이 이어 쓴다)
 */
export function setMarks(item: AssetItem, ids: readonly number[], mark: CurationMark): AssetItem {
  const hit = new Set(ids)
  let changed = false
  const images = item.images.map((i) => {
    if (!hit.has(i.id) || i.mark === mark) return i
    changed = true
    const next: AssetImage = { ...i, mark }
    if (mark !== 'adopted') {
      delete next.slot
      delete next.version
    }
    return next
  })
  if (!changed) return item
  const next: AssetItem = { ...item, images }
  // 사용자가 "재생성 필요"로 표시했어도 새로 채택하면 표시를 거둔다
  if (mark === 'adopted') delete next.redo
  if (next.representative !== undefined && hit.has(next.representative) && mark === 'rejected') delete next.representative
  return mark === 'adopted' ? assignSlots(next, ids) : next
}

/**
 * 채택한 그림을 새 그림으로 교체 — 새 그림이 같은 칸·다음 버전을 물려받고(파일 이름·코드 유지),
 * 이전 그림은 탈락으로 바뀌며 supersededBy로 이어진다. 대표 이미지였으면 새 그림이 대표가 된다
 */
export function replaceAdopted(item: AssetItem, oldId: number, newId: number): AssetItem {
  const old = item.images.find((i) => i.id === oldId)
  const fresh = item.images.find((i) => i.id === newId)
  if (!old || !fresh || oldId === newId || old.mark !== 'adopted') return item
  const slot = old.slot ?? freeSlot(item.images.filter((i) => i.id !== oldId))
  const images = item.images.map((i): AssetImage => {
    if (i.id === oldId) {
      const prev: AssetImage = { ...i, mark: 'rejected', supersededBy: newId }
      delete prev.slot
      return prev
    }
    if (i.id === newId) {
      const next: AssetImage = { ...i, mark: 'adopted', slot, version: (old.version ?? 1) + 1, replaces: oldId }
      delete next.supersededBy
      return next
    }
    return i
  })
  const next: AssetItem = { ...item, images }
  if (item.representative === oldId) next.representative = newId
  delete next.redo
  return next
}

/** 그림의 버전 사슬 (처음 버전 → 지금 그림 순). 교체 기록을 replaces로 거슬러 올라간다 */
export function versionChain(item: AssetItem, id: number): AssetImage[] {
  const byId = new Map(item.images.map((i) => [i.id, i]))
  const chain: AssetImage[] = []
  const seen = new Set<number>()
  // 최신 쪽으로 먼저 따라간 뒤 거꾸로 올라간다
  let cur = byId.get(id)
  while (cur?.supersededBy !== undefined && byId.has(cur.supersededBy) && !seen.has(cur.id)) {
    seen.add(cur.id)
    cur = byId.get(cur.supersededBy)
  }
  seen.clear()
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id)
    chain.unshift(cur)
    cur = cur.replaces !== undefined ? byId.get(cur.replaces) : undefined
  }
  return chain
}

/** 대표 이미지 지정 (조합에 없는 그림이면 그대로) */
export function setRepresentative(item: AssetItem, id: number | null): AssetItem {
  if (id === null) {
    const next = { ...item }
    delete next.representative
    return next
  }
  if (!item.images.some((i) => i.id === id)) return item
  return { ...item, representative: id }
}

/** 대표 이미지 — 지정한 것 → 채택 첫 칸 → 보류 중 최신 → 미선별 중 최신 → 아무 그림 중 최신 */
export function representativeOf(item: AssetItem | undefined): AssetImage | null {
  if (!item || !item.images.length) return null
  const chosen = item.representative !== undefined ? item.images.find((i) => i.id === item.representative) : undefined
  if (chosen && chosen.mark !== 'rejected') return chosen
  const adopted = adoptedImages(item)
  if (adopted.length) return adopted[0]
  const newest = (mark?: CurationMark): AssetImage | undefined =>
    item.images.filter((i) => !mark || i.mark === mark).reduce<AssetImage | undefined>((a, b) => (!a || b.ts > a.ts ? b : a), undefined)
  return newest('hold') ?? newest('unreviewed') ?? newest() ?? null
}

/** 채택 그림 (칸 순서) */
export function adoptedImages(item: AssetItem | undefined): AssetImage[] {
  return (item?.images ?? [])
    .filter((i) => i.mark === 'adopted')
    .sort((a, b) => (a.slot ?? Infinity) - (b.slot ?? Infinity) || a.ts - b.ts)
}

/** 그림을 조합에서 뺀다 (히스토리에서 지웠을 때). 칸 코드는 남는다 */
export function removeImages(item: AssetItem, ids: readonly number[]): AssetItem {
  const hit = new Set(ids)
  if (!item.images.some((i) => hit.has(i.id))) return item
  const next: AssetItem = { ...item, images: item.images.filter((i) => !hit.has(i.id)) }
  if (next.representative !== undefined && hit.has(next.representative)) delete next.representative
  return next
}

/**
 * 내보낸 경로 기록 (채택 칸이 있으면 그 칸의 경로도 — 다음에 그 칸을 받는 그림이 같은 파일을 쓴다).
 * 같은 파일을 가리키던 다른 그림의 기록은 지운다 — 그 파일은 이제 이 그림이라, 남겨 두면 그 그림을 다시
 * 채택했을 때 "새 것만"에서 빠지고 목록에 한 파일이 두 그림(두 코드)으로 실린다.
 * zip: ZIP 안 경로 (기기에 이 경로의 파일이 없다) — zip 표시를 붙이고, 갤러리에 쓴 기록이 있으면 그것을 지킨다
 * (갤러리 기록이 기기 파일을 "제 것"으로 알아보는 근거라, ZIP 기록으로 덮으면 다음 갤러리 저장이 _2를 만든다).
 * 다른 그림의 기록은 같은 종류(기기·ZIP)끼리만 지우고, 칸 경로(slotPaths)는 기기 기록만 남긴다
 */
export function markExported(item: AssetItem, id: number, path: string, at: number, bytes?: number, zip = false): AssetItem {
  const image = item.images.find((i) => i.id === id)
  if (!image) return item
  if (zip && image.exported && !image.exported.zip) return item
  const same = pathKey(path)
  const next: AssetItem = {
    ...item,
    images: item.images.map((i) => {
      if (i.id === id) return { ...i, exported: { path, at, ...(bytes !== undefined ? { bytes } : {}), ...(zip ? { zip: true as const } : {}) } }
      if (i.exported && !!i.exported.zip === zip && pathKey(i.exported.path) === same) {
        const { exported: _, ...rest } = i
        return rest
      }
      return i
    })
  }
  if (!zip && image.mark === 'adopted' && image.slot !== undefined) next.slotPaths = { ...(item.slotPaths ?? {}), [String(image.slot)]: path }
  return next
}

/**
 * 이 경로를 가리키던 다른 그림(keep 말고)의 내보낸 기록을 지운다 — 다른 조합의 그림이 기기의 같은 파일을
 * 덮어썼을 때 (markExported가 한 조합 안에서 하는 정리를 프로젝트 전체로).
 * 그 경로를 기억한 채택 칸(slotPaths)도 잊는다 — 남겨 두면 그 칸의 그림이 다음 내보내기에서 이 파일을 "제 파일"로
 * 물려받아(previousExportPath) 지금 이름 규칙·중복 처리를 무시하고 다른 조합의 그림을 덮어쓴다
 */
export function forgetExportedPath(item: AssetItem, path: string, keep: number): AssetItem {
  const same = pathKey(path)
  // ZIP 안 경로 기록은 기기 파일이 아니라 그대로 둔다
  const hit = (i: AssetImage): boolean => i.id !== keep && i.exported !== undefined && !i.exported.zip && pathKey(i.exported.path) === same
  const keepSlot = item.images.find((i) => i.id === keep && i.mark === 'adopted')?.slot
  const staleSlots = Object.entries(item.slotPaths ?? {})
    .filter(([slot, p]) => pathKey(p) === same && slot !== String(keepSlot))
    .map(([slot]) => slot)
  if (!item.images.some(hit) && !staleSlots.length) return item
  const next: AssetItem = {
    ...item,
    images: item.images.map((i) => {
      if (!hit(i)) return i
      const { exported: _, ...rest } = i
      return rest
    })
  }
  if (staleSlots.length) {
    const slotPaths = { ...item.slotPaths }
    for (const slot of staleSlots) delete slotPaths[slot]
    if (Object.keys(slotPaths).length) next.slotPaths = slotPaths
    else delete next.slotPaths
  }
  return next
}

/** 생성 대기·생성 중·실패 장수 조정 (음수가 되지 않게) */
export function bumpRuntime(
  item: AssetItem,
  delta: Partial<Record<'queued' | 'generating' | 'failed', number>>
): AssetItem {
  return {
    ...item,
    queued: Math.max(0, item.queued + (delta.queued ?? 0)),
    generating: Math.max(0, item.generating + (delta.generating ?? 0)),
    failed: Math.max(0, item.failed + (delta.failed ?? 0))
  }
}

/** 채택 칸의 이미지 코드를 정해 둔다 (이미 있으면 그대로) */
export function setSlotCodes(item: AssetItem, codes: Record<number, string>): AssetItem {
  const merged = { ...(item.codes ?? {}) }
  let changed = false
  for (const [slot, code] of Object.entries(codes)) {
    if (merged[slot]) continue
    merged[slot] = code
    changed = true
  }
  return changed ? { ...item, codes: merged } : item
}

// ── 빠른 선별 (한 번에 여러 장) · 되돌리기 ─────────────────────────────────────

/** 표시를 바꾼 그림 하나 — 되돌릴 때 이 그림이 아직 to 표시이면 from으로 돌린다 */
export interface MarkChange {
  id: number
  from: CurationMark
  to: CurationMark
  /** 채택을 풀었으면 그때의 칸·버전 — 되돌릴 때 같은 칸으로 (칸에 붙은 이미지 코드·파일 이름이 다른 그림으로 옮겨가지 않게) */
  slot?: number
  version?: number
}

/** 한 조합에서 한 번에 바꾼 표시 (알림의 "되돌리기"용). 바꾸며 풀린 대표 그림도 기억한다 */
export interface MarkUndo {
  key: string
  changes: MarkChange[]
  representative?: number
  /**
   * 채택하며 거둔 "재생성 필요" 표시 — 그때 채택이던 그림 id. 되돌린 뒤 채택이 이 그림들뿐이면 표시를 되살린다
   * (그 사이 다른 그림을 새로 채택했으면 그 채택이 표시를 거둔 것이니 그대로)
   */
  redo?: { adopted: number[] }
}

/** 아직 고르지 않은 그림 (미선별·보류) */
const undecided = (m: CurationMark): boolean => m === 'unreviewed' || m === 'hold'

/** 미선별은 없고 보류만 남은 조합인가 (선별 필요로 남아 있는 조합) */
export function heldOnly(item: AssetItem | undefined): boolean {
  const c = curationCounts(item)
  return c.unreviewed === 0 && c.hold > 0
}

/** 여러 그림의 표시를 한 번에 바꾸고 되돌릴 기록을 남긴다 (같은 표시끼리 setMarks로 — 채택 칸도 같은 규칙) */
function applyChanges(item: AssetItem, changes: readonly MarkChange[]): { item: AssetItem; undo: MarkUndo } {
  let next = item
  const byMark = new Map<CurationMark, number[]>()
  for (const c of changes) byMark.set(c.to, [...(byMark.get(c.to) ?? []), c.id])
  for (const m of ['rejected', 'hold', 'unreviewed', 'adopted'] as const) {
    const ids = byMark.get(m)
    if (ids?.length) next = setMarks(next, ids, m)
  }
  const undo: MarkUndo = { key: item.key, changes: [...changes] }
  if (item.representative !== undefined && next.representative === undefined) undo.representative = item.representative
  if (item.redo && !next.redo) undo.redo = { adopted: item.images.filter((i) => i.mark === 'adopted').map((i) => i.id) }
  return { item: next, undo }
}

/**
 * 고른 여러 그림을 한 표시로 (선별 시트의 선택 모드) — 되돌릴 기록을 남긴다. 채택을 푼 그림은 그때의 칸·버전도 기억한다
 */
export function markImages(item: AssetItem, ids: readonly number[], mark: CurationMark): { item: AssetItem; undo: MarkUndo } {
  const hit = new Set(ids)
  const changes = item.images
    .filter((i) => hit.has(i.id) && i.mark !== mark)
    .map(
      (i): MarkChange => ({
        id: i.id,
        from: i.mark,
        to: mark,
        ...(i.mark === 'adopted' && i.slot !== undefined ? { slot: i.slot, ...(i.version !== undefined ? { version: i.version } : {}) } : {})
      })
    )
  if (!changes.length) return { item, undo: { key: item.key, changes: [] } }
  return applyChanges(item, changes)
}

/** 이 그림들을 채택하면 채택이 몇 장이 되는지 (이미 채택인 것은 그대로 센다) */
export function adoptedAfter(item: AssetItem | undefined, ids: readonly number[]): number {
  const hit = new Set(ids)
  return (item?.images ?? []).filter((i) => i.mark === 'adopted' || hit.has(i.id)).length
}

/**
 * 채택 목표를 넘겨 채택하게 되면 물을 글 (넘지 않으면 null). 목표를 넘긴 채택도 모두 내보내지고(_01, _02 …)
 * R2라면 코드도 늘어나니, 잘못 눌렀는지 한 번 묻는다
 */
export function overTargetQuestion(item: AssetItem | undefined, ids: readonly number[], target: number): string | null {
  const goal = Math.max(1, target)
  const now = curationCounts(item).adopted
  const after = adoptedAfter(item, ids)
  if (after <= goal || after <= now) return null
  return [
    `채택 목표 ${goal}장을 넘겨 ${after}장을 채택할까요?`,
    '채택한 그림은 모두 내보냅니다. 채택 그림을 바꾸려면 "교체"를 쓰세요.'
  ].join('\n')
}

/**
 * "이 그림 채택 · 나머지 탈락" — id를 채택하고(이미 채택이면 그대로) 아직 고르지 않은 다른 그림(미선별·보류)을 모두 탈락으로.
 * 이미 채택한 다른 그림은 건드리지 않는다 (칸·코드·내보낸 파일이 그대로). 그림은 지우지 않는다 — 탈락은 표시일 뿐
 */
export function adoptRejectRest(item: AssetItem, id: number): { item: AssetItem; undo: MarkUndo } {
  const target = item.images.find((i) => i.id === id)
  if (!target) return { item, undo: { key: item.key, changes: [] } }
  const changes: MarkChange[] = []
  if (target.mark !== 'adopted') changes.push({ id, from: target.mark, to: 'adopted' })
  for (const img of item.images) if (img.id !== id && undecided(img.mark)) changes.push({ id: img.id, from: img.mark, to: 'rejected' })
  return applyChanges(item, changes)
}

/**
 * "이 그림 채택 · 나머지 탈락"으로 탈락시킬 장수 — 쓸 수 없으면 0.
 * 하고 나면 채택이 목표를 채울 때만 쓴다 (목표 2에 채택 0이면 한 장만 채택되고 나머지가 다 탈락해 바로 "재생성 필요"가 되니 감춘다).
 * 이미 채택한 그림이 아니면 목표를 넘겨 채택하지도 않는다
 */
export function adoptRejectRestCount(item: AssetItem | undefined, id: number, target: number): number {
  const img = item?.images.find((i) => i.id === id)
  if (!item || !img) return 0
  const goal = Math.max(1, target)
  const others = item.images.filter((i) => i.id !== id && i.mark === 'adopted').length
  const rest = item.images.filter((i) => i.id !== id && undecided(i.mark)).length
  const fits = img.mark === 'adopted' ? others + 1 >= goal : others + 1 === goal
  return rest > 0 && fits ? rest : 0
}

/**
 * 보류를 한꺼번에 탈락으로 바꾸기 전에 물을 글 (조합 하나 · 여러 조합 공용).
 * 히스토리 보관 한도가 켜져 있으면 탈락한 그림이 한도 정리로 지워질 수 있다고 알린다 (지워진 뒤에는 되돌릴 수 없다)
 */
export function rejectHeldQuestion(combos: number, holds: number, historyLimit: number): string {
  return [
    combos > 1 ? `보류만 남은 조합 ${combos}개의 보류 ${holds}장을 모두 탈락으로 바꿀까요?` : `보류 ${holds}장을 모두 탈락으로 바꿀까요?`,
    '그림은 지우지 않고 표시만 바꿉니다. 바꾼 뒤 알림의 "되돌리기"로 되돌릴 수 있습니다.',
    `${combos > 1 ? '이 조합들은' : '이 조합은'} 채택 목표를 못 채워 "재생성 필요"가 됩니다 ("부족한 것만" 생성에 들어감).`,
    ...(historyLimit > 0
      ? [`히스토리 보관 한도(${historyLimit.toLocaleString('ko-KR')}장)가 켜져 있어, 탈락한 그림은 한도를 넘을 때 오래된 것부터 정리될 수 있습니다.`]
      : [])
  ].join('\n')
}

/**
 * 프로젝트를 지우기 전에 물을 글. 그림은 히스토리에 남지만, 프로젝트가 정리에서 지켜 주던 그림(projectKeptImageIds)도
 * 이제 다른 그림처럼 보관 한도를 따른다 — 한도가 켜져 있으면 그렇게 말한다 (지운 뒤 다음 생성에서 말없이 정리되지 않게).
 * loss를 주면 사라지는 선별 작업(손으로 적은 이름·상황, 이미지 코드, 채택)을 숫자로 적는다 — "기록만"이라고 하면 그 무게가 전해지지 않았다
 */
export function deleteProjectQuestion(
  name: string,
  busy: number,
  historyLimit: number,
  loss?: { named: number; coded: number; adopted: number }
): string {
  const n = (v: number): string => v.toLocaleString('ko-KR')
  const parts = loss
    ? [
        ...(loss.named ? [`캐릭터 이름·상황 ${n(loss.named)}장`] : []),
        ...(loss.adopted ? [`채택 ${n(loss.adopted)}장`] : []),
        ...(loss.coded ? [`이미지 코드 ${n(loss.coded)}개`] : [])
      ]
    : []
  return [
    `"${name}" 프로젝트를 삭제할까요?`,
    parts.length
      ? `손으로 정한 ${parts.join(', ')}${parts[parts.length - 1].endsWith('개') ? '와' : '과'} 내보내기·주소 규칙 같은 설정이 모두 사라집니다.`
      : '이 프로젝트의 설정·선별 기록이 사라집니다.',
    historyLimit > 0
      ? `만든 그림은 히스토리에 남습니다. 다만 히스토리 보관 한도(${historyLimit.toLocaleString('ko-KR')}장)가 켜져 있어, 삭제한 뒤에는 이 그림들도 한도를 넘을 때 오래된 것부터 정리될 수 있습니다 (남길 그림은 먼저 즐겨찾기하세요).`
      : '만든 그림은 히스토리에 그대로 남습니다.',
    '삭제한 뒤 잠깐 뜨는 "되돌리기"로 되살릴 수 있습니다.',
    ...(busy ? [`이 프로젝트의 그림 ${busy}장이 아직 대기·생성 중입니다.`] : [])
  ].join('\n')
}

/** 보류만 남은 조합의 보류 그림을 모두 탈락으로 (미선별이 남았으면 그대로 — 아직 고를 그림이 있다) */
export function rejectHeld(item: AssetItem): { item: AssetItem; undo: MarkUndo } {
  if (!heldOnly(item)) return { item, undo: { key: item.key, changes: [] } }
  const changes = item.images.filter((i) => i.mark === 'hold').map((i): MarkChange => ({ id: i.id, from: 'hold', to: 'rejected' }))
  return applyChanges(item, changes)
}

/**
 * 되돌리기 — 아직 바꾼 표시(to) 그대로인 그림만 이전 표시(from)로 돌린다 (그 사이 다시 고른 그림·지운 그림은 그대로).
 * 풀린 대표 그림은 지금 대표가 없고 그 그림이 남아 있으면 되살린다.
 * 채택하며 거둔 "재생성 필요" 표시는 되돌린 뒤 새로 채택된 그림이 없으면 되살린다 ("재생성 필요만" 생성에 다시 들어가게)
 */
export function undoMarks(item: AssetItem, undo: MarkUndo): AssetItem {
  const now = new Map(item.images.map((i) => [i.id, i.mark]))
  const live = undo.changes.filter((c) => now.get(c.id) === c.to)
  const back = live.map((c): MarkChange => ({ id: c.id, from: c.to, to: c.from }))
  let next = back.length ? applyChanges(item, back).item : item
  next = restoreSlots(next, live)
  const rep = undo.representative
  if (rep !== undefined && next.representative === undefined && next.images.some((i) => i.id === rep && i.mark !== 'rejected')) {
    next = { ...next, representative: rep }
  }
  if (undo.redo && !next.redo) {
    const was = new Set(undo.redo.adopted)
    if (next.images.every((i) => i.mark !== 'adopted' || was.has(i.id))) next = { ...next, redo: true }
  }
  return next
}

/**
 * 되돌려 다시 채택한 그림을 그때의 칸·버전으로 — 그 칸이 비어 있을 때만 (그 사이 다른 그림이 받은 칸은 빼앗지 않고 빈 칸으로).
 * 여러 장이면 setMarks가 고른 순서대로 칸을 주어 칸이 서로 바뀔 수 있어서, 되돌린 그림들의 칸을 한꺼번에 다시 고른다
 */
function restoreSlots(item: AssetItem, changes: readonly MarkChange[]): AssetItem {
  const wanted = new Map(changes.filter((c) => c.from === 'adopted' && c.slot !== undefined).map((c) => [c.id, c]))
  if (!wanted.size) return item
  const images = item.images.map((i) => ({ ...i }))
  const mine = images.filter((i) => wanted.has(i.id) && i.mark === 'adopted')
  for (const i of mine) delete i.slot
  const used = new Set(images.filter((i) => i.mark === 'adopted' && i.slot).map((i) => i.slot!))
  for (const i of mine) {
    const w = wanted.get(i.id)!
    if (used.has(w.slot!)) continue
    i.slot = w.slot
    if (w.version !== undefined) i.version = w.version
    used.add(w.slot!)
  }
  for (const i of mine) {
    if (i.slot) continue
    let n = 1
    while (used.has(n)) n++
    i.slot = n
    i.version ??= 1
    used.add(n)
  }
  return { ...item, images }
}

/** 바꾼 장수 한 줄 ("채택 1 · 탈락 3장") — 되돌리기 알림용 */
export function describeMarkUndo(undos: readonly MarkUndo[]): string {
  const n: Partial<Record<CurationMark, number>> = {}
  for (const u of undos) for (const c of u.changes) n[c.to] = (n[c.to] ?? 0) + 1
  const parts = (['adopted', 'rejected', 'hold', 'unreviewed'] as const).filter((m) => n[m]).map((m) => `${CURATION_LABEL[m]} ${n[m]}`)
  return parts.length ? `${parts.join(' · ')}장` : ''
}
