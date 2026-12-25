/**
 * R2 둘러보기의 파일 작업. S3에는 "이름 바꾸기·옮기기"가 없어 복사 → 복사본 확인(HEAD 크기) → 원본 지우기로 한다.
 * 복사본이 확인되지 않으면 원본을 지우지 않는다. 같은 이름이 이미 있으면 덮지 않고 멈춘다 (overwrite를 준 경우만 덮음).
 * 폴더는 실제로 없고 키의 접두어일 뿐이라, 폴더 옮기기·지우기는 그 아래 파일 하나하나에 한다.
 */
import type { RemoteRepo } from '../storage/remote-repo'
import { baseName, joinKey, normalizeKey, validateKey } from './keys'
import type { S3Client } from './s3'
import { describeS3Error, S3Error } from './s3'

export interface OpsDeps {
  s3: Pick<S3Client, 'head' | 'copy' | 'remove' | 'put' | 'listAll'>
  repo: Pick<RemoteRepo, 'renameObject' | 'deleteObject'>
  profileId: string
}

/** 작업을 못 하는 이유 (화면에 그대로 보인다) */
export class OpError extends Error {}

export interface BatchResult {
  ok: string[]
  failed: { key: string; error: string }[]
}

function checkTarget(to: string): string {
  const key = normalizeKey(to)
  const problem = validateKey(key)
  if (problem) throw new OpError(problem)
  if (key.endsWith('/')) throw new OpError('파일 이름이 비었습니다')
  return key
}

/** 복사 (원본은 그대로). 복사한 키를 돌려준다 */
export async function copyObject(deps: OpsDeps, from: string, to: string, opts: { overwrite?: boolean } = {}): Promise<string> {
  const dst = checkTarget(to)
  if (dst === from) throw new OpError('원본과 같은 이름입니다')
  const src = await deps.s3.head(from)
  if (!src) throw new OpError('원본 파일이 없습니다 (다른 곳에서 지웠을 수 있음)')
  if (!opts.overwrite && (await deps.s3.head(dst))) throw new OpError(`같은 이름의 파일이 이미 있습니다: ${dst}`)
  try {
    await deps.s3.copy(from, dst, { ifMatch: src.etag })
  } catch (e) {
    if (e instanceof S3Error && e.status === 412) throw new OpError('복사하는 사이 원본이 바뀌었습니다 — 새로고침 뒤 다시 해 주세요')
    throw e
  }
  const copied = await deps.s3.head(dst)
  if (!copied || copied.size !== src.size) throw new OpError('복사본을 확인하지 못했습니다 — 원본은 그대로 두었습니다')
  return dst
}

/** 이름 바꾸기·옮기기 — 복사가 확인된 뒤에만 원본을 지운다 */
export async function moveObject(deps: OpsDeps, from: string, to: string, opts: { overwrite?: boolean } = {}): Promise<string> {
  const dst = await copyObject(deps, from, to, opts)
  await deps.s3.remove(from)
  await deps.repo.renameObject(deps.profileId, from, dst)
  return dst
}

export async function deleteObjects(deps: OpsDeps, keys: readonly string[], onProgress?: (done: number) => void): Promise<BatchResult> {
  const r: BatchResult = { ok: [], failed: [] }
  for (const key of keys) {
    try {
      await deps.s3.remove(key)
      await deps.repo.deleteObject(deps.profileId, key)
      r.ok.push(key)
    } catch (e) {
      r.failed.push({ key, error: describeS3Error(e) })
    }
    onProgress?.(r.ok.length + r.failed.length)
  }
  return r
}

/** 빈 폴더 표시 파일(끝이 / 인 키) 옮기기 — 복사할 내용이 없으니 새 자리에 만들고 옛것을 지운다 */
async function moveMarker(deps: OpsDeps, from: string, to: string): Promise<string> {
  const dst = await makeFolder(deps, to)
  if (dst !== from) await deps.s3.remove(from)
  return dst
}

