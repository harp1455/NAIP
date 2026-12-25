/**
 * 프롬프트 끄기(/* *\/)와 쉼표 — 끈 태그의 쉼표가 보내지지도, 남은 것처럼 보이지도 않는다.
 * 보낼 문장(removeComments)과 편집기가 꺼진 것으로 칠하는 곳(offRanges)이 늘 같은 글자를 뺀다.
 * 묶음 문법(N::…::, {}, [], ())은 끄기가 반쪽만 가져가지 않는다.
 */
import { describe, expect, it } from 'vitest'
import { disabledSpans, enableAll, offRanges, tagAt, toggleDisabled } from '../src/nai/disabled'
import { removeComments } from '../src/nai/presets'
import { highlightRanges, parseWeights } from '../src/nai/weights'
import { buildGenerateImagePayload, sentCharacters } from '../src/nai/payload'
import { joinPromptParts } from '../src/nai/cast'
import { mergePromptParts } from '../src/stores/prompt'
import type { GenerationRequest } from '../src/nai/types'

/** 편집기에 보이는 글자 — 꺼진 것으로 칠한 곳과 # 줄을 뺀 것 (removeComments처럼 # 줄을 먼저 빼고 잇는다) */
function visible(text: string): string {
  const off = offRanges(text)
  const isOff = (i: number): boolean => off.some((s) => s.start <= i && i < s.end)
  let out = ''
  let offset = 0
  let prevEnd = -1
  for (const line of text.split('\n')) {
    if (!line.trimStart().startsWith('#')) {
      if (prevEnd >= 0 && !isOff(prevEnd)) out += '\n'
      for (let i = 0; i < line.length; i++) if (!isOff(offset + i)) out += line[i]
      prevEnd = offset + line.length
    }
    offset += line.length + 1
  }
  return out
}

/** 꺼진 것으로 칠한 글자들 */
const struck = (text: string): string[] => offRanges(text).map((s) => text.slice(s.start, s.end))

/** 쉼표 칸 하나가 비었거나(", ,") 맨 앞이 쉼표 */
const strayComma = (sent: string): boolean => /,[ \t]*,/.test(sent) || /^\s*,/.test(sent) || /\n[ \t]*,/.test(sent)

const lists: string[][][] = [
  [['a', 'b', 'c']],
  [['1girl', 'red hair', 'blue eyes', 'smile']],
  [['solo']],
  [['a', 'b'], ['c', 'd']],
  [['a', 'b', 'c'], ['d'], ['e', 'f']],
  [['<hair>', 'smile', '<*pose>']],
  [['{a}', '[b]', '1.2::c::', 'd']],
  [['artist:foo', 'artist:bar', 'masterpiece']]
]

