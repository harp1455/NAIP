/**
 * 올리기 대기열 — 장마다: 바이트 만들기(prepare) → 원격 확인(HEAD) → 올리기(PUT) → 기록 → 공개 주소 검사.
 *
 * - 동시에 프로필의 concurrency장 (기본 3 — 8MB 넘는 본문은 메모리 때문에 한 장씩). 연결 끊김·429·5xx는 1·2·4초 쉬고 세 번까지 다시.
 * - 401·403(키·권한)은 다시 해도 소용없으니 새 장을 시작하지 않고 작업을 멈춘다 (키를 고치고 실패한 것 다시).
 * - 원격에 같은 바이트(x-amz-meta-sha256)가 있으면 올리지 않는다 (앱을 다시 깔아 기록이 없어도 알아본다).
 * - 원격에 다른 파일이 있을 때: overwrite는 덮어쓰고, skip은 이 프로젝트가 올린 그 파일(기록의 etag·프로젝트가 같음)만 새로 쓰고
 *   남이나 다른 프로젝트가 올렸거나 밖에서 바뀐 파일은 건너뛴다. 원격에 없던 키는 If-None-Match: *로 써서 그 사이 생긴 파일을 덮지 않는다.
 * - 대기열은 DB(upload_jobs·upload_items)에 있어 앱이 꺼져도 남는다. 다시 열면 멈춘 상태로 보여 주고 이어 올린다.
 * runJob은 화면·저장소와 무관 (테스트는 가짜 S3를 넣는다). useUploads가 실제 S3·DB를 붙인다.
 */
import { create } from 'zustand'
import { generateRemoteEntries, otherProjectRecord, sortRemoteEntries, sourceSig, type UploadEntry } from '../project/remote-plan'
import { useProjects } from '../project/store'
import type { PlatformPreset, Project } from '../project/types'
import { getStorage } from '../storage'
import { toast } from '../stores/toast'
import type { RemoteRepo, UploadItemState, UploadJobRow } from '../storage/remote-repo'
import { checkPublicUrl, type UrlCheck } from './check'
import { publicUrl } from './keys'
import { prepareEntry, PrepareError, type PreparedUpload } from './prepare'
import { cleanPrefix, getProfile, s3For, useR2, type R2Profile } from './profiles'
import { describeS3Error, isAuthError, isRetryable, S3Error, type S3Client } from './s3'
import { defaultTransport } from './transport'
import { countingTransport } from './usage'

export type ConflictPolicy = 'overwrite' | 'skip'

/** 다시 해 볼 때 쉬는 시간 (ms) — 길이가 곧 다시 하는 횟수 */
export const RETRY_DELAYS = [1000, 2000, 4000]

/**
 * 이보다 큰 본문은 한 번에 한 장만 보낸다 — 휴대폰은 본문 전체를 글자(base64)로 바꿔 네이티브로 넘겨(여러 번 복사됨),
 * 변환하지 않은 큰 원본(업스케일 PNG 등) 여러 장이 겹치면 메모리가 모자라 앱이 꺼질 수 있다. 작은 것은 그대로 동시에
 */
export const BIG_BODY_BYTES = 8 << 20

export interface RunDeps {
  s3: Pick<S3Client, 'head' | 'put'>
  repo: Pick<RemoteRepo, 'getObjects' | 'putObject' | 'setItem' | 'setCheck'>
  prepare: (e: UploadEntry) => Promise<PreparedUpload>
  /** 공개 주소 검사 (null이면 안 함) */
  check: ((url: string, expect: { size?: number; contentType?: string }) => Promise<UrlCheck>) | null
  sleep: (ms: number) => Promise<void>
  now: () => number
  /**
   * 올리기 직전에 지금 프로젝트와 견준다 — 그사이 코드·선별·변환이 바뀌어 이 주소에 이제 다른 그림이 가야 하면 건너뛴 이유.
   * 없거나 null이면 그대로 올린다
   */
  stale?: (e: UploadEntry) => string | null
}

export interface RunJob {
  id: number
  profileId: string
  policy: ConflictPolicy
  cacheControl: string
  concurrency: number
  /** 공개 주소 (비면 검사하지 않음) */
  publicBase: string
}

export interface RunItem {
  idx: number
  entry: UploadEntry
  attempts: number
}

