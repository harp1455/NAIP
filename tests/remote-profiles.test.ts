/// <reference types="node" />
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

import { checkPublicUrl } from '../src/remote/check'
import { runConnectionTest } from '../src/remote/connection'
import {
  BLANK_PROFILE,
  cleanPrefix,
  cleanPublicBase,
  forgetKeyCache,
  keysProblem,
  profileProblem,
  readR2Keys,
  testedValues,
  typedKeys,
  useR2,
  writeR2Keys,
  type R2Profile
} from '../src/remote/profiles'
import type { HttpRequest, HttpResponse } from '../src/remote/transport'
import { NetworkError } from '../src/remote/transport'

const ACC = '0123456789abcdef0123456789abcdef'
const profile: R2Profile = { ...BLANK_PROFILE, id: 'p1', name: '개인 R2', accountId: ACC, bucket: 'naip-assets', publicBase: 'https://img.example.com', prefix: 'cast/' }
const keys = { accessKeyId: 'AK', secretAccessKey: 'SK-very-secret' }

beforeEach(() => {
  localStorage.clear()
  forgetKeyCache()
  useR2.setState({ profiles: [], defaultId: null })
})

describe('profiles', () => {
  it('cleans what people type', () => {
    expect(cleanPublicBase('img.example.com/')).toBe('https://img.example.com')
    expect(cleanPublicBase(' https://pub-1.r2.dev// ')).toBe('https://pub-1.r2.dev')
    expect(cleanPublicBase('')).toBe('')
    expect(cleanPrefix('/cast')).toBe('cast/')
    expect(cleanPrefix('a//b/../c/')).toBe('a/b/c/')
    expect(cleanPrefix('  ')).toBe('')
  })

  it('checks account id, bucket and public URL before saving', () => {
    expect(profileProblem({ ...BLANK_PROFILE, accountId: 'abc', bucket: 'naip' })).toMatch(/Account ID/)
    expect(profileProblem({ ...BLANK_PROFILE, accountId: ACC, bucket: 'Naip_Assets' })).toMatch(/버킷/)
    expect(profileProblem({ ...BLANK_PROFILE, accountId: ACC, bucket: 'naip-assets', publicBase: 'nodot' })).toMatch(/공개 주소/)
    expect(profileProblem({ ...BLANK_PROFILE, accountId: ACC.toUpperCase(), bucket: 'naip-assets', publicBase: 'img.example.com' })).toBeNull()
  })

  it('stores keys only in the secure store, never in naip-r2', async () => {
    const id = useR2.getState().add({ ...BLANK_PROFILE, name: '개인', accountId: ACC, bucket: 'naip-assets', publicBase: 'img.example.com/', prefix: 'cast' })
    await writeR2Keys(id, keys)
    const saved = localStorage.getItem('naip-r2') ?? ''
    expect(saved).toContain('https://img.example.com')
    expect(saved).toContain('"prefix":"cast/"')
    expect(saved).not.toContain('SK-very-secret')
    forgetKeyCache()
    expect(await readR2Keys(id)).toEqual(keys)
    expect(useR2.getState().defaultId).toBe(id)
  })

  it('forgets keys when the profile is removed', async () => {
    const id = useR2.getState().add({ ...BLANK_PROFILE, accountId: ACC, bucket: 'naip-assets' })
    await writeR2Keys(id, keys)
    useR2.getState().remove(id)
    await new Promise((r) => setTimeout(r, 0))
    forgetKeyCache()
    expect(await readR2Keys(id)).toBeNull()
    expect(useR2.getState().defaultId).toBeNull()
  })
})

function transportOf(reply: (req: HttpRequest) => HttpResponse | Error) {
  const sent: HttpRequest[] = []
  return {
    sent,
    t: async (req: HttpRequest): Promise<HttpResponse> => {
      sent.push(req)
      const r = reply(req)
      if (r instanceof Error) throw r
      return r
    }
  }
}