describe('끄기 — 태그마다, 여러 배치', () => {
  const styles: { name: string; sep: string; lineEnd: string }[] = [
    { name: '", "', sep: ', ', lineEnd: '' },
    { name: '","', sep: ',', lineEnd: '' },
    { name: '" , "', sep: ' , ', lineEnd: '' },
    { name: '줄 끝 쉼표', sep: ', ', lineEnd: ',' }
  ]
  for (const style of styles)
    for (const lines of lists) {
      const text = lines.map((tags) => tags.join(style.sep) + style.lineEnd).join('\n')
      it(`${style.name}: ${JSON.stringify(text)}`, () => {
        let offset = 0
        lines.forEach((tags, li) => {
          let col = 0
          tags.forEach((tag, ti) => {
            const at = offset + col
            for (const caret of [at, at + Math.floor(tag.length / 2), at + tag.length]) {
              const r = toggleDisabled(text, caret, caret)!
              expect(r, `caret ${caret}`).not.toBeNull()
              expect(r.disabled).toBe(true)
              expect(r.text.slice(r.start, r.end)).toBe(`/*${tag}*/`)
              const sent = removeComments(r.text)
              // 보내는 것: 그 태그만 빠지고, 빈 칸·앞 쉼표가 없다
              const want = lines
                .map((t, i) => {
                  const kept = t.filter((_, j) => !(i === li && j === ti))
                  return kept.length ? kept.join(style.sep) + style.lineEnd : ''
                })
                .join('\n')
              const norm = (s: string): string => s.replace(/^\n+/, '').replace(/[\s,]+$/, '')
              expect(norm(sent)).toBe(norm(want))
              expect(strayComma(sent)).toBe(false)
              // 보이는 것: 꺼진 것으로 칠하지 않은 글자가 곧 보내는 글자 — 쉼표만 남아 보이지 않는다
              expect(visible(r.text)).toBe(sent)
              // 다시 누르면(커서는 감싼 범위 안) 그대로, 모두 켜기도 그대로
              expect(toggleDisabled(r.text, r.end - 2, r.end - 2)!.text).toBe(text)
              expect(enableAll(r.text)).toBe(text)
            }
            col += tag.length + style.sep.length
          })
          offset += tags.join(style.sep).length + style.lineEnd.length + 1
        })
      })
    }

  it('strikes the comma that goes with the tag (the one after it, or before the last one)', () => {
    expect(struck('a, /*b*/, c')).toEqual(['/*b*/, '])
    expect(struck('a, b, /*c*/')).toEqual([', /*c*/'])
    expect(struck('/*a*/, b')).toEqual(['/*a*/, '])
    expect(struck('a, /*b*/\nc')).toEqual([', /*b*/'])
    // 줄 끝 쉼표는 다음 줄과 나누는 것이라 남긴다 (보내는 것도 "a,\nc")
    expect(struck('a, /*b*/,\nc')).toEqual([', /*b*/'])
    expect(removeComments('a, /*b*/,\nc')).toBe('a,\nc')
    expect(struck('a,/*b*/,c')).toEqual(['/*b*/,'])
  })

  it('two neighbouring tags off, and a tag next to one already off', () => {
    const t = 'a, b, c, d'
    const one = toggleDisabled(t, 3, 3)!.text
    expect(one).toBe('a, /*b*/, c, d')
    const two = toggleDisabled(one, one.indexOf('c'), one.indexOf('c'))!.text
    expect(two).toBe('a, /*b*/, /*c*/, d')
    expect(removeComments(two)).toBe('a, d')
    expect(visible(two)).toBe('a, d')
    // 맨 끝 두 개
    const tail = toggleDisabled(toggleDisabled('a, b, c', 3, 3)!.text, 10, 10)!.text
    expect(tail).toBe('a, /*b*/, /*c*/')
    expect(removeComments(tail)).toBe('a')
    expect(visible(tail)).toBe('a')
    expect(struck(tail).join('')).toBe(', /*b*/, /*c*/')
    // 맨 앞 두 개
    const head = toggleDisabled(toggleDisabled('a, b, c', 0, 0)!.text, 8, 8)!.text
    expect(head).toBe('/*a*/, /*b*/, c')
    expect(visible(head)).toBe('c')
    // 하나씩 다시 켜면 원래대로
    const back = toggleDisabled(two, two.indexOf('/*c') + 3, two.indexOf('/*c') + 3)!.text
    expect(back).toBe(one)
    expect(enableAll(two)).toBe(t)
  })

  it('# comment lines and multi-line fields', () => {
    const t = '# 작가 메모\nartist:foo, red hair,\n# 표정\nsmile, blush'
    const r = toggleDisabled(t, t.indexOf('red'), t.indexOf('red'))!
    expect(r.text).toBe('# 작가 메모\nartist:foo, /*red hair*/,\n# 표정\nsmile, blush')
    expect(removeComments(r.text)).toBe('artist:foo,\nsmile, blush')
    expect(visible(r.text)).toBe(removeComments(r.text))
    // 주석 줄 위의 커서·고른 글자는 끄지 않는다 (이미 보내지 않고, 감싸면 다시 켤 수 없다)
    expect(toggleDisabled(t, 3, 3)).toBeNull()
    expect(toggleDisabled(t, 2, 6)).toBeNull()
    // 줄 전체를 끄기
    const line = toggleDisabled('a, b\nc, d\ne', 5, 9)!.text
    expect(line).toBe('a, b\n/*c, d*/\ne')
    expect(removeComments(line)).toBe('a, b\n\ne')
    expect(visible(line)).toBe('a, b\n\ne')
  })

  it('the negative field and character prompts send no stray comma', () => {
    const req: GenerationRequest = {
      prompt: 'a, /*b*/, c',
      negativePrompt: 'lowres, /*bad hands*/',
      model: 'nai-diffusion-4-5-full',
      width: 832,
      height: 1216,
      steps: 28,
      cfgScale: 5,
      cfgRescale: 0,
      sampler: 'k_euler_ancestral',
      noiseSchedule: 'karras',
      seed: 1,
      variety: false,
      qualityToggle: false,
      // UC 프리셋 없음
      ucPreset: 2,
      characterPrompts: [{ prompt: 'girl, /*hat*/, smile', negativePrompt: '/*x*/, y', enabled: true }],
      useCoords: false
    }
    const p = buildGenerateImagePayload(req)
    expect(p.input).toBe('a, c')
    expect(p.parameters.negative_prompt).toBe('lowres')
    expect(sentCharacters(req).map((c) => [c.prompt, c.negativePrompt])).toEqual([['girl, smile', 'y']])
    // 칸을 잇는 곳들 (메인 고정·가변·디테일, 캐릭터 캡션)
    expect(mergePromptParts({ base: 'a, /*b*/', additional: '/*c*/, d', detail: '' })).toBe('a, d')
    expect(joinPromptParts(['girl, /*hat*/', 'smile'])).toBe('girl, smile')
  })
})

