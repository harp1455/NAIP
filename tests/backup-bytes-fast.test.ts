/// <reference types="node" />
/**
 * 백업이 바이트를 다루는 빠른 길 — base64(네이티브로 넘길 때)와 내장 SHA-256 이 예전 결과와 같은지.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fromBase64, toBase64 } from '../src/backup/bytes'
import { sha256Hex, sha256HexFast } from '../src/backup/hash'

const sample = (n: number): Uint8Array => new Uint8Array(n).map((_, i) => (i * 131 + 7) & 0xff)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('toBase64', () => {
  it('matches the standard encoding for every tail length and big chunks', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 100, 0x8000 - 1, 0x8000, 0x8000 + 1, (1 << 20) + 2]) {
      const b = sample(n)
      expect(toBase64(b), String(n)).toBe(Buffer.from(b).toString('base64'))
      expect(fromBase64(toBase64(b))).toEqual(b)
    }
  })

  it('encodes a view into a larger buffer by its own range', () => {
    const big = sample(1000)
    const view = big.subarray(13, 513)
    expect(toBase64(view)).toBe(Buffer.from(view).toString('base64'))
  })

  it('uses the built-in encoder when the webview has one', () => {
    const proto = Uint8Array.prototype as { toBase64?: () => string }
    const had = Object.prototype.hasOwnProperty.call(proto, 'toBase64')
    const prev = proto.toBase64
    proto.toBase64 = function (this: Uint8Array) {
      return `native:${this.length}`
    }
    try {
      expect(toBase64(sample(5))).toBe('native:5')
    } finally {
      if (had) proto.toBase64 = prev
      else delete proto.toBase64
    }
  })
})

describe('sha256HexFast', () => {
  it('gives the same digest as the JS hash', async () => {
    for (const n of [0, 1, 55, 56, 64, 1000, 300_000]) {
      const b = sample(n)
      expect(await sha256HexFast(b), String(n)).toBe(sha256Hex(b))
    }
    expect(await sha256HexFast(sample(500).subarray(7, 300))).toBe(sha256Hex(sample(500).subarray(7, 300)))
  })

  it('falls back to the JS hash without WebCrypto', async () => {
    vi.stubGlobal('crypto', { subtle: { digest: () => Promise.reject(new Error('not secure')) } })
    expect(await sha256HexFast(sample(99))).toBe(sha256Hex(sample(99)))
    vi.stubGlobal('crypto', undefined)
    expect(await sha256HexFast(sample(99))).toBe(sha256Hex(sample(99)))
  })
})