describe('public URL check', () => {
  it('passes when HEAD matches type and size', async () => {
    const { t } = transportOf(() => ({ status: 200, headers: { 'content-type': 'image/webp', 'content-length': '412' }, body: '' }))
    expect(await checkPublicUrl('https://img.example.com/a.webp', { size: 412, contentType: 'image/webp' }, t)).toMatchObject({ ok: true, kind: 'ok' })
  })

  it('falls back to a one-byte GET when HEAD is refused', async () => {
    const { t, sent } = transportOf((req): HttpResponse =>
      req.method === 'HEAD'
        ? { status: 405, headers: {}, body: '' }
        : { status: 206, headers: { 'content-type': 'image/webp', 'content-range': 'bytes 0-0/412' }, body: 'x' }
    )
    const r = await checkPublicUrl('https://img.example.com/a.webp', { size: 412 }, t)
    expect(r).toMatchObject({ ok: true, size: 412 })
    expect(sent[1].headers.range).toBe('bytes=0-0')
  })

  it('tells forbidden, missing, wrong domain and stale cache apart', async () => {
    const at = (status: number, headers: Record<string, string> = {}) => transportOf(() => ({ status, headers, body: '' })).t
    expect((await checkPublicUrl('u', {}, at(403))).kind).toBe('forbidden')
    expect((await checkPublicUrl('u', {}, at(404))).kind).toBe('not-found')
    const html = await checkPublicUrl('u', { contentType: 'image/png' }, at(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': '900' }))
    expect(html.kind).toBe('wrong-type')
    expect(html.message).toMatch(/웹 페이지/)
    expect((await checkPublicUrl('u', { size: 10 }, at(200, { 'content-type': 'image/png', 'content-length': '11' }))).kind).toBe('size-mismatch')
    const dns = transportOf(() => new NetworkError('UnknownHostException')).t
    const r = await checkPublicUrl('u', {}, dns)
    expect(r.kind).toBe('network')
    expect(r.message).toMatch(/도메인/)
  })
})

describe('connection test', () => {
  it('runs all four steps and deletes the test file', async () => {
    const { t, sent } = transportOf((req): HttpResponse => {
      if (req.method === 'GET') return { status: 200, headers: {}, body: '<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>' }
      if (req.method === 'PUT') return { status: 200, headers: { etag: '"e"' }, body: '' }
      if (req.method === 'HEAD') return { status: 200, headers: { 'content-type': 'image/png', 'content-length': '70' }, body: '' }
      return { status: 204, headers: {}, body: '' }
    })
    const steps: number[] = []
    const r = await runConnectionTest(profile, t, (i) => steps.push(i), keys)
    expect(r.map((x) => x.ok)).toEqual([true, true, true, true])
    expect(steps).toEqual([0, 1, 2, 3])
    expect(sent.find((x) => x.method === 'PUT')?.url).toMatch(/\/naip-assets\/cast\/\.naip-check\/[a-z0-9]+\.png$/)
    expect(sent.find((x) => x.method === 'HEAD')?.url).toMatch(/^https:\/\/img\.example\.com\/cast\/\.naip-check\//)
    expect(sent.at(-1)?.method).toBe('DELETE')
  })

  it('still deletes the test file when the public URL is forbidden', async () => {
    const { t, sent } = transportOf((req) => {
      if (req.method === 'GET') return { status: 200, headers: {}, body: '<ListBucketResult></ListBucketResult>' }
      if (req.method === 'PUT') return { status: 200, headers: {}, body: '' }
      if (req.method === 'HEAD') return { status: 403, headers: {}, body: '' }
      return { status: 204, headers: {}, body: '' }
    })
    const r = await runConnectionTest(profile, t, undefined, keys)
    expect(r[2]).toMatchObject({ ok: false })
    expect(r[2].message).toMatch(/공개 접근/)
    expect(r[3].ok).toBe(true)
    expect(sent.some((x) => x.method === 'DELETE')).toBe(true)
  })

  it('signs with the pasted keys trimmed, as saving stores them', async () => {
    const { t, sent } = transportOf(() => ({ status: 403, headers: {}, body: '<Error><Code>InvalidAccessKeyId</Code></Error>' }))
    const typed = typedKeys('AKIDEXAMPLE123 ', ' SK-very-secret\n')!
    expect(typed).toEqual({ accessKeyId: 'AKIDEXAMPLE123', secretAccessKey: 'SK-very-secret' })
    await runConnectionTest(profile, t, undefined, typed)
    expect(sent[0].headers.authorization).toMatch(/Credential=AKIDEXAMPLE123\/\d{8}\/auto\/s3\//)
    expect(typedKeys(' ', '')).toBeNull()
    // 하나만 적었거나 가운데 빈칸이면 테스트 전에 막는다 (저장할 때와 같은 말)
    expect(keysProblem({ accessKeyId: 'AK', secretAccessKey: ' ' })).toMatch(/둘 다/)
    expect(keysProblem({ accessKeyId: 'AK ID', secretAccessKey: 'SK' })).toMatch(/빈칸/)
    expect(keysProblem(typed)).toBeNull()
  })

  it('knows when a test result belongs to the saved connection', () => {
    const base = testedValues(profile, keys)
    // 이름·캐시·동시 개수는 테스트와 상관없고, 앞뒤 빈칸도 저장할 때 지워진다
    expect(testedValues({ ...profile, name: '다른 이름', concurrency: 1, prefix: '/cast' }, { accessKeyId: ' AK', secretAccessKey: 'SK-very-secret ' })).toBe(base)
    expect(testedValues({ ...profile, bucket: 'other' }, keys)).not.toBe(base)
    expect(testedValues(profile, { ...keys, secretAccessKey: 'other' })).not.toBe(base)
  })

  it('stops after a bad key without uploading', async () => {
    const { t, sent } = transportOf(() => ({ status: 403, headers: {}, body: '<Error><Code>InvalidAccessKeyId</Code></Error>' }))
    const r = await runConnectionTest(profile, t, undefined, keys)
    expect(r[0].ok).toBe(false)
    expect(r.slice(1).every((x) => x.skipped)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(JSON.stringify(r)).not.toContain('SK-very-secret')
  })
})
