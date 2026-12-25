/**
 * R2 사용량·비용 계산.
 * - 이 앱이 보낸 요청을 연결마다 이번 달 몫으로 센다 (Class A = 올리기·복사·목록, Class B = 받기·HEAD, 지우기는 무료).
 *   채팅에서 그림을 볼 때 생기는 읽기나 다른 도구·기기가 보낸 요청은 셀 수 없다 — 정확한 값은 Cloudflare 대시보드.
 * - 버킷(또는 폴더) 크기는 목록을 한 번 읽어 더한다 (목록 읽기도 Class A 요청이다).
 * - 공개 주소로 열어 보는 확인(올린 뒤 검사·연결 테스트·둘러보기의 공개 주소 확인)도 Class B로 센다 (캐시에서 나가면 청구되지 않지만 알 수 없다).
 * - 401·403(인증 실패)은 청구되지 않으니 세지 않는다.
 * - 요금은 2026-12 Cloudflare 문서 기준. 무료 한도는 계정 전체(모든 버킷 합계)에 한 번 적용된다 — 같은 Account ID의 연결을 더해 본다.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { S3Client } from './s3'
import type { HttpRequest, Transport } from './transport'

export const R2_PRICING = {
  /** 표준 저장 $/GB-월 — 2027-03-15부터(2027-01-01 이후 새 가입은 처음부터) 0.0185 */
  storage: 0.015,
  storageFrom2027: 0.0185,
  /** 기존 계정이 새 값으로 바뀌는 날 */
  storageChange: '2027-03-15',
  /** $ / 백만 요청 */
  classA: 4.5,
  classB: 0.36,
  free: { storageGB: 10, classA: 1_000_000, classB: 10_000_000 },
  checked: '2026-12'
} as const

export type RequestClass = 'A' | 'B' | 'free'

/** 요청 하나의 등급 (path-style: 엔드포인트/버킷/키) */
export function requestClass(req: Pick<HttpRequest, 'method' | 'url'>): RequestClass {
  switch (req.method) {
    case 'PUT':
    case 'POST':
      return 'A'
    case 'DELETE':
      return 'free'
    case 'HEAD':
      return 'B'
    case 'GET': {
      const u = new URL(req.url)
      const parts = u.pathname.split('/').filter(Boolean)
      // 버킷 목록(엔드포인트 맨 위) · 객체 목록(버킷 + list-type)
      if (parts.length === 0 || (parts.length === 1 && (u.searchParams.has('list-type') || !u.search))) return 'A'
      return 'B'
    }
    default:
      return 'B'
  }
}

export interface MonthUsage {
  /** YYYY-MM (기기 시간) */
  month: string
  a: number
  b: number
}

export function monthOf(t: number | Date = Date.now()): string {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

interface UsageState {
  usage: Record<string, MonthUsage>
  note: (profileId: string, cls: RequestClass, now?: number) => void
  reset: (profileId: string) => void
  /** 저장하기 전 연결(테스트)의 요청을 저장한 연결 몫으로 옮긴다 */
  move: (from: string, to: string, now?: number) => void
}

/** 저장하기 전의 새 연결 (연결 추가 창의 테스트·버킷 목록) */
export const DRAFT_USAGE_ID = 'draft'

export const useR2Usage = create<UsageState>()(
  persist(
    (set) => ({
      usage: {},
      note: (profileId, cls, now = Date.now()) => {
        if (cls === 'free') return
        set((s) => {
          const month = monthOf(now)
          const cur = s.usage[profileId]
          const base: MonthUsage = cur && cur.month === month ? cur : { month, a: 0, b: 0 }
          return { usage: { ...s.usage, [profileId]: { ...base, a: base.a + (cls === 'A' ? 1 : 0), b: base.b + (cls === 'B' ? 1 : 0) } } }
        })
      },
      reset: (profileId) =>
        set((s) => {
          const usage = { ...s.usage }
          delete usage[profileId]
          return { usage }
        }),
      move: (from, to, now = Date.now()) =>
        set((s) => {
          const usage = { ...s.usage }
          const src = usage[from]
          delete usage[from]
          const month = monthOf(now)
          if (src && src.month === month && from !== to) {
            const cur = usage[to] && usage[to].month === month ? usage[to] : { month, a: 0, b: 0 }
            usage[to] = { month, a: cur.a + src.a, b: cur.b + src.b }
          }
          return { usage }
        })
    }),
    {
      name: 'naip-r2-usage',
      version: 1,
      partialize: (s) => ({ usage: s.usage }),
      merge: (persisted, current) => {
        const raw = (persisted as { usage?: unknown } | undefined)?.usage
        const usage: Record<string, MonthUsage> = {}
        if (raw && typeof raw === 'object') {
          for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
            const u = v as Partial<MonthUsage> | null
            if (u && typeof u.month === 'string' && Number.isFinite(u.a) && Number.isFinite(u.b)) usage[k] = { month: u.month, a: u.a!, b: u.b! }
          }
        }
        return { ...current, usage }
      }
    }
  )
)

