import { describe, expect, it } from 'vitest'
import { disabledSpans, dropDisabledLines, enableAll, stripDisabled, toggleDisabled } from '../src/nai/disabled'
import { removeComments } from '../src/nai/presets'
import { highlightRanges } from '../src/nai/weights'
import { mergePromptParts } from '../src/stores/prompt'
import { joinPromptParts } from '../src/nai/cast'
import { joinPrompt } from '../src/project/matrix'
import { parseValueLines } from '../src/project/model'
import { parseItemLines } from '../src/components/CharacterEditor'
import { textExcerpt } from '../src/lib/castSummary'
import { processWildcards } from '../src/nai/fragments'
import { fragmentSourceFrom } from '../src/stores/fragments'

describe('stripDisabled / removeComments', () => {
  it('removes disabled spans and tidies commas', () => {
    expect(removeComments('a, /*b*/, c')).toBe('a, c')
    expect(removeComments('a, /*b*/')).toBe('a')
    expect(removeComments('/*a*/, b')).toBe('b')
    expect(removeComments('/*a, b*/')).toBe('')
    expect(removeComments('a, /*b, */c')).toBe('a, c')
    expect(removeComments('a/*, b*/, c')).toBe('a, c')
    expect(removeComments('red /*big*/ hat')).toBe('red hat')
    expect(removeComments('a /*b*/, c')).toBe('a, c')
    expect(removeComments('/*a*/, /*b*/, c')).toBe('c')
    expect(removeComments('a, /*b*/, /*c*/')).toBe('a')
    expect(removeComments('a,/*b*/,c')).toBe('a,c')
  })

  it('leaves text without markers unchanged (even odd commas the user typed)', () => {
    expect(removeComments('a, , b,')).toBe('a, , b,')
    expect(removeComments('a\n# note\nb')).toBe('a\nb')
  })

  it('spans can cross lines; nested markers close at the first */', () => {
    expect(removeComments('a,\n/*b,\nc*/\nd')).toBe('a,\n\nd')
    expect(stripDisabled('/* a /* b */ c */')).toBe('c */')
  })

  it('treats an unterminated /* as plain text', () => {
    expect(removeComments('a, /*b, c')).toBe('a, /*b, c')
    expect(disabledSpans('a, /*b')).toEqual([])
  })

  it('ignores markers inside # comment lines (comments go first)', () => {
    expect(removeComments('a, b\n# x /* y\nc */ d')).toBe('a, b\nc */ d')
    expect(removeComments('# /*a*/\nb, /*c*/')).toBe('b')
  })

  it('keeps weights, braces and fragments intact', () => {
    expect(removeComments('1.2::smile::, /*{hat}*/, [blush]')).toBe('1.2::smile::, [blush]')
    expect(removeComments('1.2::smile, /*hat*/::')).toBe('1.2::smile::')
    expect(removeComments('<hair>, /*<pose>*/')).toBe('<hair>')
    expect(removeComments('{a|/*b*/}')).toBe('{a|}')
    expect(removeComments('{/*a*/, b}')).toBe('{b}')
    expect(removeComments('2::x, /*y*/::, z')).toBe('2::x::, z')
  })

  it('is idempotent and handles markers joined after removal', () => {
    const once = removeComments('a, /*b*/, c')
    expect(removeComments(once)).toBe(once)
    expect(stripDisabled('x//* y */* z */')).toBe('x')
  })

  it('applies per part in every join', () => {
    expect(mergePromptParts({ base: 'a, /*b*/', additional: '/*c*/', detail: 'd' })).toBe('a, d')
    expect(joinPromptParts(['girl, /*hat*/', '/*x*/', 'smile'])).toBe('girl, smile')
    expect(joinPrompt('a, /*b*/', '/*c*/, d')).toBe('a, d')
  })

  it('strips disabled lines/spans inside fragment content', () => {
    const src = fragmentSourceFrom({
      folders: [],
      fragments: [{ id: 1, name: 'hair', folderId: null, content: '/*red hair*/\nblack hair, /*long*/' } as never]
    })
    expect(processWildcards('<hair>', src, () => 0)).toBe('black hair')
  })
})

