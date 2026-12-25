import { describe, expect, it } from 'vitest'
import { createS3, describeS3Error, isAuthError, isRetryable, r2Endpoint, S3Error } from '../src/remote/s3'
import { NetworkError, type HttpRequest, type HttpResponse } from '../src/remote/transport'

const cfg = { endpoint: 'https://acc123.r2.cloudflarestorage.com', region: 'auto', bucket: 'naip-assets', accessKeyId: 'AK', secretAccessKey: 'SECRETSECRET' }
const fixedNow = (): Date => new Date(Date.UTC(2026, 11, 12, 12, 0, 0))

function fake(reply: (req: HttpRequest) => HttpResponse) {
  const sent: HttpRequest[] = []
  const transport = async (req: HttpRequest): Promise<HttpResponse> => {
    sent.push(req)
    return reply(req)
  }
  return { sent, s3: createS3(cfg, transport, fixedNow) }
}

const LIST = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult><Name>naip-assets</Name><Prefix>cast/</Prefix><KeyCount>3</KeyCount><MaxKeys>1000</MaxKeys><Delimiter>/</Delimiter><IsTruncated>true</IsTruncated>
<Contents><Key>cast/a&amp;b.webp</Key><LastModified>2026-12-12T12:05:00.000Z</LastModified><ETag>&quot;abc123&quot;</ETag><Size>412</Size><StorageClass>STANDARD</StorageClass></Contents>
<Contents><Key>cast/도윤.png</Key><LastModified>2026-12-12T12:06:00.000Z</LastModified><ETag>"def"</ETag><Size>10</Size></Contents>
<CommonPrefixes><Prefix>cast/GM/</Prefix></CommonPrefixes><CommonPrefixes><Prefix>cast/JH/</Prefix></CommonPrefixes>
<NextContinuationToken>tok/en=</NextContinuationToken></ListBucketResult>`

describe('s3 client', () => {
  it('lists objects, folders and the next page', async () => {
    const { s3, sent } = fake(() => ({ status: 200, headers: {}, body: LIST }))
    const r = await s3.listObjects({ prefix: 'cast/', delimiter: '/', maxKeys: 1000 })
    expect(r.prefixes).toEqual(['cast/GM/', 'cast/JH/'])
    expect(r.objects).toEqual([
      { key: 'cast/a&b.webp', size: 412, etag: 'abc123', lastModified: Date.parse('2026-12-12T12:05:00.000Z') },
      { key: 'cast/도윤.png', size: 10, etag: 'def', lastModified: Date.parse('2026-12-12T12:06:00.000Z') }
    ])
    expect(r.next).toBe('tok/en=')
    expect(sent[0].url).toBe('https://acc123.r2.cloudflarestorage.com/naip-assets?list-type=2&prefix=cast%2F&delimiter=%2F&max-keys=1000')
    expect(sent[0].headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/20261212\/auto\/s3\/aws4_request/)
    expect(sent[0].headers.host).toBeUndefined()
  })

  it('lists pages up to the limit and asks only for what is left on the last page', async () => {
    const { s3, sent } = fake(() => ({ status: 200, headers: {}, body: LIST }))
    const all = await s3.listAll('cast/', 3)
    expect(all).toHaveLength(3)
    expect(sent.map((r) => new URL(r.url).searchParams.get('max-keys'))).toEqual(['3', '1'])
  })

  it('puts with signed content type, cache control, metadata and no-overwrite', async () => {
    const { s3, sent } = fake(() => ({ status: 200, headers: { etag: '"e1"' }, body: '' }))
    const r = await s3.put('cast/도윤/01.webp', new Uint8Array([1, 2, 3]), {
      contentType: 'image/webp',
      cacheControl: 'public, max-age=600',
      meta: { sha256: 'ff' },
      ifNoneMatch: true
    })
    expect(r.etag).toBe('e1')
    const req = sent[0]
    expect(req.method).toBe('PUT')
    expect(req.url).toBe('https://acc123.r2.cloudflarestorage.com/naip-assets/cast/%EB%8F%84%EC%9C%A4/01.webp')
    expect(req.headers['content-type']).toBe('image/webp')
    expect(req.headers['cache-control']).toBe('public, max-age=600')
    expect(req.headers['x-amz-meta-sha256']).toBe('ff')
    expect(req.headers['if-none-match']).toBe('*')
    expect(req.headers.authorization).toContain('SignedHeaders=cache-control;content-type;host;if-none-match;x-amz-content-sha256;x-amz-date;x-amz-meta-sha256')
    expect(req.headers['x-amz-content-sha256']).toBe('039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81')
    expect(JSON.stringify(req.headers)).not.toContain('SECRETSECRET')
  })

  it('turns S3 error XML into S3Error without leaking the request', async () => {
    const { s3 } = fake(() => ({
      status: 403,
      headers: {},
      body: '<?xml version="1.0"?><Error><Code>SignatureDoesNotMatch</Code><Message>bad sig</Message></Error>'
    }))
    const e = await s3.listObjects().catch((x: unknown) => x)
    expect(e).toBeInstanceOf(S3Error)
    expect((e as S3Error).status).toBe(403)
    expect((e as S3Error).code).toBe('SignatureDoesNotMatch')
    expect(isAuthError(e)).toBe(true)
    expect(isRetryable(e)).toBe(false)
    expect(describeS3Error(e)).toMatch(/Secret/)
  })

  it('reads HEAD, and a missing key is null', async () => {
    const { s3 } = fake((req): HttpResponse =>
      req.url.endsWith('/gone.png')
        ? { status: 404, headers: {}, body: '' }
        : { status: 200, headers: { 'content-length': '412', etag: '"x"', 'content-type': 'image/webp', 'x-amz-meta-sha256': 'aa' }, body: '' }
    )
    expect(await s3.head('gone.png')).toBeNull()
    expect(await s3.head('a.webp')).toMatchObject({ size: 412, etag: 'x', contentType: 'image/webp', meta: { sha256: 'aa' } })
  })

  it('asks again with a 1-byte GET when HEAD is refused, to tell clock, secret and permission apart', async () => {
    const refused = (body: string, date?: string) =>
      fake((req): HttpResponse => (req.method === 'HEAD' ? { status: 403, headers: date ? { date } : {}, body: '' } : { status: 403, headers: {}, body }))
    const sig = refused('<Error><Code>SignatureDoesNotMatch</Code><Message>bad</Message></Error>')
    const e = await sig.s3.head('cast/GM/01.webp').catch((x: unknown) => x)
    expect((e as S3Error).code).toBe('SignatureDoesNotMatch')
    expect(isAuthError(e)).toBe(true)
    expect(sig.sent.map((r) => [r.method, r.headers.range])).toEqual([
      ['HEAD', undefined],
      ['GET', 'bytes=0-0']
    ])
    // 본문으로도 모르면 서버 시계와 견준다 (기기 시계가 20분 틀림)
    const clock = refused('', new Date(fixedNow().getTime() + 20 * 60_000).toUTCString())
    expect(describeS3Error(await clock.s3.head('a').catch((x: unknown) => x))).toMatch(/시계/)
    // 그것도 아니면 권한
    const plain = refused('', fixedNow().toUTCString())
    expect(describeS3Error(await plain.s3.head('a').catch((x: unknown) => x))).toMatch(/^권한이 없습니다/)
  })

  it('copies with an encoded source and treats an <Error> body as failure', async () => {
    let n = 0
    const { s3, sent } = fake(() =>
      n++ === 0
        ? { status: 200, headers: {}, body: '<CopyObjectResult><ETag>"c1"</ETag></CopyObjectResult>' }
        : { status: 200, headers: {}, body: '<Error><Code>InternalError</Code></Error>' }
    )
    expect(await s3.copy('cast/도윤/01.webp', 'cast/GM/01.webp', { ifMatch: 'c0' })).toEqual({ etag: 'c1' })
    expect(sent[0].headers['x-amz-copy-source']).toBe('/naip-assets/cast/%EB%8F%84%EC%9C%A4/01.webp')
    expect(sent[0].headers['x-amz-copy-source-if-match']).toBe('"c0"')
    await expect(s3.copy('a', 'b')).rejects.toMatchObject({ code: 'InternalError' })
  })

  it('never sends a key with . or .. segments, which the URL would turn into another file', async () => {
    const { s3, sent } = fake(() => ({ status: 204, headers: {}, body: '' }))
    // 주소 /b/old/../GM/01.webp 는 /b/GM/01.webp 로 풀려 GM/01.webp가 지워진다
    for (const run of [
      () => s3.remove('old/../GM/01.webp'),
      () => s3.head('./a.webp'),
      () => s3.put('a/../b.png', new Uint8Array([1]), { contentType: 'image/png' }),
      () => s3.copy('old/../GM/01.webp', 'safe.webp'),
      () => s3.copy('a.webp', 'x/../GM/01.webp')
    ]) {
      const e = await run().then(
        () => null,
        (x: unknown) => x
      )
      expect(e).toMatchObject({ code: 'DotSegmentKey' })
      expect(isRetryable(e) || isAuthError(e)).toBe(false)
      expect(describeS3Error(e)).toMatch(/다룰 수 없습니다/)
    }
    expect(sent).toEqual([])
    // .naip-check 같은 점으로 시작하는 이름은 괜찮다
    await s3.remove('cast/.naip-check/a.png')
    expect(sent[0].url).toBe('https://acc123.r2.cloudflarestorage.com/naip-assets/cast/.naip-check/a.png')
  })

  it('classifies retryable failures', () => {
    expect(isRetryable(new NetworkError('Network'))).toBe(true)
    expect(isRetryable(new S3Error(503, 'SlowDown'))).toBe(true)
    expect(isRetryable(new S3Error(429, 'TooMany'))).toBe(true)
    expect(isRetryable(new S3Error(0, 'NoKeys'))).toBe(false)
    expect(isAuthError(new S3Error(0, 'NoKeys'))).toBe(true)
  })

  it('builds R2 endpoints per jurisdiction', () => {
    expect(r2Endpoint(' ACC ')).toBe('https://acc.r2.cloudflarestorage.com')
    expect(r2Endpoint('acc', 'eu')).toBe('https://acc.eu.r2.cloudflarestorage.com')
  })
})
