/// <reference types="node" />
/**
 * 캐릭터 패널의 거르기·찾기 (U13) — 출연 중·전체·폴더 칩과 수, 처음 거르기, 출연 중인 캐릭터를 앞으로,
 * 이름(과 고정 프롬프트)으로 찾기, 맞는 캐릭터가 없을 때, 거르기에 들지 않는 캐릭터도 그대로 고치기.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return m
})

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { reloadDrawer, setDrawer } from '../src/lib/drawer'
import { reloadSections } from '../src/lib/sections'
import { DEFAULT_CAST_OPTIONS, type CastCharacter } from '../src/nai/cast'
import { useCharacters, type CharFolder } from '../src/stores/characters'
import { CastDrawer } from '../src/components/CastDrawer'
import {
  castFilterChips,
  castFilterShows,
  castPanelChips,
  initialCastFilter,
  rememberCastFilter,
  rememberedCastFilter,
  reloadPick,
  rememberPick
} from '../src/components/CastPanel'
import { matchesLibraryQuery } from '../src/components/SlotEditor'

const char = (id: number, name: string, folderId: number | null, base = `${name} base`): CastCharacter => ({
  id,
  name,
  folderId,
  base,
  additional: '',
  detail: '',
  negative: '',
  variations: []
})
const fixed = (id: number, charId: number, enabled = true) => ({
  id,
  mode: 'fixed' as const,
  enabled,
  charId,
  candidates: [],
  center: null,
  chance: 100,
  wrap: true
})

const FOLDERS: CharFolder[] = [
  { id: 1, name: '크랙' },
  { id: 2, name: '바베' },
  { id: 3, name: '투킷' }
]
// 라이브러리 순서: 한서준이 맨 앞, 출연 중인 도윤·강태성은 그 뒤에 섞여 있다
const CHARS: CastCharacter[] = [
  char(3, '한서준', 2),
  char(1, '도윤(GM)', 1),
  char(4, '류진혁', 2),
  char(2, '강태성 — 조직 보스', 1),
  char(5, '차무열', 1),
  char(6, 'Alice', null, 'blonde hair, blue eyes')
]
// 도윤·강태성 출연, 류진혁은 꺼 둔 고정 슬롯 (출연으로 보지 않는다)
const SLOTS = [fixed(11, 1), fixed(12, 2), fixed(13, 4, false)]
const ids = (list: readonly { id: number }[]): number[] => list.map((c) => c.id)
const st = () => useCharacters.getState()

beforeEach(() => {
  mem.clear()
  reloadPick()
  reloadDrawer()
  reloadSections()
  rememberCastFilter(null)
  useCharacters.setState({
    folders: FOLDERS,
    characters: CHARS,
    slots: SLOTS as never,
    options: { ...DEFAULT_CAST_OPTIONS },
    cursors: {},
    castSets: []
  })
})

describe('처음 거르기', () => {
  it('고른 적이 없으면 출연 중인 캐릭터가 있을 때 "출연 중", 없으면 "전체"', () => {
    expect(initialCastFilter(null, CHARS, SLOTS, FOLDERS)).toBe('cast')
    expect(initialCastFilter(null, CHARS, [], FOLDERS)).toBe('all')
    // 꺼 둔 고정 슬롯만 있으면 아무도 출연하지 않는다
    expect(initialCastFilter(null, CHARS, [fixed(13, 4, false)], FOLDERS)).toBe('all')
  })
  it('이번에 고른 거르기를 다시 열 때도 쓴다 — 지운 폴더, 아무도 나오지 않는 "출연 중"이면 처음 규칙대로', () => {
    expect(initialCastFilter('all', CHARS, SLOTS, FOLDERS)).toBe('all')
    expect(initialCastFilter(2, CHARS, SLOTS, FOLDERS)).toBe(2)
    expect(initialCastFilter(3, CHARS, SLOTS, FOLDERS)).toBe(3)
    expect(initialCastFilter(99, CHARS, SLOTS, FOLDERS)).toBe('cast')
    expect(initialCastFilter(99, CHARS, [], FOLDERS)).toBe('all')
    expect(initialCastFilter('cast', CHARS, [], FOLDERS)).toBe('all')
  })
  it('기억은 이번 실행 동안만 (이 기기 저장소에 쓰지 않는다)', () => {
    const before = new Map(mem)
    rememberCastFilter(2)
    expect(rememberedCastFilter()).toBe(2)
    expect(new Map(mem)).toEqual(before)
  })
})

describe('거르기 칩', () => {
  it('출연 중·전체, 그리고 폴더마다 이름과 캐릭터 수 (빈 폴더도)', () => {
    expect(castFilterChips(CHARS, SLOTS, FOLDERS)).toEqual([
      { filter: 'cast', label: '출연 중', count: 2 },
      { filter: 'all', label: '전체', count: 6 },
      { filter: 1, label: '크랙', count: 3 },
      { filter: 2, label: '바베', count: 2 },
      { filter: 3, label: '투킷', count: 0 }
    ])
  })
  it('폴더가 없으면 폴더 칩도 없다', () => {
    expect(castFilterChips(CHARS, SLOTS, []).map((f) => f.label)).toEqual(['출연 중', '전체'])
  })
  it('거르기에 드는 캐릭터', () => {
    expect(castFilterShows('all', CHARS[0], SLOTS)).toBe(true)
    expect(castFilterShows('cast', CHARS[0], SLOTS)).toBe(false)
    expect(castFilterShows('cast', CHARS[1], SLOTS)).toBe(true)
    expect(castFilterShows(2, CHARS[0], SLOTS)).toBe(true)
    expect(castFilterShows(1, CHARS[0], SLOTS)).toBe(false)
  })
})

describe('칩 줄', () => {
  it('출연 중인 캐릭터를 앞으로 모으고, 나머지는 라이브러리 순서 그대로', () => {
    expect(ids(castPanelChips(CHARS, SLOTS, 'all', ''))).toEqual([1, 2, 3, 4, 5, 6])
    expect(ids(castPanelChips(CHARS, SLOTS, 'cast', ''))).toEqual([1, 2])
    expect(ids(castPanelChips(CHARS, SLOTS, 1, ''))).toEqual([1, 2, 5])
    expect(ids(castPanelChips(CHARS, SLOTS, 2, ''))).toEqual([3, 4])
    expect(ids(castPanelChips(CHARS, SLOTS, 3, ''))).toEqual([])
  })
  it('찾는 말이 있으면 거르기와 상관없이 라이브러리 전체에서 이름의 한 부분으로 찾는다 (대소문자 무시)', () => {
    expect(ids(castPanelChips(CHARS, SLOTS, 'cast', '서준'))).toEqual([3])
    expect(ids(castPanelChips(CHARS, SLOTS, 3, '태성'))).toEqual([2])
    expect(ids(castPanelChips(CHARS, SLOTS, 'cast', 'ALICE'))).toEqual([6])
    // 캐릭터 창의 라이브러리 찾기와 같게 고정 프롬프트로도 찾는다
    expect(ids(castPanelChips(CHARS, SLOTS, 'cast', 'Blonde'))).toEqual([6])
    // 찾은 것 안에서도 출연 중인 캐릭터가 앞
    expect(ids(castPanelChips(CHARS, SLOTS, 2, '윤'))).toEqual([1])
    expect(ids(castPanelChips(CHARS, SLOTS, 'all', ' base '))).toEqual([1, 2, 3, 4, 5])
    expect(castPanelChips(CHARS, SLOTS, 'all', '없는 이름')).toEqual([])
    // 빈칸만 치면 거르기대로
    expect(ids(castPanelChips(CHARS, SLOTS, 'cast', '   '))).toEqual([1, 2])
  })
  it('라이브러리 찾기와 패널 찾기는 같은 규칙 하나를 쓴다', () => {
    expect(matchesLibraryQuery({ name: '한서준', base: '' }, '서준')).toBe(true)
    expect(matchesLibraryQuery({ name: 'Alice', base: '' }, ' aLi ')).toBe(true)
    expect(matchesLibraryQuery({ name: '한서준', base: '' }, '도윤')).toBe(false)
    expect(matchesLibraryQuery({ name: '한서준', base: '' }, '')).toBe(true)
  })
})

// 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 폴더·슬롯·캐릭터를 거기에 둔다
function render(): string {
  const init = useCharacters.getInitialState()
  const kept = { slots: init.slots, characters: init.characters, folders: init.folders }
  Object.assign(init, { slots: st().slots, characters: st().characters, folders: st().folders })
  try {
    setDrawer({ open: true, height: 400 })
    return renderToString(createElement(CastDrawer, { openAdvanced: () => {} }))
  } finally {
    Object.assign(init, kept)
  }
}
/** 칩 줄(캐릭터 고르기)의 이름들, 놓인 차례대로 */
const chipNames = (html: string): string[] => {
  const row = html.slice(html.indexOf('aria-label="캐릭터 고르기"'))
  const end = row.indexOf('</div>')
  return [...row.slice(0, end).matchAll(/role="tab"[^>]*>(?:<span[^>]*aria-label="출연 중"[^>]*><\/span>)?<span class="truncate">([^<]*)</g)].map((m) => m[1])
}
const radios = (html: string): { label: string; on: boolean }[] =>
  [...html.matchAll(/role="radio" aria-checked="(true|false)"[^>]*><span[^>]*><span class="truncate">([^<]*)<\/span><span[^>]*>(\d+)</g)].map(
    (m) => ({ label: `${m[2]} ${m[3]}`, on: m[1] === 'true' })
  )

