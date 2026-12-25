/**
 * 강조·약화 단추가 뜨는 곳 — 고른 글자, 고른 것이 없으면 커서가 있는 태그.
 * 할 수 없는 곳(묶음 경계·주석 줄·꺼 둔 곳)은 단추 대신 짧은 까닭, 다룰 것이 없는 곳(태그 밖)은 아무것도.
 */
import { describe, expect, it } from 'vitest'
import { adjustEmphasis, WEIGH_REASON, weighTarget, type WeighTarget } from '../src/nai/emphasis'
import { toggleDisabled } from '../src/nai/disabled'
import { removeComments } from '../src/nai/presets'
import { parseWeights } from '../src/nai/weights'

const at = (text: string, needle: string, offset = 0): number => text.indexOf(needle) + offset
const target = (text: string, a: number, b = a): WeighTarget => {
  const t = weighTarget(text, a, b)
  expect(t && 'info' in t, `${JSON.stringify(text)} ${a}-${b}: ${JSON.stringify(t)}`).toBe(true)
  return t as WeighTarget
}
/** 단추를 한 번 누른 것처럼 — 커서로 정한 태그면 커서를 그 태그 끝(r.end)에 둔다 */
const press = (text: string, a: number, b: number, dir: 1 | -1): { text: string; a: number; b: number } => {
  const t = target(text, a, b)
  const r = adjustEmphasis(text, t.start, t.end, dir)!
  expect(r).not.toBeNull()
  return a === b ? { text: r.text, a: r.end, b: r.end } : { text: r.text, a: r.start, b: r.end }
}

