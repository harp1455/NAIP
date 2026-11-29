import { describe, expect, it } from 'vitest'
import { adjustEmphasis, detectEmphasis, formatWeight, numericGroups, trimSelection, widenToReferences, widenToWords } from '../src/nai/emphasis'
import { parseWeights } from '../src/nai/weights'
import { processWildcards } from '../src/nai/fragments'

/** text에서 needle을 골라 한 번 바꾼다 */
function apply(text: string, needle: string, dir: 1 | -1): { text: string; selected: string; weight: number } | null {
  const i = text.indexOf(needle)
  const r = adjustEmphasis(text, i, i + needle.length, dir)
  return r ? { text: r.text, selected: r.text.slice(r.start, r.end), weight: r.weight } : null
}

/** NAIP 가중치 하이라이트가 읽는 needle 첫 글자의 가중치 */
function weightAt(text: string, needle: string): number | undefined {
  const i = text.indexOf(needle)
  return parseWeights(text).find((s) => s.start <= i && i < s.end)?.weight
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

  it('splits a multi-tag numeric group instead of nesting a new weight inside it', () => {
    // 묶음 안의 태그 하나 — 묶음 가중치에서 0.1 올리고 내린다 (예전에는 1.1:: 로 다시 감싸 오히려 약해졌다)
    // [프롬프트, 고를 태그, 방향, 결과, 바뀐 가중치, 그대로여야 할 다른 태그]
    const cases: [string, string, 1 | -1, string, number, string[]][] = [
      ['1.3::smile, blush::, 1girl', 'blush', 1, '1.3::smile::, 1.4::blush::, 1girl', 1.4, ['smile', '1girl']],
      ['1.2::blue hair, long hair::', 'long hair', 1, '1.2::blue hair::, 1.3::long hair::', 1.3, ['blue hair']],
      ['0.7::blush, sweat::', 'sweat', -1, '0.7::blush::, 0.6::sweat::', 0.6, ['blush']],
      ['1.2::a girl, smiling::, rain', 'a girl', 1, '1.3::a girl::, 1.2::smiling::, rain', 1.3, ['smiling', 'rain']],
      ['x, 1.2::a, b, c::, y', 'b', -1, 'x, 1.2::a::, 1.1::b::, 1.2::c::, y', 1.1, ['x', 'a', 'c', 'y']],
      ['1.1::a, b::', 'a', -1, 'a, 1.1::b::', 1, ['b']]
    ]
    for (const [text, needle, dir, out, weight, others] of cases) {
      const before = weightAt(text, needle)!
      const r = apply(text, needle, dir)
      expect(r?.text).toBe(out)
      expect(r?.selected).toBe(needle)
      expect(r?.weight).toBe(weight)
      expect(r!.text).not.toContain('::::')
      // 가중치 하이라이트로 읽어도 강조는 세지고 약화는 약해진다
      const after = weightAt(r!.text, needle)!
      expect(after).toBeCloseTo(weight)
      expect(dir > 0 ? after > before : after < before).toBe(true)
      // 남은 태그는 원래 가중치 그대로
      for (const other of others) expect(weightAt(r!.text, other)).toBeCloseTo(weightAt(text, other)!)
    }
  })

  it('shows the group weight for a tag inside a group and keeps stepping it', () => {
    expect(detectEmphasis('1.3::smile, blush::', 12, 17)).toMatchObject({ kind: 'group', weight: 1.3 })
    expect(press('1.3::smile, blush::, 1girl', 'blush', [1, 1])).toBe('1.3::smile::, 1.5::blush::, 1girl')
    // 묶음 가중치로 돌아오면 그 자리의 태그는 따로 감싼 채 남는다 — 1이 되면 벗긴다
    expect(press('1.1::smile, blush::', 'blush', [-1])).toBe('1.1::smile::, blush')
    // 뒤쪽 공백·줄바꿈 구분도 그대로
    expect(apply('1.2:: a,\nb ::', 'b', 1)?.text).toBe('1.2:: a::,\n1.3::b::')
    // 닫지 않은 묶음(글 끝까지)도 나눈다
    expect(apply('1.2::a, b', 'a', 1)?.text).toBe('1.3::a::, 1.2::b')
  })

  it('widens a partial selection inside a group to the whole tag, and to the group when that is all of it', () => {
    const r = apply('1.2::blue hair, smile::', 'blue', 1)
    expect(r?.text).toBe('1.3::blue hair::, 1.2::smile::')
    expect(r?.selected).toBe('blue hair')
    expect(apply('1.2::a girl::', 'girl', 1)).toMatchObject({ text: '1.3::a girl::', selected: 'a girl' })
    // 괄호(조각·와일드카드) 안의 쉼표는 태그 경계가 아니다
    expect(apply('1.2::(red, blue/green), smile::', 'blue', 1)?.text).toBe('1.3::(red, blue/green)::, 1.2::smile::')
    expect(apply('1.2::{a, b}, c::', 'b', 1)?.text).toBe('1.3::{a, b}::, 1.2::c::')
  })

  it('refuses selections that cross a group boundary or hold a group plus more', () => {
    const t = '1.3::smile, blush::, 1girl'
    for (const needle of ['blush::, 1girl', '1.3::smile', '1.3', 'smile, blush::']) {
      const i = t.indexOf(needle)
      expect(detectEmphasis(t, i, i + needle.length)?.kind).toBe('mixed')
      expect(adjustEmphasis(t, i, i + needle.length, 1)).toBeNull()
    }
    const u = 'a, 1.5::b::, c'
    expect(detectEmphasis(u, 0, u.length)?.kind).toBe('mixed')
    // 묶음 통째는 그대로 한 단계
    expect(apply(u, '1.5::b::', 1)?.text).toBe('a, 1.6::b::, c')
  })

  it('handles groups nested inside groups without unwrapping to the outer weight', () => {
    const t = '1.2::a, 1.5::b::, c::'
    expect(apply(t, 'b', 1)?.text).toBe('1.2::a, 1.6::b::, c::')
    // 안쪽 묶음을 1로 벗기면 바깥 1.2가 되므로 1::b:: 로 둔다
    expect(press('1.2::a, 1.1::b::, c::', 'b', [-1])).toBe('1.2::a, 1::b::, c::')
    expect(weightAt(press('1.2::a, 1.1::b::, c::', 'b', [-1]), 'b')).toBe(1)
    expect(apply('1.2::1.5::a::::', '1.5::a::', 1)?.text).toBe('1.2::1.6::a::::')
    expect(numericGroups(t).map((g) => [g.value, g.closed])).toEqual([
      [1.2, true],
      [1.5, true]
    ])
  })

  it('braces inside a numeric group multiply with the group weight', () => {
    expect(detectEmphasis('1.2::{a}, b::', 6, 7)).toMatchObject({ kind: 'brace', value: 1 })
    expect(detectEmphasis('1.2::{a}, b::', 6, 7)?.weight).toBeCloseTo(1.26)
    expect(apply('1.2::{a}, b::', 'a', 1)?.text).toBe('1.2::{{a}}, b::')
  })

  it('treats a fragment reference <…> as one unit so the fragment still resolves', () => {
    // 길게 눌러 고르면 조각 이름 단어만 골라진다 — <*1.1::hair::> 가 되면 조각을 찾지 못해 글자 그대로 NovelAI로 간다
    expect(apply('<*hair>, smile', 'hair', 1)).toEqual({ text: '1.1::<*hair>::, smile', selected: '<*hair>', weight: 1.1 })
    expect(apply('1girl, <hair>', 'ai', -1)).toEqual({ text: '1girl, 0.9::<hair>::', selected: '<hair>', weight: 0.9 })
    expect(apply('<folder/hair>', 'folder', 1)?.text).toBe('1.1::<folder/hair>::')
    expect(apply('<*hair>, smile', '*hair', 1)?.text).toBe('1.1::<*hair>::, smile')
    // 한쪽 끝만 걸쳐도 그 참조 전체로
    expect(apply('<*hair>, smile', 'hair>, smile', 1)?.text).toBe('1.1::<*hair>, smile::')
    // 인라인 랜덤도 한 덩어리 (고른 줄이 그 가중치로)
    expect(apply('<red|blue>', 'blue', 1)?.text).toBe('1.1::<red|blue>::')
    // 다시 누르면 같은 참조가 한 단계 더 / 1로 돌아오면 벗긴다
    expect(press('<*hair>, smile', 'hair', [1, 1])).toBe('1.2::<*hair>::, smile')
    expect(press('<*hair>, smile', 'hair', [1, -1])).toBe('<*hair>, smile')
    // 괄호 겹·숫자 묶음 안에서도 참조 전체를 한 태그로
    expect(apply('{<*hair>}, smile', 'hair', 1)?.text).toBe('{{<*hair>}}, smile')
    expect(apply('1.2::<*hair>, smile::', 'hair', 1)?.text).toBe('1.3::<*hair>::, 1.2::smile::')
    expect(detectEmphasis('1.1::<*hair>::', 7, 11)).toMatchObject({ kind: 'numeric', value: 1.1 })

    // 치환하면 조각 줄이 그 가중치로 나간다
    const source = { getLines: (path: string) => (path === 'hair' ? ['red', 'blue'] : null) }
    expect(processWildcards(apply('<*hair>, smile', 'hair', 1)!.text, source)).toBe('1.1::red::, smile')
  })

  it('leaves selections outside references, and text like >_< that is no reference, as they are', () => {
    expect(widenToReferences('<*hair>, smile', 9, 14)).toEqual({ start: 9, end: 14 })
    expect(widenToReferences('<*hair>, smile', 0, 7)).toEqual({ start: 0, end: 7 })
    expect(widenToReferences('>_<, smile', 1, 2)).toEqual({ start: 1, end: 2 })
    expect(apply('>_<, smile', 'smile', 1)?.text).toBe('>_<, 1.1::smile::')
    expect(apply('<a>, b, <c>', 'b', 1)?.text).toBe('<a>, 1.1::b::, <c>')
  })
  it('widens a selection that starts or ends inside a word, so a digit before it never joins the weight', () => {
    // 예전: '1girl' 의 'girl' → '11.1::girl::' (가중치 11.1, 1girl의 1이 사라짐)
    const cases: [string, string, 1 | -1, string, string][] = [
      ['1girl, solo', 'girl', 1, '1.1::1girl::, solo', '1girl'],
      ['1girl, solo', 'girl', -1, '0.9::1girl::, solo', '1girl'],
      ['2girls, sitting', 'girls', 1, '1.1::2girls::, sitting', '2girls'],
      ['masterpiece, 1990s (style), smile', '990s (style)', 1, 'masterpiece, 1.1::1990s (style)::, smile', '1990s (style)'],
      // 숫자로 끝나면 닫는 :: 앞에 한 칸 — '2024::' 는 새 가중치로 읽힌다
      ['year 2024, smile', '024', 1, 'year 1.1::2024 ::, smile', '2024'],
      ['v1.5, smile', '5', 1, '1.1::v1.5 ::, smile', 'v1.5'],
      // 음수 부호처럼 읽히는 '-' 앞도
      ['o-ring, smile', 'ring', 1, '1.1::o-ring::, smile', 'o-ring'],
      // 뒤쪽만 단어 중간이어도
      ['1girl, solo', '1gi', 1, '1.1::1girl::, solo', '1girl'],
      // 앞 글자가 숫자면 고른 첫 글자가 괄호여도
      ['2(b), c', '(b)', 1, '1.1::2(b)::, c', '2(b)']
    ]
    for (const [text, needle, dir, out, selected] of cases) {
      const r = apply(text, needle, dir)
      expect(r?.text).toBe(out)
      expect(r?.selected).toBe(selected)
      // NAIP 하이라이트·묶음 읽기도 그 단어 전체를 그 가중치로 읽는다 (다른 가중치가 열리지 않는다)
      expect(weightAt(r!.text, selected)).toBeCloseTo(dir > 0 ? 1.1 : 0.9)
      expect(numericGroups(r!.text).map((g) => g.value)).toEqual([dir > 0 ? 1.1 : 0.9])
      // 뒤의 태그는 그대로 보통
      expect(weightAt(r!.text, text.slice(text.lastIndexOf(', ') + 2))).toBe(1)
      // 반대로 누르면 원래 글로 돌아온다
      expect(press(text, needle, [dir, dir === 1 ? -1 : 1])).toBe(text)
    }
    expect(widenToWords('1girl, solo', 1, 5)).toEqual({ start: 0, end: 5 })
    expect(widenToWords('1girl, solo', 7, 11)).toEqual({ start: 7, end: 11 })
    // 숫자로 끝난 묶음은 다시 눌러도 그 묶음 한 단계
    expect(press('year 2024, smile', '2024', [1, 1])).toBe('year 1.2::2024 ::, smile')
  })

  it('splitting a group does not leave a digit right before a closing ::', () => {
    const r = apply('1.2::year 2024, smile::', 'smile', 1)
    expect(r?.text).toBe('1.2::year 2024 ::, 1.3::smile::')
    expect(numericGroups(r!.text).map((g) => g.value)).toEqual([1.2, 1.3])
    expect(weightAt(r!.text, 'year')).toBeCloseTo(1.2)
    expect(weightAt(r!.text, 'smile')).toBeCloseTo(1.3)
  })
  it('any selection of plain tags gives one group the parsers read with the reported weight (fuzz)', () => {
    let seed = 7
    const rnd = (): number => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32)
    const WORDS = ['1girl', '2girls', 'year 2024', 'v1.5', 'o-ring', 'red hair', 'smile', '1990s (style)', 'artist:abc', "jack-o'-lantern"]
    const words = (t: string): string => t.replace(/-?\d+(?:\.\d+)?::/g, '').replace(/::/g, '').replace(/[\s,]+/g, ' ').trim()
    for (let n = 0; n < 3000; n++) {
      const parts = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => WORDS[Math.floor(rnd() * WORDS.length)])
      const text = parts.join(', ')
      const a = Math.floor(rnd() * (text.length + 1))
      const b = Math.floor(rnd() * (text.length + 1))
      const dir = rnd() < 0.5 ? 1 : -1
      const r = adjustEmphasis(text, Math.min(a, b), Math.max(a, b), dir)
      if (!r) continue
      const groups = numericGroups(r.text)
      expect(groups.map((g) => g.value), `${text} [${a},${b}] → ${r.text}`).toEqual([r.weight])
      expect(words(r.text)).toBe(words(text))
      expect(parseWeights(r.text).find((x) => x.start <= r.start && r.start < x.end)?.weight).toBeCloseTo(r.weight)
    }
  })
})
