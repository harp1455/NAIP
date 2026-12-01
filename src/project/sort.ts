/**
 * "뽑아 둔 그림 정리" 방식 (Project.mode === 'sort') — 순수 함수.
 *
 * 이미 만든 그림(히스토리·기기 파일)을 프로젝트에 넣고, 한 장씩 남김/뺌과 캐릭터 이름·상황을 정한 뒤
 * "캐릭터이름_상황.png"로 새 폴더에 내보낸다. 뺌은 표시만 하고 원본은 지우지 않는다.
 * 같은 이름이 겹치면 _2, _3 …을 붙인다 (내보내기 전에 알린다).
 */
import { pathKey, sanitizeName } from './template'
import type { PickedImage, PickMark, Project, ProjectMode } from './types'

export function projectMode(p: Pick<Project, 'mode'>): ProjectMode {
  return p.mode === 'sort' ? 'sort' : 'generate'
}

export function projectPicks(p: Pick<Project, 'picks'>): PickedImage[] {
  return Array.isArray(p.picks) ? p.picks : []
}

export interface NewPick {
  id: number
  source: PickedImage['source']
  fileName?: string
  hash?: string
  width?: number
  height?: number
  mime?: string
  /** 그림의 NAIP 캐릭터 이름 (있으면 미리 채운다) */
  character?: string
}

/** 이 프로젝트에 이미 넣은 파일의 해시 */
export function pickHashes(p: Pick<Project, 'picks'>): Set<string> {
  return new Set(projectPicks(p).flatMap((x) => (x.hash ? [x.hash] : [])))
}

/** 그림을 넣는다 — 이미 있는 그림(같은 히스토리 id나 같은 파일 내용)은 건너뛴다 */
export function addPicks(p: Project, list: readonly NewPick[], now = Date.now()): { project: Project; added: number; duplicates: number } {
  const have = new Set(projectPicks(p).map((x) => x.id))
  const hashes = pickHashes(p)
  const fresh: PickedImage[] = []
  let duplicates = 0
  for (const n of list) {
    if (have.has(n.id) || (n.hash && hashes.has(n.hash))) {
      duplicates++
      continue
    }
    have.add(n.id)
    if (n.hash) hashes.add(n.hash)
    const character = n.character?.trim()
    fresh.push({
      id: n.id,
      added: now,
      source: n.source,
      ...(n.fileName ? { fileName: n.fileName } : {}),
      ...(n.hash ? { hash: n.hash } : {}),
      ...(n.width ? { width: n.width } : {}),
      ...(n.height ? { height: n.height } : {}),
      ...(n.mime ? { mime: n.mime } : {}),
      mark: 'unreviewed',
      ...(character ? { character } : {})
    })
  }
  if (!fresh.length) return { project: p, added: 0, duplicates }
  return { project: { ...p, updatedAt: now, picks: [...projectPicks(p), ...fresh] }, added: fresh.length, duplicates }
}

export type PickPatch = Partial<Pick<PickedImage, 'mark' | 'character' | 'situation'>>

/** 한 장의 선별·이름을 바꾼다 (이름은 앞뒤 공백을 떼고, 비우면 지운다) */
export function patchPick(p: Project, id: number, patch: PickPatch, now = Date.now()): Project {
  let changed = false
  const picks = projectPicks(p).map((x) => {
    if (x.id !== id) return x
    const next: PickedImage = { ...x }
    if (patch.mark && patch.mark !== x.mark) next.mark = patch.mark
    for (const k of ['character', 'situation'] as const) {
      if (patch[k] === undefined) continue
      const v = patch[k]!.trim()
      if (v) next[k] = v
      else delete next[k]
    }
    if (next.mark === x.mark && next.character === x.character && next.situation === x.situation) return x
    changed = true
    return next
  })
  return changed ? { ...p, updatedAt: now, picks } : p
}

/** 프로젝트에서 뺀다 (히스토리의 원본은 그대로) */
export function removePicks(p: Project, ids: readonly number[], now = Date.now()): Project {
  const gone = new Set(ids)
  const picks = projectPicks(p)
  if (!picks.some((x) => gone.has(x.id))) return p
  return { ...p, updatedAt: now, picks: picks.filter((x) => !gone.has(x.id)) }
}

export function markPicksExported(
  p: Project,
  done: readonly { id: number; path: string; bytes?: number; zip?: boolean }[],
  at = Date.now()
): Project {
  if (!done.length) return p
  const byId = new Map(done.map((d) => [d.id, d]))
  return {
    ...p,
    updatedAt: at,
    picks: projectPicks(p).map((x) => {
      const d = byId.get(x.id)
      return d
        ? { ...x, exported: { path: d.path, at, ...(d.bytes !== undefined ? { bytes: d.bytes } : {}), ...(d.zip ? { zip: true } : {}) } }
        : x
    })
  }
}

/** 남겼는데 캐릭터 이름이나 상황이 비어 내보낼 수 없는 그림 */
export function missingName(x: PickedImage): boolean {
  return x.mark === 'kept' && (!x.character?.trim() || !x.situation?.trim())
}

export interface PickCounts {
  total: number
  unreviewed: number
  kept: number
  dropped: number
  /** 남겼지만 이름이 빠진 것 */
  missing: number
  /** 이름까지 있어 내보낼 수 있는 것 */
  ready: number
}

export function pickCounts(p: Pick<Project, 'picks'>): PickCounts {
  const c: PickCounts = { total: 0, unreviewed: 0, kept: 0, dropped: 0, missing: 0, ready: 0 }
  for (const x of projectPicks(p)) {
    c.total++
    c[x.mark]++
    if (x.mark === 'kept') {
      if (missingName(x)) c.missing++
      else c.ready++
    }
  }
  return c
}

