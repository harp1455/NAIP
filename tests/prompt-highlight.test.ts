/// <reference types="node" />
/**
 * 프롬프트 칸 칠하기 — 보내지 않는 곳(주석 줄·꺼 둔 곳)의 가중치는 뒤 글자를 칠하지 않고, 없는 조각 이름은 따로 표시한다.
 * 구간은 앞에서부터 한 번만 훑어 만든다 (긴 프롬프트에서 글자마다 처음부터 찾지 않게).
 */
import { describe, expect, it, vi } from 'vitest'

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

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { highlightRanges, parseWeights, type HighlightRange } from '../src/nai/weights'
import { offRanges } from '../src/nai/disabled'
import { normalizeFragmentPath, processWildcards, unresolvedFragments } from '../src/nai/fragments'
import { fragmentSourceFrom } from '../src/stores/fragments'
import { PromptEditor } from '../src/components/PromptEditor'

const marked = (text: string, kind: string, known?: (p: string) => boolean): string[] =>
  highlightRanges(text, known)
    .filter((r) => r.kind === kind)
    .map((r) => text.slice(r.start, r.end))

describe('주석·꺼 둔 곳 안의 가중치', () => {
  it('a weight written in a # comment does not paint the lines below', () => {
    const t = '# 메모: 1.5:: 로 감쌀 것\n1boy, smile'
    expect(marked(t, 'up')).toEqual([])
    expect(highlightRanges(t).map((r) => r.kind)).toEqual(['comment', null])
  })

  it('a turned-off weight does not paint what is still sent', () => {
    const t = 'a, /*1.3::b*/, c, d'
    expect(marked(t, 'up')).toEqual([])
    // 꺼 둔 곳 밖의 가중치는 그대로
    expect(marked('1.2::a, /*b*/, c::, d', 'up')).toEqual(['1.2::a, ', 'c::'])
    // 꺼서 묶음이 비면 함께 빠진다 — 칠하지도 않는다
    expect(marked('a, 1.2::/*b*/::, c', 'up')).toEqual([])
  })

  it('weights match what is sent after comments and off parts are removed', () => {
    const t = '# {메모\n{a, /*[b*/, c}, d'
    expect(marked(t, 'up')).toEqual(['{a, ', 'c}'])
    expect(parseWeights('{a, c}, d')[0].weight).toBeCloseTo(1.05)
  })
})

describe('없는 조각', () => {
  const lib = {
    folders: [{ id: 1, name: '머리' }],
    fragments: [
      { id: 10, name: 'hair', folderId: null, content: 'red hair\nblue hair' },
      { id: 11, name: 'style', folderId: 1, content: 'bob cut' },
      { id: 12, name: 'empty', folderId: null, content: '# 아직 없음' }
    ]
  }
  const source = fragmentSourceFrom(lib)
  const known = (p: string): boolean => !!source.getLines(p)?.length

  it('names that do not exist are marked missing, real ones fragment', () => {
    const t = '<hair>, <hairs>, <*hair>, <머리/style>, <Hair >, <a|b>, <empty>, <nope/style>'
    expect(marked(t, 'fragment', known)).toEqual(['<hair>', '<*hair>', '<머리/style>', '<Hair >', '<a|b>'])
    expect(marked(t, 'missing', known)).toEqual(['<hairs>', '<empty>', '<nope/style>'])
    // 모르면(라이브러리를 주지 않으면) 예전처럼 모두 조각
    expect(marked(t, 'missing')).toEqual([])
  })

  it('the send preview lists the references left in the sent text', () => {
    const sent = processWildcards('1girl, <hair>, <hairs>, <*pose>, <a|b>', source, () => 0)
    expect(sent).toBe('1girl, red hair, <hairs>, <*pose>, a')
    expect(unresolvedFragments([sent, 'x, <hairs>'])).toEqual(['hairs', 'pose'])
    expect(unresolvedFragments(['nothing here'])).toEqual([])
    expect(normalizeFragmentPath(' 머리 / Style ')).toBe('머리/style')
  })

  it('the editor underlines a missing name (the library is empty here; an inline <a|b> always resolves)', () => {
    const html = renderToString(createElement(PromptEditor, { value: '<a|b>, <nope>', onChange: () => {}, label: '프롬프트' }))
    expect(html.match(/underline wavy/g)?.length).toBe(1)
    expect(html).toMatch(/underline wavy[^>]*>&lt;nope&gt;</)
  })
})