describe('커서만 둔 태그에도 강조·약화가 뜬다', () => {
  const texts = [
    'a, smile, b',
    '1girl, red hair, blue eyes',
    'solo',
    'a,b,c',
    'first line, x\nsecond, smile',
    '<hair>, smile',
    'artist:foo, masterpiece'
  ]
  for (const text of texts)
    it(JSON.stringify(text), () => {
      // 태그 위의 모든 커서 자리 (앞 끝·가운데·뒤 끝)
      let offset = 0
      for (const line of text.split('\n')) {
        let col = 0
        for (const raw of line.split(',')) {
          const tag = raw.trim()
          const start = offset + col + raw.indexOf(tag)
          for (let c = start; c <= start + tag.length; c++) {
            const t = target(text, c)
            expect(text.slice(t.start, t.end)).toBe(tag)
            expect(t.info.kind).toBeNull()
            const r = adjustEmphasis(text, t.start, t.end, 1)!
            expect(r.text.slice(r.start - 5, r.end + 2)).toBe(`1.1::${tag}::`)
          }
          col += raw.length + 1
        }
        offset += line.length + 1
      }
    })

  it('the caret right after a comma is on the next tag, before a comma on the previous one', () => {
    const t = 'a, smile, b'
    expect(t.slice(target(t, 2).start, target(t, 2).end)).toBe('smile')
    expect(t.slice(target(t, 3).start, target(t, 3).end)).toBe('smile')
    expect(t.slice(target(t, 8).start, target(t, 8).end)).toBe('smile')
  })

  it('right after a comma at the end (just typed or just picked) it is the tag before the comma', () => {
    for (const [t, c] of [
      ['a, smile, ', 10],
      ['a, smile,', 9],
      ['a, smile,\nb', 9],
      ['1.1::a, smile::, ', 17]
    ] as const) {
      const r = target(t, c)
      expect(t.slice(r.start, r.end)).toMatch(/smile/)
    }
    // 그 태그가 꺼져 있으면 아무것도
    expect(weighTarget('a, /*b*/, ', 10, 10)).toBeNull()
  })

  it('nothing to weigh: empty field, empty line, a line start', () => {
    expect(weighTarget('', 0, 0)).toBeNull()
    expect(weighTarget('a,\n\nb', 3, 3)).toBeNull()
    expect(weighTarget(', b', 0, 0)).toBeNull()
  })

  it('weighted tags show their weight and step from there', () => {
    const t = 'a, 1.2::smile::, b'
    const info = target(t, at(t, 'smile', 2)).info
    expect(info.kind).toBe('numeric')
    expect(info.weight).toBeCloseTo(1.2)
    // 커서가 "1.2::" 위나 "::" 위에 있어도 그 묶음
    expect(target(t, at(t, '1.2')).info.kind).toBe('numeric')
    expect(target(t, at(t, '::,')).info.kind).toBe('numeric')
    expect(target('{a}, b', 1).info.kind).toBe('brace')
    expect(target('[[a]], b', 2).info.value).toBe(2)
  })

  it('a tag inside a group: the caret splits that tag out', () => {
    const t = '1.2::a, b, c::, d'
    const tb = target(t, at(t, 'b'))
    expect(tb.info.kind).toBe('group')
    expect(adjustEmphasis(t, tb.start, tb.end, 1)!.text).toBe('1.2::a::, 1.3::b::, 1.2::c::, d')
    const brace = '{a, b}, c'
    const ta = target(brace, 1)
    expect(brace.slice(ta.start, ta.end)).toBe('a')
    expect(adjustEmphasis(brace, ta.start, ta.end, 1)!.text).toBe('{1.1::a::, b}, c')
  })

  it('a fragment reference is weighed whole', () => {
    const t = 'x, <hair>, y'
    const r = target(t, at(t, 'air'))
    expect(t.slice(r.start, r.end)).toBe('<hair>')
    expect(adjustEmphasis(t, r.start, r.end, 1)!.text).toBe('x, 1.1::<hair>::, y')
  })

  it('pressing again with the caret keeps stepping the same tag (and back to plain)', () => {
    let s = { text: 'a, smile, b', a: 4, b: 4 }
    const seen: string[] = []
    for (let i = 0; i < 3; i++) {
      s = press(s.text, s.a, s.b, 1)
      seen.push(s.text)
    }
    expect(seen).toEqual(['a, 1.1::smile::, b', 'a, 1.2::smile::, b', 'a, 1.3::smile::, b'])
    for (let i = 0; i < 3; i++) s = press(s.text, s.a, s.b, -1)
    expect(s.text).toBe('a, smile, b')
    s = press(s.text, s.a, s.b, -1)
    expect(s.text).toBe('a, 0.9::smile::, b')
    // 묶음 안의 태그도 이어서
    let g = { text: '1.2::a, b, c::', a: 8, b: 8 }
    g = press(g.text, g.a, g.b, 1)
    g = press(g.text, g.a, g.b, 1)
    expect(g.text).toBe('1.2::a::, 1.4::b::, 1.2::c::')
    // 괄호
    let br = { text: '{a}, b', a: 2, b: 2 }
    br = press(br.text, br.a, br.b, 1)
    expect(br.text).toBe('{{a}}, b')
  })

  it('a caret after the tag stays where it was (typing can go on); stepping again keeps working', () => {
    // 컴포넌트와 같게: 커서가 태그 뒤면 길이 차이만큼 옮긴다
    const step = (text: string, c: number, dir: 1 | -1): { text: string; c: number } => {
      const t = target(text, c)
      const r = adjustEmphasis(text, t.start, t.end, dir)!
      return { text: r.text, c: c >= t.end ? c + r.text.length - text.length : r.end }
    }
    let s = step('a, smile, ', 10, 1)
    expect(s).toEqual({ text: 'a, 1.1::smile::, ', c: 17 })
    s = step(s.text, s.c, 1)
    expect(s).toEqual({ text: 'a, 1.2::smile::, ', c: 17 })
    s = step(s.text, s.c, -1)
    s = step(s.text, s.c, -1)
    expect(s).toEqual({ text: 'a, smile, ', c: 10 })
  })

  it('emoticon tags (;) :) >:) :]) are weighed whole — the ) or ] is part of the tag', () => {
    const t = '1girl, ;), blush'
    for (let c = 7; c <= 9; c++) {
      const r = target(t, c)
      expect({ start: r.start, end: r.end }).toEqual({ start: 7, end: 9 })
    }
    for (const emo of [';)', ':)', '>:)', '^)', ':]']) {
      const text = `1girl, ${emo}, blush`
      let s = { text, a: 8, b: 8 }
      s = press(s.text, s.a, s.b, 1)
      expect(s.text).toBe(`1girl, 1.1::${emo}::, blush`)
      const sent = removeComments(s.text)
      const w = (needle: string): number | undefined => parseWeights(sent).find((g) => g.start <= sent.indexOf(needle) && sent.indexOf(needle) < g.end)?.weight
      expect(w(emo)).toBeCloseTo(1.1)
      expect(w('blush')).toBe(1)
      s = press(s.text, s.a, s.b, 1)
      expect(s.text).toBe(`1girl, 1.2::${emo}::, blush`)
    }
  })

  it('stepping the tag at the caret never changes the weight of another tag', () => {
    let seed = 5
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const pick = <T,>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]
    const name = (i: number): string => `q${String.fromCharCode(97 + (i % 26))}${i >= 26 ? String.fromCharCode(97 + Math.floor(i / 26)) : ''}`
    const weights = (sent: string): Map<string, number> => {
      const segs = parseWeights(sent)
      return new Map([...sent.matchAll(/\bq[a-z]+\b/g)].map((m) => [m[0], segs.find((g) => g.start <= m.index && m.index < g.end)?.weight ?? 1]))
    }
    for (let n = 0; n < 300; n++) {
      let k = 0
      const list = (depth: number): string =>
        Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => {
          const r = rnd()
          if (depth < 2 && r < 0.25) return pick([`1.2::${list(depth + 1)}::`, `0.8::${list(depth + 1)}::`, `{${list(depth + 1)}}`, `[${list(depth + 1)}]`])
          return r < 0.4 ? pick([';)', ':)', '>:)', ':]', '>:(']) : name(k++)
        }).join(pick([', ', ',']))
      const text = list(0)
      const before = weights(text)
      for (let c = 0; c <= text.length; c++) {
        for (const dir of [1, -1] as const) {
          const t = weighTarget(text, c, c)
          if (!t || !('info' in t)) continue
          const r = adjustEmphasis(text, t.start, t.end, dir)
          if (!r) continue
          // 바뀐 것은 다룬 글자(묶음 안에서 괄호째 넓힌 것 포함)뿐
          const stepped = new Set([...r.text.slice(r.start, r.end).matchAll(/\bq[a-z]+\b/g)].map((m) => m[0]))
          for (const [tag, w] of weights(r.text)) if (!stepped.has(tag)) expect(w, `${text} @${c} → ${r.text}: ${tag}`).toBeCloseTo(before.get(tag)!, 9)
        }
      }
    }
  })

  it('after turning a tag back on, its weight buttons come back', () => {
    const t = 'a, smile, b'
    const off = toggleDisabled(t, 4, 4)!
    expect(weighTarget(off.text, off.end - 2, off.end - 2)).toBeNull()
    const on = toggleDisabled(off.text, off.end - 2, off.end - 2)!
    expect(on.text).toBe(t)
    expect(target(on.text, on.end).info.kind).toBeNull()
  })
})