describe('toggleDisabled', () => {
  const sel = (text: string, needle: string): [number, number] => {
    const i = text.indexOf(needle)
    return [i, i + needle.length]
  }

  it('disables exactly the selection and re-enables with one more toggle', () => {
    const t = 'girl, red hat, smile'
    const r = toggleDisabled(t, ...sel(t, 'red'))!
    expect(r.text).toBe('girl, /*red*/ hat, smile')
    expect(r.disabled).toBe(true)
    // 커서를 감싼 범위 안에 두고 다시 누르면 켜진다
    const back = toggleDisabled(r.text, r.end - 2, r.end - 2)!
    expect(back.text).toBe(t)
    expect(back.disabled).toBe(false)
    // 범위를 그대로 다시 골라도 켜진다
    expect(toggleDisabled(r.text, r.start, r.end)!.text).toBe(t)
  })

  it('without selection disables the tag under the cursor', () => {
    const t = 'girl, red hat, smile'
    const r = toggleDisabled(t, t.indexOf('hat') + 1, t.indexOf('hat') + 1)!
    expect(r.text).toBe('girl, /*red hat*/, smile')
    expect(removeComments(r.text)).toBe('girl, smile')
    expect(toggleDisabled(t, t.length, t.length)!.text).toBe('girl, red hat, /*smile*/')
    expect(toggleDisabled(t, 0, 0)!.text).toBe('/*girl*/, red hat, smile')
  })

  it('cursor inside or at the edge of a disabled span re-enables it', () => {
    const t = 'a, /*b*/, c'
    expect(toggleDisabled(t, 5, 5)!.text).toBe('a, b, c')
    expect(toggleDisabled(t, 3, 3)!.text).toBe('a, b, c')
    expect(toggleDisabled(t, 8, 8)!.text).toBe('a, b, c')
  })

  it('selection overlapping several spans re-enables all of them', () => {
    const t = '/*a*/, b, /*c*/'
    const r = toggleDisabled(t, 0, t.length)!
    expect(r.text).toBe('a, b, c')
    expect(r.text.slice(r.start, r.end)).toBe('a, b, c')
  })

  it('does nothing on empty tags or # comment lines', () => {
    expect(toggleDisabled('a, , b', 3, 3)).toBeNull()
    expect(toggleDisabled('# note', 3, 3)).toBeNull()
    expect(toggleDisabled('', 0, 0)).toBeNull()
  })

  it('works for hand-typed markers and enableAll', () => {
    expect(enableAll('/*a*/, b, /* c */')).toBe('a, b,  c ')
    expect(toggleDisabled('x, /* y */', 6, 6)!.text).toBe('x,  y ')
  })

  it('highlights disabled spans as off, with the separator that goes with them', () => {
    const t = 'a, /*b*/, c'
    const off = highlightRanges(t).filter((r) => r.kind === 'off')
    expect(off.map((r) => t.slice(r.start, r.end))).toEqual(['/*b*/, '])
  })
})

describe('disabled lines in bulk paste and line ends', () => {
  it('drops whole disabled lines but keeps inline markers', () => {
    expect(dropDisabledLines('/*a: x*/\nb: y, /*z*/')).toBe('b: y, /*z*/')
    expect(dropDisabledLines('a: x\n/*b: y\nc: z*/\nd: w')).toBe('a: x\n\nd: w')
    const items = parseItemLines('/*교복: school uniform*/\n수영복: swimsuit, /*hat*/')
    expect(items.map((i) => [i.label, i.prompt])).toEqual([['수영복', 'swimsuit, /*hat*/']])
    expect(parseValueLines('/*웃음: smile*/\n울음: crying')).toEqual([{ label: '울음', prompt: 'crying' }])
  })
  it('trims the comma left before a line end but keeps the line-end comma the user wrote', () => {
    expect(removeComments('a, /*b*/\nc')).toBe('a\nc')
    expect(removeComments('a, /*b*/,')).toBe('a')
    // "a, b,\nc"에서 b만 지운 것과 같게 — 줄 끝 쉼표는 다음 줄과 나누는 쉼표
    expect(removeComments('a, /*b*/,\nc')).toBe('a,\nc')
    expect(removeComments('a,\n/*b*/,\nc')).toBe('a,\n\nc')
    expect(removeComments('a, /*b*/, c\nd')).toBe('a, c\nd')
  })
  it('summary excerpt hides disabled parts', () => {
    expect(textExcerpt('a, /*b*/, c')).toBe('a, c')
  })
})