describe('꺼 둔 곳 칠하기 (편집기)', () => {
  it('the off layer strikes the comma that goes with the tag', () => {
    const html = renderToString(createElement(PromptEditor, { value: 'a, /*b*/, c', onChange: () => {}, label: '프롬프트' }))
    expect(html).toMatch(/<span data-off="" style="[^"]*line-through[^"]*">\/\*b\*\/, <\/span>/)
  })
})

/** 예전 방식 그대로(경계마다 처음부터 찾기) — 한 번 훑는 방식과 결과가 같아야 한다 */
function slowRanges(text: string, known?: (p: string) => boolean): HighlightRange[] {
  const fast = highlightRanges(text, known)
  const bounds = [...new Set(fast.flatMap((r) => [r.start, r.end]))].sort((a, b) => a - b)
  const comments: { start: number; end: number }[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('#')) comments.push({ start: offset, end: offset + line.length })
    offset += line.length + 1
  }
  const off = offRanges(text)
  const chars = text.split('')
  for (const r of [...comments, ...off]) for (let i = r.start; i < r.end; i++) if (chars[i] !== '\n') chars[i] = ' '
  const weights = parseWeights(chars.join(''))
  const frags = [...text.matchAll(/<[^<>\n]+>/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, ref: m[0] }))
  const within = (list: { start: number; end: number }[], p: number): boolean => list.some((x) => x.start <= p && p < x.end)
  return bounds.slice(0, -1).map((start, i) => {
    const f = frags.find((x) => x.start <= start && start < x.end)
    const kind = within(comments, start)
      ? 'comment'
      : within(off, start)
        ? 'off'
        : f
          ? known && !highlightRanges(f.ref, known).some((r) => r.kind === 'fragment')
            ? 'missing'
            : 'fragment'
          : (() => {
              const w = weights.find((s) => s.start <= start && start < s.end)?.weight ?? 1
              return w === 1 ? null : w < 0 ? 'negative' : w > 1 ? 'up' : 'down'
            })()
    return { start, end: bounds[i + 1], kind } as HighlightRange
  })
}

describe('한 번 훑어 만드는 구간', () => {
  it('gives the same kinds as searching from the start at every boundary', () => {
    let seed = 3
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const parts = ['a', ', ', '1.2::', '::', '{', '}', '[', ']', '<hair>', '<x>', '/*', '*/', '\n', '# n', '-1::', 'b c']
    const known = (p: string): boolean => p === 'hair'
    for (let n = 0; n < 400; n++) {
      const text = Array.from({ length: 4 + Math.floor(rnd() * 16) }, () => parts[Math.floor(rnd() * parts.length)]).join('')
      const fast = highlightRanges(text, known).map((r) => [r.start, r.end, r.kind])
      const slow = slowRanges(text, known).map((r) => [r.start, r.end, r.kind])
      expect(fast, JSON.stringify(text)).toEqual(slow)
    }
  })

  it('stays quick on a long prompt', () => {
    const tags = Array.from({ length: 600 }, (_, i) => (i % 3 === 0 ? `1.2::tag${i}::` : `{tag ${i}}`))
    const text = tags.join(', ') + '\n# 메모\n' + tags.slice(0, 50).map((t) => `/*${t}*/`).join(', ')
    const t0 = performance.now()
    for (let i = 0; i < 5; i++) highlightRanges(text)
    expect((performance.now() - t0) / 5).toBeLessThan(150)
  })
})