describe('끄기와 묶음 문법 — 닫는 ::·} 를 함께 가져가지 않는다', () => {
  const off = (t: string, needle: string): string => {
    const at = t.indexOf(needle) + 1
    return toggleDisabled(t, at, at)!.text
  }
  /** 보낸 문장에서 그 글자의 가중치 */
  const weightOf = (sent: string, needle: string): number | undefined => {
    const i = sent.indexOf(needle)
    return parseWeights(sent).find((s) => s.start <= i && i < s.end)?.weight
  }

  it('turns off only the tag inside a numeric group', () => {
    expect(off('1.2::a, b::, c', 'b')).toBe('1.2::a, /*b*/::, c')
    expect(removeComments('1.2::a, /*b*/::, c')).toBe('1.2::a::, c')
    expect(off('1.2::a, b::, c', 'a')).toBe('1.2::/*a*/, b::, c')
    expect(removeComments('1.2::/*a*/, b::, c')).toBe('1.2::b::, c')
    const t = '1.1::muscular male, large pectorals::, smile, gym'
    const sent = removeComments(off(t, 'large'))
    expect(sent).toBe('1.1::muscular male::, smile, gym')
    expect(weightOf(sent, 'smile')).toBe(1)
    expect(weightOf(sent, 'gym')).toBe(1)
    expect(weightOf(sent, 'muscular')).toBeCloseTo(1.1)
  })

  it('turns off only the tag inside braces, brackets and parenthesis wildcards', () => {
    expect(removeComments(off('{a, b}, c', 'b'))).toBe('{a}, c')
    expect(removeComments(off('{a, b}, c', 'a'))).toBe('{b}, c')
    expect(removeComments(off('[a, b], c', 'a'))).toBe('[b], c')
    expect(removeComments(off('{{a, b}}, c', 'b'))).toBe('{{a}}, c')
    expect(removeComments(off('(black, red/blue hair), c', 'black'))).toBe('(red/blue hair), c')
    expect(weightOf(removeComments(off('{a, b}, c', 'b')), 'c')).toBe(1)
  })

  it('a whole weighted tag is turned off whole', () => {
    expect(off('a, 1.2::b::, c', 'b')).toBe('a, /*1.2::b::*/, c')
    expect(off('a, {b}, c', 'b')).toBe('a, /*{b}*/, c')
    expect(off('a, [[b]], c', 'b')).toBe('a, /*[[b]]*/, c')
    expect(off('1.2::a, 1.5::b::, c::', 'b')).toBe('1.2::a, /*1.5::b::*/, c::')
  })

  it('a selection that takes a stray closer or opener leaves it out', () => {
    const t = '1.2::a, b::, c'
    expect(toggleDisabled(t, t.indexOf('b'), t.indexOf('b') + 3)!.text).toBe('1.2::a, /*b*/::, c')
    expect(toggleDisabled(t, 0, t.indexOf(','))!.text).toBe('1.2::/*a*/, b::, c')
    // 짝이 맞는 것은 그대로 감싼다
    expect(toggleDisabled('a, {b}, c', 3, 6)!.text).toBe('a, /*{b}*/, c')
  })

  it('a group emptied by turning off what is inside goes too', () => {
    expect(removeComments('a, {/*b*/}, c')).toBe('a, c')
    expect(removeComments('a, 1.2::/*b*/::, c')).toBe('a, c')
    expect(removeComments('1.2::/*b*/::, c')).toBe('c')
    expect(removeComments('a, [{/*b*/}]')).toBe('a')
    expect(struck('a, {/*b*/}, c')).toEqual(['{/*b*/}, '])
  })

  it('tagAt never returns just syntax', () => {
    expect(tagAt('1.2::a, ::', 9)).toBeNull()
    expect(tagAt('{a, }', 4)).toBeNull()
    const t = '1.2::a, b::'
    const r = tagAt(t, t.length)!
    expect(t.slice(r.start, r.end)).toBe('b')
  })
})