export interface ItemUpdate {
  idx: number
  state: UploadItemState
  error?: string | null
  /** 건너뛴 이유 등 */
  note?: string
  bytes?: number
}

export type RunControl = 'run' | 'pause' | 'cancel'

export interface RunHooks {
  /** 새 장을 시작하기 전마다 묻는다 — pause·cancel이면 새 장을 시작하지 않는다 (올리는 중인 장은 끝낸다) */
  control: () => RunControl
  onItem: (u: ItemUpdate) => void
  onCheck?: (idx: number, c: UrlCheck) => void
}

export interface RunOutcome {
  /** done: 모든 장을 시작해 끝냄 · pause·cancel: 멈춤 · auth: 키·권한 문제로 멈춤 */
  stopped: 'done' | 'pause' | 'cancel' | 'auth'
  error: string | null
}

type Finished = { state: 'done' | 'skipped'; note?: string; bytes: number; etag?: string }

/** 원격에 같은 바이트가 있어 건너뜀 — 이것만 걱정할 것 없는 건너뜀이다 (나머지는 원격의 그림이 이 그림과 다르다) */
export const SAME_FILE_NOTE = '이미 같은 파일이 있음'

/** 원격에 다른 그림이 남아 채팅 주소가 엉뚱한 그림을 보일 수 있는 건너뜀 */
export function warnSkip(it: Pick<ItemView, 'state' | 'note'>): boolean {
  return it.state === 'skipped' && !!it.note && it.note !== SAME_FILE_NOTE
}

