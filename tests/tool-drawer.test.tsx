/// <reference types="node" />
/**
 * 끌어올리는 도구 패널 — 높이 계산(끌기·놓기·누르기), 도구 바꾸기, 기억, 패널의 캐릭터 화면,
 * 창을 패널 안에 그리기, 캐릭터 창의 기본·고급, 창 머리를 끌어내려 닫는 기준.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
  const m = new Map<string, string>()
  const store = {
    failWrites: false,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (store.failWrites) throw new Error('QuotaExceededError')
      m.set(k, String(v))
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).localStorage = store
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return store
})

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  DRAWER_HANDLE_PX,
  DRAWER_KEEP_ABOVE_PX,
  DRAWER_KEY,
  DRAWER_MIN_PX,
  clampDrawer,
  dragDrawer,
  drawerDefault,
  drawerMax,
  drawerState,
  openDrawerTool,
  parseDrawer,
  pickDrawerTool,
  readDrawer,
  reloadDrawer,
  setDrawer,
  settleDrawer,
  toggleDrawer,
  writeDrawer,
  type DrawerState
} from '../src/lib/drawer'
import { Sheet, SHEET_PULL_CLOSE_PX, sheetPullCloses } from '../src/components/ui'
import { ToolDrawer } from '../src/components/ToolDrawer'
import { fieldSummary, isCast, pickedCharacter } from '../src/components/CastPanel'
import { setSectionsOpen } from '../src/lib/sections'
import { CharacterSheet } from '../src/components/CharacterSheet'
import { useCharacters } from '../src/stores/characters'

const st = (p: Partial<DrawerState> = {}): DrawerState => ({ open: false, height: 0, tool: 'characters', ...p })

beforeEach(() => {
  mem.failWrites = false
  mem.clear()
  reloadDrawer()
})

describe('도구 패널: 높이', () => {
  const H = 600
  it('끝까지 올려도 손잡이와 위 프롬프트 칸은 남긴다', () => {
    expect(drawerMax(H)).toBe(H - DRAWER_HANDLE_PX - DRAWER_KEEP_ABOVE_PX)
    expect(dragDrawer(0, -5000, H)).toBe(drawerMax(H))
    expect(clampDrawer(5000, H)).toBe(drawerMax(H))
  })
  it('아주 낮은 화면에서도 가장 낮은 높이는 지킨다', () => {
    expect(drawerMax(100)).toBe(DRAWER_MIN_PX)
  })
  it('끄는 동안에는 손가락을 그대로 따라간다 (위로 끌면 커지고 0 아래로는 안 간다)', () => {
    expect(dragDrawer(0, -120, H)).toBe(120)
    expect(dragDrawer(300, 100, H)).toBe(200)
    expect(dragDrawer(300, 900, H)).toBe(0)
  })
  it('조금만 올리고 놓으면 닫히고, 다음에 열 높이와 도구는 그대로 기억한다', () => {
    expect(settleDrawer(DRAWER_MIN_PX / 2 - 1, st({ open: true, height: 320, tool: 'vibes' }), H)).toEqual(
      st({ open: false, height: 320, tool: 'vibes' })
    )
  })
  it('가장 낮은 높이에 못 미치게 놓으면 그 높이로 붙는다', () => {
    expect(settleDrawer(DRAWER_MIN_PX - 20, st(), H)).toEqual(st({ open: true, height: DRAWER_MIN_PX }))
  })
  it('놓은 자리에서 열린다', () => {
    expect(settleDrawer(333, st(), H)).toEqual(st({ open: true, height: 333 }))
  })
  it('누르면 열고 닫는다 — 처음에는 화면의 절반, 그 뒤로는 마지막 높이', () => {
    expect(toggleDrawer(st(), H)).toEqual(st({ open: true, height: drawerDefault(H) }))
    expect(drawerDefault(H)).toBe(300)
    expect(toggleDrawer(st({ height: 250 }), H)).toEqual(st({ open: true, height: 250 }))
    expect(toggleDrawer(st({ open: true, height: 250 }), H)).toEqual(st({ height: 250 }))
  })
  it('화면이 작아진 뒤에 열면 기억한 높이를 화면에 맞춘다', () => {
    expect(toggleDrawer(st({ height: 900 }), H)).toEqual(st({ open: true, height: drawerMax(H) }))
  })
})

describe('도구 패널: 도구 바꾸기', () => {
  const H = 600
  it('닫혀 있을 때 도구를 누르면 그 도구로 연다', () => {
    expect(pickDrawerTool(st({ height: 250 }), 'source', H)).toEqual(st({ open: true, height: 250, tool: 'source' }))
  })
  it('다른 도구가 열려 있으면 닫지 않고 그 도구로 바꾼다 (높이 그대로)', () => {
    expect(pickDrawerTool(st({ open: true, height: 250, tool: 'characters' }), 'params', H)).toEqual(
      st({ open: true, height: 250, tool: 'params' })
    )
  })
  it('열려 있는 도구를 다시 누르면 닫는다', () => {
    expect(pickDrawerTool(st({ open: true, height: 250, tool: 'params' }), 'params', H)).toEqual(
      st({ open: false, height: 250, tool: 'params' })
    )
  })
  it('밖에서 연다 (생성 줄의 설정 단추 등) — 높이·기억은 그대로, 도구만 바꿔 연다', () => {
    setDrawer(st({ height: 280, tool: 'characters' }))
    openDrawerTool('params')
    expect(drawerState()).toEqual(st({ open: true, height: 280, tool: 'params' }))
    expect(readDrawer()).toEqual(drawerState())
  })
})

describe('도구 패널: 기억', () => {
  it('쓰고 다시 읽는다', () => {
    writeDrawer(st({ open: true, height: 280, tool: 'fragments' }))
    expect(JSON.parse(mem.getItem(DRAWER_KEY)!)).toEqual({ open: true, height: 280, tool: 'fragments' })
    expect(readDrawer()).toEqual(st({ open: true, height: 280, tool: 'fragments' }))
  })
  it('없거나 깨진 값은 닫힌 기본값, 모르는 도구는 캐릭터', () => {
    expect(readDrawer()).toEqual(st())
    for (const raw of ['{', '[]', '"x"', '{"open":"yes","height":-3}', '{"height":"NaN","tool":"nope"}']) {
      expect(parseDrawer(raw)).toEqual(st())
    }
  })
  it('저장하지 못해도 던지지 않고 이번 실행 동안은 바뀐다', () => {
    mem.failWrites = true
    expect(() => setDrawer(st({ open: true, height: 200 }))).not.toThrow()
    expect(drawerState().open).toBe(true)
  })
})

// 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 슬롯·캐릭터를 거기에 둔다
function withCast<T>(run: () => T): T {
  const init = useCharacters.getInitialState()
  const kept = { slots: init.slots, characters: init.characters }
  const now = useCharacters.getState()
  Object.assign(init, { slots: now.slots, characters: now.characters })
  try {
    return run()
  } finally {
    Object.assign(init, kept)
  }
}
const render = (views = false): string =>
  withCast(() => renderToString(createElement(ToolDrawer, { openCharacters: () => {}, views })))

describe('도구 패널: 화면', () => {
  it('닫혀 있으면 손잡이 줄의 도구만 보인다', () => {
    const s = useCharacters.getState()
    const a = s.saveCharacter({ name: '서연', folderId: null, base: 'long hair', additional: '', detail: '', negative: '' })
    s.saveCharacter({ name: '민지', folderId: null, base: 'short hair', additional: '', detail: '', negative: '' })
    s.toggleFixed(a)
    const html = render()
    for (const tool of ['characters', 'source', 'vibes', 'refs', 'fragments', 'params']) expect(html).toContain(`data-tool="${tool}"`)
    expect(html).toContain('aria-label="캐릭터 1"')
    expect(html).not.toContain('aria-pressed="true"')
    expect(html).not.toContain('서연 고정 프롬프트')
    // 넓은 화면에는 결과·히스토리 도구가 없다 (옆에 늘 보인다)
    expect(html).not.toContain('data-tool="result"')
  })
  it('좁은 화면에서는 결과·히스토리도 손잡이 줄에 있고, 패널에서 그 화면을 그대로 본다', () => {
    const closed = render(true)
    expect(closed).toContain('data-tool="result"')
    expect(closed).toContain('data-tool="history"')
    setDrawer(st({ open: true, height: 300, tool: 'result' }))
    const html = render(true)
    expect(html).toMatch(/data-tool="result" aria-pressed="true"/)
    expect(html).toContain('아직 결과가 없어요')
    // 넓은 화면으로 바뀌면 기억한 도구가 결과여도 캐릭터를 보인다
    const wide = render(false)
    expect(wide).toMatch(/data-tool="characters" aria-pressed="true"/)
    expect(wide).not.toContain('아직 결과가 없어요')
  })
  it('캐릭터 프롬프트 칸은 제목을 눌러 접고 편다 — 접으면 칸 대신 내용 앞부분만 보인다', () => {
    setDrawer(st({ open: true, height: 300 }))
    setSectionsOpen(['panel.char.base'], false)
    try {
      const html = render()
      expect(html).not.toContain('서연 고정 프롬프트')
      expect(html).toContain('long hair')
      expect(html).toContain('서연 가변 프롬프트')
      expect(html.match(/aria-expanded="false"/g)).toHaveLength(1)
    } finally {
      setSectionsOpen(['panel.char.base'], true)
    }
  })
  it('캐릭터: 출연하지 않은 캐릭터까지 모두 칩으로 고르고, 고른 캐릭터의 프롬프트 칸을 바로 보인다', () => {
    setDrawer(st({ open: true, height: 300 }))
    const html = render()
    expect(html).toMatch(/data-tool="characters" aria-pressed="true"/)
    expect(html).toContain('새 캐릭터')
    // 두 캐릭터 모두 칩으로 (민지는 출연 중이 아니다)
    expect(html.match(/role="tab"/g)).toHaveLength(2)
    expect(html).toContain('민지')
    // 처음에는 출연 중인 첫 캐릭터
    for (const f of ['고정', '가변', '디테일', '네거티브']) expect(html).toContain(`서연 ${f} 프롬프트`)
    expect(html).toContain('long hair')
    expect(html).toContain('aria-label="서연 출연"')
    expect(html).toContain('출연 슬롯 · 고급')
  })
  it('다른 도구는 창의 내용을 패널 안에 그대로 그린다 (화면을 덮는 창·닫기 단추 없이)', () => {
    for (const [tool, text] of [
      ['source', '이미지 선택'],
      ['vibes', '바이브 이미지 추가'],
      ['refs', '레퍼런스 이미지 추가'],
      ['fragments', '조각 추가'],
      ['params', '모델']
    ] as const) {
      setDrawer(st({ open: true, height: 300, tool }))
      const html = render()
      expect(html).toContain(text)
      expect(html).not.toContain('role="dialog"')
      expect(html).not.toContain('aria-label="닫기"')
    }
  })
})

describe('접은 칸의 한 줄 요약', () => {
  it('내용의 앞부분을 한 줄로, 비었으면 "비어 있음"', () => {
    expect(fieldSummary('')).toBe('비어 있음')
    expect(fieldSummary('  \n ')).toBe('비어 있음')
    expect(fieldSummary('long hair,\n  smile')).toBe('long hair, smile')
    expect(fieldSummary('a'.repeat(80))).toBe(`${'a'.repeat(60)}…`)
  })
})

describe('패널의 캐릭터 고르기', () => {
  const chars = [{ id: 1 }, { id: 2 }, { id: 3 }] as never
  const slots = [
    { mode: 'fixed', enabled: false, charId: 1 },
    { mode: 'fixed', enabled: true, charId: 2 },
    { mode: 'random', enabled: true, charId: 3 }
  ]
  it('켜진 고정 슬롯만 출연으로 본다', () => {
    expect(isCast(slots, 1)).toBe(false)
    expect(isCast(slots, 2)).toBe(true)
    expect(isCast(slots, 3)).toBe(false)
  })
  it('고른 캐릭터가 있으면 그것, 없으면(지웠으면) 출연 중인 첫 캐릭터, 그것도 없으면 첫 캐릭터', () => {
    expect(pickedCharacter(chars, slots, 3)?.id).toBe(3)
    expect(pickedCharacter(chars, slots, 99)?.id).toBe(2)
    expect(pickedCharacter(chars, [], null)?.id).toBe(1)
    expect(pickedCharacter([], [], null)).toBeUndefined()
  })
})

describe('창을 패널 안에 그리기 · 캐릭터 창의 두 화면', () => {
  it('inline 창은 덮개 없이 제목 한 줄·내용·아래 단추 줄을 그린다', () => {
    const html = renderToString(
      createElement(Sheet, { title: '제목', inline: true, onClose: () => {}, footer: '아래 단추', children: '내용' })
    )
    expect(html).not.toContain('sheet-overlay')
    expect(html).toContain('제목')
    expect(html).toContain('내용')
    expect(html).toContain('아래 단추')
  })
  it('캐릭터 창: 기본은 출연 슬롯·라이브러리만, 고급은 슬롯 추가·뽑기 설정만', () => {
    const basic = withCast(() => renderToString(createElement(CharacterSheet, { onClose: () => {} })))
    expect(basic).toContain('라이브러리')
    expect(basic).toContain('출연 슬롯')
    expect(basic).not.toContain('뽑기 설정')
    expect(basic).not.toContain('슬롯 추가 (무작위·순차·확률)')
    const adv = withCast(() => renderToString(createElement(CharacterSheet, { onClose: () => {}, initialTab: 'advanced' })))
    expect(adv).toContain('뽑기 설정')
    expect(adv).toContain('슬롯 추가 (무작위·순차·확률)')
    expect(adv).toContain('이번 장 예시')
    expect(adv).not.toContain('이름순')
  })
})

describe('창 머리를 끌어내려 닫기', () => {
  it('충분히 끌어내렸을 때만 닫는다', () => {
    expect(sheetPullCloses(SHEET_PULL_CLOSE_PX)).toBe(false)
    expect(sheetPullCloses(SHEET_PULL_CLOSE_PX + 1)).toBe(true)
    expect(sheetPullCloses(-200)).toBe(false)
  })
})
