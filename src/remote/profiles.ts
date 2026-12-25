/**
 * R2 연결 프로필.
 * - 비밀이 아닌 칸(이름·Account ID·버킷·공개 주소·기본 경로·캐시·동시 개수)은 localStorage 'naip-r2'.
 *   백업(backup/stores.ts)은 이 저장소를 담지 않는다.
 * - Access Key ID와 Secret Access Key는 암호화 저장소(NaipSecure, Android Keystore)의 `r2.<프로필 id>`에 JSON 하나로.
 *   화면은 저장된 Secret을 다시 보여 주지 않는다.
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { readSecret, writeSecret } from '../lib/secrets'
import { createS3, r2Endpoint, S3Error, type S3Client } from './s3'
import { defaultTransport, type Transport } from './transport'
import { countingTransport, useR2Usage } from './usage'

export type Jurisdiction = 'default' | 'eu' | 'fedramp'

export interface R2Profile {
  id: string
  name: string
  accountId: string
  jurisdiction: Jurisdiction
  bucket: string
  /** 공개 주소 (사용자 도메인 또는 r2.dev) — 끝 / 없음 */
  publicBase: string
  /** 기본 올릴 경로 (접두어) — 'cast/' 꼴 또는 '' */
  prefix: string
  cacheControl: string
  /** 동시에 올릴 개수 (1~6) */
  concurrency: number
  /** 다 올린 뒤 공개 주소로 열리는지 검사 */
  checkAfterUpload: boolean
}

export interface R2Keys {
  accessKeyId: string
  secretAccessKey: string
}

export const DEFAULT_CACHE_CONTROL = 'public, max-age=600'

export const BLANK_PROFILE: Omit<R2Profile, 'id'> = {
  name: '',
  accountId: '',
  jurisdiction: 'default',
  bucket: '',
  publicBase: '',
  prefix: '',
  cacheControl: DEFAULT_CACHE_CONTROL,
  concurrency: 3,
  checkAfterUpload: true
}

/**
 * 'img.example.com/' → 'https://img.example.com' (경로가 있으면 남긴다). 'http://'도 https로 바꾼다 — 휴대폰은 평문(http) 연결을
 * 막아 공개 주소 확인이 늘 "네트워크 끊김"이 되고, 채팅 플랫폼(https)에 http 이미지 주소가 박힌다. R2 사용자 도메인은 https로 열린다
 */