describe('패널 화면', () => {
  it('칩 줄 위에 출연 중·전체·폴더 거르기와 찾기 단추 — 처음에는 "출연 중"을 고르고 출연 중인 캐릭터만', () => {
    const html = render()
    expect(radios(html)).toEqual([
      { label: '출연 중 2', on: true },
      { label: '전체 6', on: false },
      { label: '크랙 3', on: false },
      { label: '바베 2', on: false },
      { label: '투킷 0', on: false }
    ])
    expect(html).toContain('aria-label="캐릭터 찾기"')
    expect(html).toMatch(/aria-pressed="false" aria-label="캐릭터 찾기"[^>]*>(?:(?!<\/button>).)*찾기<\/button>/)
    expect(chipNames(html)).toEqual(['도윤(GM)', '강태성 — 조직 보스'])
    // 거르기·찾기 단추도 칩과 같은 44px
    expect(html.match(/role="radio"[^>]*class="flex h-11/g)).toHaveLength(5)
    expect(html).toMatch(/aria-label="캐릭터 찾기" class="flex h-11/)
    expect(html).toContain('새 캐릭터')
  })
  it('"전체"는 출연 중인 캐릭터를 앞에(점 표시) 두고 나머지는 라이브러리 순서', () => {
    rememberCastFilter('all')
    const html = render()
    expect(radios(html).filter((r) => r.on).map((r) => r.label)).toEqual(['전체 6'])
    expect(chipNames(html)).toEqual(['도윤(GM)', '강태성 — 조직 보스', '한서준', '류진혁', '차무열', 'Alice'])
    expect(html.match(/aria-label="출연 중"/g)).toHaveLength(2)
  })
  it('폴더를 고르면 그 폴더의 캐릭터만', () => {
    rememberCastFilter(2)
    expect(chipNames(render())).toEqual(['한서준', '류진혁'])
  })
  it('폴더가 없으면 폴더 칩 없이 출연 중·전체만', () => {
    useCharacters.setState({ folders: [], characters: CHARS.map((c) => ({ ...c, folderId: null })) })
    expect(radios(render()).map((r) => r.label)).toEqual(['출연 중 2', '전체 6'])
  })
  it('거르기에 맞는 캐릭터가 없으면 칩 줄에 "맞는 캐릭터가 없어요"', () => {
    rememberCastFilter(3)
    const html = render()
    expect(html).toContain('맞는 캐릭터가 없어요')
    expect(html).not.toContain('role="tab"')
    expect(html).toContain('새 캐릭터')
    rememberCastFilter('all')
    expect(render()).not.toContain('맞는 캐릭터가 없어요')
  })
  it('고르던 캐릭터가 거르기에 들지 않아도 바꾸지 않고 그대로 고친다', () => {
    rememberPick(3)
    const html = render()
    expect(chipNames(html)).toEqual(['도윤(GM)', '강태성 — 조직 보스'])
    expect(html).not.toContain('aria-selected="true"')
    expect(html).toMatch(/<input[^>]*aria-label="캐릭터 이름"[^>]*value="한서준"/)
    expect(html).toContain('한서준 고정 프롬프트')
    expect(html).not.toContain('도윤(GM) 고정 프롬프트')
  })
  it('다시 열 때 거르던 폴더를 그 사이 지웠으면 처음 규칙대로', () => {
    rememberCastFilter(2)
    useCharacters.setState({ folders: FOLDERS.filter((f) => f.id !== 2) })
    const html = render()
    expect(radios(html).filter((r) => r.on).map((r) => r.label)).toEqual(['출연 중 2'])
  })
  it('캐릭터가 하나도 없으면 거르기 줄 없이 지금처럼 안내만', () => {
    useCharacters.setState({ folders: [], characters: [], slots: [] })
    const html = render()
    expect(html).not.toContain('캐릭터 거르기')
    expect(html).not.toContain('맞는 캐릭터가 없어요')
    expect(html).toContain('아직 캐릭터가 없습니다')
  })
})