describe('끄기 — 무작위 배치 (결정적)', () => {
  it('sent text and struck text always agree, with no stray commas or empty groups', () => {
    let seed = 7
    const rnd = (): number => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)]
    const TAGS = ['a', 'red hair', '{x}', '[y]', '1.2::w::', '<frag>', 'artist:foo', '(b/c)']
    for (let n = 0; n < 1500; n++) {
      const lines: string[] = []
      for (let l = 0, count = 1 + Math.floor(rnd() * 3); l < count; l++) {
        if (rnd() < 0.15) {
          lines.push(`# 메모 ${l}`)
          continue
        }
        const tags = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(TAGS))
        let line = tags.join(pick([', ', ',', ' , ']))
        if (rnd() < 0.3) line = `1.1::${line}::`
        else if (rnd() < 0.2) line = `{${line}}`
        if (rnd() < 0.3) line += ','
        lines.push(line)
      }
      const text = lines.join('\n')
      let cur = text
      for (let s = 0, steps = 1 + Math.floor(rnd() * 3); s < steps; s++) {
        const at = Math.floor(rnd() * (cur.length + 1))
        const r = toggleDisabled(cur, at, at)
        if (r) cur = r.text
      }
      const sent = removeComments(cur)
      const before = removeComments(text)
      expect(visible(cur), cur).toBe(sent)
      if (!/,[ \t]*,/.test(before)) expect(/,[ \t]*,/.test(sent), cur).toBe(false)
      expect(/(^|\n)[ \t]*,/.test(sent), cur).toBe(false)
      expect(/\{\s*\}|\[\s*\]|(^|[^\w.])\d+(\.\d+)?::\s*::/.test(sent), cur).toBe(false)
      if (!/[{[(][ \t]*,|,[ \t]*[}\])]/.test(before)) expect(/[{[(][ \t]*,|,[ \t]*[}\])]/.test(sent), cur).toBe(false)
      // 하나씩 다시 켜면 원래 글
      let back = cur
      for (let g = 0; g < 10 && disabledSpans(back).length; g++) {
        const s = disabledSpans(back)[0]
        back = toggleDisabled(back, s.start + 1, s.start + 1)!.text
      }
      expect(back).toBe(text)
      expect(enableAll(cur)).toBe(text)
    }
  })

  it('the editor marks the same characters as off', () => {
    const t = 'a, /*b*/, c'
    expect(highlightRanges(t).filter((r) => r.kind === 'off').map((r) => t.slice(r.start, r.end))).toEqual(['/*b*/, '])
  })
})
