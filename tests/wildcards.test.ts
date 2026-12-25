import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { adjustEmphasis } from '../src/nai/emphasis'
import { processWildcards, type FragmentSource } from '../src/nai/fragments'
import { SLASH_TAGS } from '../src/nai/slash-tags'

const none: FragmentSource = { getLines: () => null }

/** rng를 0부터 1 가까이까지 바꿔 가며 나올 수 있는 결과 전부 */
function outcomes(prompt: string, source: FragmentSource = none): string[] {
  const out = new Set<string>()
  for (let i = 0; i < 12; i++) out.add(processWildcards(prompt, source, () => i / 12))
  return [...out].sort()
}

describe('slash wildcards keep real tags', () => {
  it('leaves tags from the autocomplete tables as they are', () => {
    for (const p of [
      '2boys, male/male, yaoi',
      'male/female',
      'fate/zero, 22/7',
      'FATE/ZERO',
      'artist:mel/a',
      'cu chulainn (fate/stay night)',
      'cu_chulainn_(fate/stay_night)',
      'jack the ripper (fate/apocrypha), shampoo (ranma 1/2)',
      '1.2::male/male::, {fate/zero}',
      '1boy, (fate/zero)',
      '\\m/, :/'
    ]) {
      expect(outcomes(p)).toEqual([p])
    }
  })

  it('does not treat a qualifier after a word as a wildcard', () => {
    expect(outcomes('saber (made/up)')).toEqual(['saber (made/up)'])
    expect(outcomes('saber_(made/up)')).toEqual(['saber_(made/up)'])
  })

  it('still picks from slash alternatives that are not tags', () => {
    expect(outcomes('1girl, red/blue, smile')).toEqual(['1girl, blue, smile', '1girl, red, smile'])
    expect(outcomes('red_hair/blue_hair')).toEqual(['blue_hair', 'red_hair'])
    expect(outcomes('1girl, (red hair, ribbon/blue hair), smile')).toEqual([
      '1girl, blue hair, smile',
      '1girl, red hair, ribbon, smile'
    ])
    expect(outcomes('{(a/b)}')).toEqual(['{a}', '{b}'])
  })

  it('reads \\/ as a slash that is not split, and keeps identical options', () => {
    expect(outcomes('foo\\/bar, smile')).toEqual(['foo/bar, smile'])
    expect(outcomes('a\\/b/c')).toEqual(['a/b', 'c'])
    expect(outcomes('(x\\/y)')).toEqual(['(x/y)'])
    expect(outcomes('abc/abc')).toEqual(['abc/abc'])
  })

  it('matches the slash tags in the autocomplete tables', () => {
    const names = new Set<string>()
    for (const source of ['danbooru', 'e621']) {
      for (const line of readFileSync(`public/tags/${source}.tsv`, 'utf-8').split('\n')) {
        const name = line.split('\t')[0]
        if (name.includes('/')) names.add(name)
      }
    }
    // 다르면: python3 scripts/build-tags.py --slash-only
    expect([...SLASH_TAGS].sort()).toEqual([...names].sort())
  })
})

describe('slash wildcards inside weights', () => {
  it('splits only the tag inside weight and brace syntax', () => {
    expect(outcomes('1boy, 1.1::red/blue::, smile')).toEqual(['1boy, 1.1::blue::, smile', '1boy, 1.1::red::, smile'])
    expect(outcomes('{red/blue}')).toEqual(['{blue}', '{red}'])
    expect(outcomes('[[red/blue]]')).toEqual(['[[blue]]', '[[red]]'])
    expect(outcomes('1.2::a, b/c::')).toEqual(['1.2::a, b::', '1.2::a, c::'])
    expect(outcomes('1.1::red/blue')).toEqual(['1.1::blue', '1.1::red'])
    expect(outcomes('1girl, (1.2::red hair/blue hair::), smile')).toEqual([
      '1girl, 1.2::blue hair::, smile',
      '1girl, 1.2::red hair::, smile'
    ])
  })

  it('keeps alternatives that are weighted on their own', () => {
    expect(outcomes('1.1::red::/blue')).toEqual(['1.1::red::', 'blue'])
    expect(outcomes('{red}/[blue]')).toEqual(['[blue]', '{red}'])
  })

  it('leaves a wildcard as written when splitting would break a weight', () => {
    expect(outcomes('(black, 1.1::red/::blue hair)')).toEqual(['(black, 1.1::red/::blue hair)'])
  })

  it('never sends half a weight after emphasizing a whole slash wildcard', () => {
    for (const text of ['1boy, red/blue, smile', 'short_hair/long_hair, smile']) {
      const tag = text.split(', ').find((t) => t.includes('/'))!
      const at = text.indexOf(tag)
      const r = adjustEmphasis(text, at, at + tag.length, 1)!
      for (const out of outcomes(r.text)) {
        expect(out).toMatch(/1\.1::[^/:]+::/)
        expect(out.split('::').length).toBe(3)
      }
    }
  })
})

describe('inline wildcards with an empty option', () => {
  it('treats an empty option as nothing and drops its comma', () => {
    expect(outcomes('1boy, <glasses|>, smile')).toEqual(['1boy, glasses, smile', '1boy, smile'])
    expect(outcomes('<|glasses>, smile')).toEqual(['glasses, smile', 'smile'])
    expect(outcomes('smile, <glasses|>')).toEqual(['smile', 'smile, glasses'])
    expect(outcomes('smile,\n<hat|>, beach')).toEqual(['smile, \nbeach', 'smile, \nhat, beach'])
    expect(outcomes('red <big|> hat')).toEqual(['red big hat', 'red hat'])
  })

  it('works inside fragments and keeps an all-empty reference', () => {
    const source: FragmentSource = { getLines: (p) => (p === 'acc' ? ['<hat|>'] : null) }
    expect(outcomes('1girl, <acc>, smile', source)).toEqual(['1girl, hat, smile', '1girl, smile'])
    expect(outcomes('<|>, smile')).toEqual(['<|>, smile'])
  })
})
