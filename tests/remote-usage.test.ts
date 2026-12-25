/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const mem = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k)
  }
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import {
  accountUsageThisMonth,
  countingTransport,
  DRAFT_USAGE_ID,
  estimateMonthlyCost,
  formatUsd,
  measureBucket,
  monthOf,
  requestClass,
  usageThisMonth,
  useR2Usage
} from '../src/remote/usage'
import { NetworkError, type HttpResponse } from '../src/remote/transport'

const EP = 'https://acc.r2.cloudflarestorage.com'

describe('requestClass', () => {
  it('올리기·복사·목록은 A, 받기·HEAD는 B, 지우기는 무료', () => {
    expect(requestClass({ method: 'PUT', url: `${EP}/b/a.webp` })).toBe('A')
    expect(requestClass({ method: 'GET', url: `${EP}/b?list-type=2&prefix=x` })).toBe('A')
    expect(requestClass({ method: 'GET', url: `${EP}/` })).toBe('A')
    expect(requestClass({ method: 'GET', url: `${EP}/b/a.webp` })).toBe('B')
    expect(requestClass({ method: 'HEAD', url: `${EP}/b/a.webp` })).toBe('B')
    expect(requestClass({ method: 'DELETE', url: `${EP}/b/a.webp` })).toBe('free')
  })
})

describe('countingTransport', () => {
  beforeEach(() => useR2Usage.setState({ usage: {} }))

  it('응답을 받은 요청만 이번 달 몫으로 센다', async () => {
    const ok = countingTransport('p1', async (): Promise<HttpResponse> => ({ status: 200, headers: {}, body: '' }))
    await ok({ method: 'PUT', url: `${EP}/b/a`, headers: {} })
    await ok({ method: 'HEAD', url: `${EP}/b/a`, headers: {} })
    await ok({ method: 'HEAD', url: `${EP}/b/a`, headers: {} })
    await ok({ method: 'DELETE', url: `${EP}/b/a`, headers: {} })
    const down = countingTransport('p1', async () => {
      throw new NetworkError('Timeout')
    })
    await expect(down({ method: 'PUT', url: `${EP}/b/a`, headers: {} })).rejects.toThrow()
    expect(usageThisMonth(useR2Usage.getState().usage, 'p1')).toMatchObject({ a: 1, b: 2 })
    expect(usageThisMonth(useR2Usage.getState().usage, 'p2')).toMatchObject({ a: 0, b: 0 })
  })

  it('인증 실패(401·403)는 청구되지 않아 세지 않고, 등급을 정해 셀 수 있다', async () => {
    const denied = countingTransport('p1', async (): Promise<HttpResponse> => ({ status: 403, headers: {}, body: '' }))
    await denied({ method: 'PUT', url: `${EP}/b/a`, headers: {} })
    await countingTransport('p1', async (): Promise<HttpResponse> => ({ status: 401, headers: {}, body: '' }))({ method: 'HEAD', url: `${EP}/b/a`, headers: {} })
    expect(usageThisMonth(useR2Usage.getState().usage, 'p1')).toMatchObject({ a: 0, b: 0 })
    // 공개 주소 확인 — 주소 모양과 상관없이 B
    const pub = countingTransport('p1', async (): Promise<HttpResponse> => ({ status: 200, headers: {}, body: '' }), () => 'B')
    await pub({ method: 'GET', url: 'https://img.example.com/01.webp', headers: {} })
    expect(usageThisMonth(useR2Usage.getState().usage, 'p1')).toMatchObject({ a: 0, b: 1 })
  })

  it('공개 주소 확인은 어디서 하든(올린 뒤·연결 테스트·둘러보기) Class B로 센다', () => {
    const root = join(__dirname, '../src')
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f))
    const calls: string[] = []
    for (const f of files) {
      const src = readFileSync(join(root, f), 'utf8')
      for (const m of src.matchAll(/checkPublicUrl\((?!url: string)[^\n]*/g)) calls.push(`${f}: ${m[0]}`)
    }
    expect(calls.length).toBeGreaterThanOrEqual(3)
    for (const c of calls) expect(c).toMatch(/countingTransport\([^\n]*, \(\) => 'B'\)/)
  })

  it('저장하기 전 연결의 요청을 저장한 연결로 옮긴다', () => {
    useR2Usage.getState().note(DRAFT_USAGE_ID, 'A')
    useR2Usage.getState().note(DRAFT_USAGE_ID, 'B')
    useR2Usage.getState().note('new', 'A')
    useR2Usage.getState().move(DRAFT_USAGE_ID, 'new')
    expect(useR2Usage.getState().usage[DRAFT_USAGE_ID]).toBeUndefined()
    expect(usageThisMonth(useR2Usage.getState().usage, 'new')).toMatchObject({ a: 2, b: 1 })
  })

  it('같은 계정의 연결은 더해서 무료 한도를 한 번만 뺀다', () => {
    const now = Date.UTC(2026, 11, 12)
    const usage = { r1: { month: monthOf(now), a: 700_000, b: 1 }, r2: { month: monthOf(now), a: 600_000, b: 2 }, r3: { month: monthOf(now), a: 5, b: 5 } }
    const profiles = [
      { id: 'r1', accountId: 'acc' },
      { id: 'r2', accountId: 'acc' },
      { id: 'r3', accountId: 'other' }
    ]
    const acc = accountUsageThisMonth(usage, profiles, 'acc', now)
    expect(acc).toMatchObject({ a: 1_300_000, b: 3, profiles: 2 })
    expect(estimateMonthlyCost({ storageBytes: 0, classA: acc.a, classB: acc.b }, { now }).free).toBe(false)
  })

  it('달이 바뀌면 0부터', () => {
    const jan = Date.UTC(2027, 0, 15)
    useR2Usage.getState().note('p', 'A', Date.UTC(2026, 11, 15))
    expect(usageThisMonth(useR2Usage.getState().usage, 'p', jan).a).toBe(0)
    useR2Usage.getState().note('p', 'B', jan)
    expect(useR2Usage.getState().usage.p).toEqual({ month: monthOf(jan), a: 0, b: 1 })
  })

  it('연결을 지우면 기록도', () => {
    useR2Usage.getState().note('p', 'A')
    useR2Usage.getState().reset('p')
    expect(useR2Usage.getState().usage.p).toBeUndefined()
  })
})

