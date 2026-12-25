/// <reference types="node" />
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import type { UploadEntry } from '../src/project/remote-plan'
import type { PreparedUpload } from '../src/remote/prepare'
import { PrepareError } from '../src/remote/prepare'
import { BLANK_PROFILE, type R2Profile } from '../src/remote/profiles'
import { S3Error, type RemoteHead } from '../src/remote/s3'
import { NetworkError } from '../src/remote/transport'
import { BIG_BODY_BYTES, jobCounts, RETRY_DELAYS, runJob, setUploadEnvForTests, useUploads, warnSkip, type RunDeps, type RunItem, type RunJob } from '../src/remote/uploader'
import { createRemoteRepo, type RemoteRepo } from '../src/storage/remote-repo'
import { migrate } from '../src/storage/schema'
import { createSqlJsDriver } from '../src/storage/sqljs'

const entry = (i: number, extra: Partial<UploadEntry> = {}): UploadEntry => ({
  key: `cast/GM/0${i}.webp`,
  imageId: i,
  sourceMime: 'image/png',
  mime: 'image/webp',
  convert: { id: 'w', name: 'WebP', format: 'webp', quality: 0.9 },
  strip: false,
  label: `도윤 0${i}`,
  projectId: 'proj',
  ref: `pick:${i}`,
  ...extra
})

const prepared = (e: UploadEntry): PreparedUpload => ({ bytes: new Uint8Array([e.imageId, 1, 2]), mime: 'image/webp', sha256: `sha${e.imageId}`, warnings: [] })

/** 가짜 R2 — 키 → {etag, sha}. put을 가로채 오류를 낼 수 있다 */
function fakeS3(onPut?: (key: string, n: number) => Error | void) {
  const objects = new Map<string, { etag: string; sha: string }>()
  const puts: { key: string; ifNoneMatch?: boolean }[] = []
  let heads = 0
  const s3: RunDeps['s3'] = {
    head: async (key): Promise<RemoteHead | null> => {
      heads++
      const o = objects.get(key)
      return o ? { size: 3, etag: o.etag, contentType: 'image/webp', lastModified: 0, meta: { sha256: o.sha } } : null
    },
    put: async (key, _body, opts) => {
      puts.push({ key, ifNoneMatch: opts.ifNoneMatch })
      const err = onPut?.(key, puts.length)
      if (err) throw err
      if (opts.ifNoneMatch && objects.has(key)) throw new S3Error(412, 'PreconditionFailed')
      const etag = `etag-${puts.length}`
      objects.set(key, { etag, sha: opts.meta?.sha256 ?? '' })
      return { etag }
    }
  }
  return { s3, objects, puts, heads: () => heads }
}

async function sqlRepo(): Promise<RemoteRepo> {
  const driver = await createSqlJsDriver()
  await migrate(driver)
  return createRemoteRepo(driver)
}

const JOB: RunJob = { id: 1, profileId: 'r', policy: 'skip', cacheControl: 'public, max-age=600', concurrency: 2, publicBase: '' }

async function setup(n: number, s3: RunDeps['s3'], extra: Partial<RunDeps> = {}) {
  const repo = await sqlRepo()
  const entries = Array.from({ length: n }, (_, i) => entry(i + 1))
  await repo.createJob({ id: 1, profileId: 'r', label: 't', projectId: 'proj', policy: 'skip', created: 1 }, entries.map((e) => ({ key: e.key, entry: JSON.stringify(e) })))
  const sleeps: number[] = []
  const deps: RunDeps = {
    s3,
    repo,
    prepare: async (e) => prepared(e),
    check: null,
    sleep: async (ms) => void sleeps.push(ms),
    now: () => 1000,
    ...extra
  }
  const items: RunItem[] = entries.map((entry, idx) => ({ idx, entry, attempts: 0 }))
  return { repo, deps, items, sleeps }
}

const run = (deps: RunDeps, items: RunItem[], job: Partial<RunJob> = {}, control: () => 'run' | 'pause' | 'cancel' = () => 'run') =>
  runJob(deps, { ...JOB, ...job }, items, { control, onItem: () => {} })

