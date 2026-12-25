/**
 * R2 공개 주소는 https만 — 휴대폰은 평문(http) 연결을 막아 공개 주소 확인이 늘 "네트워크 끊김"이 되고, 이미지 코드에 http가 박혔다.
 */
import { describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
  const m = new Map<string, string>()
  const store = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).localStorage = store
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return store
})

import { BLANK_PROFILE, cleanProfile, cleanPublicBase, profileProblem, useR2 } from '../src/remote/profiles'
import { NetworkError } from '../src/remote/transport'

const fields = { ...BLANK_PROFILE, accountId: 'a'.repeat(32), bucket: 'my-bucket' }

describe('공개 주소', () => {
  it('http://로 적어도 https로 바꿔 둔다', () => {
    expect(cleanPublicBase('http://img.mydomain.com/')).toBe('https://img.mydomain.com')
    expect(cleanPublicBase('HTTP://img.mydomain.com/cast')).toBe('https://img.mydomain.com/cast')
    expect(cleanPublicBase('img.mydomain.com')).toBe('https://img.mydomain.com')
    expect(cleanPublicBase('https://img.mydomain.com')).toBe('https://img.mydomain.com')
  })
  it('저장할 때 https 주소로 남는다', () => {
    const p = cleanProfile({ ...fields, publicBase: 'http://img.mydomain.com' })
    expect(p.publicBase).toBe('https://img.mydomain.com')
    expect(profileProblem(p)).toBeNull()
  })
  it('예전에 받아 둔 http 주소도 불러올 때 https로', async () => {
    mem.setItem(
      'naip-r2',
      JSON.stringify({ state: { profiles: [{ ...fields, id: 'p1', publicBase: 'http://img.mydomain.com' }], defaultId: 'p1', tests: {} }, version: 1 })
    )
    await useR2.persist.rehydrate()
    expect(useR2.getState().profiles[0].publicBase).toBe('https://img.mydomain.com')
  })
  it('네이티브가 https가 아닌 주소를 거절하면 그 까닭을 말한다', () => {
    expect(new NetworkError('InvalidUrl').message).toBe('https:// 주소만 쓸 수 있습니다')
  })
})
