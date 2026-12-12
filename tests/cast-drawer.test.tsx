/// <reference types="node" />
/**
 * 끌어올리는 캐릭터 패널 — 높이 계산(끌기·놓기·누르기), 기억, 패널의 캐릭터 화면,
 * 캐릭터 창의 기본·고급, 창 머리를 끌어내려 닫는 기준.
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
  openCastDrawer,
  parseDrawer,
  readDrawer,
  reloadDrawer,
  setDrawer,
  settleDrawer,
  toggleDrawer,
  writeDrawer,
  type DrawerState
} from '../src/lib/drawer'
import { SHEET_PULL_CLOSE_PX, sheetPullCloses } from '../src/components/ui'
import { CastDrawer } from '../src/components/CastDrawer'
import { fieldSummary, isCast, pickedCharacter } from '../src/components/CastPanel'
import { setSectionsOpen } from '../src/lib/sections'
import { CharacterSheet } from '../src/components/CharacterSheet'
import { useCharacters } from '../src/stores/characters'

const st = (p: Partial<DrawerState> = {}): DrawerState => ({ open: false, height: 0, ...p })

beforeEach(() => {
  mem.failWrites = false
  mem.clear()
  reloadDrawer()
})

describe('캐릭터 패널: 높이', () => {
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
  it('조금만 올리고 놓으면 닫히고, 다음에 열 높이는 그대로 기억한다', () => {
    expect(settleDrawer(DRAWER_MIN_PX / 2 - 1, st({ open: true, height: 320 }), H)).toEqual(st({ open: false, height: 320 }))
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

describe('캐릭터 패널: 프롬프트 화면의 캐릭터 단추', () => {
  it('높이·기억은 그대로 두고 연다', () => {
    setDrawer(st({ height: 280 }))
    openCastDrawer()
    expect(drawerState()).toEqual(st({ open: true, height: 280 }))
    expect(readDrawer()).toEqual(drawerState())
  })
})

describe('캐릭터 패널: 기억', () => {
  it('쓰고 다시 읽는다', () => {
    writeDrawer(st({ open: true, height: 280 }))
    expect(JSON.parse(mem.getItem(DRAWER_KEY)!)).toEqual({ open: true, height: 280 })
    expect(readDrawer()).toEqual(st({ open: true, height: 280 }))
    // 예전에 기억한 도구 값은 무시한다
    expect(parseDrawer('{"open":true,"height":200,"tool":"vibes"}')).toEqual(st({ open: true, height: 200 }))
  })
  it('없거나 깨진 값은 닫힌 기본값', () => {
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
const render = (): string => withCast(() => renderToString(createElement(CastDrawer, { openAdvanced: () => {} })))

describe('캐릭터 패널: 화면', () => {
  it('닫혀 있으면 손잡이만, 출연 수와 요약을 보인다 — 다른 도구는 없다', () => {
    const s = useCharacters.getState()
    const a = s.saveCharacter({ name: '서연', folderId: null, base: 'long hair', additional: '', detail: '', negative: '' })
    s.saveCharacter({ name: '민지', folderId: null, base: 'short hair', additional: '', detail: '', negative: '' })
    s.toggleFixed(a)
    const html = render()
    expect(html).toContain('캐릭터 패널 열기')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('서연')
    expect(html).not.toContain('data-tool')
    expect(html).not.toContain('서연 고정 프롬프트')
  })
  it('열면 출연하지 않은 캐릭터까지 모두 칩으로 고르고, 고른 캐릭터의 프롬프트 칸을 바로 보인다', () => {
    setDrawer(st({ open: true, height: 300 }))
    const html = render()
    expect(html).toContain('새 캐릭터')
    expect(html.match(/role="tab"/g)).toHaveLength(2)
    expect(html).toContain('민지')
    for (const f of ['고정', '가변', '디테일', '네거티브']) expect(html).toContain(`서연 ${f} 프롬프트`)
    expect(html).toContain('aria-label="서연 출연"')
    expect(html).toContain('출연 슬롯 · 고급')
  })
  it('캐릭터 프롬프트 칸은 제목을 눌러 접고 편다 — 접으면 칸 대신 내용 앞부분만 보인다', () => {
    setDrawer(st({ open: true, height: 300 }))
    setSectionsOpen(['panel.char.base'], false)
    try {
      const html = render()
      expect(html).not.toContain('서연 고정 프롬프트')
      expect(html).toContain('long hair')
      expect(html).toContain('서연 가변 프롬프트')
      // 손잡이(열림)와 칸 네 개 중 고정만 접힘
      expect(html.match(/aria-expanded="false"/g)).toHaveLength(1)
    } finally {
      setSectionsOpen(['panel.char.base'], true)
    }
  })
  it('캐릭터 프롬프트 칸은 제목을 눌러 접고 편다 — 접으면 칸 대신 내용 앞부분만 보인다', () => {
    setDrawer(st({ open: true, height: 300 }))
    setSectionsOpen(['panel.char.base'], false)
    try {
      const html = render()
      expect(html).not.toContain('서연 고정 프롬프트')
      expect(html).toContain('long hair')
      expect(html).toContain('서연 가변 프롬프트')
      // 손잡이(열림)와 칸 네 개 중 고정만 접힘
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

describe('캐릭터 창의 두 화면', () => {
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
