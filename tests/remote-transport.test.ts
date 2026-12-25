/**
 * 휴대폰의 외부 저장소 요청(nativeTransport): 네이티브가 2MB 넘는 본문을 잘라 돌려주면(truncated) 반쪽 응답으로 쓰지 않고,
 * 다시 해 볼 오류(연결 끊김)로도 보지 않는다. 플러그인은 가짜.
 */
import { describe, expect, it, vi } from 'vitest'

const reply = vi.hoisted(() => ({ value: {} as Record<string, unknown> }))
vi.mock('../src/lib/native', () => ({
  isNative: true,
  nativeHttpRequest: vi.fn(async () => reply.value)
}))

import { NetworkError, nativeTransport, ResponseTooLargeError } from '../src/remote/transport'
import { isRetryable } from '../src/remote/s3'

const req = { method: 'GET' as const, url: 'https://x.r2.cloudflarestorage.com/b?list-type=2', headers: {} }

describe('nativeTransport', () => {
  it('보통 응답은 그대로 (헤더 이름은 소문자)', async () => {
    reply.value = { status: 200, headers: { 'Content-Type': 'application/xml' }, body: '<ok/>' }
    await expect(nativeTransport(req)).resolves.toEqual({ status: 200, headers: { 'content-type': 'application/xml' }, body: '<ok/>' })
  })

  it('잘린 본문은 오류로 — 연결 끊김이 아니라 다시 해도 소용없는 오류', async () => {
    reply.value = { status: 200, headers: {}, body: '<ListBucketResult><Contents>', truncated: true }
    const e = await nativeTransport(req).catch((x: unknown) => x)
    expect(e).toBeInstanceOf(ResponseTooLargeError)
    expect(e).not.toBeInstanceOf(NetworkError)
    expect(isRetryable(e)).toBe(false)
  })
})