/** 여러 파일을 한 폴더로 (이름은 그대로) */
export async function moveObjects(
  deps: OpsDeps,
  keys: readonly string[],
  toFolder: string,
  opts: { copy?: boolean; overwrite?: boolean; onProgress?: (done: number) => void } = {}
): Promise<BatchResult> {
  const r: BatchResult = { ok: [], failed: [] }
  for (const key of keys) {
    try {
      if (key.endsWith('/')) {
        const to = joinKey(toFolder, baseName(key), '')
        r.ok.push(opts.copy ? await makeFolder(deps, to) : await moveMarker(deps, key, to))
        continue
      }
      const to = joinKey(toFolder, baseName(key))
      r.ok.push(opts.copy ? await copyObject(deps, key, to, opts) : await moveObject(deps, key, to, opts))
    } catch (e) {
      r.failed.push({ key, error: e instanceof OpError ? e.message : describeS3Error(e) })
    }
    opts.onProgress?.(r.ok.length + r.failed.length)
  }
  return r
}

/** 폴더 안 모든 파일 (하위 폴더 포함) */
export async function folderKeys(deps: Pick<OpsDeps, 's3'>, prefix: string): Promise<string[]> {
  return (await deps.s3.listAll(prefix)).map((o) => o.key)
}

/** 폴더 이름 바꾸기·옮기기 — 아래 파일을 모두 새 접두어로 (빈 폴더 표시 파일 포함) */
export async function moveFolder(deps: OpsDeps, from: string, to: string, onProgress?: (done: number, total: number) => void): Promise<BatchResult> {
  const src = from.endsWith('/') ? from : `${from}/`
  const dst = normalizeKey(to.endsWith('/') ? to : `${to}/`)
  if (!dst || dst === '/') throw new OpError('폴더 이름이 비었습니다')
  if (dst === src) throw new OpError('지금과 같은 이름입니다')
  if (dst.startsWith(src)) throw new OpError('폴더를 자기 안으로 옮길 수 없습니다')
  const keys = await folderKeys(deps, src)
  const r: BatchResult = { ok: [], failed: [] }
  for (const key of keys) {
    try {
      const rest = key.slice(src.length)
      // 빈 폴더 표시 파일(이 폴더나 하위 폴더의 "폴더/") — 새 자리에 만들고 지운다
      if (!rest || key.endsWith('/')) r.ok.push(await moveMarker(deps, key, dst + rest))
      else r.ok.push(await moveObject(deps, key, dst + rest))
    } catch (e) {
      r.failed.push({ key, error: e instanceof OpError ? e.message : describeS3Error(e) })
    }
    onProgress?.(r.ok.length + r.failed.length, keys.length)
  }
  return r
}

/** 빈 폴더 — 크기 0인 "폴더/" 파일을 둔다 (대시보드도 같은 방식) */
export async function makeFolder(deps: Pick<OpsDeps, 's3'>, prefix: string): Promise<string> {
  const key = normalizeKey(prefix.endsWith('/') ? prefix : `${prefix}/`)
  const problem = validateKey(key)
  if (problem || key === '/') throw new OpError(problem ?? '폴더 이름이 비었습니다')
  try {
    await deps.s3.put(key, new Uint8Array(0), { contentType: 'application/x-directory', ifNoneMatch: true })
  } catch (e) {
    if (!(e instanceof S3Error && e.status === 412)) throw e
  }
  return key
}

/**
 * 프로젝트에서 빠진 옛 파일 지우기 — 지우기 직전에 HEAD로 ETag를 다시 보고, 비교한 뒤 바뀌었거나(다른 곳에서 새로 올림)
 * 이미 없는 파일은 건너뛴다 (failed에 이유와 함께).
 */
export async function deleteUnchanged(
  deps: OpsDeps,
  objects: readonly { key: string; etag: string }[],
  onProgress?: (done: number) => void
): Promise<BatchResult> {
  const r: BatchResult = { ok: [], failed: [] }
  for (const o of objects) {
    try {
      const head = await deps.s3.head(o.key)
      if (!head) {
        await deps.repo.deleteObject(deps.profileId, o.key)
        r.failed.push({ key: o.key, error: '이미 없습니다' })
      } else if (o.etag && head.etag !== o.etag) {
        r.failed.push({ key: o.key, error: '그 사이 원격 파일이 바뀌어 지우지 않았습니다' })
      } else {
        await deps.s3.remove(o.key)
        await deps.repo.deleteObject(deps.profileId, o.key)
        r.ok.push(o.key)
      }
    } catch (e) {
      r.failed.push({ key: o.key, error: describeS3Error(e) })
    }
    onProgress?.(r.ok.length + r.failed.length)
  }
  return r
}