export async function runJob(deps: RunDeps, job: RunJob, items: readonly RunItem[], hooks: RunHooks): Promise<RunOutcome> {
  let next = 0
  let authError: string | null = null
  // 큰 본문의 PUT은 줄을 세워 하나씩
  let bigTurn: Promise<void> = Promise.resolve()
  const send = async (size: number, put: () => Promise<{ etag: string }>): Promise<{ etag: string }> => {
    if (size <= BIG_BODY_BYTES) return put()
    const before = bigTurn
    let release = (): void => {}
    bigTurn = new Promise((r) => (release = r))
    await before
    try {
      return await put()
    } finally {
      release()
    }
  }

  const set = async (u: ItemUpdate & { attempts?: number }): Promise<void> => {
    const { idx, note, ...patch } = u
    // 건너뛴 이유는 그 장의 error 칸에 둔다 (앱을 다시 켜도 왜 건너뛰었는지 보이게)
    await deps.repo.setItem(job.id, idx, u.state === 'skipped' && note ? { ...patch, error: note } : patch)
    hooks.onItem(u)
  }

  const record = async (e: UploadEntry, p: PreparedUpload, etag: string): Promise<void> => {
    await deps.repo.putObject({
      profileId: job.profileId,
      key: e.key,
      imageId: e.imageId,
      projectId: e.projectId,
      ref: e.ref,
      sourceSig: sourceSig(e),
      sha256: p.sha256,
      bytes: p.bytes.length,
      mime: p.mime,
      etag,
      uploadedAt: deps.now(),
      checkStatus: null,
      checkedAt: null
    })
  }

  /** 한 번 시도 — 원격 확인 → 올리기 → 기록 */
  const attempt = async (e: UploadEntry, p: PreparedUpload): Promise<Finished> => {
    const head = await deps.s3.head(e.key)
    if (head) {
      if (head.meta.sha256 && head.meta.sha256 === p.sha256) {
        await record(e, p, head.etag)
        return { state: 'skipped', note: SAME_FILE_NOTE, bytes: 0 }
      }
      if (job.policy === 'skip') {
        const mine = (await deps.repo.getObjects(job.profileId, [e.key])).get(e.key)
        if (!mine?.etag || mine.etag !== head.etag) return { state: 'skipped', note: '원격에 다른 파일이 있어 건너뜀', bytes: 0 }
        // 이 앱이 올렸어도 다른 프로젝트의 그림이면 남의 파일로 본다 (이름이 같은 캐릭터가 서로 덮어쓰지 않게)
        if (otherProjectRecord(e, mine)) return { state: 'skipped', note: '다른 프로젝트가 올린 파일이 있어 건너뜀', bytes: 0 }
      }
    }
    const opts = { contentType: p.mime, cacheControl: job.cacheControl, meta: { sha256: p.sha256 } }
    let etag: string
    try {
      ;({ etag } = await send(p.bytes.length, () => deps.s3.put(e.key, p.bytes, { ...opts, ifNoneMatch: !head })))
    } catch (err) {
      // HEAD와 PUT 사이에 누가 같은 키에 파일을 만들었다
      if (!(err instanceof S3Error && err.status === 412)) throw err
      if (job.policy === 'skip') return { state: 'skipped', note: '그 사이 원격에 파일이 생겨 건너뜀', bytes: 0 }
      ;({ etag } = await send(p.bytes.length, () => deps.s3.put(e.key, p.bytes, opts)))
    }
    await record(e, p, etag)
    return { state: 'done', bytes: p.bytes.length, etag }
  }

  const checkUrl = async (it: RunItem, p: PreparedUpload): Promise<void> => {
    if (!deps.check || !job.publicBase) return
    try {
      const c = await deps.check(publicUrl(job.publicBase, it.entry.key), { size: p.bytes.length, contentType: p.mime })
      await deps.repo.setCheck(job.profileId, it.entry.key, c.kind, deps.now())
      hooks.onCheck?.(it.idx, c)
    } catch {
      // 검사 실패는 올리기 실패가 아니다
    }
  }

  const process = async (it: RunItem): Promise<void> => {
    const e = it.entry
    const stale = deps.stale?.(e)
    if (stale) {
      await set({ idx: it.idx, state: 'skipped', error: null, note: stale, bytes: 0 })
      return
    }
    await set({ idx: it.idx, state: 'uploading', error: null })
    let p: PreparedUpload
    try {
      p = await deps.prepare(e)
    } catch (err) {
      const why = err instanceof PrepareError ? err.message : `변환하지 못했습니다: ${(err as Error)?.message ?? err}`
      await set({ idx: it.idx, state: 'failed', error: why, attempts: it.attempts + 1 })
      return
    }
    if (p.mime !== e.mime) {
      await set({ idx: it.idx, state: 'failed', error: `${e.mime}로 만들지 못했습니다 (이 기기가 ${p.mime}로 만듦) — 변환 형식을 바꿔 주세요`, attempts: it.attempts + 1 })
      return
    }
    for (let tries = 0; ; tries++) {
      try {
        const r = await attempt(e, p)
        await set({ idx: it.idx, state: r.state, error: null, note: r.note, bytes: r.bytes, attempts: it.attempts + tries + 1 })
        if (r.state === 'done') await checkUrl(it, p)
        return
      } catch (err) {
        if (isAuthError(err)) {
          authError ??= describeS3Error(err)
          await set({ idx: it.idx, state: 'failed', error: describeS3Error(err), attempts: it.attempts + tries + 1 })
          return
        }
        if (isRetryable(err) && tries < RETRY_DELAYS.length && hooks.control() !== 'cancel' && !authError) {
          await deps.sleep(RETRY_DELAYS[tries])
          continue
        }
        await set({ idx: it.idx, state: 'failed', error: describeS3Error(err), attempts: it.attempts + tries + 1 })
        return
      }
    }
  }

  const worker = async (): Promise<void> => {
    for (;;) {
      if (authError || hooks.control() !== 'run') return
      const it = items[next++]
      if (!it) return
      await process(it)
    }
  }

  const lanes = Math.max(1, Math.min(job.concurrency || 1, items.length || 1))
  await Promise.all(Array.from({ length: lanes }, worker))
  if (authError) return { stopped: 'auth', error: authError }
  if (next < items.length) {
    const c = hooks.control()
    return { stopped: c === 'run' ? 'done' : c, error: null }
  }
  return { stopped: 'done', error: null }
}

// ── 화면용 상태 ─────────────────────────────────────────────────────────────

export interface ItemView {
  idx: number
  key: string
  label: string
  /** 올릴 그림·변환 (sourceSig) — 멈춘 사이 목록이 바뀌었는지 보는 데 쓴다 */
  sig?: string
  state: UploadItemState
  error: string | null
  note?: string
  bytes: number
}

export interface JobView {
  id: number
  profileId: string
  label: string
  projectId: string | null
  policy: ConflictPolicy
  items: ItemView[]
  /** 공개 주소 검사에서 문제가 난 것 */
  checks: UrlCheck[]
  /** 이번에 앱을 켠 뒤 보낸 바이트 */
  bytesSent: number
  /** 실제로 올린 시간 (멈춘 시간 빼고) */
  activeMs: number
  runningSince: number | null
  running: boolean
  paused: boolean
  /** 작업을 멈추게 한 문제 (키·권한, 연결이 지워짐 …) */
  error: string | null
  /** 모든 장이 끝났거나 취소됨 */
  finished: boolean
  cancelled: boolean
}