/** 이번 달 사용량 (지난달 기록이면 0) */
export function usageThisMonth(usage: Record<string, MonthUsage>, profileId: string, now = Date.now()): MonthUsage {
  const u = usage[profileId]
  const month = monthOf(now)
  return u && u.month === month ? u : { month, a: 0, b: 0 }
}

/** 이 계정(같은 Account ID의 연결 모두)의 이번 달 요청 — 무료 한도는 계정에 한 번이라 더해서 뺀다 */
export function accountUsageThisMonth(
  usage: Record<string, MonthUsage>,
  profiles: readonly { id: string; accountId: string }[],
  accountId: string,
  now = Date.now()
): MonthUsage & { profiles: number } {
  const mine = profiles.filter((x) => x.accountId === accountId)
  let a = 0
  let b = 0
  for (const x of mine) {
    const u = usageThisMonth(usage, x.id, now)
    a += u.a
    b += u.b
  }
  return { month: monthOf(now), a, b, profiles: mine.length }
}

/**
 * 응답을 받은 요청마다 센다 — 연결이 안 된 요청과 401·403(인증 실패)은 청구되지 않으니 세지 않는다.
 * classOf: 공개 주소 확인처럼 S3 주소가 아닌 요청의 등급
 */
export function countingTransport(profileId: string, inner: Transport, classOf: (req: HttpRequest) => RequestClass = requestClass): Transport {
  return async (req) => {
    const res = await inner(req)
    try {
      if (res.status !== 401 && res.status !== 403) useR2Usage.getState().note(profileId, classOf(req))
    } catch {
      // 세기 실패가 요청을 깨지 않게
    }
    return res
  }
}

export interface BucketSize {
  objects: number
  bytes: number
  /** 목록이 한도에서 잘렸다 (실제는 더 큼) */
  truncated: boolean
  prefix: string
}

export async function measureBucket(s3: Pick<S3Client, 'listAll'>, prefix: string, limit = 20000): Promise<BucketSize> {
  const list = await s3.listAll(prefix, limit)
  return { objects: list.length, bytes: list.reduce((n, o) => n + (o.size || 0), 0), truncated: list.length >= limit, prefix }
}

export interface CostInput {
  storageBytes: number
  classA: number
  classB: number
}

export interface CostEstimate {
  storageGB: number
  /** 무료 한도를 뺀 뒤의 달러 */
  storage: number
  classA: number
  classB: number
  total: number
  /** 무료 한도 안인가 (모두 0) */
  free: boolean
  /** 적용한 저장 단가 */
  storagePrice: number
}

/** 예상 요금 (요청은 이번 달 지금까지) — 이 앱이 센 것 말고 다른 사용이 없다고 보고 무료 한도를 뺀다 */
export function estimateMonthlyCost(x: CostInput, opts: { now?: number; applyFree?: boolean } = {}): CostEstimate {
  const P = R2_PRICING
  const now = opts.now ?? Date.now()
  const applyFree = opts.applyFree ?? true
  const storagePrice = now >= Date.parse(`${P.storageChange}T00:00:00Z`) ? P.storageFrom2027 : P.storage
  // 1 GB = 10^9 바이트로 계산 (Cloudflare 문서에 단위가 적혀 있지 않아 작게 잡지 않는 쪽)
  const storageGB = x.storageBytes / 1e9
  const over = (v: number, free: number): number => Math.max(0, v - (applyFree ? free : 0))
  const storage = over(storageGB, P.free.storageGB) * storagePrice
  const classA = (over(x.classA, P.free.classA) / 1e6) * P.classA
  const classB = (over(x.classB, P.free.classB) / 1e6) * P.classB
  const total = storage + classA + classB
  return { storageGB, storage, classA, classB, total, free: total === 0, storagePrice }
}

export function formatUsd(v: number): string {
  if (v === 0) return '$0'
  if (v < 0.01) return '$0.01 미만'
  return `$${v.toFixed(2)}`
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`
}
