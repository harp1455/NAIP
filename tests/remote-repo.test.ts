import { describe, expect, it } from 'vitest'
import { MIGRATIONS, migrate, userVersion } from '../src/storage/schema'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { createRemoteRepo, type RemoteRecord } from '../src/storage/remote-repo'

const rec = (key: string, extra: Partial<RemoteRecord> = {}): RemoteRecord => ({
  profileId: 'p1',
  key,
  imageId: 1,
  projectId: 'proj',
  ref: 'pick:1',
  sourceSig: 'sig',
  sha256: 'aa',
  bytes: 10,
  mime: 'image/webp',
  etag: 'e',
  uploadedAt: 1,
  checkStatus: null,
  checkedAt: null,
  ...extra
})

async function repo() {
  const driver = await createSqlJsDriver()
  await migrate(driver)
  return { driver, repo: createRemoteRepo(driver) }
}

describe('remote repo (schema v2)', () => {
  it('migrates to v2 from a v1 database without touching history', async () => {
    const driver = await createSqlJsDriver()
    for (const sql of MIGRATIONS[0]) await driver.exec(sql)
    await driver.exec('PRAGMA user_version = 1')
    expect(await migrate(driver)).toBe(2)
    expect(await userVersion(driver)).toBe(2)
    expect(await driver.query("SELECT name FROM sqlite_master WHERE name = 'images'")).toHaveLength(1)
  })

  it('keeps one record per profile and key', async () => {
    const { repo: r } = await repo()
    await r.putObject(rec('cast/GM/01.webp'))
    await r.putObject(rec('cast/GM/01.webp', { sha256: 'bb', imageId: 2 }))
    await r.putObject(rec('cast/GM/01.webp', { profileId: 'p2' }))
    const got = await r.getObjects('p1', ['cast/GM/01.webp', 'nope'])
    expect(got.size).toBe(1)
    expect(got.get('cast/GM/01.webp')).toMatchObject({ sha256: 'bb', imageId: 2 })
    expect(await r.byImage([1, 2])).toHaveLength(2)
  })

  it('finds records under a prefix literally (% and _ are not wildcards)', async () => {
    const { repo: r } = await repo()
    await r.putObject(rec('a_b/1.png'))
    await r.putObject(rec('axb/2.png'))
    await r.putObject(rec('a_b/도윤/3.png'))
    expect((await r.prefixRecords('p1', 'a_b/')).map((x) => x.key).sort()).toEqual(['a_b/1.png', 'a_b/도윤/3.png'])
    expect(await r.prefixRecords('p1', '')).toHaveLength(3)
  })

  it('renames a record over an older one', async () => {
    const { repo: r } = await repo()
    await r.putObject(rec('a.png', { sha256: 'new' }))
    await r.putObject(rec('b.png', { sha256: 'old' }))
    await r.renameObject('p1', 'a.png', 'b.png')
    const got = await r.getObjects('p1', ['a.png', 'b.png'])
    expect([...got.keys()]).toEqual(['b.png'])
    expect(got.get('b.png')?.sha256).toBe('new')
  })

  it('knows whether a project ever uploaded (a record or an upload job, any profile)', async () => {
    const { repo: r } = await repo()
    expect(await r.projectUploaded('proj')).toBe(false)
    await r.putObject(rec('cast/봄/minji/minji_웃음_01.png', { profileId: 'p2' }))
    expect(await r.projectUploaded('proj')).toBe(true)
    expect(await r.projectUploaded('other')).toBe(false)
    // 기록은 없어도 (모두 실패했거나 멈춘) 올리기 작업이 있으면
    await r.createJob({ id: 3, profileId: 'p1', label: '여름', projectId: 'other', policy: 'skip', created: 1 }, [{ key: 'a', entry: '{}' }])
    expect(await r.projectUploaded('other')).toBe(true)
  })

  it('keeps the queue across restarts and puts interrupted items back to pending', async () => {
    const { repo: r } = await repo()
    await r.createJob({ id: 7, profileId: 'p1', label: '헬스장', projectId: 'proj', policy: 'overwrite', created: 1 }, [
      { key: 'a', entry: '{}' },
      { key: 'b', entry: '{}' },
      { key: 'c', entry: '{}' }
    ])
    await r.setItem(7, 0, { state: 'done', bytes: 5 })
    await r.setItem(7, 1, { state: 'uploading', attempts: 1 })
    expect(await r.resetUploading()).toBe(1)
    expect((await r.jobItems(7)).map((i) => i.state)).toEqual(['done', 'pending', 'pending'])
    expect((await r.openJobs()).map((j) => j.id)).toEqual([7])
    await r.setItemsState(7, ['pending'], 'cancelled')
    await r.finishJob(7, 'cancelled')
    expect(await r.openJobs()).toEqual([])
    expect((await r.jobItems(7)).map((i) => i.state)).toEqual(['done', 'cancelled', 'cancelled'])
  })
})
