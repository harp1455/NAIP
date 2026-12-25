/**
 * 외부 저장소 기록 (스키마 v2) — 어느 프로필의 어느 키에 어떤 그림을 어떤 바이트(SHA-256)로 올렸는지,
 * 그리고 올리기 대기열(작업·장마다 상태). 대기열 항목에는 그림 바이트를 담지 않는다 (다시 열면 원본에서 다시 만든다).
 * SQL은 Android 10 SQLite가 아는 문법만 (UPSERT 대신 INSERT OR REPLACE).
 */
import { chunk, marks, type SqlDriver, type SqlValue } from './driver'

export interface RemoteRecord {
  profileId: string
  key: string
  imageId: number | null
  projectId: string | null
  ref: string | null
  sourceSig: string | null
  sha256: string | null
  bytes: number
  mime: string | null
  etag: string | null
  uploadedAt: number
  checkStatus: string | null
  checkedAt: number | null
}

export type UploadItemState = 'pending' | 'uploading' | 'done' | 'skipped' | 'failed' | 'cancelled'

export interface UploadJobRow {
  id: number
  profileId: string
  label: string
  projectId: string | null
  policy: 'overwrite' | 'skip'
  created: number
  state: 'open' | 'done' | 'cancelled'
}

export interface UploadItemRow {
  jobId: number
  idx: number
  key: string
  entry: string
  state: UploadItemState
  attempts: number
  error: string | null
  bytes: number
  updated: number
}

type Row = Record<string, SqlValue>

const num = (v: SqlValue): number => Number(v ?? 0)
const numOrNull = (v: SqlValue): number | null => (v === null || v === undefined ? null : Number(v))
const strOrNull = (v: SqlValue): string | null => (v === null || v === undefined ? null : String(v))

function toRecord(r: Row): RemoteRecord {
  return {
    profileId: String(r.profile_id),
    key: String(r.key),
    imageId: numOrNull(r.image_id),
    projectId: strOrNull(r.project_id),
    ref: strOrNull(r.ref),
    sourceSig: strOrNull(r.source_sig),
    sha256: strOrNull(r.sha256),
    bytes: num(r.bytes),
    mime: strOrNull(r.mime),
    etag: strOrNull(r.etag),
    uploadedAt: num(r.uploaded_at),
    checkStatus: strOrNull(r.check_status),
    checkedAt: numOrNull(r.checked_at)
  }
}

function toItem(r: Row): UploadItemRow {
  return {
    jobId: num(r.job_id),
    idx: num(r.idx),
    key: String(r.key),
    entry: String(r.entry),
    state: String(r.state) as UploadItemState,
    attempts: num(r.attempts),
    error: strOrNull(r.error),
    bytes: num(r.bytes),
    updated: num(r.updated)
  }
}

const RECORD_COLUMNS =
  'profile_id, key, image_id, project_id, ref, source_sig, sha256, bytes, mime, etag, uploaded_at, check_status, checked_at'

function recordParams(r: RemoteRecord): SqlValue[] {
  return [
    r.profileId,
    r.key,
    r.imageId,
    r.projectId,
    r.ref,
    r.sourceSig,
    r.sha256,
    r.bytes,
    r.mime,
    r.etag,
    r.uploadedAt,
    r.checkStatus,
    r.checkedAt
  ]
}

export type RemoteRepo = ReturnType<typeof createRemoteRepo>

