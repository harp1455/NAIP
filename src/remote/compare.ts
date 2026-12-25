/**
 * 올리기 전 미리보기 — 올릴 목록을 이 기기의 올린 기록과 원격 목록(올릴 그림의 폴더마다 나열)에 맞춰 본다.
 * 공용 폴더(cast/ 같은 프로젝트의 기본 경로)는 통째로 읽지 않아, 다른 봇의 파일이 많아도 비교가 꺼지지 않는다.
 * 폴더가 많으면 위 폴더로 묶되 기본 경로 바로 아래 폴더(캐릭터·프로젝트 폴더)에서 멈춘다. 기본 경로를 읽는 것은
 * 그림이 기본 경로 바로 안에 있거나, 그 바로 아래 폴더가 COMPARE_MAX_BASE_FOLDERS개를 넘을 때뿐이다.
 * 한 폴더의 목록이 너무 길어 잘리면 그 폴더는 원격 목록을 모르는 것으로 하고 기록만 본다 (없는 파일을 "지워짐"으로 잘못 보지 않게).
 */
import { classifyEntry, commonPrefix, type RemoteStatus, type UploadEntry } from '../project/remote-plan'
import type { RemoteRecord } from '../storage/remote-repo'
import { parentPrefix } from './keys'
import type { RemoteObject } from './s3'
import { describeS3Error } from './s3'

export interface CompareDeps {
  list: (prefix: string, limit: number) => Promise<RemoteObject[]>
  records: (keys: readonly string[]) => Promise<Map<string, RemoteRecord>>
  /** 이 접두어 아래의 올린 기록 (프로젝트에서 빠진 옛 파일 찾기) — 없으면 찾지 않는다 */
  prefixRecords?: (prefix: string) => Promise<RemoteRecord[]>
}

export interface CompareResult {
  /** 키 → 상태 */
  status: Map<string, RemoteStatus>
  /** 원격 목록까지 봤는가 (false면 기록만) */
  listed: boolean
  /** 원격 목록을 못 읽은 이유 */
  error: string | null
  /**
   * 이 프로젝트가 예전에 올렸는데 지금 올릴 목록에는 없는 원격 파일 (번호를 다시 매겼거나 그림을 뺌).
   * 이 기기의 기록이 이 프로젝트 것이고 원격에 아직 있는 것만 — 남이 올린 파일은 넣지 않는다
   */
  orphans: RemoteObject[]
}

/** 한 폴더에서 이만큼 넘게 나오면 그 폴더는 기록으로만 비교한다 */
export const COMPARE_LIST_LIMIT = 5000

/** 나열할 폴더가 이보다 많으면 위 폴더로 묶는다 (목록 요청 수를 줄이게) — 기본 경로까지는 묶지 않는다 */
export const COMPARE_MAX_FOLDERS = 8

/** 기본 경로 바로 아래 폴더가 이보다 많으면 그때만 기본 경로를 통째로 읽는다 (비교 한 번에 목록 요청이 이만큼) */
export const COMPARE_MAX_BASE_FOLDERS = 30

/** 목록 요청을 한 번에 이만큼만 보낸다 */
const COMPARE_PARALLEL = 4

/**
 * 원격에서 나열할 폴더 — 키마다 그 부모 폴더 (다른 폴더 안에 든 폴더는 뺀다. 목록은 하위 폴더까지 읽는다).
 * max개를 넘으면 가장 깊은 폴더부터 위 폴더로 묶되, base(프로젝트의 기본 경로, 여러 봇이 함께 쓰는 폴더)나 그 위로는 묶지 않는다.
 * 그래도 baseMax개를 넘을 때만 더 위로 묶는다 (끝내 공통 폴더 하나가 된다)
 */
export function compareFolders(keys: readonly string[], max = COMPARE_MAX_FOLDERS, base = '', baseMax = COMPARE_MAX_BASE_FOLDERS): string[] {
  const outer = (folders: Iterable<string>): string[] => {
    const kept: string[] = []
    for (const f of [...new Set(folders)].sort((a, b) => a.length - b.length)) if (!kept.some((k) => f.startsWith(k))) kept.push(f)
    return kept.sort()
  }
  const depth = (f: string): number => f.split('/').length - 1
  const lift = (folders: string[], may: (f: string) => boolean): string[] | null => {
    const can = folders.filter(may)
    if (!can.length) return null
    const deepest = Math.max(...can.map(depth))
    return outer(folders.map((f) => (may(f) && depth(f) === deepest ? parentPrefix(f) : f)))
  }
  // 위 폴더가 아직 기본 경로 안쪽인가
  const inside = (f: string): boolean => {
    const up = parentPrefix(f)
    return up.length > base.length && up.startsWith(base)
  }
  let folders = outer(keys.map(parentPrefix))
  while (folders.length > max) {
    const up = lift(folders, inside)
    if (!up) break
    folders = up
  }
  // 기본 경로 바로 아래 폴더가 너무 많을 때만 기본 경로(와 그 위)로 묶는다
  while (folders.length > baseMax) {
    const up = lift(folders, () => true)
    if (!up) break
    folders = up
  }
  return folders
}

