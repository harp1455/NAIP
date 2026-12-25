/**
 * "뽑아 둔 그림 정리" 방식 (Project.mode === 'sort') — 순수 함수.
 *
 * 이미 만든 그림(히스토리·기기 파일)을 프로젝트에 넣고, 한 장씩 남김/뺌과 캐릭터 이름·상황을 정한 뒤
 * "캐릭터이름_상황.png"로 새 폴더에 내보낸다. 뺌은 표시만 하고 원본은 지우지 않는다.
 * 같은 이름이 겹치면 _2, _3 …을 붙인다 (내보내기 전에 알린다).
 */
import { pathKey, renderTemplate, sanitizeName } from './template'
import { DEFAULT_SORT_CODES, type PickedImage, type PickMark, type Project, type ProjectMode, type RetiredCode, type SortCodeSettings } from './types'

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
  /** 짐작한 상황 이름 — 뽑힌 변형·조합·씬 이름 (있으면 미리 채운다) */
  situation?: string
  /** 처음 선별 표시 (없으면 미선별) — 결과·히스토리에서 골라 넣은 그림은 남김으로 */
  mark?: PickMark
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
    const situation = n.situation?.trim()
    fresh.push({
      id: n.id,
      added: now,
      source: n.source,
      ...(n.fileName ? { fileName: n.fileName } : {}),
      ...(n.hash ? { hash: n.hash } : {}),
      ...(n.width ? { width: n.width } : {}),
      ...(n.height ? { height: n.height } : {}),
      ...(n.mime ? { mime: n.mime } : {}),
      mark: n.mark ?? 'unreviewed',
      ...(character ? { character } : {}),
      ...(situation ? { situation } : {})
    })
  }
  if (!fresh.length) return { project: p, added: 0, duplicates }
  return { project: { ...p, updatedAt: now, picks: [...projectPicks(p), ...fresh] }, added: fresh.length, duplicates }
}

export type PickPatch = Partial<Pick<PickedImage, 'mark' | 'character' | 'situation'>>

/**
 * 한 장의 선별·이름을 바꾼다 (이름은 앞뒤 공백을 떼고, 비우면 지운다).
 * 다른 캐릭터로 옮기면 코드를 내려놓는다 — 옮겨 간 캐릭터의 코드를 빼앗지 않고 새 번호를 받으며,
 * 쓰던 코드는 비워 둔다 (retiredCodes: 올린 주소가 다른 그림을 가리키지 않게)
 */
export function patchPick(p: Project, id: number, patch: PickPatch, now = Date.now()): Project {
  return patchPicks(p, [{ id, patch }], now)
}

/**
 * 여러 장의 선별·이름을 한 번에 (patchPick과 같은 규칙, 그림마다 다른 고칠 것도). 선별 화면의 여러 장 고르기와 되돌리기가 쓴다
 */
export function patchPicks(p: Project, list: readonly { id: number; patch: PickPatch }[], now = Date.now()): Project {
  const byId = new Map(list.map((x) => [x.id, x.patch]))
  let changed = false
  const moved: PickedImage[] = []
  const picks = projectPicks(p).map((x) => {
    const patch = byId.get(x.id)
    if (!patch) return x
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
    if (x.code?.trim() && groupOf(next) !== groupOf(x)) {
      moved.push(x)
      delete next.code
    }
    return next
  })
  return changed ? { ...p, updatedAt: now, picks, ...retire(p, moved) } : p
}

/** 되돌리기용 — 그림들의 지금 선별·이름 (patchPicks에 그대로 넘기면 이 상태로 돌아간다. 빈 이름은 ''로 지운다) */
export function pickSnapshot(p: Pick<Project, 'picks'>, ids: readonly number[]): { id: number; patch: PickPatch }[] {
  const want = new Set(ids)
  return projectPicks(p)
    .filter((x) => want.has(x.id))
    .map((x) => ({ id: x.id, patch: { mark: x.mark, character: x.character ?? '', situation: x.situation ?? '' } }))
}

