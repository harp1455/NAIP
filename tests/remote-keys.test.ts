import { describe, expect, it } from 'vitest'
import { baseName, dotSegmentKey, encodeKeyPath, joinKey, normalizeKey, parentPrefix, publicUrl, validateKey } from '../src/remote/keys'

describe('object keys', () => {
  it('builds public URLs with percent-encoded segments', () => {
    expect(publicUrl('https://img.example.com/', 'cast/도윤/01.webp')).toBe('https://img.example.com/cast/%EB%8F%84%EC%9C%A4/01.webp')
    expect(publicUrl('https://img.example.com', 'a b/c#1.png')).toBe('https://img.example.com/a%20b/c%231.png')
    expect(encodeKeyPath('GM/01.webp')).toBe('GM/01.webp')
  })

  it('normalizes what people type', () => {
    expect(normalizeKey('/a//b/')).toBe('a/b/')
    expect(normalizeKey('a\\b\\c.png')).toBe('a/b/c.png')
    expect(normalizeKey(' a / b .png')).toBe('a/b .png')
    expect(normalizeKey('a\u0000b‎/c')).toBe('ab/c')
    // 조합형 한글(NFD)은 완성형(NFC)으로 — 같은 이름이 두 키가 되지 않게
    expect(normalizeKey('가')).toBe('가')
  })

  it('keeps joined emoji whole (ZWJ between emoji stays, stray ZWJ goes)', () => {
    expect(normalizeKey('cast/👨\u200d❤️\u200d👨/🏳️\u200d🌈.png')).toBe('cast/👨\u200d❤️\u200d👨/🏳️\u200d🌈.png')
    expect(normalizeKey('a\u200db/\u200d😀')).toBe('ab/😀')
    expect(normalizeKey('a\u200cb\u200bc')).toBe('abc')
  })

  it('rejects keys R2 or a browser would mangle', () => {
    expect(validateKey('')).toMatch(/비었/)
    expect(validateKey('a/../b')).toMatch(/\.\./)
    expect(validateKey('./a')).not.toBeNull()
    expect(validateKey('x'.repeat(1025))).toMatch(/1024/)
    expect(validateKey('cast/GM/01.webp')).toBeNull()
  })

  it('spots keys whose . or .. segments an URL would resolve away', () => {
    expect(dotSegmentKey('old/../GM/01.webp')).toBe(true)
    expect(dotSegmentKey('./a.webp')).toBe(true)
    expect(dotSegmentKey('old/..')).toBe(true)
    expect(dotSegmentKey('cast/.naip-check/a.png')).toBe(false)
    expect(dotSegmentKey('a/...b/c..png')).toBe(false)
  })

  it('joins prefixes and names', () => {
    expect(joinKey('cast/', '/GM/', '01.webp')).toBe('cast/GM/01.webp')
    expect(joinKey('', 'GM', '01.webp')).toBe('GM/01.webp')
    expect(joinKey('cast/', '')).toBe('cast/')
  })

  it('finds parents and base names', () => {
    expect(parentPrefix('a/b/c.png')).toBe('a/b/')
    expect(parentPrefix('a/b/')).toBe('a/')
    expect(parentPrefix('c.png')).toBe('')
    expect(baseName('a/b/c.png')).toBe('c.png')
    expect(baseName('a/b/')).toBe('b')
  })
})