describe('runJob', () => {
  it('retries a dropped connection and records the upload', async () => {
    const f = fakeS3((_k, n) => (n === 1 ? new NetworkError('reset') : undefined))
    const { repo, deps, items, sleeps } = await setup(1, f.s3)
    expect(await run(deps, items)).toEqual({ stopped: 'done', error: null })
    expect(sleeps).toEqual([RETRY_DELAYS[0]])
    const [row] = await repo.jobItems(1)
    expect(row).toMatchObject({ state: 'done', attempts: 2, bytes: 3 })
    const rec = (await repo.getObjects('r', [items[0].entry.key])).get(items[0].entry.key)
    expect(rec).toMatchObject({ sha256: 'sha1', etag: 'etag-2', imageId: 1, ref: 'pick:1', mime: 'image/webp', bytes: 3 })
    // 원격에 없던 키는 덮어쓰지 않게 쓴다
    expect(f.puts.every((p) => p.ifNoneMatch)).toBe(true)
  })

  it('sends big bodies one at a time and small ones side by side', async () => {
    const inFlight = async (size: number): Promise<number> => {
      let now = 0
      let most = 0
      const s3: RunDeps['s3'] = {
        head: async () => null,
        put: async () => {
          most = Math.max(most, ++now)
          await new Promise((r) => setTimeout(r, 5))
          now--
          return { etag: 'e' }
        }
      }
      const { deps, items } = await setup(3, s3, {
        prepare: async (e) => ({ bytes: new Uint8Array(size), mime: 'image/webp', sha256: `sha${e.imageId}`, warnings: [] })
      })
      expect((await run(deps, items, { concurrency: 3 })).stopped).toBe('done')
      return most
    }
    // 변환하지 않은 큰 원본은 한 장씩 (본문 전체가 base64 글자로 네이티브에 넘어가 메모리를 크게 쓴다)
    expect(await inFlight(BIG_BODY_BYTES + 1)).toBe(1)
    expect(await inFlight(1024)).toBe(3)
  })

  it('gives up after three retries', async () => {
    const f = fakeS3(() => new S3Error(503, 'ServiceUnavailable'))
    const { repo, deps, items, sleeps } = await setup(1, f.s3)
    await run(deps, items)
    expect(sleeps).toEqual(RETRY_DELAYS)
    expect((await repo.jobItems(1))[0]).toMatchObject({ state: 'failed', attempts: 4 })
    expect((await repo.jobItems(1))[0].error).toMatch(/서버 오류/)
  })

  it('stops the whole job on a key or permission error', async () => {
    const f = fakeS3(() => new S3Error(403, 'AccessDenied'))
    const { repo, deps, items } = await setup(6, f.s3)
    const r = await run(deps, items, { concurrency: 2 })
    expect(r.stopped).toBe('auth')
    expect(r.error).toMatch(/권한/)
    // 동시에 시작한 두 장만 시도하고, 나머지는 시작하지 않는다
    expect(f.puts.length).toBe(2)
    const states = (await repo.jobItems(1)).map((x) => x.state)
    expect(states.filter((s) => s === 'pending').length).toBe(4)
  })

  it('skips a file already there with the same bytes, without uploading', async () => {
    const f = fakeS3()
    f.objects.set('cast/GM/01.webp', { etag: 'old', sha: 'sha1' })
    const { repo, deps, items } = await setup(1, f.s3)
    await run(deps, items)
    expect(f.puts.length).toBe(0)
    expect((await repo.jobItems(1))[0].state).toBe('skipped')
    // 기록이 없었어도 (다시 깐 앱) 원격 파일을 알아보고 기록해 둔다
    expect((await repo.getObjects('r', ['cast/GM/01.webp'])).get('cast/GM/01.webp')?.etag).toBe('old')
  })

  it('under skip, leaves a foreign file alone but replaces its own earlier upload', async () => {
    const f = fakeS3()
    f.objects.set('cast/GM/01.webp', { etag: 'theirs', sha: 'x' })
    f.objects.set('cast/GM/02.webp', { etag: 'mine', sha: 'y' })
    const { repo, deps, items } = await setup(2, f.s3)
    await repo.putObject({ profileId: 'r', key: 'cast/GM/02.webp', imageId: 2, projectId: 'proj', ref: 'pick:2', sourceSig: 'old', sha256: 'y', bytes: 3, mime: 'image/webp', etag: 'mine', uploadedAt: 1, checkStatus: null, checkedAt: null })
    await run(deps, items)
    expect((await repo.jobItems(1)).map((x) => x.state)).toEqual(['skipped', 'done'])
    expect(f.puts.map((p) => [p.key, p.ifNoneMatch])).toEqual([['cast/GM/02.webp', false]])
    // overwrite면 남의 파일도 덮는다
    const again = await setup(1, f.s3)
    await run(again.deps, again.items, { policy: 'overwrite' })
    expect((await again.repo.jobItems(1))[0].state).toBe('done')
  })

  it('under skip, leaves a file another project uploaded to the same address alone', async () => {
    const f = fakeS3()
    f.objects.set('cast/GM/01.webp', { etag: 'a-etag', sha: 'a' })
    const { repo, deps, items } = await setup(1, f.s3)
    await repo.putObject({ profileId: 'r', key: 'cast/GM/01.webp', imageId: 9, projectId: 'botA', ref: 'pick:9', sourceSig: 'old', sha256: 'a', bytes: 3, mime: 'image/webp', etag: 'a-etag', uploadedAt: 1, checkStatus: null, checkedAt: null })
    const notes: (string | undefined)[] = []
    await runJob(deps, JOB, items, { control: () => 'run', onItem: (u) => void (u.state === 'skipped' && notes.push(u.note)) })
    expect(f.puts).toEqual([])
    expect((await repo.jobItems(1))[0].state).toBe('skipped')
    expect(notes).toEqual(['다른 프로젝트가 올린 파일이 있어 건너뜀'])
    expect((await repo.getObjects('r', ['cast/GM/01.webp'])).get('cast/GM/01.webp')?.projectId).toBe('botA')
  })

  it('handles a file created between HEAD and PUT', async () => {
    const f = fakeS3((key, n) => {
      if (n === 1) f.objects.set(key, { etag: 'race', sha: 'z' })
    })
    const { repo, deps, items } = await setup(1, f.s3)
    await run(deps, items)
    expect((await repo.jobItems(1))[0].state).toBe('skipped')
    expect(f.objects.get('cast/GM/01.webp')?.etag).toBe('race')
  })

  it('does not start new pictures after pause', async () => {
    const f = fakeS3()
    const { repo, deps, items } = await setup(5, f.s3)
    let started = 0
    const r = await runJob(deps, { ...JOB, concurrency: 1 }, items, {
      control: () => (started >= 2 ? 'pause' : 'run'),
      onItem: (u) => {
        if (u.state === 'uploading') started++
      }
    })
    expect(r.stopped).toBe('pause')
    expect((await repo.jobItems(1)).map((x) => x.state)).toEqual(['done', 'done', 'pending', 'pending', 'pending'])
  })

  it('fails a picture whose original is gone or came out in another format, and goes on', async () => {
    const f = fakeS3()
    const { repo, deps, items } = await setup(3, f.s3, {
      prepare: async (e) => {
        if (e.imageId === 1) throw new PrepareError('원본을 찾을 수 없습니다 (히스토리에서 지워짐)')
        if (e.imageId === 2) return { ...prepared(e), mime: 'image/png' }
        return prepared(e)
      }
    })
    await run(deps, items)
    const rows = await repo.jobItems(1)
    expect(rows.map((x) => x.state)).toEqual(['failed', 'failed', 'done'])
    expect(rows[0].error).toMatch(/원본/)
    expect(rows[1].error).toMatch(/image\/webp로 만들지 못했습니다/)
  })

  it('skips a picture the project no longer sends to that address, right before uploading it', async () => {
    const f = fakeS3()
    const { repo, deps, items } = await setup(2, f.s3, { stale: (e) => (e.imageId === 2 ? '그사이 이 주소에 갈 그림이 바뀌어 건너뜀' : null) })
    const notes: (string | undefined)[] = []
    await runJob(deps, JOB, items, { control: () => 'run', onItem: (u) => void (u.state === 'skipped' && notes.push(u.note)) })
    expect(f.puts.map((p) => p.key)).toEqual(['cast/GM/01.webp'])
    expect(f.heads()).toBe(1)
    expect((await repo.jobItems(1)).map((x) => [x.state, x.error])).toEqual([
      ['done', null],
      ['skipped', '그사이 이 주소에 갈 그림이 바뀌어 건너뜀']
    ])
    expect(notes).toEqual(['그사이 이 주소에 갈 그림이 바뀌어 건너뜀'])
  })

  it('checks the public address after upload when asked', async () => {
    const f = fakeS3()
    const checked: string[] = []
    const { repo, deps, items } = await setup(1, f.s3, {
      check: async (url) => {
        checked.push(url)
        return { url, ok: false, status: 403, kind: 'forbidden', message: '막힘' }
      }
    })
    await run(deps, items, { publicBase: 'https://img.example.com' })
    expect(checked).toEqual(['https://img.example.com/cast/GM/01.webp'])
    expect((await repo.getObjects('r', ['cast/GM/01.webp'])).get('cast/GM/01.webp')?.checkStatus).toBe('forbidden')
  })
})