/** 프로젝트에서 뺀다 (히스토리의 원본은 그대로). 그 그림들이 쓰던 코드는 비워 둔다 */
export function removePicks(p: Project, ids: readonly number[], now = Date.now()): Project {
  const gone = new Set(ids)
  const picks = projectPicks(p)
  if (!picks.some((x) => gone.has(x.id))) return p
  return { ...p, updatedAt: now, picks: picks.filter((x) => !gone.has(x.id)), ...retire(p, picks.filter((x) => gone.has(x.id))) }
}

/**
 * 내보낸 경로 기록. zip: ZIP 안 경로 — zip 표시를 붙이고, 갤러리에 쓴 기록이 있으면 그것을 지킨다
 * (갤러리 기록이 기기 파일을 "제 것"으로 알아보고 이름이 바뀐 지난 파일을 찾는 근거라, ZIP 기록으로 덮으면
 * 다음 갤러리 저장이 제 파일 옆에 _2를 만들고 지난 파일을 잊는다 — curation.markExported와 같게)
 */
export function markPicksExported(
  p: Project,
  done: readonly { id: number; path: string; bytes?: number; zip?: boolean }[],
  at = Date.now()
): Project {
  if (!done.length) return p
  const byId = new Map(done.map((d) => [d.id, d]))
  let changed = false
  const picks = projectPicks(p).map((x) => {
    const d = byId.get(x.id)
    if (!d || (d.zip && x.exported && !x.exported.zip)) return x
    changed = true
    return { ...x, exported: { path: d.path, at, ...(d.bytes !== undefined ? { bytes: d.bytes } : {}), ...(d.zip ? { zip: true as const } : {}) } }
  })
  return changed ? { ...p, updatedAt: at, picks } : p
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
  /** 확장자 — 원본 형식 그대로, 변환 프리셋이면 그 형식, 메타데이터 지우기면 png */
  ext: string
  fileName: string
  /** 폴더/파일 이름 */
  path: string
  /** 같은 이름 때문에 _2 … 를 붙였다 */
  renamed: boolean
  /** 기기에 있는 같은 경로가 이 그림이 지난번에 내보낸 파일이다 (덮어써도 된다) */
  own: boolean
  /** 원본과 다른 형식으로 바꾼다 (JPG → PNG 등) */
  convert: boolean
  /** 이름을 고쳐 경로가 바뀌었는데 이 그림이 지난번에 갤러리에 쓴 파일이 기기에 남아 있다 — 그 경로 (새 파일을 쓴 뒤 지울 수 있다) */
  previous?: string
}