export interface JobCounts {
  total: number
  done: number
  skipped: number
  failed: number
  pending: number
  uploading: number
  cancelled: number
}

export function jobCounts(j: Pick<JobView, 'items'>): JobCounts {
  const c: JobCounts = { total: j.items.length, done: 0, skipped: 0, failed: 0, pending: 0, uploading: 0, cancelled: 0 }
  for (const it of j.items) c[it.state === 'uploading' ? 'uploading' : it.state]++
  return c
}

/** 초당 바이트 (모르면 null) */
export function jobSpeed(j: Pick<JobView, 'bytesSent' | 'activeMs' | 'runningSince'>, now = Date.now()): number | null {
  const ms = j.activeMs + (j.runningSince ? now - j.runningSince : 0)
  return ms > 1500 && j.bytesSent > 0 ? (j.bytesSent * 1000) / ms : null
}

/** 지금 목록과 다른 장 — 작업을 만든 뒤 바뀐 것 (번호 다시 매기기, 뺀 그림, 칸의 채택 그림·변환 바꿈) */
export function staleReason(e: Pick<UploadEntry, 'key' | 'imageId' | 'convert' | 'strip'>, planned: ReadonlyMap<string, UploadEntry> | null): string | null {
  if (!planned) return null
  const now = planned.get(e.key)
  if (!now) return '그사이 올릴 목록에서 빠져 건너뜀'
  return sourceSig(now) === sourceSig(e) ? null : '그사이 이 주소에 갈 그림이 바뀌어 건너뜀'
}

/** 남은 장 중 지금 목록과 다른 것의 수 (작업을 만들 때 적어 둔 sig로 본다) */
export function staleCount(items: readonly Pick<ItemView, 'key' | 'state' | 'sig'>[], planned: ReadonlyMap<string, UploadEntry>): number {
  let n = 0
  for (const it of items) {
    if (it.state !== 'pending' || it.sig === undefined) continue
    const now = planned.get(it.key)
    if (!now || sourceSig(now) !== it.sig) n++
  }
  return n
}

let planCache: { project: Project; presets: readonly PlatformPreset[]; profile: R2Profile; map: Map<string, UploadEntry> } | null = null

/**
 * 이 프로젝트를 지금 이 연결에 올린다면 세울 목록 (키 → 항목). 프로젝트가 없으면 null.
 * 내보내기 R2 화면(R2Target의 projectPrefix·planForProject)과 같은 규칙이다
 */
export function plannedEntries(projectId: string | null, profile: R2Profile): Map<string, UploadEntry> | null {
  if (!projectId) return null
  const { projects, presets } = useProjects.getState()
  const p = projects.find((x) => x.id === projectId)
  if (!p) return null
  if (planCache && planCache.project === p && planCache.presets === presets && planCache.profile === profile) return planCache.map
  const prefix = cleanPrefix(p.remote?.prefix ?? profile.prefix ?? '')
  const plan = p.mode === 'sort' ? sortRemoteEntries(p, presets, prefix) : generateRemoteEntries(p, presets, prefix)
  const map = new Map(plan.entries.map((e) => [e.key, e]))
  planCache = { project: p, presets, profile, map }
  return map
}

export interface UploadEnv {
  repo: () => Promise<RemoteRepo>
  deps: (profile: R2Profile, repo: RemoteRepo) => Promise<RunDeps>
  profile: (id: string) => R2Profile | null
}

const realEnv: UploadEnv = {
  repo: async () => (await getStorage()).remote,
  deps: async (profile, repo) => {
    const transport = defaultTransport()
    return {
      s3: await s3For(profile, transport),
      repo,
      prepare: prepareEntry,
      // 공개 주소로 열어 보는 것도 Class B 요청이다 (캐시에 없으면 청구)
      check: profile.checkAfterUpload ? (url, expect) => checkPublicUrl(url, expect, countingTransport(profile.id, transport, () => 'B')) : null,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      stale: (e) => staleReason(e, plannedEntries(e.projectId, profile))
    }
  },
  profile: (id) => getProfile(id)
}