describe('useUploads', () => {
  const profile: R2Profile = { ...BLANK_PROFILE, id: 'r', name: 'R2', accountId: 'a'.repeat(32), bucket: 'b', concurrency: 1 }
  let repo: RemoteRepo
  let f: ReturnType<typeof fakeS3>

  beforeEach(async () => {
    repo = await sqlRepo()
    f = fakeS3()
    setUploadEnvForTests({
      repo: async () => repo,
      profile: (id) => (id === 'r' ? profile : null),
      deps: async (_p, r) => ({ s3: f.s3, repo: r, prepare: async (e) => prepared(e), check: null, sleep: async () => {}, now: () => 1 })
    })
    useUploads.setState({ job: null })
  })

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 50 && useUploads.getState().job?.running; i++) await new Promise((r) => setTimeout(r, 5))
  }

  it('uploads, then can be dismissed', async () => {
    await useUploads.getState().start(profile, '헬스장', 'proj', [entry(1), entry(2)], 'skip')
    await settle()
    const j = useUploads.getState().job!
    expect(jobCounts(j)).toMatchObject({ total: 2, done: 2 })
    expect(j.finished).toBe(true)
    expect(j.bytesSent).toBe(6)
    await useUploads.getState().dismiss()
    expect(useUploads.getState().job).toBeNull()
  })

  it('picks up an interrupted job after a restart, paused, and finishes it', async () => {
    await repo.createJob({ id: 7, profileId: 'r', label: '헬스장', projectId: 'proj', policy: 'skip', created: 7 }, [entry(1), entry(2)].map((e) => ({ key: e.key, entry: JSON.stringify(e) })))
    await repo.setItem(7, 0, { state: 'done' })
    await repo.setItem(7, 1, { state: 'uploading' })
    await useUploads.getState().resumeOpen()
    const j = useUploads.getState().job!
    expect(j.paused).toBe(true)
    expect(j.items.map((x) => x.state)).toEqual(['done', 'pending'])
    expect(j.items[1].label).toBe('도윤 02')
    await useUploads.getState().resume()
    await settle()
    expect(useUploads.getState().job?.finished).toBe(true)
    expect(f.puts.map((p) => p.key)).toEqual(['cast/GM/02.webp'])
    expect(await repo.openJobs()).toEqual([])
  })

  it('retries only the failed pictures', async () => {
    let fail = true
    f = fakeS3((key) => (fail && key.endsWith('02.webp') ? new S3Error(400, 'InvalidRequest') : undefined))
    await useUploads.getState().start(profile, '헬스장', 'proj', [entry(1), entry(2)], 'skip')
    await settle()
    expect(jobCounts(useUploads.getState().job!)).toMatchObject({ done: 1, failed: 1 })
    expect(useUploads.getState().job?.finished).toBe(false)
    fail = false
    await useUploads.getState().retryFailed()
    await settle()
    expect(jobCounts(useUploads.getState().job!)).toMatchObject({ done: 2, failed: 0 })
    expect(f.puts.map((p) => p.key)).toEqual(['cast/GM/01.webp', 'cast/GM/02.webp', 'cast/GM/02.webp'])
  })

  it('refuses to start without keys and leaves no job behind', async () => {
    setUploadEnvForTests({
      repo: async () => repo,
      profile: () => profile,
      deps: async () => {
        throw new S3Error(0, 'NoKeys')
      }
    })
    await expect(useUploads.getState().start(profile, 'x', null, [entry(1)], 'skip')).rejects.toThrow(/키가 저장돼 있지 않습니다/)
    expect(await repo.openJobs()).toEqual([])
    expect(useUploads.getState().job).toBeNull()
  })

  it('starts only one job when tapped twice quickly', async () => {
    const slow: RemoteRepo = { ...repo, createJob: async (...a) => (await new Promise((r) => setTimeout(r, 40)), repo.createJob(...a)) }
    setUploadEnvForTests({
      repo: async () => slow,
      profile: (id) => (id === 'r' ? profile : null),
      deps: async (_p, r) => ({ s3: f.s3, repo: r, prepare: async (e) => prepared(e), check: null, sleep: async () => {}, now: () => 1 })
    })
    const first = useUploads.getState().start(profile, '헬스장', 'proj', [entry(1), entry(2)], 'skip')
    expect(useUploads.getState().starting).toBe(true)
    await new Promise((r) => setTimeout(r, 5))
    await expect(useUploads.getState().start(profile, '헬스장', 'proj', [entry(1), entry(2)], 'skip')).rejects.toThrow(/시작하는 중/)
    await first
    await settle()
    expect(useUploads.getState().starting).toBe(false)
    expect(f.heads()).toBe(2)
    expect(f.puts.length).toBe(2)
    expect(useUploads.getState().job?.id).toBe(await first)
    expect(jobCounts(useUploads.getState().job!)).toMatchObject({ total: 2, done: 2 })
  })

  it('keeps why a picture was skipped, also after a restart', async () => {
    f = fakeS3((key) => (key.endsWith('03.webp') ? new S3Error(400, 'InvalidRequest') : undefined))
    f.objects.set('cast/GM/01.webp', { etag: 'theirs', sha: 'x' })
    f.objects.set('cast/GM/02.webp', { etag: 'same', sha: 'sha2' })
    await useUploads.getState().start(profile, '헬스장', 'proj', [entry(1), entry(2), entry(3)], 'skip')
    await settle()
    expect(useUploads.getState().job!.items.map((x) => [x.state, x.note])).toEqual([
      ['skipped', '원격에 다른 파일이 있어 건너뜀'],
      ['skipped', '이미 같은 파일이 있음'],
      ['failed', undefined]
    ])
    expect(useUploads.getState().job!.items.filter(warnSkip).map((x) => x.key)).toEqual(['cast/GM/01.webp'])
    // 앱을 다시 켜도 이유가 남는다
    useUploads.setState({ job: null })
    await useUploads.getState().resumeOpen()
    expect(useUploads.getState().job!.items.map((x) => [x.state, x.note ?? null, x.error])).toEqual([
      ['skipped', '원격에 다른 파일이 있어 건너뜀', null],
      ['skipped', '이미 같은 파일이 있음', null],
      ['failed', null, 'InvalidRequest (400)']
    ])
  })

  it('lets a new upload replace a finished job or one with only failures left, but not one with pictures left', async () => {
    f = fakeS3((key) => (key.endsWith('02.webp') ? new S3Error(400, 'InvalidRequest') : undefined))
    const firstId = await useUploads.getState().start(profile, '봇A', 'a', [entry(1), entry(2)], 'skip')
    await settle()
    expect(useUploads.getState().job?.finished).toBe(false)
    const second = await useUploads.getState().start(profile, '봇B', 'b', [entry(3)], 'skip')
    await settle()
    expect(useUploads.getState().job?.id).toBe(second)
    expect((await repo.job(firstId))?.state).toBe('cancelled')
    // 남은 장이 있으면 막는다
    await repo.createJob({ id: 1, profileId: 'r', label: 'x', projectId: 'a', policy: 'skip', created: 1 }, [entry(4)].map((e) => ({ key: e.key, entry: JSON.stringify(e) })))
    useUploads.setState({ job: null })
    await useUploads.getState().resumeOpen()
    await expect(useUploads.getState().start(profile, '봇B', 'b', [entry(3)], 'skip')).rejects.toThrow(/끝나지 않은 올리기/)
  })

  it('never runs a retry and a new upload at once, whichever is tapped first', async () => {
    let failing = '02.webp'
    f = fakeS3((key) => (failing && key.endsWith(failing) ? new S3Error(400, 'InvalidRequest') : undefined))
    // 실패만 다시가 실패한 장을 되돌리는(DB) 사이에 올리기를 누른다
    let slowState = false
    const slow: RemoteRepo = {
      ...repo,
      setItemsState: async (...a) => {
        if (slowState) await new Promise((r) => setTimeout(r, 30))
        return repo.setItemsState(...a)
      }
    }
    setUploadEnvForTests({
      repo: async () => slow,
      profile: (id) => (id === 'r' ? profile : null),
      deps: async (_p, r) => ({ s3: f.s3, repo: r, prepare: async (e) => prepared(e), check: null, sleep: async () => {}, now: () => 1 })
    })
    const a = await useUploads.getState().start(profile, '봇A', 'a', [entry(1), entry(2)], 'skip')
    await settle()
    failing = ''
    slowState = true
    const retry = useUploads.getState().retryFailed()
    expect(useUploads.getState().starting).toBe(true)
    await new Promise((r) => setTimeout(r, 5))
    await expect(useUploads.getState().start(profile, '봇B', 'b', [entry(3)], 'skip')).rejects.toThrow(/시작하는 중/)
    // 닫기·이어 올리기도 그사이에는 아무것도 하지 않는다
    await useUploads.getState().dismiss()
    expect(useUploads.getState().job?.id).toBe(a)
    await retry
    await settle()
    expect(useUploads.getState().starting).toBe(false)
    expect(useUploads.getState().job?.id).toBe(a)
    expect(jobCounts(useUploads.getState().job!)).toMatchObject({ done: 2, failed: 0 })
    expect((await repo.job(a))?.state).toBe('done')
    expect(f.puts.map((p) => p.key)).toEqual(['cast/GM/01.webp', 'cast/GM/02.webp', 'cast/GM/02.webp'])

    // 거꾸로: 새 올리기를 만드는 사이에 누른 실패만 다시·이어 올리기는 지난 작업을 다시 돌리지 않는다
    failing = '06.webp'
    slowState = false
    const c = await useUploads.getState().start(profile, '봇C', 'c', [entry(4), entry(6)], 'skip')
    await settle()
    expect(jobCounts(useUploads.getState().job!)).toMatchObject({ done: 1, failed: 1 })
    failing = ''
    slowState = true
    const d = useUploads.getState().start(profile, '봇D', 'd', [entry(5)], 'skip')
    await new Promise((r) => setTimeout(r, 5))
    await useUploads.getState().retryFailed()
    await useUploads.getState().resume()
    const dId = await d
    await settle()
    expect(useUploads.getState().job?.id).toBe(dId)
    expect((await repo.job(c))?.state).toBe('cancelled')
    expect((await repo.jobItems(c)).map((x) => x.state)).toEqual(['done', 'cancelled'])
    expect(f.puts.slice(3).map((p) => p.key)).toEqual(['cast/GM/04.webp', 'cast/GM/06.webp', 'cast/GM/05.webp'])
  })

  it('cancels the rest when paused', async () => {
    await repo.createJob({ id: 9, profileId: 'r', label: 'x', projectId: null, policy: 'skip', created: 9 }, [entry(1), entry(2)].map((e) => ({ key: e.key, entry: JSON.stringify(e) })))
    await useUploads.getState().resumeOpen()
    await useUploads.getState().cancel()
    expect(useUploads.getState().job?.cancelled).toBe(true)
    expect((await repo.jobItems(9)).map((x) => x.state)).toEqual(['cancelled', 'cancelled'])
    expect(f.puts.length).toBe(0)
  })
})
