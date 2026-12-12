import { describe, expect, it } from 'vitest'
import { sha256Hex, signRequest, uriEncode } from '../src/remote/sigv4'

// AWS S3 문서의 서명 예시 (Signature Calculations for the Authorization Header: Transferring Payload in a Single Chunk)
const cred = { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }
const opts = { region: 'us-east-1', service: 's3', now: new Date(Date.UTC(2013, 4, 24, 0, 0, 0)) }
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

describe('sigv4', () => {
  it('hashes like the AWS examples', async () => {
    expect(await sha256Hex('')).toBe(EMPTY)
    expect(await sha256Hex(new Uint8Array())).toBe(EMPTY)
  })

  it('signs the GET Object example', async () => {
    const h = await signRequest(
      { method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { Range: 'bytes=0-9' }, payloadHash: EMPTY },
      cred,
      opts
    )
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,' +
        'SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,' +
        'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'
    )
    expect(h['x-amz-date']).toBe('20130524T000000Z')
    expect(h['x-amz-content-sha256']).toBe(EMPTY)
    expect(h.host).toBe('examplebucket.s3.amazonaws.com')
    expect(h.range).toBe('bytes=0-9')
  })

  it('signs the GET Bucket (list objects) example with a sorted, encoded query', async () => {
    const h = await signRequest(
      { method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/?prefix=J&max-keys=2', headers: {}, payloadHash: EMPTY },
      cred,
      opts
    )
    expect(h.authorization).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date,')
    expect(h.authorization).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7')
  })

  it('never puts the secret in what it returns', async () => {
    const h = await signRequest({ method: 'PUT', url: 'https://a.example/b/c', headers: {}, payloadHash: EMPTY }, cred, opts)
    expect(JSON.stringify(h)).not.toContain(cred.secretAccessKey)
  })

  it('encodes like RFC 3986 (S3 rules)', () => {
    expect(uriEncode("a b+c/d!'()*~._-", false)).toBe('a%20b%2Bc%2Fd%21%27%28%29%2A~._-')
    expect(uriEncode('도윤/01', true)).toBe('%EB%8F%84%EC%9C%A4/01')
  })
})