export function createRemoteRepo(driver: SqlDriver) {
  return {
    // ── 올린 기록
    async getObjects(profileId: string, keys: readonly string[]): Promise<Map<string, RemoteRecord>> {
      const out = new Map<string, RemoteRecord>()
      for (const part of chunk([...new Set(keys)])) {
        const rows = await driver.query<Row>(`SELECT * FROM remote_objects WHERE profile_id = ? AND key IN (${marks(part.length)})`, [
          profileId,
          ...part
        ])
        for (const r of rows) out.set(String(r.key), toRecord(r))
      }
      return out
    },

    /** 이 접두어 아래 기록 전부 (둘러보기의 "NAIP 그림과 연결" 표시) */
    async prefixRecords(profileId: string, prefix: string): Promise<RemoteRecord[]> {
      // LIKE의 % _ 는 접두어 글자로 쓰일 수 있어 앞부분을 잘라 비교한다 (SQLite의 substr·length는 글자 단위)
      const rows = prefix
        ? await driver.query<Row>('SELECT * FROM remote_objects WHERE profile_id = ? AND substr(key, 1, ?) = ?', [profileId, [...prefix].length, prefix])
        : await driver.query<Row>('SELECT * FROM remote_objects WHERE profile_id = ?', [profileId])
      return rows.map(toRecord)
    },

    /** 이 그림들을 올린 기록 (어느 프로필이든) */
    async byImage(imageIds: readonly number[]): Promise<RemoteRecord[]> {
      const out: RemoteRecord[] = []
      for (const part of chunk([...new Set(imageIds)])) {
        out.push(...(await driver.query<Row>(`SELECT * FROM remote_objects WHERE image_id IN (${marks(part.length)})`, part)).map(toRecord))
      }
      return out
    },

    /** 이 프로젝트가 올린 기록이나 올리기 작업이 있는가 (어느 프로필이든) — 주소 규칙을 정하지 않은 예전 프로젝트에 (R2Target) */
    async projectUploaded(projectId: string): Promise<boolean> {
      const [r] = await driver.query<Row>('SELECT 1 AS hit FROM remote_objects WHERE project_id = ? LIMIT 1', [projectId])
      if (r) return true
      const [j] = await driver.query<Row>('SELECT 1 AS hit FROM upload_jobs WHERE project_id = ? LIMIT 1', [projectId])
      return !!j
    },

    async putObject(r: RemoteRecord): Promise<void> {
      await driver.exec(`INSERT OR REPLACE INTO remote_objects (${RECORD_COLUMNS}) VALUES (${marks(13)})`, recordParams(r))
    },

    async deleteObject(profileId: string, key: string): Promise<void> {
      await driver.exec('DELETE FROM remote_objects WHERE profile_id = ? AND key = ?', [profileId, key])
    },

    /** 이름 바꾸기·옮기기 뒤 — 기록을 새 키로 (새 키에 있던 기록은 덮어쓴다) */
    async renameObject(profileId: string, from: string, to: string): Promise<void> {
      if (from === to) return
      await driver.batch([
        { sql: 'DELETE FROM remote_objects WHERE profile_id = ? AND key = ?', params: [profileId, to] },
        { sql: 'UPDATE remote_objects SET key = ? WHERE profile_id = ? AND key = ?', params: [to, profileId, from] }
      ])
    },

    async setCheck(profileId: string, key: string, status: string, at: number): Promise<void> {
      await driver.exec('UPDATE remote_objects SET check_status = ?, checked_at = ? WHERE profile_id = ? AND key = ?', [status, at, profileId, key])
    },

    // ── 대기열
    async createJob(job: Omit<UploadJobRow, 'state'>, items: readonly { key: string; entry: string }[]): Promise<void> {
      const now = Date.now()
      await driver.batch([
        {
          sql: 'INSERT INTO upload_jobs (id, profile_id, label, project_id, policy, created, state) VALUES (?, ?, ?, ?, ?, ?, ?)',
          params: [job.id, job.profileId, job.label, job.projectId, job.policy, job.created, 'open']
        },
        ...items.map((it, idx) => ({
          sql: 'INSERT INTO upload_items (job_id, idx, key, entry, state, attempts, error, bytes, updated) VALUES (?, ?, ?, ?, ?, 0, NULL, 0, ?)',
          params: [job.id, idx, it.key, it.entry, 'pending', now] as SqlValue[]
        }))
      ])
    },

    async job(id: number): Promise<UploadJobRow | null> {
      const [r] = await driver.query<Row>('SELECT * FROM upload_jobs WHERE id = ?', [id])
      return r ? jobOf(r) : null
    },

    async jobItems(jobId: number): Promise<UploadItemRow[]> {
      return (await driver.query<Row>('SELECT * FROM upload_items WHERE job_id = ? ORDER BY idx', [jobId])).map(toItem)
    },

    async setItem(jobId: number, idx: number, patch: Partial<Pick<UploadItemRow, 'state' | 'attempts' | 'error' | 'bytes'>>): Promise<void> {
      const sets: string[] = []
      const params: SqlValue[] = []
      for (const [k, v] of Object.entries(patch)) {
        sets.push(`${k} = ?`)
        params.push(v as SqlValue)
      }
      sets.push('updated = ?')
      params.push(Date.now())
      await driver.exec(`UPDATE upload_items SET ${sets.join(', ')} WHERE job_id = ? AND idx = ?`, [...params, jobId, idx])
    },

    /** 여러 장의 상태를 한 번에 (취소·실패한 것 다시) */
    async setItemsState(jobId: number, from: readonly UploadItemState[], to: UploadItemState): Promise<void> {
      await driver.exec(`UPDATE upload_items SET state = ?, updated = ? WHERE job_id = ? AND state IN (${marks(from.length)})`, [
        to,
        Date.now(),
        jobId,
        ...from
      ])
    },

    /** 끝나지 않은 작업 (오래된 것부터) */
    async openJobs(): Promise<UploadJobRow[]> {
      return (await driver.query<Row>("SELECT * FROM upload_jobs WHERE state = 'open' ORDER BY id")).map(jobOf)
    },

    async finishJob(id: number, state: 'done' | 'cancelled'): Promise<void> {
      await driver.exec('UPDATE upload_jobs SET state = ? WHERE id = ?', [state, id])
    },

    /** 앱이 꺼질 때 올리던 장은 다시 대기로 (서버에는 반쯤 올라간 객체가 남지 않는다 — PUT은 통째로 성공하거나 실패한다) */
    async resetUploading(): Promise<number> {
      const r = await driver.exec("UPDATE upload_items SET state = 'pending' WHERE state = 'uploading'")
      return r.changes
    },

    /** 오래된 끝난 작업 정리 (최근 keep개만 남긴다) */
    async pruneJobs(keep = 20): Promise<void> {
      const rows = await driver.query<Row>("SELECT id FROM upload_jobs WHERE state != 'open' ORDER BY id DESC")
      const old = rows.slice(keep).map((r) => num(r.id))
      for (const part of chunk(old)) {
        await driver.batch([
          { sql: `DELETE FROM upload_items WHERE job_id IN (${marks(part.length)})`, params: part },
          { sql: `DELETE FROM upload_jobs WHERE id IN (${marks(part.length)})`, params: part }
        ])
      }
    }
  }
}

function jobOf(r: Row): UploadJobRow {
  return {
    id: num(r.id),
    profileId: String(r.profile_id),
    label: String(r.label),
    projectId: strOrNull(r.project_id),
    policy: r.policy === 'skip' ? 'skip' : 'overwrite',
    created: num(r.created),
    state: (String(r.state) as UploadJobRow['state']) ?? 'open'
  }
}
