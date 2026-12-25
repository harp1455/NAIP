/**
 * S3 호환 저장소 클라이언트 (Cloudflare R2를 먼저 쓰지만 endpoint·region만 바꾸면 다른 S3 호환 저장소도 된다).
 * 경로식 주소(https://endpoint/bucket/key)를 쓴다 — 버킷 이름에 점이 있어도 인증서 문제가 없다.
 * 서명은 sigv4.ts, 요청은 transport.ts. 화면과 무관한 순수 통신 계층이다.
 */
import { dotSegmentKey, encodeKeyPath } from './keys'
import { sha256Hex, signRequest, uriEncode } from './sigv4'
import type { HttpMethod, HttpResponse, Transport } from './transport'
import { xmlBlocks, xmlText, xmlWithout } from './xml'

export interface S3Config {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
}

export class S3Error extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message?: string) {
    super(message || `${code} (${status})`)
    this.name = 'S3Error'
    this.status = status
    this.code = code
  }
}

export interface RemoteObject {
  key: string
  size: number
  etag: string
  lastModified: number
}

export interface RemoteHead {
  size: number
  etag: string
  contentType: string
  lastModified: number
  /** x-amz-meta-* (접두어를 뗀 소문자 이름) */
  meta: Record<string, string>
}

export interface ListResult {
  objects: RemoteObject[]
  /** 하위 폴더 (delimiter를 줬을 때) — 끝이 / 인 접두어 */
  prefixes: string[]
  /** 다음 쪽 열쇠 (없으면 null) */
  next: string | null
}

export interface PutOptions {
  contentType: string
  cacheControl?: string
  meta?: Record<string, string>
  /** 이미 있으면 쓰지 않는다 (If-None-Match: *) — 있으면 S3Error 412 */
  ifNoneMatch?: boolean
}

export type S3Client = ReturnType<typeof createS3>

/** Cloudflare R2 S3 주소 — 관할(EU·FedRAMP) 버킷은 주소가 다르다 */
export function r2Endpoint(accountId: string, jurisdiction: 'default' | 'eu' | 'fedramp' = 'default'): string {
  const id = accountId.trim().toLowerCase()
  return jurisdiction === 'default' ? `https://${id}.r2.cloudflarestorage.com` : `https://${id}.${jurisdiction}.r2.cloudflarestorage.com`
}

const unquote = (s: string | null | undefined): string => (s ?? '').trim().replace(/^"+|"+$/g, '').replace(/^&quot;|&quot;$/g, '')

function errorOf(res: HttpResponse, fallback: string): S3Error {
  const code = xmlText(res.body, 'Code') ?? (res.status === 404 ? 'NotFound' : res.status === 403 ? 'AccessDenied' : fallback)
  // 메시지에는 서버가 돌려준 설명만 (요청 헤더·키는 넣지 않는다)
  return new S3Error(res.status, code, xmlText(res.body, 'Message') ?? undefined)
}