let env: UploadEnv = realEnv
let control: RunControl = 'run'
/**
 * start()가 작업을 만들거나 retryFailed()가 실패한 장을 되돌리는 동안 — 빠르게 두 번 누르거나 올리기와 실패만 다시를
 * 잇달아 눌러도 작업이 둘 돌지 않게 (상태 갱신을 기다리지 않는 동기 잠금)
 */
let starting = false

/** 테스트: 저장소·S3를 바꿔 끼운다 (인자 없으면 원래대로) */
export function setUploadEnvForTests(e?: Partial<UploadEnv>): void {
  env = e ? { ...realEnv, ...e } : realEnv
  control = 'run'
  starting = false
}

interface UploadState {
  job: JobView | null
  /** 새 작업을 만들거나 실패한 장을 되돌리는 중 (키 읽기·DB 쓰기) — 그동안 올리기·실패만 다시·닫기 단추를 끈다 */
  starting: boolean
  /** 새 작업을 만들고 바로 올린다. 이미 올리는 중이면 Error */
  start: (profile: R2Profile, label: string, projectId: string | null, entries: readonly UploadEntry[], policy: ConflictPolicy) => Promise<number>
  pause: () => void
  resume: () => Promise<void>
  cancel: () => Promise<void>
  retryFailed: () => Promise<void>
  /** 앱을 켤 때: 끝나지 않은 작업을 멈춘 상태로 불러온다 */
  resumeOpen: () => Promise<void>
  /** 끝난 작업을 화면에서 치운다 (실패가 남아 있어도 끝낸 것으로) */
  dismiss: () => Promise<void>
}

function parseEntry(raw: string): UploadEntry | null {
  try {
    const e = JSON.parse(raw) as UploadEntry
    return e && typeof e.key === 'string' && typeof e.imageId === 'number' ? e : null
  } catch {
    return null
  }
}