describe('estimateMonthlyCost', () => {
  const dec = Date.UTC(2026, 11, 12)
  it('무료 한도 안이면 $0', () => {
    const r = estimateMonthlyCost({ storageBytes: 2e9, classA: 5000, classB: 100000 }, { now: dec })
    expect(r.total).toBe(0)
    expect(r.free).toBe(true)
  })

  it('한도를 넘은 만큼만', () => {
    const r = estimateMonthlyCost({ storageBytes: 30e9, classA: 2_000_000, classB: 12_000_000 }, { now: dec })
    expect(r.storage).toBeCloseTo(20 * 0.015)
    expect(r.classA).toBeCloseTo(4.5)
    expect(r.classB).toBeCloseTo(0.72)
    expect(r.total).toBeCloseTo(0.3 + 4.5 + 0.72)
  })

  it('2027-03-15부터 저장 단가 0.0185', () => {
    const r = estimateMonthlyCost({ storageBytes: 20e9, classA: 0, classB: 0 }, { now: Date.UTC(2027, 2, 15) })
    expect(r.storagePrice).toBe(0.0185)
    expect(r.storage).toBeCloseTo(10 * 0.0185)
  })

  it('무료 한도 빼지 않기', () => {
    expect(estimateMonthlyCost({ storageBytes: 1e9, classA: 1e6, classB: 0 }, { now: dec, applyFree: false }).total).toBeCloseTo(0.015 + 4.5)
  })

  it('금액 표시', () => {
    expect(formatUsd(0)).toBe('$0')
    expect(formatUsd(0.004)).toBe('$0.01 미만')
    expect(formatUsd(5.226)).toBe('$5.23')
  })
})

describe('measureBucket', () => {
  it('목록을 더하고 한도에 닿으면 잘렸다고', async () => {
    const s3 = { listAll: async () => [{ key: 'a', size: 10, etag: '', lastModified: '' }, { key: 'b', size: 5, etag: '', lastModified: '' }] }
    expect(await measureBucket(s3 as never, 'x/')).toEqual({ objects: 2, bytes: 15, truncated: false, prefix: 'x/' })
    expect((await measureBucket(s3 as never, '', 2)).truncated).toBe(true)
  })
})