export function createS3(cfg: S3Config, transport: Transport, now: () => Date = () => new Date()) {
  const base = cfg.endpoint.trim().replace(/\/+$/, '')
  const bucketPath = `${base}/${uriEncode(cfg.bucket, false)}`
  /** 주소에 넣을 키 — . 이나 .. 조각은 주소에서 풀려 다른 파일에 요청이 가므로 보내지 않는다 */
  const objectPath = (key: string): string => {
    if (dotSegmentKey(key)) throw new S3Error(0, 'DotSegmentKey')
    return encodeKeyPath(key)
  }
  const objectUrl = (key: string): string => `${bucketPath}/${objectPath(key)}`

  async function send(method: HttpMethod, url: string, headers: Record<string, string> = {}, body?: Uint8Array): Promise<HttpResponse> {
    const payloadHash = await sha256Hex(body ?? new Uint8Array())
    const signed = await signRequest({ method, url, headers, payloadHash }, cfg, { region: cfg.region, service: 's3', now: now() })
    // Host는 보내는 쪽(네이티브·fetch)이 주소에서 넣는다 — 직접 넣을 수 없는 헤더라 뺀다 (값은 서명한 것과 같다)
    delete signed.host
    return transport({ method, url, headers: signed, ...(body ? { body } : {}), timeoutMs: body && body.length > 4 << 20 ? 180000 : 60000 })
  }

  /**
   * HEAD 응답에는 본문이 없어 401·403의 까닭(시계·Secret·권한)을 모른다 — 같은 주소를 1바이트만 GET해 오류 본문의 Code를 받는다.
   * 그래도 모르면 서버 Date와 기기 시계를 견주어 15분 넘게 다르면 시계 오류로 본다
   */
  async function headAuthError(key: string, res: HttpResponse): Promise<S3Error> {
    try {
      const probe = await send('GET', objectUrl(key), { range: 'bytes=0-0' })
      const code = probe.status >= 400 ? xmlText(probe.body, 'Code') : null
      if (code) return new S3Error(probe.status, code, xmlText(probe.body, 'Message') ?? undefined)
    } catch {
      // 알아보지 못하면 아래로
    }
    const server = Date.parse(res.headers.date ?? '')
    if (Number.isFinite(server) && Math.abs(server - now().getTime()) > 15 * 60_000) return new S3Error(res.status, 'RequestTimeTooSkewed')
    return errorOf(res, 'HeadFailed')
  }

  function query(params: Record<string, string | number | undefined>): string {
    const parts = Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== '')
      .map(([k, v]) => `${uriEncode(k, false)}=${uriEncode(String(v), false)}`)
    return parts.length ? `?${parts.join('&')}` : ''
  }

  return {
    config: { endpoint: base, bucket: cfg.bucket, region: cfg.region },
    objectUrl,

    async listObjects(opts: { prefix?: string; delimiter?: string; token?: string | null; maxKeys?: number; startAfter?: string } = {}): Promise<ListResult> {
      const url = `${bucketPath}${query({
        'list-type': 2,
        prefix: opts.prefix,
        delimiter: opts.delimiter,
        'continuation-token': opts.token ?? undefined,
        'max-keys': opts.maxKeys,
        'start-after': opts.startAfter
      })}`
      const res = await send('GET', url)
      if (res.status !== 200) throw errorOf(res, 'ListFailed')
      const prefixes = xmlBlocks(res.body, 'CommonPrefixes')
        .map((b) => xmlText(b, 'Prefix'))
        .filter((p): p is string => !!p)
      const rest = xmlWithout(res.body, 'CommonPrefixes')
      const objects = xmlBlocks(rest, 'Contents').map((b) => ({
        key: xmlText(b, 'Key') ?? '',
        size: Number(xmlText(b, 'Size') ?? 0),
        etag: unquote(xmlText(b, 'ETag')),
        lastModified: Date.parse(xmlText(b, 'LastModified') ?? '') || 0
      }))
      const truncated = xmlText(rest, 'IsTruncated') === 'true'
      return { objects: objects.filter((o) => o.key), prefixes, next: truncated ? xmlText(rest, 'NextContinuationToken') : null }
    },

    /** 모든 쪽을 이어 받는다 (최대 limit개 — 마지막 쪽은 남은 수만큼만 청한다) */
    async listAll(prefix: string, limit = 20000): Promise<RemoteObject[]> {
      const all: RemoteObject[] = []
      let token: string | null = null
      do {
        const page: ListResult = await this.listObjects({ prefix, token, maxKeys: Math.max(1, Math.min(1000, limit - all.length)) })
        all.push(...page.objects)
        token = page.next
      } while (token && all.length < limit)
      return all.length > limit ? all.slice(0, limit) : all
    },

    /** 버킷 목록 — 버킷 하나에만 권한을 준 키는 AccessDenied (그때는 이름을 직접 적는다) */
    async listBuckets(): Promise<string[]> {
      const res = await send('GET', `${base}/`)
      if (res.status !== 200) throw errorOf(res, 'ListBucketsFailed')
      return xmlBlocks(res.body, 'Bucket')
        .map((b) => xmlText(b, 'Name'))
        .filter((n): n is string => !!n)
    },

    /** 없으면 null */
    async head(key: string): Promise<RemoteHead | null> {
      const res = await send('HEAD', objectUrl(key))
      if (res.status === 404) return null
      if (res.status === 401 || res.status === 403) throw await headAuthError(key, res)
      if (res.status !== 200) throw errorOf(res, 'HeadFailed')
      const meta: Record<string, string> = {}
      for (const [k, v] of Object.entries(res.headers)) if (k.startsWith('x-amz-meta-')) meta[k.slice(11)] = v
      return {
        size: Number(res.headers['content-length'] ?? 0),
        etag: unquote(res.headers.etag),
        contentType: res.headers['content-type'] ?? '',
        lastModified: Date.parse(res.headers['last-modified'] ?? '') || 0,
        meta
      }
    },

    async put(key: string, body: Uint8Array, opts: PutOptions): Promise<{ etag: string }> {
      const headers: Record<string, string> = { 'content-type': opts.contentType }
      if (opts.cacheControl) headers['cache-control'] = opts.cacheControl
      for (const [k, v] of Object.entries(opts.meta ?? {})) headers[`x-amz-meta-${k.toLowerCase()}`] = v
      if (opts.ifNoneMatch) headers['if-none-match'] = '*'
      const res = await send('PUT', objectUrl(key), headers, body)
      if (res.status !== 200) throw errorOf(res, 'PutFailed')
      return { etag: unquote(res.headers.etag) }
    },

    /** 같은 버킷 안 복사 (메타데이터·Cache-Control도 그대로). ifMatch: 원본이 그 ETag일 때만 */
    async copy(src: string, dst: string, opts: { ifMatch?: string } = {}): Promise<{ etag: string }> {
      const headers: Record<string, string> = { 'x-amz-copy-source': `/${uriEncode(cfg.bucket, false)}/${objectPath(src)}` }
      if (opts.ifMatch) headers['x-amz-copy-source-if-match'] = `"${opts.ifMatch}"`
      const res = await send('PUT', objectUrl(dst), headers)
      // CopyObject는 200이어도 본문이 <Error>일 수 있다
      if (res.status !== 200 || /<Error>/.test(res.body)) throw errorOf(res.status === 200 ? { ...res, status: 500 } : res, 'CopyFailed')
      return { etag: unquote(xmlText(res.body, 'ETag')) }
    },

    /** 지우기 (없는 키도 성공으로 본다) */
    async remove(key: string): Promise<void> {
      const res = await send('DELETE', objectUrl(key))
      if (res.status !== 204 && res.status !== 200 && res.status !== 404) throw errorOf(res, 'DeleteFailed')
    }
  }
}