describe('할 수 없는 곳은 까닭을 보인다', () => {
  it('# comment lines', () => {
    expect(weighTarget('# 메모\na', 3, 3)).toEqual({ reason: WEIGH_REASON.comment })
    expect(weighTarget('# 메모\na', 0, 4)).toEqual({ reason: WEIGH_REASON.comment })
    // 막 친 "#" 하나에는 알리지 않는다
    expect(weighTarget('a\n#', 3, 3)).toBeNull()
  })

  it('disabled parts: a selection says why, a caret on an off tag shows nothing (켜기 says it)', () => {
    const t = 'a, /*b*/, c'
    expect(weighTarget(t, 0, t.length)).toEqual({ reason: WEIGH_REASON.off })
    expect(weighTarget(t, 4, 5)).toEqual({ reason: WEIGH_REASON.off })
    expect(weighTarget(t, 5, 5)).toBeNull()
    expect(t.slice(target(t, 10).start, target(t, 10).end)).toBe('c')
  })

  it('a selection crossing a group edge', () => {
    const t = '1.2::a, b::, c'
    expect(weighTarget(t, at(t, 'b'), t.length)).toEqual({ reason: WEIGH_REASON.mixed })
  })

  it('a selection on just the syntax of one group means that group', () => {
    const t = 'x, 1.1::smile::, y'
    // "smile::" (long-press often takes the closer), "1.1", "1.1::smile"
    for (const [a, b] of [
      [at(t, 'smile'), at(t, '::,') + 2],
      [at(t, '1.1'), at(t, '1.1') + 3],
      [at(t, '1.1'), at(t, 'smile') + 5]
    ]) {
      const r = target(t, a, b)
      expect(r.info.kind).toBe('numeric')
      expect(adjustEmphasis(t, r.start, r.end, 1)!.text).toBe('x, 1.2::smile::, y')
    }
  })

  it('the weight still sends right after stepping a caret tag next to an off one', () => {
    const t = 'a, /*b*/, c'
    const r = target(t, 10)
    const next = adjustEmphasis(t, r.start, r.end, 1)!
    expect(removeComments(next.text)).toBe('a, 1.1::c::')
  })
})