/** 칩으로 보여 줄 이름 — 이 프로젝트에서 쓴 것(많이 쓴 순) 다음에 라이브러리 캐릭터 이름 */
export function nameSuggestions(p: Pick<Project, 'picks'>, libraryNames: readonly string[] = []): { characters: string[]; situations: string[] } {
  const rank = (values: (string | undefined)[]): string[] => {
    const n = new Map<string, number>()
    for (const v of values) {
      const t = v?.trim()
      if (t) n.set(t, (n.get(t) ?? 0) + 1)
    }
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([v]) => v)
  }
  const picks = projectPicks(p)
  const characters = rank(picks.map((x) => x.character))
  for (const name of libraryNames) {
    const t = name.trim()
    if (t && !characters.includes(t)) characters.push(t)
  }
  return { characters, situations: rank(picks.map((x) => x.situation)) }
}

/** 파일 이름 한 조각 (캐릭터 이름·상황) — 파일 이름에 쓸 수 없는 글자는 _로 */
export function cleanNamePart(s: string): string {
  return sanitizeName(s.trim(), { maxBytes: 90, maxLength: 60 })
}

/** 내보낼 폴더 이름 (한 단계) — 비우면 프로젝트 이름 */
export function sortFolderName(p: Pick<Project, 'name' | 'sortFolder'>): string {
  return sanitizeName((p.sortFolder ?? '').trim() || p.name, { maxBytes: 120, maxLength: 60 }) || 'NAIP'
}

export interface SortExportEntry {
  pick: PickedImage
  /** 번호 붙이기 전 이름 (캐릭터_상황) */
  base: string
  /** 확장자 뺀 최종 이름 */
  name: string
  fileName: string
  /** 폴더/파일 이름 */
  path: string
  /** 같은 이름 때문에 _2 … 를 붙였다 */
  renamed: boolean
  /** 기기에 있는 같은 경로가 이 그림이 지난번에 내보낸 파일이다 (덮어써도 된다) */
  own: boolean
  /** PNG가 아니라 PNG로 바꿔야 한다 */
  convert: boolean
}

export interface SortExportPlan {
  folder: string
  entries: SortExportEntry[]
  /** 겹친 이름 → 그 이름을 받은 장수 (기기에 있는 다른 파일과 겹친 것도 센다) */
  clashes: { base: string; count: number }[]
  skipped: { unreviewed: number; dropped: number; missing: number }
}

/**
 * 내보내기 계획 — 남김이고 캐릭터 이름·상황이 모두 있는 그림만, 넣은 순서대로.
 * existing: 기기에 이미 있는 경로(갤러리). 그 그림이 지난번에 내보낸 경로면 같은 이름을 다시 쓴다
 */
export function planSortExport(p: Project, opts: { folder?: string; existing?: readonly string[] } = {}): SortExportPlan {
  const folder = opts.folder !== undefined ? sanitizeName(opts.folder, { maxBytes: 120, maxLength: 60 }) || sortFolderName(p) : sortFolderName(p)
  const onDevice = new Set((opts.existing ?? []).map(pathKey))
  const counts = pickCounts(p)
  const used = new Set<string>()
  const clashCount = new Map<string, number>()
  const entries: SortExportEntry[] = []
  for (const pick of projectPicks(p)) {
    if (pick.mark !== 'kept' || missingName(pick)) continue
    const base = `${cleanNamePart(pick.character!) || '이름없음'}_${cleanNamePart(pick.situation!) || '상황없음'}`
    // 갤러리에 쓴 자기 파일만 덮어쓴다 — ZIP 안 경로는 기기 파일이 아니라서 같은 이름의 기기 파일(다른 프로젝트 것일 수 있음)을 자기 것으로 보지 않는다
    const own = pick.exported?.path && !pick.exported.zip ? pathKey(pick.exported.path) : null
    let n = 1
    let name = base
    let path = `${folder}/${name}.png`
    for (;;) {
      const k = pathKey(path)
      if (!used.has(k) && (!onDevice.has(k) || k === own)) break
      n++
      name = `${base}_${n}`
      path = `${folder}/${name}.png`
    }
    used.add(pathKey(path))
    const bk = pathKey(base)
    clashCount.set(bk, (clashCount.get(bk) ?? 0) + 1)
    entries.push({
      pick,
      base,
      name,
      fileName: `${name}.png`,
      path,
      renamed: n > 1,
      own: onDevice.has(pathKey(path)),
      convert: (pick.mime ?? 'image/png') !== 'image/png'
    })
  }
  const clashes: { base: string; count: number }[] = []
  const seen = new Set<string>()
  for (const e of entries) {
    const bk = pathKey(e.base)
    if (seen.has(bk)) continue
    const count = clashCount.get(bk) ?? 0
    if (count > 1 || entries.some((x) => pathKey(x.base) === bk && x.renamed)) {
      seen.add(bk)
      clashes.push({ base: e.base, count })
    }
  }
  return { folder, entries, clashes, skipped: { unreviewed: counts.unreviewed, dropped: counts.dropped, missing: counts.missing } }
}

/** 내보내기 전에 보여 줄 겹친 이름 안내 (없으면 null) */
export function clashNotice(plan: SortExportPlan): string | null {
  if (!plan.clashes.length) return null
  const list = plan.clashes
    .slice(0, 5)
    .map((c) => (c.count > 1 ? `${c.base} ${c.count}장` : `${c.base} (기기에 있는 파일)`))
    .join(', ')
  const more = plan.clashes.length > 5 ? ` 외 ${plan.clashes.length - 5}개` : ''
  return `같은 이름이 있어 뒤에 _2, _3을 붙입니다: ${list}${more}`
}

export const PICK_MARKS: readonly PickMark[] = ['unreviewed', 'kept', 'dropped']