/** 화면에 보여 줄 말 */
export function describeS3Error(e: unknown): string {
  if (e instanceof S3Error) {
    switch (e.code) {
      case 'NoKeys':
        return '키가 저장돼 있지 않습니다 — 연결 설정에서 Access Key ID와 Secret을 다시 적어 주세요'
      case 'SignatureDoesNotMatch':
        return '서명이 맞지 않습니다 — Secret Access Key를 확인해 주세요'
      case 'InvalidAccessKeyId':
        return 'Access Key ID가 없거나 지워진 키입니다'
      case 'AccessDenied':
      case 'Unauthorized':
        return '권한이 없습니다 — 키에 이 버킷의 읽기·쓰기 권한이 있는지 확인해 주세요'
      case 'NoSuchBucket':
        return '버킷이 없습니다 — 버킷 이름과 Account ID(관할 포함)를 확인해 주세요'
      case 'RequestTimeTooSkewed':
        return '기기 시계가 15분 넘게 틀려 저장소가 요청을 거절했습니다 — 휴대폰의 날짜·시간을 자동으로 맞춰 주세요'
      case 'PreconditionFailed':
        return '그 사이 원격 파일이 바뀌어 멈췄습니다'
      case 'NoSuchKey':
      case 'NotFound':
        return '파일이 없습니다'
      case 'DotSegmentKey':
        return '이름에 . 이나 .. 폴더가 있어 이 앱에서 다룰 수 없습니다 — 다른 도구로 옮기거나 지워 주세요'
      default:
        // HEAD는 본문이 없어 오류 종류를 모른다 — 상태 코드로만 말한다
        if (e.status === 401 || e.status === 403) return `권한이 없거나 키가 맞지 않습니다 (${e.status}) — 키와 버킷 권한을 확인해 주세요`
        return e.status >= 500 ? `저장소 서버 오류 (${e.status}) — 잠시 뒤 다시 해 보세요` : `${e.code} (${e.status})`
    }
  }
  return (e as Error)?.message ?? String(e)
}

/** 401·403 — 키나 권한 문제라 다시 해도 소용없다 */
export function isAuthError(e: unknown): boolean {
  return e instanceof S3Error && (e.status === 401 || e.status === 403 || e.code === 'NoKeys' || e.code === 'InvalidAccessKeyId')
}

/** 다시 해 볼 만한 오류 — 연결 끊김, 429, 5xx */
export function isRetryable(e: unknown): boolean {
  if (e instanceof S3Error) return e.status === 429 || e.status >= 500
  return (e as Error)?.name === 'NetworkError'
}
