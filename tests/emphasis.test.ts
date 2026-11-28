import { describe, expect, it } from 'vitest'
import { adjustEmphasis, detectEmphasis, formatWeight, trimSelection } from '../src/nai/emphasis'
import { parseWeights } from '../src/nai/weights'

/** text에서 needle을 골라 한 번 바꾼다 */
function apply(text: string, needle: string, dir: 1 | -1): { text: string; selected: string; weight: number } | null {
  const i = text.indexOf(needle)
  const r = adjustEmphasis(text, i, i + needle.length, dir)
  return r ? { text: r.text, selected: r.text.slice(r.start, r.end), weight: r.weight } : null
}

/** 같은 고른 글자로 여러 번 누른다 (결과의 고른 범위를 다음에 그대로 쓴다) */
function press(text: string, needle: string, dirs: (1 | -1)[]): string {
  let i = text.indexOf(needle)
  let start = i
  let end = i + needle.length
  for (const d of dirs) {
    const r = adjustEmphasis(text, start, end, d)
    if (!r) continue
    text = r.text
    start = r.start
    end = r.end
  }
  return text
}

describe('emphasis', () => {
  it('wraps plain text with a numeric weight', () => {
    expect(apply('1girl, blue hair, smile', 'blue hair', 1)).toEqual({ text: '1girl, 1.1::blue hair::, smile', selected: 'blue hair', weight: 1.1 })
    expect(apply('1girl, blue hair, smile', 'blue hair', -1)).toEqual({ text: '1girl, 0.9::blue hair::, smile', selected: 'blue hair', weight: 0.9 })
  })

  it('ignores spaces and commas at the edges of the selection', () => {
    const r = apply('1girl, blue hair, smile', ' blue hair, ', 1)
    expect(r?.text).toBe('1girl, 1.1::blue hair::, smile')
    expect(trimSelection(' , ', 0, 3)).toBeNull()
    expect(adjustEmphasis('a, , b', 1, 4, 1)).toBeNull()
  })

  it('steps an existing numeric weight and unwraps at 1', () => {
    expect(press('1girl, blue hair, smile', 'blue hair', [1, 1])).toBe('1girl, 1.2::blue hair::, smile')
    expect(press('1girl, blue hair, smile', 'blue hair', [1, 1, -1, -1])).toBe('1girl, blue hair, smile')
    expect(press('1girl, blue hair, smile', 'blue hair', [-1, -1, -1])).toBe('1girl, 0.7::blue hair::, smile')
    // 감싼 것까지 통째로 골라도 같다
    expect(apply('a, 1.5::rain, night::, b', '1.5::rain, night::', 1)?.text).toBe('a, 1.6::rain, night::, b')
    expect(apply('a, 1.5::rain, night::, b', '1.5::rain, night::', 1)?.selected).toBe('rain, night')
    expect(apply('a, 1.1::rain::, b', 'rain', -1)).toEqual({ text: 'a, rain, b', selected: 'rain', weight: 1 })
  })

  it('keeps the spaces inside an existing wrapper', () => {
    expect(apply('1.5::rain, night ::', 'rain, night', 1)?.text).toBe('1.6::rain, night ::')
    expect(apply('x, 2:: rain::', 'rain', -1)?.text).toBe('x, 1.9:: rain::')
  })

  it('clamps weights and reports no-ops', () => {
    expect(press('a', 'a', Array(20).fill(-1))).toBe('0.1::a::')
    expect(apply('0.1::a::', 'a', -1)).toBeNull()
    expect(apply('5::a::', 'a', 1)).toBeNull()
    // 음수 가중치(지우기)도 0.1씩
    expect(apply('-1::hat::', 'hat', 1)?.text).toBe('-0.9::hat::')
  })

  it('does not take a number that is part of another word as a weight', () => {
    expect(detectEmphasis('ab1.2::x::', 7, 8)?.kind).toBe(null)
    expect(apply('2girls, smile', 'smile', 1)?.text).toBe('2girls, 1.1::smile::')
  })

  it('adds or removes brace layers when the text already uses {} or []', () => {
    expect(apply('a, {blue hair}, b', 'blue hair', 1)).toEqual({ text: 'a, {{blue hair}}, b', selected: 'blue hair', weight: 1.05 ** 2 })
    expect(apply('a, {blue hair}, b', '{blue hair}', -1)?.text).toBe('a, blue hair, b')
    expect(apply('a, [[blue hair]], b', 'blue hair', 1)?.text).toBe('a, [blue hair], b')
    expect(apply('a, [blue hair], b', '[blue hair]', -1)?.text).toBe('a, [[blue hair]], b')
    // 안쪽과 바깥 겹을 함께 센다
    expect(detectEmphasis('{{x}}', 1, 4)).toMatchObject({ kind: 'brace', value: 2, innerStart: 2, innerEnd: 3 })
  })

  it('does not peel braces that are not one pair', () => {
    const text = '{a} and {b}'
    expect(detectEmphasis(text, 0, text.length)?.kind).toBe(null)
    expect(apply(text, text, 1)?.text).toBe('1.1::{a} and {b}::')
  })

  it('produces text the weight parser reads with the expected weight', () => {
    const t = press('1girl, blue hair, smile', 'blue hair', [1, 1, 1])
    const seg = parseWeights(t).find((s) => t.slice(s.start, s.end).includes('blue hair'))
    expect(seg?.weight).toBeCloseTo(1.3)
  })

  it('formats weights', () => {
    expect(formatWeight(1.1)).toBe('1.1')
    expect(formatWeight(0.95)).toBe('0.95')
    expect(formatWeight(2)).toBe('2')
    expect(formatWeight(1.1 + 0.1 + 0.1)).toBe('1.3')
  })
})