export async function compareWithRemote(
  entries: readonly UploadEntry[],
  deps: CompareDeps,
  limit = COMPARE_LIST_LIMIT,
  projectId: string | null = null,
  /** 프로젝트의 기본 경로 (올릴 폴더) — 이 폴더는 여러 봇이 함께 써서 통째로 읽지 않는다 */
  base = ''
): Promise<CompareResult> {
  const keys = entries.map((e) => e.key)
  const records = await deps.records(keys)
  const planned = new Set(keys)
  // 이 프로젝트가 예전에 올렸는데 지금 목록에 없는 기록 (옛 파일 후보) — 그 폴더도 나열한다
  const old =
    keys.length && projectId && deps.prefixRecords
      ? (await deps.prefixRecords(commonPrefix(keys))).filter((r) => r.projectId === projectId && !planned.has(r.key))
      : []
  const folders = keys.length ? compareFolders([...keys, ...old.map((r) => r.key)], COMPARE_MAX_FOLDERS, base) : []
  const listing = new Map<string, RemoteObject>()
  const listed = new Set<string>()
  let error: string | null = null
  const listOne = async (folder: string): Promise<{ folder: string; objects: RemoteObject[]; failure: string | null }> => {
    try {
      // 한도보다 하나 더 받아 본다 — 딱 한도만큼 있는 폴더를 "넘었다"로 보지 않게
      return { folder, objects: await deps.list(folder, limit + 1), failure: null }
    } catch (e) {
      return { folder, objects: [], failure: describeS3Error(e) }
    }
  }
  // 캐릭터 폴더가 많아도 요청을 한꺼번에 쏟지 않게 몇 개씩
  const pages: Awaited<ReturnType<typeof listOne>>[] = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(COMPARE_PARALLEL, folders.length) }, async () => {
      while (next < folders.length) {
        const i = next++
        pages[i] = await listOne(folders[i])
      }
    })
  )
  for (const p of pages) {
    if (p.failure) error ??= p.failure
    else if (p.objects.length > limit)
      error ??= `원격 폴더 ${p.folder || '(맨 위)'}에 파일이 ${limit.toLocaleString()}개를 넘어 그 폴더는 이 기기의 기록으로만 비교했습니다`
    else {
      for (const o of p.objects) listing.set(o.key, o)
      listed.add(p.folder)
    }
  }
  const folderListed = (key: string): boolean => listed.has(folders.find((f) => key.startsWith(f)) ?? '\0')
  const status = new Map(entries.map((e) => [e.key, classifyEntry(e, records.get(e.key), listing.get(e.key), folderListed(e.key))]))
  const orphans: RemoteObject[] = []
  for (const r of old) {
    const o = listing.get(r.key)
    // 원격 파일이 그 뒤 바뀌었으면(ETag 다름) 이 앱이 올린 그대로가 아니므로 넣지 않는다
    if (o && (!r.etag || r.etag === o.etag)) orphans.push(o)
  }
  return { status, listed: folders.length > 0 && listed.size === folders.length, error, orphans }
}

export function statusCounts(entries: readonly UploadEntry[], status: ReadonlyMap<string, RemoteStatus> | null): Record<RemoteStatus, number> {
  const c: Record<RemoteStatus, number> = { new: 0, same: 0, 'local-changed': 0, 'remote-changed': 0, conflict: 0, 'other-project': 0, 'remote-deleted': 0, failed: 0 }
  if (!status) return c
  for (const e of entries) {
    const s = status.get(e.key)
    if (s) c[s]++
  }
  return c
}

/** 올릴 것 — 미리보기에서 "같음"인 것은 뺀다 (비교 전이면 전부. 올릴 때 같은 바이트는 어차피 건너뛴다) */
export function entriesToSend(entries: readonly UploadEntry[], status: ReadonlyMap<string, RemoteStatus> | null): UploadEntry[] {
  return status ? entries.filter((e) => status.get(e.key) !== 'same') : [...entries]
}

/** 올리기에 드는 요청 (장마다 HEAD 1번 = Class B, PUT 1번 = Class A) — 미리보기 안내용 */
export function uploadRequestEstimate(count: number): { classA: number; classB: number } {
  return { classA: count, classB: count }
}
