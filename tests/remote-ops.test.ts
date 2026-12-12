import { describe, expect, it } from 'vitest'
import { copyObject, deleteObjects, makeFolder, moveFolder, moveObject, moveObjects, OpError, type OpsDeps } from '../src/remote/ops'
import { S3Error, type RemoteHead } from '../src/remote/s3'

/** 메모리 버킷 — copyBreaks면 복사본 크기를 틀리게 만든다 */
function bucket(files: Record<string, number>, opts: { copyBreaks?: boolean; removeFails?: string } = {}) {
  const objects = new Map(Object.entries(files).map(([k, size], i) => [k, { size, etag: `e${i}` }]))
  const renamed: [string, string][] = []
  const forgotten: string[] = []
  const deps: OpsDeps = {
    profileId: 'r',
    s3: {
      head: async (key): Promise<RemoteHead | null> => {
        const o = objects.get(key)
        return o ? { size: o.size, etag: o.etag, contentType: 'image/webp', lastModified: 0, meta: {} } : null
      },
      copy: async (src, dst, o) => {
        const s = objects.get(src)
        if (!s) throw new S3Error(404, 'NoSuchKey')
        if (o?.ifMatch && o.ifMatch !== s.etag) throw new S3Error(412, 'PreconditionFailed')
        objects.set(dst, { size: opts.copyBreaks ? s.size - 1 : s.size, etag: `c-${dst}` })
        return { etag: `c-${dst}` }
      },
      remove: async (key) => {
        if (key === opts.removeFails) throw new S3Error(500, 'InternalError')
        objects.delete(key)
      },
      put: async (key, body, o) => {
        if (o.ifNoneMatch && objects.has(key)) throw new S3Error(412, 'PreconditionFailed')
        objects.set(key, { size: body.length, etag: `p-${key}` })
        return { etag: `p-${key}` }
      },
      listAll: async (prefix) => [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, size: o.size, etag: o.etag, lastModified: 0 }))
    },
    repo: {
      renameObject: async (_p, from, to) => void renamed.push([from, to]),
      deleteObject: async (_p, key) => void forgotten.push(key)
    }
  }
  return { deps, objects, renamed, forgotten }
}

describe('R2 file operations', () => {
  it('renames by copy, check, delete, and moves the upload record along', async () => {
    const b = bucket({ 'cast/GM/01.webp': 412 })
    expect(await moveObject(b.deps, 'cast/GM/01.webp', 'cast/GM/평상시.webp')).toBe('cast/GM/평상시.webp')
    expect([...b.objects.keys()]).toEqual(['cast/GM/평상시.webp'])
    expect(b.renamed).toEqual([['cast/GM/01.webp', 'cast/GM/평상시.webp']])
  })

  it('keeps the original when the copy does not check out', async () => {
    const b = bucket({ 'a.webp': 412 }, { copyBreaks: true })
    await expect(moveObject(b.deps, 'a.webp', 'b.webp')).rejects.toThrow(/원본은 그대로/)
    expect(b.objects.has('a.webp')).toBe(true)
    expect(b.renamed).toEqual([])
  })

  it('refuses to overwrite unless asked, and refuses bad names', async () => {
    const b = bucket({ 'a.webp': 1, 'b.webp': 2 })
    await expect(moveObject(b.deps, 'a.webp', 'b.webp')).rejects.toThrow(OpError)
    expect(b.objects.get('b.webp')?.size).toBe(2)
    await moveObject(b.deps, 'a.webp', 'b.webp', { overwrite: true })
    expect(b.objects.get('b.webp')?.size).toBe(1)
    await expect(copyObject(b.deps, 'b.webp', 'x/../y.webp')).rejects.toThrow(OpError)
    await expect(copyObject(b.deps, 'b.webp', 'folder/')).rejects.toThrow(/비었습니다/)
    await expect(copyObject(b.deps, 'gone.webp', 'z.webp')).rejects.toThrow(/원본 파일이 없습니다/)
  })

  it('copies without touching the original', async () => {
    const b = bucket({ 'a.webp': 5 })
    await copyObject(b.deps, 'a.webp', 'backup/a.webp')
    expect([...b.objects.keys()].sort()).toEqual(['a.webp', 'backup/a.webp'])
  })

  it('moves many into a folder and reports each failure', async () => {
    const b = bucket({ 'a.webp': 1, 'b.webp': 1, 'old/b.webp': 9 })
    const r = await moveObjects(b.deps, ['a.webp', 'b.webp'], 'old/')
    expect(r.ok).toEqual(['old/a.webp'])
    expect(r.failed).toEqual([{ key: 'b.webp', error: '같은 이름의 파일이 이미 있습니다: old/b.webp' }])
    expect(b.objects.has('b.webp')).toBe(true)
  })

  it('deletes and forgets records, carrying on past a failure', async () => {
    const b = bucket({ 'a.webp': 1, 'b.webp': 1 }, { removeFails: 'a.webp' })
    const r = await deleteObjects(b.deps, ['a.webp', 'b.webp'])
    expect(r.ok).toEqual(['b.webp'])
    expect(r.failed[0].key).toBe('a.webp')
    expect(b.forgotten).toEqual(['b.webp'])
  })

  it('renames a folder by moving everything under it, including the empty-folder marker', async () => {
    const b = bucket({ 'cast/': 0, 'cast/GM/01.webp': 3, 'cast/GM/02.webp': 4, 'castle.webp': 1 })
    const r = await moveFolder(b.deps, 'cast/', 'chars')
    expect(r.failed).toEqual([])
    expect([...b.objects.keys()].sort()).toEqual(['castle.webp', 'chars/', 'chars/GM/01.webp', 'chars/GM/02.webp'])
    await expect(moveFolder(b.deps, 'chars/', 'chars/sub/')).rejects.toThrow(/자기 안/)
  })

  it('makes an empty folder marker once', async () => {
    const b = bucket({})
    expect(await makeFolder(b.deps, '/new folder')).toBe('new folder/')
    expect(await makeFolder(b.deps, 'new folder/')).toBe('new folder/')
    expect(b.objects.get('new folder/')?.size).toBe(0)
  })
})