export const useUploads = create<UploadState>()((set, get) => {
  /** 그 작업이 아직 화면의 작업일 때만 고친다 (다른 작업의 진행이 섞이지 않게) */
  const patchJob = (id: number, fn: (j: JobView) => Partial<JobView>): void => {
    const j = get().job
    if (j && j.id === id) set({ job: { ...j, ...fn(j) } })
  }

  const patchItem = (id: number, u: ItemUpdate): void =>
    patchJob(id, (j) => ({
      items: j.items.map((it) =>
        it.idx === u.idx ? { ...it, state: u.state, error: u.error ?? (u.state === 'failed' ? it.error : null), note: u.note, bytes: u.bytes ?? it.bytes } : it
      ),
      bytesSent: j.bytesSent + (u.state === 'done' ? (u.bytes ?? 0) : 0)
    }))

  const stopClock = (j: JobView): Partial<JobView> => ({
    running: false,
    runningSince: null,
    activeMs: j.activeMs + (j.runningSince ? Date.now() - j.runningSince : 0)
  })

  /** 남은 장(pending)을 올린다 */
  const run = async (): Promise<void> => {
    const j0 = get().job
    if (!j0 || j0.running || j0.finished) return
    control = 'run'
    const id = j0.id
    patchJob(id, () => ({ running: true, paused: false, error: null, runningSince: Date.now() }))
    let repo: RemoteRepo
    try {
      repo = await env.repo()
    } catch (e) {
      patchJob(id, (j) => ({ ...stopClock(j), paused: true, error: `저장소를 열지 못했습니다: ${(e as Error).message}` }))
      return
    }
    let outcome: RunOutcome
    try {
      const profile = env.profile(j0.profileId)
      if (!profile) throw new Error('이 작업의 R2 연결이 지워졌습니다 — 작업을 취소해 주세요')
      const deps = await env.deps(profile, repo)
      const rows = await repo.jobItems(j0.id)
      const items: RunItem[] = []
      for (const r of rows) {
        if (r.state !== 'pending') continue
        const entry = parseEntry(r.entry)
        if (entry) items.push({ idx: r.idx, entry, attempts: r.attempts })
        else {
          await repo.setItem(j0.id, r.idx, { state: 'failed', error: '대기열 기록이 깨졌습니다' })
          patchItem(id, { idx: r.idx, state: 'failed', error: '대기열 기록이 깨졌습니다' })
        }
      }
      outcome = await runJob(
        deps,
        { id: j0.id, profileId: profile.id, policy: j0.policy, cacheControl: profile.cacheControl, concurrency: profile.concurrency, publicBase: profile.publicBase },
        items,
        {
          control: () => control,
          onItem: (u) => patchItem(id, u),
          onCheck: (_idx, c) => {
            if (!c.ok) patchJob(id, (j) => ({ checks: [...j.checks, c] }))
          }
        }
      )
    } catch (e) {
      outcome = { stopped: 'auth', error: describeS3Error(e) }
    }
    if (outcome.stopped === 'cancel') {
      toast(`"${j0.label}" R2 올리기를 취소했습니다`)
      await repo.setItemsState(j0.id, ['pending'], 'cancelled')
      await repo.finishJob(j0.id, 'cancelled')
      patchJob(id, (j) => ({
        ...stopClock(j),
        paused: false,
        finished: true,
        cancelled: true,
        items: j.items.map((it) => (it.state === 'pending' ? { ...it, state: 'cancelled' as const } : it))
      }))
      return
    }
    const now = get().job
    const left = jobCounts(now && now.id === id ? now : j0)
    const finished = outcome.stopped === 'done' && left.pending === 0 && left.failed === 0
    if (finished) await repo.finishJob(j0.id, 'done')
    patchJob(id, (j) => ({
      ...stopClock(j),
      paused: outcome.stopped === 'pause' || outcome.stopped === 'auth',
      error: outcome.error,
      finished
    }))
    if (outcome.stopped !== 'pause') {
      const c = left
      const warned = (now && now.id === id ? now : j0).items.filter(warnSkip).length
      const parts = [
        `${c.done}장 올림`,
        c.skipped ? `건너뜀 ${c.skipped}${warned ? `(원격에 다른 그림 ${warned})` : ''}` : '',
        c.failed ? `실패 ${c.failed}` : '',
        c.pending ? `남음 ${c.pending}` : ''
      ]
      toast(`"${j0.label}" R2: ${parts.filter(Boolean).join(' · ')}${outcome.error ? ` — ${outcome.error}` : ''}`, c.failed > 0 || !!outcome.error)
    }
  }

  return {
    job: null,
    starting: false,

    start: async (profile, label, projectId, entries, policy) => {
      if (starting) throw new Error('올리기를 시작하는 중입니다')
      const cur = get().job
      if (cur?.running) throw new Error('이미 올리는 중입니다 — 끝나거나 멈춘 뒤 다시 해 주세요')
      // 남은 장이 있는 작업만 막는다 — 끝났거나 실패만 남은 작업은 새 작업으로 바꾼다
      if (cur && !cur.finished && jobCounts(cur).pending > 0) throw new Error('끝나지 않은 올리기가 있습니다 — 이어 올리거나 취소해 주세요')
      if (!entries.length) throw new Error('올릴 그림이 없습니다')
      starting = true
      set({ starting: true })
      let id: number
      try {
        const repo = await env.repo()
        // 키가 없으면 작업을 만들기 전에 알린다 (빈 작업이 대기열에 남지 않게)
        try {
          await env.deps(profile, repo)
        } catch (e) {
          throw new Error(describeS3Error(e))
        }
        // 기다리는 사이 지난 작업이 다시 돌기 시작했으면 취소하지 않는다
        if (get().job?.running) throw new Error('이미 올리는 중입니다 — 끝나거나 멈춘 뒤 다시 해 주세요')
        if (cur && !cur.finished) {
          await repo.setItemsState(cur.id, ['pending', 'failed'], 'cancelled')
          await repo.finishJob(cur.id, 'cancelled')
        }
        id = Date.now()
        while (await repo.job(id)) id++
        await repo.createJob(
          { id, profileId: profile.id, label, projectId, policy, created: id },
          entries.map((e) => ({ key: e.key, entry: JSON.stringify(e) }))
        )
        void repo.pruneJobs().catch(() => {})
      } finally {
        starting = false
        set({ starting: false })
      }
      set({
        job: {
          id,
          profileId: profile.id,
          label,
          projectId,
          policy,
          items: entries.map((e, idx) => ({ idx, key: e.key, label: e.label, sig: sourceSig(e), state: 'pending', error: null, bytes: 0 })),
          checks: [],
          bytesSent: 0,
          activeMs: 0,
          runningSince: null,
          running: false,
          paused: false,
          error: null,
          finished: false,
          cancelled: false
        }
      })
      void run()
      return id
    },

    pause: () => {
      const j = get().job
      if (!j?.running) return
      control = 'pause'
      patchJob(j.id, () => ({ paused: true }))
    },

    resume: async () => {
      const j = get().job
      if (!j || j.finished) return
      if (j.running) {
        control = 'run'
        patchJob(j.id, () => ({ paused: false }))
        return
      }
      // 새 작업을 만드는 중이면 이 작업은 곧 취소된다
      if (starting) return
      await run()
    },

    cancel: async () => {
      const j = get().job
      if (!j || j.finished) return
      if (j.running) {
        control = 'cancel'
        patchJob(j.id, () => ({ paused: false }))
        return
      }
      const repo = await env.repo()
      await repo.setItemsState(j.id, ['pending', 'failed'], 'cancelled')
      await repo.finishJob(j.id, 'cancelled')
      patchJob(j.id, (x) => ({
        finished: true,
        cancelled: true,
        paused: false,
        items: x.items.map((it) => (it.state === 'pending' || it.state === 'failed' ? { ...it, state: 'cancelled' as const } : it))
      }))
    },

    retryFailed: async () => {
      const j = get().job
      if (!j || j.running || starting) return
      // DB를 기다리는 사이 올리기(start)가 이 작업을 취소하고 새 작업을 돌리지 않게 잠근다 — run()이 곧바로 running으로 바꾼다
      starting = true
      set({ starting: true })
      try {
        const repo = await env.repo()
        await repo.setItemsState(j.id, ['failed'], 'pending')
        patchJob(j.id, (x) => ({
          finished: false,
          error: null,
          items: x.items.map((it) => (it.state === 'failed' ? { ...it, state: 'pending' as const, error: null } : it))
        }))
      } finally {
        starting = false
        set({ starting: false })
      }
      await run()
    },

    resumeOpen: async () => {
      if (get().job) return
      const repo = await env.repo()
      await repo.resetUploading()
      const open = await repo.openJobs()
      if (!open.length) return
      const [latest, ...older] = [...open].sort((a, b) => b.created - a.created)
      for (const o of older) {
        await repo.setItemsState(o.id, ['pending', 'failed'], 'cancelled')
        await repo.finishJob(o.id, 'cancelled')
      }
      const rows = await repo.jobItems(latest.id)
      const items: ItemView[] = rows.map((r) => {
        const e = parseEntry(r.entry)
        return {
          idx: r.idx,
          key: r.key,
          label: e?.label ?? r.key,
          ...(e ? { sig: sourceSig(e) } : {}),
          state: r.state,
          // 건너뛴 장의 error 칸은 건너뛴 이유다
          error: r.state === 'skipped' ? null : r.error,
          ...(r.state === 'skipped' && r.error ? { note: r.error } : {}),
          bytes: r.bytes
        }
      })
      const view = viewOf(latest, items)
      if (!items.some((it) => it.state === 'pending' || it.state === 'failed')) {
        await repo.finishJob(latest.id, 'done')
        return
      }
      set({ job: { ...view, paused: true } })
    },

    dismiss: async () => {
      const j = get().job
      if (!j || j.running || starting) return
      if (!j.finished) {
        const repo = await env.repo()
        await repo.setItemsState(j.id, ['pending', 'failed'], 'cancelled')
        await repo.finishJob(j.id, 'cancelled')
      }
      set({ job: null })
    }
  }
})

function viewOf(row: UploadJobRow, items: ItemView[]): JobView {
  return {
    id: row.id,
    profileId: row.profileId,
    label: row.label,
    projectId: row.projectId,
    policy: row.policy,
    items,
    checks: [],
    bytesSent: 0,
    activeMs: 0,
    runningSince: null,
    running: false,
    paused: false,
    error: null,
    finished: false,
    cancelled: false
  }
}

/** 앱을 켤 때: R2 연결이 있으면 끝나지 않은 올리기를 불러오고 알린다 */
export async function resumeOpenUploads(): Promise<void> {
  if (!useR2.getState().profiles.length) return
  await useUploads.getState().resumeOpen()
  const j = useUploads.getState().job
  if (j && !j.finished) toast(`끝나지 않은 R2 올리기가 있습니다 ("${j.label}") — 프로젝트 내보내기에서 이어 올릴 수 있습니다`)
}
