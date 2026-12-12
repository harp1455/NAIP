/// <reference types="node" />
/**
 * 끌어올리는 캐릭터 패널 — 높이 계산(끌기·놓기·누르기), 기억, 그리고 창 머리를 끌어내려 닫는 기준.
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
  parseDrawer,
  readDrawer,
  settleDrawer,
  toggleDrawer,
  writeDrawer
} from '../src/lib/drawer'
import { SHEET_PULL_CLOSE_PX, sheetPullCloses } from '../src/components/ui'
import { CastDrawer } from '../src/components/CastDrawer'
import { useCharacters } from '../src/stores/characters'

beforeEach(() => {
  mem.failWrites = false
  mem.clear()
})

describe('끌어올리는 패널: 높이', () => {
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
    expect(settleDrawer(DRAWER_MIN_PX / 2 - 1, { open: true, height: 320 }, H)).toEqual({ open: false, height: 320 })
  })
  it('가장 낮은 높이에 못 미치게 놓으면 그 높이로 붙는다', () => {
    expect(settleDrawer(DRAWER_MIN_PX - 20, { open: false, height: 0 }, H)).toEqual({ open: true, height: DRAWER_MIN_PX })
  })
  it('놓은 자리에서 열린다', () => {
    expect(settleDrawer(333, { open: false, height: 0 }, H)).toEqual({ open: true, height: 333 })
  })
  it('누르면 열고 닫는다 — 처음에는 화면의 절반, 그 뒤로는 마지막 높이', () => {
    expect(toggleDrawer({ open: false, height: 0 }, H)).toEqual({ open: true, height: drawerDefault(H) })
    expect(drawerDefault(H)).toBe(300)
    expect(toggleDrawer({ open: false, height: 250 }, H)).toEqual({ open: true, height: 250 })
    expect(toggleDrawer({ open: true, height: 250 }, H)).toEqual({ open: false, height: 250 })
  })
  it('화면이 작아진 뒤에 열면 기억한 높이를 화면에 맞춘다', () => {
    expect(toggleDrawer({ open: false, height: 900 }, H)).toEqual({ open: true, height: drawerMax(H) })
  })
})

describe('끌어올리는 패널: 기억', () => {
  it('쓰고 다시 읽는다', () => {
    writeDrawer({ open: true, height: 280 })
    expect(JSON.parse(mem.getItem(DRAWER_KEY)!)).toEqual({ open: true, height: 280 })
    expect(readDrawer()).toEqual({ open: true, height: 280 })
  })
  it('없거나 깨진 값은 닫힌 기본값', () => {
    expect(readDrawer()).toEqual({ open: false, height: 0 })
    for (const raw of ['{', '[]', '"x"', '{"open":"yes","height":-3}', '{"height":"NaN"}']) {
      expect(parseDrawer(raw)).toEqual({ open: false, height: 0 })
    }
  })
  it('저장하지 못해도 던지지 않는다', () => {
    mem.failWrites = true
    expect(() => writeDrawer({ open: true, height: 200 })).not.toThrow()
  })
})

describe('끌어올리는 패널: 화면', () => {
  // 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 슬롯·캐릭터를 거기에 둔다
  const render = (): string => {
    const init = useCharacters.getInitialState()
    const kept = { slots: init.slots, characters: init.characters }
    const now = useCharacters.getState()
    Object.assign(init, { slots: now.slots, characters: now.characters })
    try {
      return renderToString(createElement(CastDrawer, { openCharacters: () => {} }))
    } finally {
      Object.assign(init, kept)
    }
  }
  it('닫혀 있으면 손잡이만, 출연 수와 요약을 보인다', () => {
    const st = useCharacters.getState()
    const id = st.saveCharacter({ name: '서연', folderId: null, base: 'long hair', additional: '', detail: '', negative: '' })
    st.toggleFixed(id)
    const html = render()
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('캐릭터 패널 열기')
    expect(html).toContain('서연')
    expect(html).not.toContain('서연 고정 프롬프트')
  })
  it('열려 있으면 고정 슬롯 캐릭터의 프롬프트 칸을 바로 보인다', () => {
    writeDrawer({ open: true, height: 300 })
    const html = render()
    expect(html).toContain('aria-expanded="true"')
    for (const f of ['고정', '가변', '디테일', '네거티브']) expect(html).toContain(`서연 ${f} 프롬프트`)
    expect(html).toContain('long hair')
    expect(html).toContain('라이브러리에서 넣기')
  })
})

describe('창 머리를 끌어내려 닫기', () => {
  it('충분히 끌어내렸을 때만 닫는다', () => {
    expect(sheetPullCloses(SHEET_PULL_CLOSE_PX)).toBe(false)
    expect(sheetPullCloses(SHEET_PULL_CLOSE_PX + 1)).toBe(true)
    expect(sheetPullCloses(-200)).toBe(false)
  })
})
