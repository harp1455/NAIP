/// <reference types="node" />
/**
 * 태그 자동완성 — 커서만 옮겨 고르면 커서 아래 태그를 통째로 바꾸고(뒷부분이 남지 않게), 치는 중이면 커서 앞만 바꾼다
 * (태그 앞에 새로 친 태그가 뒤 태그를 덮지 않게). 한글 조합 중에 고른 뒤 IME가 조합하던 글자를 다시 넣으면 알아본다.
 */
import { describe, expect, it, vi } from 'vitest'

// 편집기가 쓰는 스토어들이 localStorage 에 저장한다 (node 에는 없다)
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
})

import { completeTag, currentToken, imeReinsertAt } from '../src/components/PromptEditor'

/** 커서 자리에서 추천 tag를 고른 결과 (whole: 커서만 옮겨 띄운 추천) */
const pickAt = (text: string, caret: number, tag: string, whole: boolean): string | null => {
  const token = currentToken(text, caret, whole)
  return token ? completeTag(text, token, tag).text : null
}

describe('커서를 태그 가운데에 두고 고르기', () => {
  it('replaces the whole tag under a moved caret', () => {
    const t = '1boy, muscular, beard'
    const caret = t.indexOf('musc') + 4
    expect(currentToken(t, caret, true)).toMatchObject({ query: 'muscular', start: 6, end: 14 })
    expect(pickAt(t, caret, 'muscular male', true)).toBe('1boy, muscular male, beard')
    // 여러 단어 태그: "blue |eyes"는 "blue eyes"로 찾는다
    const e = 'blue eyes, smile'
    expect(currentToken(e, 5, true)?.query).toBe('blue eyes')
    expect(pickAt(e, 5, 'blue eyes', true)).toBe('blue eyes, smile')
  })

  it('every caret position inside a tag gives the same result', () => {
    const t = 'a, muscular, b'
    for (let c = t.indexOf('muscular') + 1; c <= t.indexOf('muscular') + 8; c++)
      expect(pickAt(t, c, 'muscular male', true)).toBe('a, muscular male, b')
  })

  it('stops at weights, groups and line ends', () => {
    expect(pickAt('1.2::smile::, b', 8, 'smiling', true)).toBe('1.2::smiling::, b')
    expect(pickAt('{smile}, b', 3, 'smiling', true)).toBe('{smiling}, b')
    expect(pickAt('smile\nb', 2, 'smiling', true)).toBe('smiling, \nb')
    expect(pickAt('artist:foo bar, b', 9, 'artist:foobar', true)).toBe('artist:foobar, b')
  })

  it('a caret on the space right after a comma is not on a tag', () => {
    expect(currentToken('a, beard', 2, true)).toBeNull()
    // 태그 첫 글자 앞이면 그 태그
    expect(currentToken('a, beard', 3, true)?.query).toBe('beard')
  })

  it('while typing only what is before the caret is replaced (a tag typed in front of another does not eat it)', () => {
    const t = '1boy, muscbeard'
    expect(currentToken(t, 10)).toMatchObject({ query: 'musc', end: 10 })
    expect(pickAt(t, 10, 'muscular', false)).toBe('1boy, muscular, beard')
    expect(pickAt('1boy, musc', 10, 'muscular', false)).toBe('1boy, muscular, ')
  })

  it('no completion in comments, fragment names or turned-off parts', () => {
    expect(currentToken('# musc', 6, true)).toBeNull()
    expect(currentToken('<hai', 4, true)).toBeNull()
    const off = 'a, /*musc*/, b'
    expect(currentToken(off, off.indexOf('musc') + 2, true)).toBeNull()
    expect(currentToken(off, off.indexOf('musc') + 2)).toBeNull()
    expect(currentToken(off, off.length, true)?.query).toBe('b')
  })

  it('keeps separators after the tag and does not add a second comma', () => {
    expect(pickAt('a, musc, b', 6, 'muscular', true)).toBe('a, muscular, b')
    expect(pickAt('1.2::musc::', 9, 'muscular', true)).toBe('1.2::muscular::')
  })
})

describe('한글 조합 중에 고른 뒤', () => {
  it('recognises the composing text put back by the IME', () => {
    const expected = '1boy, muscular male, '
    expect(imeReinsertAt('1boy, muscular male, 근육', expected, '근육')).toBe(expected.length)
    expect(imeReinsertAt('1boy, muscular male, 육', expected, '육')).toBe(expected.length)
    // 가운데에 넣은 것도
    expect(imeReinsertAt('a, 근육muscular, b', 'a, muscular, b', '근육')).toBe(3)
  })

  it('leaves real typing alone', () => {
    const expected = '1boy, muscular male, '
    expect(imeReinsertAt('1boy, muscular male, s', expected, '근육')).toBeNull()
    expect(imeReinsertAt('1boy, muscular male, 근육s', expected, '근육')).toBeNull()
    expect(imeReinsertAt('1boy, muscular male', expected, '근육')).toBeNull()
    expect(imeReinsertAt('1boy, muscular male, 근육', expected, '')).toBeNull()
  })
})
