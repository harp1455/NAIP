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
}

export interface CompareResult {
  /** 키 → 상태 */
  status: Map<string, RemoteStatus>
  /** 원격 목록까지 봤는가 (false면 기록만) */
  listed: boolean
  /** 원격 목록을 못 읽은 이유 */
  error: string | null
}

export const COMPARE_LIST_LIMIT = 5000

export async function compareWithRemote(entries: readonly UploadEntry[], deps: CompareDeps, limit = COMPARE_LIST_LIMIT): Promise<CompareResult> {
  const keys = entries.map((e) => e.key)
  const records = await deps.records(keys)
  let listing: Map<string, RemoteObject> | null = null
  let error: string | null = null
  if (keys.length) {
    try {
      const objects = await deps.list(commonPrefix(keys), limit)
      if (objects.length < limit) listing = new Map(objects.map((o) => [o.key, o]))
      else error = `원격 폴더에 파일이 ${limit.toLocaleString()}개를 넘어 이 기기의 기록으로만 비교했습니다`
    } catch (e) {
      error = describeS3Error(e)
    }
  }
  const status = new Map(classifyEntries(entries, records, listing).map((r) => [r.entry.key, r.status]))
  return { status, listed: listing !== null, error }
}

export function statusCounts(entries: readonly UploadEntry[], status: ReadonlyMap<string, RemoteStatus> | null): Record<RemoteStatus, number> {
  const c: Record<RemoteStatus, number> = { new: 0, same: 0, changed: 0, conflict: 0 }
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
