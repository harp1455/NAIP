/// <reference types="node" />
/**
 * 캐릭터 패널에서 고치기 — 미루어 저장하는 프롬프트 칸, 새 캐릭터 만들기(번호 이름·출연·되돌리기),
 * 고른 캐릭터 기억, 고른 칩까지 밀기, 이름 칸·칩·편집 단추 크기, 변형 그룹 단추와 그 그룹을 펼쳐 여는 편집 창.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
import { createDraftSaver } from '../src/lib/draftSave'
import { reloadDrawer, setDrawer } from '../src/lib/drawer'
import { reloadSections, setSectionsOpen } from '../src/lib/sections'
import { DEFAULT_CAST_OPTIONS, type CastCharacter, type VariationGroup } from '../src/nai/cast'
import { useCharacters } from '../src/stores/characters'
import { runToastAction, useToast } from '../src/stores/toast'
import { CastDrawer } from '../src/components/CastDrawer'
import {
  addPanelCharacter,
  CAST_PICK_KEY,
  chipScrollDelta,
  newCharacterName,
  reloadPick,
  rememberCastFilter,
  rememberedPick,
  rememberPick
} from '../src/components/CastPanel'
import { CharacterEditor } from '../src/components/CharacterEditor'

const g = (id: number, p: Partial<VariationGroup> = {}): VariationGroup => ({
  id,
  kind: 'outfit',
  name: '복장',
  mode: 'fixed',
  fixedId: null,
  items: [
    { id: id * 10, label: '정장', prompt: 'suit', weight: 1 },
    { id: id * 10 + 1, label: '잠옷', prompt: 'pajamas', weight: 1 }
  ],
  ...p
})
const char = (id: number, name: string, p: Partial<CastCharacter> = {}): CastCharacter => ({
  id,
  name,
  folderId: null,
  base: `${name} base`,
  additional: '',
  detail: '',
  negative: '',
  variations: [],
  ...p
})
const st = () => useCharacters.getState()

beforeEach(() => {
  mem.clear()
  reloadPick()
  rememberCastFilter(null)
  reloadDrawer()
  reloadSections()
  useCharacters.setState({ folders: [], characters: [], slots: [], options: { ...DEFAULT_CAST_OPTIONS }, cursors: {}, castSets: [] })
  useToast.getState().hide()
})

describe('미루어 저장하기 (패널의 프롬프트 칸)', () => {
  afterEach(() => vi.useRealTimers())
  it('치는 동안은 저장하지 않고, 멈추면 마지막 글자만 한 번 저장한다', () => {
    vi.useFakeTimers()
    const saved: string[] = []
    const d = createDraftSaver<string>((v) => saved.push(v), 300)
    d.set('a')
    vi.advanceTimersByTime(200)
    d.set('ab')
    vi.advanceTimersByTime(200)
    d.set('abc')
    expect(saved).toEqual([])
    expect(d.pending()).toBe(true)
    vi.advanceTimersByTime(300)
    expect(saved).toEqual(['abc'])
    expect(d.pending()).toBe(false)
  })
  it('칸을 떠나면(flush) 바로 저장하고, 저장할 것이 없으면 아무것도 하지 않는다', () => {
    vi.useFakeTimers()
    const saved: string[] = []
    const d = createDraftSaver<string>((v) => saved.push(v), 300)
    d.flush()
    d.set('x')
    d.flush()
    expect(saved).toEqual(['x'])
    vi.advanceTimersByTime(1000)
    expect(saved).toEqual(['x'])
    d.set('y')
    d.cancel()
    vi.advanceTimersByTime(1000)
    expect(saved).toEqual(['x'])
  })
})

describe('새 캐릭터', () => {
  it('이름에 번호를 붙인다', () => {
    expect(newCharacterName([])).toBe('새 캐릭터')
    expect(newCharacterName(['새 캐릭터'])).toBe('새 캐릭터 2')
    expect(newCharacterName(['새 캐릭터', '새 캐릭터 2', ' 새 캐릭터 3 '])).toBe('새 캐릭터 4')
  })
  it('아무도 나오지 않을 때만 바로 출연시킨다 — 이미 나오는 캐릭터가 있으면 2인 그림이 되지 않게', () => {
    const picks: (number | null)[] = []
    const a = addPanelCharacter(null, (id) => picks.push(id))
    expect(st().slots.filter((x) => x.enabled && x.charId === a)).toHaveLength(1)
    expect(useToast.getState().text).toBe('새 캐릭터를 만들어 출연시켰습니다')
    const b = addPanelCharacter(a, (id) => picks.push(id))
    expect(st().characters.map((c) => c.name)).toEqual(['새 캐릭터', '새 캐릭터 2'])
    expect(st().slots.some((x) => x.charId === b)).toBe(false)
    expect(useToast.getState().text).toBe('새 캐릭터를 만들었습니다 — 출연은 꺼 두었습니다')
    expect(picks).toEqual([a, b])
  })
  it('"되돌리기"는 만든 캐릭터를 지우고 앞서 고르던 캐릭터로 돌아간다', () => {
    const a = addPanelCharacter(null, rememberPick)
    const b = addPanelCharacter(a, rememberPick)
    expect(rememberedPick()).toBe(b)
    runToastAction(useToast.getState().action!)
    expect(st().characters.map((c) => c.id)).toEqual([a])
    expect(rememberedPick()).toBe(a)
  })
})

describe('고른 캐릭터 기억', () => {
  it('기억해 두고 앱을 다시 열어도 읽는다', () => {
    expect(rememberedPick()).toBeNull()
    rememberPick(42)
    expect(mem.get(CAST_PICK_KEY)).toBe('42')
    reloadPick()
    expect(rememberedPick()).toBe(42)
    rememberPick(null)
    reloadPick()
    expect(rememberedPick()).toBeNull()
    mem.set(CAST_PICK_KEY, 'zz')
    reloadPick()
    expect(rememberedPick()).toBeNull()
  })
  it('고른 칩이 칩 줄 밖이면 그만큼만 옆으로 민다', () => {
    const list = { left: 0, right: 360 }
    expect(chipScrollDelta(list, { left: 100, right: 180 })).toBe(0)
    expect(chipScrollDelta(list, { left: 400, right: 480 })).toBe(480 - 360 + 12)
    expect(chipScrollDelta(list, { left: -50, right: 30 })).toBe(-50 - 12)
  })
})

// 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 슬롯·캐릭터를 거기에 둔다
function render(): string {
  const init = useCharacters.getInitialState()
  const kept = { slots: init.slots, characters: init.characters }
  Object.assign(init, { slots: st().slots, characters: st().characters })
  try {
    return renderToString(createElement(CastDrawer, { openAdvanced: () => {} }))
  } finally {
    Object.assign(init, kept)
  }
}

describe('패널 화면', () => {
  beforeEach(() => {
    useCharacters.setState({
      characters: [
        char(1, '도윤', { variations: [g(5, { fixedId: 51 }), g(6, { kind: 'expression', name: '표정', mode: 'sequential' })] }),
        char(2, '장태민')
      ]
    })
    st().toggleFixed(1)
    setDrawer({ open: true, height: 400 })
  })

  it('닫았다 열어도 고르던 캐릭터(출연하지 않은 캐릭터도)를 연다', () => {
    rememberPick(2)
    rememberCastFilter('all')
    const html = render()
    expect(html).toMatch(/aria-selected="true"[^>]*>(?:(?!<\/button>).)*장태민/)
    expect(html).toContain('장태민 고정 프롬프트')
  })

  it('이름 칸은 저장된 이름을 보이고, 칩·이름 칸·편집 단추는 44px', () => {
    rememberCastFilter('all')
    const html = render()
    expect(html).toMatch(/<input[^>]*aria-label="캐릭터 이름"[^>]*value="도윤"/)
    expect(html).toMatch(/<input[^>]*class="h-11[^"]*border-b/)
    expect(html).toContain('aria-label="도윤 편집"')
    expect(html).not.toContain('변형·폴더·지우기')
    expect(html.match(/role="tab"[^>]*class="flex h-11/g)).toHaveLength(2)
  })

  it('변형 그룹마다 지금 모드를 보이는 단추를 둔다 (작은 글 링크 대신)', () => {
    const html = render()
    expect(html).toContain('aria-label="변형 그룹"')
    expect(html).toContain('복장: 잠옷')
    expect(html).toContain('표정: 순차 2개')
    expect(html).not.toContain('눌러서 편집</button>')
  })
})

describe('편집 창을 변형 그룹으로 열기', () => {
  it('패널에서 누른 그룹은 변형 그룹 구역을 접어 두었어도 펼쳐서 연다', () => {
    setSectionsOpen(['charedit.variations'], false)
    const c = char(1, '도윤', { variations: [g(5), g(6, { kind: 'expression', name: '표정' })] })
    const closed = renderToString(createElement(CharacterEditor, { initial: c, onClose: () => {} }))
    expect(closed).not.toContain('aria-label="그룹 이름"')
    const html = renderToString(createElement(CharacterEditor, { initial: c, onClose: () => {}, focusGroup: 6 }))
    // 누른 그룹만 펼친다
    expect(html.match(/aria-label="그룹 이름"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-label="그룹 이름"[^>]*value="표정"/)
  })
})
