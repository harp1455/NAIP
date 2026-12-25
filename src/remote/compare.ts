/**
 * 올리기 전 미리보기 — 올릴 목록을 이 기기의 올린 기록과 원격 목록(공통 폴더 아래 한 번 나열)에 맞춰 본다.
 * 목록이 너무 길어 잘리면 원격 목록을 모르는 것으로 하고 기록만 본다 (없는 파일을 "지워짐"으로 잘못 보지 않게).
 */
import { classifyEntries, commonPrefix, type RemoteStatus, type UploadEntry } from '../project/remote-plan'
import type { RemoteRecord } from '../storage/remote-repo'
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

export const COMPARE_LIST_LIMIT = 5000

export async function compareWithRemote(
  entries: readonly UploadEntry[],
  deps: CompareDeps,
  limit = COMPARE_LIST_LIMIT,
  projectId: string | null = null
): Promise<CompareResult> {
  const keys = entries.map((e) => e.key)
  const records = await deps.records(keys)
  let listing: Map<string, RemoteObject> | null = null
  let error: string | null = null
  const prefix = commonPrefix(keys)
  if (keys.length) {
    try {
      const objects = await deps.list(prefix, limit)
      if (objects.length < limit) listing = new Map(objects.map((o) => [o.key, o]))
      else error = `원격 폴더에 파일이 ${limit.toLocaleString()}개를 넘어 이 기기의 기록으로만 비교했습니다`
    } catch (e) {
      error = describeS3Error(e)
    }
  }
  const status = new Map(classifyEntries(entries, records, listing).map((r) => [r.entry.key, r.status]))
  const orphans: RemoteObject[] = []
  if (listing && projectId && deps.prefixRecords) {
    const planned = new Set(keys)
    for (const r of await deps.prefixRecords(prefix)) {
      const o = listing.get(r.key)
      // 원격 파일이 그 뒤 바뀌었으면(ETag 다름) 이 앱이 올린 그대로가 아니므로 넣지 않는다
      if (r.projectId === projectId && !planned.has(r.key) && o && (!r.etag || r.etag === o.etag)) orphans.push(o)
    }
  }
  return { status, listed: listing !== null, error, orphans }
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