/** 원본 형식의 확장자 (형식을 모르면 png) */
export function pickExt(x: Pick<PickedImage, 'mime'>): string {
  return x.mime === 'image/jpeg' ? 'jpg' : x.mime === 'image/webp' ? 'webp' : 'png'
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
 * existing: 기기에 이미 있는 경로(갤러리). 그 그림이 지난번에 내보낸 경로면 같은 이름을 다시 쓴다.
 * ext: 모든 그림의 확장자 (변환 프리셋 형식, 메타데이터 지우기면 png — save.exportExt). 없으면 그림마다 원본 형식
 */
export function planSortExport(p: Project, opts: { folder?: string; existing?: readonly string[]; ext?: string } = {}): SortExportPlan {
  const folder = opts.folder !== undefined ? sanitizeName(opts.folder, { maxBytes: 120, maxLength: 60 }) || sortFolderName(p) : sortFolderName(p)
  const onDevice = new Set((opts.existing ?? []).map(pathKey))
  const counts = pickCounts(p)
  // 확장자가 달라도 같은 이름이면 겹친 것으로 본다 (도윤_웃음.png와 도윤_웃음.jpg가 함께 생기지 않게)
  const used = new Set<string>()
  const clashCount = new Map<string, number>()
  const entries: SortExportEntry[] = []
  // 갤러리에 쓴 지난 파일을 기록한 그림 수 — 둘 이상이 같은 파일을 가리키면 지우지 않는다
  const claims = new Map<string, number>()
  for (const x of projectPicks(p)) {
    if (x.exported?.path && !x.exported.zip) claims.set(pathKey(x.exported.path), (claims.get(pathKey(x.exported.path)) ?? 0) + 1)
  }
  for (const pick of projectPicks(p)) {
    if (pick.mark !== 'kept' || missingName(pick)) continue
    const base = `${cleanNamePart(pick.character!) || '이름없음'}_${cleanNamePart(pick.situation!) || '상황없음'}`
    const ext = opts.ext ?? pickExt(pick)
    // 갤러리에 쓴 자기 파일만 덮어쓴다 — ZIP 안 경로는 기기 파일이 아니라서 같은 이름의 기기 파일(다른 프로젝트 것일 수 있음)을 자기 것으로 보지 않는다
    const own = pick.exported?.path && !pick.exported.zip ? pathKey(pick.exported.path) : null
    let n = 1
    let name = base
    let path = `${folder}/${name}.${ext}`
    for (;;) {
      const k = pathKey(path)
      if (!used.has(pathKey(`${folder}/${name}`)) && (!onDevice.has(k) || k === own)) break
      n++
      name = `${base}_${n}`
      path = `${folder}/${name}.${ext}`
    }
    used.add(pathKey(`${folder}/${name}`))
    const bk = pathKey(base)
    clashCount.set(bk, (clashCount.get(bk) ?? 0) + 1)
    const previous = own && own !== pathKey(path) && onDevice.has(own) && claims.get(own) === 1 ? pick.exported!.path : undefined
    entries.push({
      pick,
      base,
      name,
      ext,
      fileName: `${name}.${ext}`,
      path,
      renamed: n > 1,
      own: onDevice.has(pathKey(path)),
      convert: ext !== pickExt(pick),
      ...(previous ? { previous } : {})
    })
  }
  // 다른 그림이 이번에 쓰는 경로는 지난 파일이라도 지우지 않는다
  const targets = new Set(entries.map((e) => pathKey(e.path)))
  for (const e of entries) if (e.previous && targets.has(pathKey(e.previous))) delete e.previous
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

// ── 이미지 코드 (외부 저장소·채팅 프롬프트용) ───────────────────────────────

export function sortCodeSettings(p: Pick<Project, 'sortCodes'>): SortCodeSettings {
  const c = p.sortCodes
  return {
    pattern: c?.pattern?.trim() || DEFAULT_SORT_CODES.pattern,
    start: Number.isFinite(c?.start) ? Math.max(0, Math.floor(c!.start)) : DEFAULT_SORT_CODES.start
  }
}

/** 코드를 받을 그림 — 남김이고 캐릭터 이름·상황이 모두 있는 것 */
export function codeEligible(x: PickedImage): boolean {
  return x.mark === 'kept' && !missingName(x)
}

function groupOf(x: Pick<PickedImage, 'character'>): string {
  return (x.character ?? '').trim().toLowerCase()
}

/** 비워 둔 코드 (모양이 맞는 것만) */
export function retiredCodes(p: Pick<Project, 'retiredCodes'>): RetiredCode[] {
  return Array.isArray(p.retiredCodes) ? p.retiredCodes.filter((r) => !!r?.character?.trim() && !!r.code?.trim() && typeof r.id === 'number') : []
}

/** 빠지는 그림들이 쓰던 코드를 비워 둔 코드에 더한다 (캐릭터 이름과 코드가 있는 것만) */
function retire(p: Project, xs: readonly PickedImage[]): Partial<Pick<Project, 'retiredCodes'>> {
  const add = xs.flatMap((x) => (x.code?.trim() && x.character?.trim() ? [{ character: x.character.trim(), code: x.code.trim(), id: x.id }] : []))
  return add.length ? { retiredCodes: [...retiredCodes(p), ...add] } : {}
}

/**
 * 코드가 없는 그림에 캐릭터마다 넣은 순서대로 코드를 준다. 이미 받은 코드는 그대로 두고, 그 캐릭터에서 쓰인 코드는 건너뛴다.
 * 같은 캐릭터 안에서 코드가 겹치면(직접 고친 코드 등) 넣은 순서가 앞선 그림이 갖고, 뒤의 그림은 새 코드를 받는다.
 * 뺌·이름 빠짐인 그림이 들고 있는 코드와 비워 둔 코드(지웠거나 다른 캐릭터로 옮긴 그림의 것)는 다른 그림에 주지 않는다 —
 * 그 그림이 다시 남겨지거나 그 캐릭터로 돌아오면 같은 코드를 되찾는다. 남긴 그림이 직접 그 코드를 가지면 예약은 풀린다.
 * 바뀐 것이 없으면 같은 객체를 돌려준다
 */
export function assignPickCodes(p: Project, now = Date.now()): Project {
  const { pattern, start } = sortCodeSettings(p)
  const safe = /\{\s*n\s*(:[^{}]*)?\}/i.test(pattern) ? pattern : `${pattern}{n}`
  const picks = projectPicks(p)
  const used = new Map<string, Set<string>>()
  const usedOf = (g: string): Set<string> => {
    let set = used.get(g)
    if (!set) used.set(g, (set = new Set()))
    return set
  }
  const needs = new Set<number>()
  for (const x of picks) {
    if (!codeEligible(x)) continue
    const code = x.code?.trim()
    const set = usedOf(groupOf(x))
    if (code && !set.has(code.toLowerCase())) set.add(code.toLowerCase())
    else needs.add(x.id)
  }
  // 예약된 코드: 캐릭터 → 코드(소문자) → 그 코드를 쓰던 그림
  const reserved = new Map<string, Map<string, { code: string; id: number }>>()
  const reserve = (g: string, code: string, id: number): void => {
    const k = code.toLowerCase()
    if (!g || usedOf(g).has(k)) return
    let m = reserved.get(g)
    if (!m) reserved.set(g, (m = new Map()))
    if (!m.has(k)) m.set(k, { code, id })
  }
  for (const x of picks) if (!codeEligible(x) && x.code?.trim()) reserve(groupOf(x), x.code.trim(), x.id)
  const retired = retiredCodes(p)
  for (const r of retired) reserve(r.character.trim().toLowerCase(), r.code.trim(), r.id)
  const reclaimed = new Set<string>()
  const next = new Map<string, number>()
  let changed = false
  const assigned = picks.map((x) => {
    if (!needs.has(x.id)) return x
    changed = true
    const g = groupOf(x)
    const set = usedOf(g)
    const held = reserved.get(g)
    // 이 그림이 이 캐릭터에서 쓰던 코드가 비워져 있으면 되찾는다
    const mine = held && [...held.entries()].find(([, v]) => v.id === x.id)
    if (mine) {
      held!.delete(mine[0])
      reclaimed.add(`${g}\u0000${mine[0]}`)
      set.add(mine[0])
      return { ...x, code: mine[1].code }
    }
    const taken = (k: string): boolean => set.has(k) || !!held?.has(k)
    let n = next.get(g) ?? start
    let code = ''
    for (let tries = 0; ; tries++, n++) {
      code = renderTemplate(safe, { n, character: x.character ?? '', situation: x.situation ?? '' }).text.trim()
      if (tries > set.size + (held?.size ?? 0) + 1) code = `${code}${n}`
      if (code && !taken(code.toLowerCase())) break
    }
    next.set(g, n + 1)
    set.add(code.toLowerCase())
    return { ...x, code }
  })
  // 뺀 그림이 들고 있던 코드를 남긴 그림이 쓰면(직접 고친 코드 등), 뺀 그림의 코드를 지운다
  // (다시 남기면 새 번호를 받는다 — 먼저 올린 그림의 주소를 빼앗지 않게)
  const out = assigned.map((x) => {
    if (codeEligible(x) || !x.code?.trim() || !x.character?.trim()) return x
    if (!used.get(groupOf(x))?.has(x.code.trim().toLowerCase())) return x
    changed = true
    const { code: _c, ...rest } = x
    return rest
  })
  // 비워 둔 코드 — 되찾았거나 남긴 그림이 쓰게 된 것, 같은 코드가 두 번 적힌 것은 지운다
  const seen = new Set<string>()
  const kept = retired.filter((r) => {
    const k = `${r.character.trim().toLowerCase()}\u0000${r.code.trim().toLowerCase()}`
    if (seen.has(k) || reclaimed.has(k) || used.get(r.character.trim().toLowerCase())?.has(r.code.trim().toLowerCase())) return false
    seen.add(k)
    return true
  })
  const retiredChanged = kept.length !== (p.retiredCodes?.length ?? 0)
  if (!changed && !retiredChanged) return p
  const { retiredCodes: _r, ...rest } = p
  return { ...rest, updatedAt: now, picks: out, ...(kept.length ? { retiredCodes: kept } : {}) }
}

/** 코드를 모두 지우고(비워 둔 코드도) 지금 순서대로 다시 매긴다 (채팅 프롬프트의 코드가 바뀌므로 화면에서 확인을 받는다) */
export function renumberPickCodes(p: Project, now = Date.now()): Project {
  const { retiredCodes: _r, ...rest } = p
  const cleared = { ...rest, picks: projectPicks(p).map((x) => (x.code !== undefined ? (({ code: _c, ...rest }) => rest)(x) : x)) }
  return assignPickCodes(cleared, now)
}

/** 코드를 직접 고친다 (비우면 지워서 다음에 새로 받는다) */
export function setPickCode(p: Project, id: number, code: string, now = Date.now()): Project {
  const v = code.trim()
  let changed = false
  const picks = projectPicks(p).map((x) => {
    if (x.id !== id || (x.code ?? '') === v) return x
    changed = true
    if (v) return { ...x, code: v }
    const { code: _c, ...rest } = x
    return rest
  })
  return changed ? { ...p, updatedAt: now, picks } : p
}

/** 같은 캐릭터 안에서 겹친 코드 ("도윤 03" 꼴) */
export function pickCodeClashes(p: Pick<Project, 'picks'>): string[] {
  const seen = new Map<string, string>()
  const out = new Set<string>()
  for (const x of projectPicks(p)) {
    if (!codeEligible(x) || !x.code?.trim()) continue
    const k = `${groupOf(x)}\u0000${x.code.trim().toLowerCase()}`
    if (seen.has(k)) out.add(`${x.character!.trim()} ${x.code.trim()}`)
    else seen.set(k, x.code)
  }
  return [...out]
}

/** 코드를 받은 그림을 캐릭터별로 (화면·채팅 목록용) — 캐릭터는 처음 나온 순서, 그 안은 코드 순 */
export function codedPicksByCharacter(p: Pick<Project, 'picks'>): { character: string; picks: PickedImage[] }[] {
  const groups = new Map<string, { character: string; picks: PickedImage[] }>()
  for (const x of projectPicks(p)) {
    if (!codeEligible(x) || !x.code) continue
    const g = groupOf(x)
    if (!groups.has(g)) groups.set(g, { character: x.character!.trim(), picks: [] })
    groups.get(g)!.picks.push(x)
  }
  const cmp = new Intl.Collator('ko', { numeric: true })
  for (const g of groups.values()) g.picks.sort((a, b) => cmp.compare(a.code!, b.code!))
  return [...groups.values()]
}