export function cleanPublicBase(raw: string): string {
  let s = raw.trim()
  if (!s) return ''
  s = s.replace(/^http:\/\//i, 'https://')
  if (!/^https:\/\//i.test(s)) s = `https://${s}`
  return s.replace(/\/+$/, '')
}

/** '/cast' → 'cast/', '' → '' */
export function cleanPrefix(raw: string): string {
  const parts = raw
    .normalize('NFC')
    .replace(/\\/g, '/')
    .split('/')
    .map((p) => p.trim())
    .filter((p) => p && p !== '.' && p !== '..')
  return parts.length ? `${parts.join('/')}/` : ''
}

export function cleanProfile(p: Omit<R2Profile, 'id'>): Omit<R2Profile, 'id'> {
  return {
    ...p,
    name: p.name.trim(),
    accountId: p.accountId.trim().toLowerCase(),
    bucket: p.bucket.trim(),
    publicBase: cleanPublicBase(p.publicBase),
    prefix: cleanPrefix(p.prefix),
    cacheControl: p.cacheControl.trim(),
    concurrency: Math.min(6, Math.max(1, Math.round(p.concurrency) || 3))
  }
}

/** 저장 전에 막을 것 (없으면 null) */
export function profileProblem(p: Omit<R2Profile, 'id'>): string | null {
  if (!/^[0-9a-f]{32}$/.test(p.accountId.trim().toLowerCase())) return 'Account ID는 Cloudflare 대시보드의 32자리 16진수입니다'
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(p.bucket.trim())) return '버킷 이름은 소문자·숫자·- 3~63자입니다'
  if (p.publicBase.trim() && !/^https:\/\/[^/\s]+\.[^/\s]+/i.test(cleanPublicBase(p.publicBase))) return '공개 주소가 주소 모양이 아닙니다 (예: https://img.example.com)'
  return null
}

export function profileLabel(p: Pick<R2Profile, 'name' | 'bucket'>): string {
  return p.name.trim() || p.bucket || '이름 없는 연결'
}

/** 공개 주소가 r2.dev(개발용·속도 제한)인지 */
export function isDevPublicUrl(base: string): boolean {
  return /\.r2\.dev(\/|$)/i.test(base)
}

function newId(): string {
  return `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/** 마지막 연결 테스트 — ok: 네 단계 모두 됨 · partial: 올리기는 되지만 공개 주소가 없거나 안 열림 · fail: 키·버킷 문제 */
export type TestVerdict = 'ok' | 'partial' | 'fail'

export interface R2TestNote {
  verdict: TestVerdict
  at: number
}

interface R2State {
  profiles: R2Profile[]
  defaultId: string | null
  tests: Record<string, R2TestNote>
  add: (p: Omit<R2Profile, 'id'>) => string
  patch: (id: string, p: Partial<Omit<R2Profile, 'id'>>) => void
  remove: (id: string) => void
  setDefault: (id: string) => void
  noteTest: (id: string, verdict: TestVerdict, at?: number) => void
}

export const useR2 = create<R2State>()(
  persist(
    (set, get) => ({
      profiles: [],
      defaultId: null,
      tests: {},
      add: (p) => {
        const id = newId()
        set((s) => ({ profiles: [...s.profiles, { ...cleanProfile(p), id }], defaultId: s.defaultId ?? id }))
        return id
      },
      patch: (id, p) =>
        set((s) => ({
          profiles: s.profiles.map((x) => (x.id === id ? { ...cleanProfile({ ...x, ...p }), id } : x))
        })),
      remove: (id) => {
        set((s) => {
          const profiles = s.profiles.filter((x) => x.id !== id)
          const { [id]: _gone, ...tests } = s.tests
          return { profiles, tests, defaultId: s.defaultId === id ? (profiles[0]?.id ?? null) : s.defaultId }
        })
        void writeR2Keys(id, null).catch(() => {})
        useR2Usage.getState().reset(id)
      },
      setDefault: (id) => {
        if (get().profiles.some((x) => x.id === id)) set({ defaultId: id })
      },
      noteTest: (id, verdict, at = Date.now()) => {
        if (get().profiles.some((x) => x.id === id)) set((s) => ({ tests: { ...s.tests, [id]: { verdict, at } } }))
      }
    }),
    {
      name: 'naip-r2',
      version: 1,
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<R2State>
        const profiles = Array.isArray(p.profiles)
          ? p.profiles
              .filter((x): x is R2Profile => !!x && typeof x.id === 'string')
              // 예전에 받아 둔 http:// 공개 주소도 https로 (cleanPublicBase)
              .map((x) => ({ ...BLANK_PROFILE, ...x, publicBase: cleanPublicBase(String(x.publicBase ?? '')) }))
          : []
        const defaultId = profiles.some((x) => x.id === p.defaultId) ? (p.defaultId as string) : (profiles[0]?.id ?? null)
        const tests: Record<string, R2TestNote> = {}
        for (const [id, t] of Object.entries(p.tests ?? {})) {
          if (profiles.some((x) => x.id === id) && t && ['ok', 'partial', 'fail'].includes(t.verdict)) tests[id] = { verdict: t.verdict, at: Number(t.at) || 0 }
        }
        return { ...current, profiles, defaultId, tests }
      },
      partialize: (s) => ({ profiles: s.profiles, defaultId: s.defaultId, tests: s.tests })
    }
  )
)

export function getProfile(id: string | null | undefined): R2Profile | null {
  const s = useR2.getState()
  return s.profiles.find((x) => x.id === (id ?? s.defaultId)) ?? null
}

// ── 키 ───────────────────────────────────────────────────────────────────────

const keyCache = new Map<string, R2Keys | null>()

/** 저장된 키 (없으면 null). 한 번 읽으면 앱을 끌 때까지 메모리에 둔다 (요청마다 키 저장소를 부르지 않게) */
export async function readR2Keys(id: string): Promise<R2Keys | null> {
  if (keyCache.has(id)) return keyCache.get(id) ?? null
  const { value } = await readSecret(`r2.${id}`)
  let keys: R2Keys | null = null
  try {
    const j = value ? (JSON.parse(value) as { a?: unknown; s?: unknown }) : null
    if (j && typeof j.a === 'string' && typeof j.s === 'string' && j.a && j.s) keys = { accessKeyId: j.a, secretAccessKey: j.s }
  } catch {
    keys = null
  }
  keyCache.set(id, keys)
  return keys
}

/** 키 저장 (null이면 지운다) */
export async function writeR2Keys(id: string, keys: R2Keys | null): Promise<void> {
  const value = keys ? JSON.stringify({ a: keys.accessKeyId.trim(), s: keys.secretAccessKey.trim() }) : ''
  await writeSecret(`r2.${id}`, value)
  keyCache.set(id, keys ? { accessKeyId: keys.accessKeyId.trim(), secretAccessKey: keys.secretAccessKey.trim() } : null)
}

/** 테스트: 메모리에 둔 키를 잊는다 */
export function forgetKeyCache(): void {
  keyCache.clear()
}

/** 이 프로필의 S3 클라이언트. 키가 없으면 S3Error(0, 'NoKeys') */
export async function s3For(profile: R2Profile, transport: Transport = defaultTransport(), keys?: R2Keys | null): Promise<S3Client> {
  const k = keys ?? (await readR2Keys(profile.id))
  if (!k) throw new S3Error(0, 'NoKeys')
  // 이 앱이 보낸 요청을 이번 달 사용량으로 센다 (설정 → 연결 → 사용량)
  return createS3(
    { endpoint: r2Endpoint(profile.accountId, profile.jurisdiction), region: 'auto', bucket: profile.bucket, ...k },
    countingTransport(profile.id, transport)
  )
}

/** 연결 테스트 결과 → 한 줄 판정 */
export function testVerdict(results: readonly { ok: boolean; skipped?: boolean }[]): TestVerdict {
  if (!results[0]?.ok || !results[1]?.ok) return 'fail'
  return results[2]?.ok ? 'ok' : 'partial'
}

/** 키 앞뒤만 보인다 ('6b1d…09fa') — 화면용, 로그에도 쓰지 않는다 */
export function maskKey(s: string): string {
  const t = s.trim()
  return t.length > 10 ? `${t.slice(0, 4)}…${t.slice(-4)}` : t ? '••••' : ''
}

/** 적은 키 그대로 — 앞뒤 빈칸을 지운다 (붙여 넣을 때 섞여 든 것). 둘 다 비었으면 null */
export function typedKeys(accessKeyId: string, secretAccessKey: string): R2Keys | null {
  const k = { accessKeyId: accessKeyId.trim(), secretAccessKey: secretAccessKey.trim() }
  return k.accessKeyId || k.secretAccessKey ? k : null
}

/** 적은 키로 쓸 수 없는 이유 (하나만 적음, 가운데 빈칸) — 괜찮으면 null */
export function keysProblem(keys: R2Keys): string | null {
  const a = keys.accessKeyId.trim()
  const s = keys.secretAccessKey.trim()
  if (!a || !s) return 'Access Key ID와 Secret Access Key를 둘 다 적어 주세요'
  if (/\s/.test(a) || /\s/.test(s)) return '키 가운데에 빈칸이 있습니다 — 복사한 값을 다시 붙여 넣어 주세요'
  return null
}

/** 연결 테스트가 본 값 (계정·관할·버킷·공개 주소·경로·키) — 같으면 테스트 결과가 이 연결의 것이다 */
export function testedValues(fields: Omit<R2Profile, 'id'>, keys: R2Keys): string {
  const c = cleanProfile(fields)
  return JSON.stringify([c.accountId, c.jurisdiction, c.bucket, c.publicBase, c.prefix, keys.accessKeyId.trim(), keys.secretAccessKey.trim()])
}

/**
 * 연결 저장 — 새 연결이면 키가 꼭 있어야 하고, 고칠 때는 키를 새로 적었을 때만 바꾼다.
 * 키는 기기 키 저장소(secrets)에만, 나머지는 naip-r2(백업에 안 들어감)에. 저장한 연결 id를 돌려준다.
 */
export async function saveProfile(id: string | null, fields: Omit<R2Profile, 'id'>, keys: R2Keys | null): Promise<string> {
  const clean = cleanProfile(fields)
  const problem = profileProblem(clean)
  if (problem) throw new Error(problem)
  const typed = keys ? typedKeys(keys.accessKeyId, keys.secretAccessKey) : null
  const keyProblem = typed && keysProblem(typed)
  if (keyProblem) throw new Error(keyProblem)
  const store = useR2.getState()
  if (id) {
    if (!store.profiles.some((x) => x.id === id)) throw new Error('이 연결은 이미 지워졌습니다')
    if (typed) await writeR2Keys(id, typed)
    store.patch(id, clean)
    return id
  }
  if (!typed) throw new Error('Access Key ID와 Secret Access Key를 적어 주세요')
  const newId = store.add(clean)
  try {
    await writeR2Keys(newId, typed)
  } catch (e) {
    useR2.getState().remove(newId)
    throw new Error(`키를 기기에 저장하지 못했습니다: ${(e as Error).message}`)
  }
  return newId
}
