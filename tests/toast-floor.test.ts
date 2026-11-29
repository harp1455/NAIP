/**
 * 알림 자리 — 화면 아래에 붙은 막대들 바로 위 (src/lib/toastFloor.ts).
 * 막대 높이가 바뀌어도(생성 중 대기 줄 등) 생성·중지 단추를 덮지 않고, 결과 탭의 최근 그림 줄도 넘으며,
 * 시트·뷰어가 덮은 막대는 보지 않는다. 확인 창이 열려 있으면 카드 위, 글을 치는 칸과는 겹치지 않고,
 * 되돌리기 버튼 아래에 다른 단추가 오면 옆으로 비킨다. 브라우저 없이 상자 배치를 흉내 낸다.
 */
import { describe, expect, it } from 'vitest'
import {
  CONTROL_SELECTOR,
  FIELD_BOX_SELECTOR,
  FLOOR_SELECTOR,
  MODAL_SELECTOR,
  placeFloor,
  placeToast,
  shiftY,
  toastAlign,
  toastFloor,
  typingTopFloor,
  type FloorDocument,
  type FloorElement,
  type FloorWindow,
  type ToastBox
} from '../src/lib/toastFloor'

class Box implements FloorElement {
  parentElement: Box | null = null
  readonly kids: Box[] = []
  constructor(
    readonly name: string,
    readonly r: { top: number; bottom: number; left?: number; right?: number },
    readonly opts: {
      floor?: boolean
      layer?: number
      overflowY?: string
      scrollHeight?: number
      clientHeight?: number
      /** aria-modal 창 */
      modal?: boolean
      /** data-toast-sheet (ui.tsx Sheet) */
      sheet?: boolean
      /** 계산된 transform (나타나는 움직임 중) */
      transform?: string
      /** 누를 수 있는 것 (버튼 등) */
      control?: boolean
      /** data-field-box */
      fieldBox?: boolean
      /** 글 칠 칸 (TEXTAREA 등) */
      tagName?: string
    } = {}
  ) {}
  get tagName(): string {
    return this.opts.tagName ?? 'DIV'
  }
  closest(selector: string): Box | null {
    const want = (b: Box): boolean =>
      selector === CONTROL_SELECTOR
        ? !!b.opts.control || b.opts.tagName === 'TEXTAREA' || b.opts.tagName === 'INPUT'
        : selector === FIELD_BOX_SELECTOR
          ? !!b.opts.fieldBox
          : selector === MODAL_SELECTOR
            ? !!b.opts.modal && !b.opts.sheet
            : false
    for (let e: Box | null = this; e; e = e.parentElement) if (want(e)) return e
    return null
  }
  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number; height: number } {
    const { top, bottom, left = 0, right = W } = this.r
    return { top, bottom, left, right, height: bottom - top }
  }
  contains(o: FloorElement | null): boolean {
    for (let e = o as Box | null; e; e = e.parentElement) if (e === this) return true
    return false
  }
  get scrollHeight(): number {
    return this.opts.scrollHeight ?? 0
  }
  get clientHeight(): number {
    return this.opts.clientHeight ?? 0
  }
  add(...kids: Box[]): this {
    for (const k of kids) {
      k.parentElement = this
      this.kids.push(k)
    }
    return this
  }
  get depth(): number {
    let d = 0
    for (let e = this.parentElement; e; e = e.parentElement) d++
    return d
  }
  get layer(): number {
    for (let e: Box | null = this; e; e = e.parentElement) if (e.opts.layer !== undefined) return e.opts.layer
    return 0
  }
  all(): Box[] {
    return [this, ...this.kids.flatMap((k) => k.all())]
  }
}

const W = 390
const H = 844

function world(
  body: Box,
  size: { w?: number; h?: number; active?: Box } = {}
): { doc: FloorDocument; win: FloorWindow } {
  const doc: FloorDocument = {
    body,
    activeElement: size.active ?? null,
    querySelectorAll: (selector) =>
      body
        .all()
        .filter((b) => (selector === FLOOR_SELECTOR ? b.opts.floor : selector === MODAL_SELECTOR ? b.opts.modal && !b.opts.sheet : false)),
    // 그 점에 있는 상자들, 위에 그려진 것부터 (층 → 깊이)
    elementsFromPoint: (x, y) =>
      body
        .all()
        .filter((b) => {
          const inside = (e: Box): boolean => {
            const r = e.getBoundingClientRect()
            return x >= r.left && x < r.right && y >= r.top && y < r.bottom
          }
          if (!inside(b)) return false
          // 스크롤 상자 밖으로 넘친 부분은 잘려 보이지 않는다
          for (let e = b.parentElement; e; e = e.parentElement) if ((e.opts.overflowY ?? 'visible') !== 'visible' && !inside(e)) return false
          return true
        })
        .sort((a, b) => b.layer - a.layer || b.depth - a.depth)
  }
  const win: FloorWindow = {
    innerWidth: size.w ?? W,
    innerHeight: size.h ?? H,
    getComputedStyle: (el) => ({ overflowY: (el as Box).opts.overflowY ?? 'visible', transform: (el as Box).opts.transform ?? 'none' })
  }
  return { doc, win }
}

/** 좁은 화면: 머리 48 · 내용 · (생성 막대) · 아래 탭 막대 787~844 */
function screen(content: Box, bar: Box | null): Box {
  const column = new Box('column', { top: 48, bottom: 787 }).add(content, ...(bar ? [bar] : []))
  return new Box('body', { top: 0, bottom: H }).add(
    new Box('root', { top: 0, bottom: H }).add(column, new Box('nav', { top: 787, bottom: H }, { floor: true }))
  )
}

const generateBar = (top: number): Box =>
  new Box('bar', { top, bottom: 787 }).add(new Box('generate', { top: top + 9, bottom: top + 53, left: 194, right: 378 }))
const promptScroll = (bottom: number): Box =>
  new Box('scroll', { top: 48, bottom }, { overflowY: 'auto', scrollHeight: 1500, clientHeight: bottom - 48 }).add(
    new Box('negative field', { top: bottom - 60, bottom: bottom + 80 })
  )

describe('toastFloor', () => {
  it('prompt tab: sits on the generate bar, whatever its height (queue row, error line)', () => {
    for (const barTop of [704, 666, 600]) {
      const { doc, win } = world(screen(promptScroll(barTop), generateBar(barTop)))
      expect(toastFloor(doc, win)).toBe(barTop)
    }
  })

  it('result tab: also clears the recent-image strip docked on the bar, but not the big image above it', () => {
    const preview = new Box('preview', { top: 48, bottom: 704 }).add(
      new Box('image', { top: 48, bottom: 623 }).add(new Box('image button', { top: 48, bottom: 623 })),
      // 가로로 넘치는 줄 — overflow-x가 있으면 overflowY도 auto로 계산되지만 세로로는 넘치지 않는다
      new Box('strip', { top: 623, bottom: 704 }, { overflowY: 'auto', scrollHeight: 81, clientHeight: 81 }).add(
        new Box('thumb', { top: 631, bottom: 695, left: 8, right: 72 })
      )
    )
    const { doc, win } = world(screen(preview, generateBar(704)))
    expect(toastFloor(doc, win)).toBe(623)
  })

  it('tabs without a generate bar sit on the tab bar; scrolled content is never treated as docked', () => {
    const { doc, win } = world(screen(promptScroll(787), null))
    expect(toastFloor(doc, win)).toBe(787)
  })

  it('a sheet or the viewer covers the bars: sits on its footer instead', () => {
    const body = screen(promptScroll(704), generateBar(704))
    const sheet = new Box('overlay', { top: 0, bottom: H }, { layer: 40 }).add(
      new Box('dialog', { top: 0, bottom: H }).add(
        new Box('sheet scroll', { top: 48, bottom: 775 }, { overflowY: 'auto', scrollHeight: 2000, clientHeight: 727 }),
        new Box('footer', { top: 775, bottom: H }, { floor: true })
      )
    )
    body.add(sheet)
    const { doc, win } = world(body)
    expect(toastFloor(doc, win)).toBe(775)
  })

  it('ignores the toast itself while measuring (it may be sitting over the bar as the bar grows)', () => {
    const body = screen(promptScroll(666), generateBar(666))
    // 막대가 자라기 전 자리에 남은 알림 — 되돌리기 단추가 탭 막대 윗변을 덮고 있다
    const toast = new Box('toast', { top: 750, bottom: 800 }, { layer: 70 }).add(
      new Box('undo', { top: 760, bottom: 800, left: 150, right: 260 })
    )
    body.add(toast)
    const { doc, win } = world(body)
    expect(toastFloor(doc, win, toast)).toBe(666)
    // 알림을 빼지 않으면 막대를 못 찾아 단추 높이에 머문다 (그래서 skip이 필요하다)
    expect(toastFloor(doc, win)).toBe(787)
  })

  it('no bars at the bottom (wide layout, bar beside the centre): the bottom of the screen', () => {
    const body = new Box('body', { top: 0, bottom: H }).add(
      new Box('aside', { top: 48, bottom: H, left: 0, right: 150 }).add(
        new Box('bar', { top: 760, bottom: H, left: 0, right: 150 }, { floor: true })
      ),
      new Box('main', { top: 48, bottom: H, left: 150, right: W }, { overflowY: 'auto', scrollHeight: 3000, clientHeight: 796 })
    )
    const { doc, win } = world(body)
    expect(toastFloor(doc, win)).toBe(H)
  })

  it('a bar in the upper part of the screen is not a floor (wide layout tab bar at the top)', () => {
    const body = new Box('body', { top: 0, bottom: H }).add(
      new Box('header nav', { top: 0, bottom: 48 }, { floor: true }),
      new Box('content', { top: 48, bottom: H }, { overflowY: 'auto', scrollHeight: 3000, clientHeight: 796 })
    )
    const { doc, win } = world(body)
    expect(toastFloor(doc, win)).toBe(H)
  })
})

// ── 확인 카드·글 치는 칸·가로 자리 (0.14 C10·C12·C13) ─────────────────────────────

/** 알림 크기 — 「시드를 무작위로 바꿨습니다 · 되돌리기」 (390px에서 잰 값) */
const toastBox = (over: Partial<ToastBox> = {}): ToastBox => ({
  width: 264,
  height: 44,
  action: { left: 184, top: 4, width: 76, height: 36 },
  gap: 8,
  margin: 16,
  insetTop: 0,
  insetBottom: 0,
  skip: null,
  ...over
})

/** 알림이 floor 위에 놓일 때의 세로 범위 */
const band = (floor: number, box = toastBox()): { top: number; bottom: number } => ({
  top: floor - box.gap - box.height,
  bottom: floor - box.gap
})

const overlaps = (a: { top: number; bottom: number }, b: { top: number; bottom: number }): boolean =>
  a.top < b.bottom && b.top < a.bottom

/** 아래쪽 확인 카드 (토큰 한도·저장하지 않은 내용·프리셋 옮기기) — 어두운 바탕 위, 아래에 단추 줄 */
function bottomCard(top: number, bottom: number, layer = 60): { overlay: Box; buttons: Box[] } {
  const buttons = [
    new Box('취소', { top: bottom - 45, bottom: bottom - 1, left: 29, right: 191 }, { control: true }),
    new Box('그래도 생성', { top: bottom - 45, bottom: bottom - 1, left: 199, right: 361 }, { control: true })
  ]
  const card = new Box('card', { top, bottom, left: 12, right: 378 }, { modal: true }).add(...buttons)
  const overlay = new Box('overlay', { top: 0, bottom: H }, { layer }).add(card)
  return { overlay, buttons }
}

describe('placeFloor — bottom confirm cards (C10, C12)', () => {
  it('token-limit dialog over the prompt tab: the toast sits above the card, not on 취소 / 그래도 생성', () => {
    const body = screen(promptScroll(704), generateBar(704))
    const { overlay, buttons } = bottomCard(599, 832)
    body.add(overlay)
    const { doc, win } = world(body)
    // 예전: 막대가 덮여 바닥이 화면 끝 → 알림이 카드의 단추 줄(787~831)에 떨어졌다
    expect(toastFloor(doc, win)).toBe(H)
    const floor = placeFloor(doc, win, toastBox())
    expect(floor).toBe(599)
    for (const b of buttons) expect(overlaps(band(floor), b.getBoundingClientRect())).toBe(false)
  })

  it('360×740 unsaved-changes dialog over the character editor (계속 편집 at the bottom): above the card too', () => {
    const w = 360
    const h = 740
    const body = new Box('body', { top: 0, bottom: h, left: 0, right: w }).add(
      new Box('sheet', { top: 0, bottom: h, left: 0, right: w }, { layer: 40, modal: true }).add(
        new Box('footer', { top: 676, bottom: h, left: 0, right: w }, { floor: true })
      )
    )
    const card = new Box('card', { top: 448, bottom: 728, left: 12, right: w - 12 }, { modal: true }).add(
      new Box('계속 편집', { top: 684, bottom: 720, left: 29, right: w - 29 }, { control: true })
    )
    body.add(new Box('overlay', { top: 0, bottom: h, left: 0, right: w }, { layer: 50 }).add(card))
    const { doc, win } = world(body, { w, h })
    const box = toastBox({ width: 242 })
    const floor = placeFloor(doc, win, box)
    expect(floor).toBe(448)
    expect(overlaps(band(floor, box), card.getBoundingClientRect())).toBe(false)
  })

  it('a centred sheet with its own footer (wide screen) keeps the footer rule — not above the whole sheet', () => {
    const body = screen(promptScroll(704), generateBar(704))
    const card = new Box('sheet card', { top: 100, bottom: 744, left: 40, right: 350 }, { modal: true }).add(
      new Box('sheet scroll', { top: 148, bottom: 680, left: 40, right: 350 }, { overflowY: 'auto', scrollHeight: 2000, clientHeight: 532 }),
      new Box('footer', { top: 680, bottom: 744, left: 40, right: 350 }, { floor: true })
    )
    body.add(new Box('overlay', { top: 0, bottom: H }, { layer: 40 }).add(card))
    const { doc, win } = world(body)
    expect(placeFloor(doc, win, toastBox())).toBe(680)
  })

  it('a full-screen sheet without a footer: just above the bottom safe area, as before', () => {
    const body = screen(promptScroll(704), generateBar(704))
    body.add(
      new Box('overlay', { top: 0, bottom: H }, { layer: 40 }).add(
        new Box('sheet', { top: 0, bottom: H }, { modal: true }).add(
          new Box('sheet scroll', { top: 48, bottom: H }, { overflowY: 'auto', scrollHeight: 2000, clientHeight: 796 })
        )
      )
    )
    const { doc, win } = world(body)
    // 예전 CSS 자리 그대로: 아래 안전 영역 + 16px (gap 8 + 8)
    expect(placeFloor(doc, win, toastBox({ insetBottom: 24 }))).toBe(H - 24 - 8)
    expect(placeFloor(doc, win, toastBox())).toBe(H - 8)
  })

  it('a card hidden behind a higher layer (the image viewer) is not a floor', () => {
    const body = screen(promptScroll(704), generateBar(704))
    body.add(bottomCard(599, 832, 50).overlay)
    body.add(new Box('viewer', { top: 0, bottom: H }, { layer: 55 }).add(new Box('viewer footer', { top: 780, bottom: H }, { floor: true })))
    const { doc, win } = world(body)
    expect(placeFloor(doc, win, toastBox())).toBe(780)
  })

  it('no room above a tall card: stops at the top (under the status bar) and covers the title, not the buttons', () => {
    const h = 440
    for (const top of [12, -40]) {
      // 바탕 여백만큼 떨어진 카드, 화면보다 길어 위로 넘친 카드
      const card = new Box('card', { top, bottom: 428, left: 12, right: W - 12 }, { modal: true })
      const body = new Box('body', { top: 0, bottom: h }).add(
        new Box('content', { top: 0, bottom: h }),
        new Box('overlay', { top: 0, bottom: h }, { layer: 50 }).add(card)
      )
      const { doc, win } = world(body, { h })
      expect(placeFloor(doc, win, toastBox({ insetTop: 24 }))).toBe(24 + 8 + 44 + 8)
    }
  })
})

/** 글 치기 모드 (390×544, 키보드가 열려 아래 탭·생성 줄이 숨었다): 고정·가변 칸 (상자 + 도구 줄) */
function typingScreen(h = 544): { body: Box; base: Box; additional: Box } {
  const base = new Box('고정 textarea', { top: 173, bottom: 318 }, { tagName: 'TEXTAREA' })
  const baseBox = new Box('고정 box', { top: 172, bottom: 354 }, { fieldBox: true }).add(
    base,
    new Box('고정 붙여넣기', { top: 322, bottom: 352, left: 227, right: 297 }, { control: true })
  )
  const additional = new Box('가변 textarea', { top: 391, bottom: 470 }, { tagName: 'TEXTAREA' })
  const additionalBox = new Box('가변 box', { top: 390, bottom: 508 }, { fieldBox: true }).add(
    additional,
    new Box('가변 붙여넣기', { top: 474, bottom: 506, left: 227, right: 297 }, { control: true })
  )
  const scroll = new Box('scroll', { top: 48, bottom: h }, { overflowY: 'auto', scrollHeight: 1400, clientHeight: h - 48 }).add(
    new Box('panel', { top: 48, bottom: 1200 }).add(baseBox, additionalBox)
  )
  const body = new Box('body', { top: 0, bottom: h }).add(new Box('column', { top: 48, bottom: h }).add(scroll))
  return { body, base, additional }
}

describe('placeFloor — typing (C13)', () => {
  it('typing in the field right above the keyboard: the toast goes above that field and its toolbar', () => {
    const { body, additional } = typingScreen()
    const { doc, win } = world(body, { h: 544, active: additional })
    // 예전: 바닥이 화면 끝 → 알림이 치고 있는 가변 칸과 도구 줄(붙여넣기·비우기) 위에 떨어졌다
    expect(toastFloor(doc, win)).toBe(544)
    expect(overlaps(band(544 - 8), { top: 390, bottom: 508 })).toBe(true)
    expect(placeFloor(doc, win, toastBox())).toBe(390)
  })

  it('typing in a field higher up: the toast stays at the bottom (it does not cover the field)', () => {
    const { body, base } = typingScreen()
    const { doc, win } = world(body, { h: 544, active: base })
    expect(placeFloor(doc, win, toastBox())).toBe(544 - 8)
  })

  it('no focused field, or a focused checkbox: unchanged', () => {
    const { body } = typingScreen()
    const check = new Box('checkbox', { top: 480, bottom: 500 }, { tagName: 'INPUT' })
    Object.assign(check, { type: 'checkbox' })
    body.add(check)
    const w1 = world(body, { h: 544 })
    expect(placeFloor(w1.doc, w1.win, toastBox())).toBe(536)
    const w2 = world(body, { h: 544, active: check })
    expect(placeFloor(w2.doc, w2.win, toastBox())).toBe(536)
  })

  it('a field taller than the screen: the toast stops at the top instead of covering the toolbar near the keyboard', () => {
    const area = new Box('tall textarea', { top: 30, bottom: 420 }, { tagName: 'TEXTAREA' })
    const body = new Box('body', { top: 0, bottom: 440 }).add(new Box('box', { top: 30, bottom: 440 }, { fieldBox: true }).add(area))
    const { doc, win } = world(body, { h: 440, active: area })
    expect(placeFloor(doc, win, toastBox())).toBe(8 + 44 + 8)
  })

  it('a field left focused behind a dialog is ignored — the dialog card decides', () => {
    const { body, additional } = typingScreen()
    body.add(bottomCard(300, 532, 50).overlay)
    const { doc, win } = world(body, { h: 544, active: additional })
    expect(placeFloor(doc, win, toastBox())).toBe(300)
  })

  it('content scrolled so that it touches the bottom edge is not a docked bar (a tall box lies between it and the scroller)', () => {
    // 예전: 가변 칸이 마침 화면 끝에 닿으면 그 안의 줄을 "붙은 줄"로 보았다 (큰 상자에서 멈춰 스크롤 상자를 보지 못했다)
    const h = 440
    const scroll = new Box('scroll', { top: 48, bottom: h }, { overflowY: 'auto', scrollHeight: 1400, clientHeight: h - 48 }).add(
      new Box('panel', { top: -200, bottom: 900 }).add(new Box('가변 box', { top: 357, bottom: h }).add(new Box('toolbar', { top: 404, bottom: h })))
    )
    const body = new Box('body', { top: 0, bottom: h }).add(scroll)
    const { doc, win } = world(body, { h })
    expect(toastFloor(doc, win)).toBe(h)
  })
})

/** 360px 캐릭터 시트의 라이브러리 순서 바꾸기: 줄마다 오른쪽에 ↑↓, 아래에 「캐릭터 추가」 */
function orderingList(): { body: Box; toast: Box } {
  const w = 360
  const rows: Box[] = []
  for (let top = 470; top < 676; top += 66) {
    rows.push(
      new Box('row', { top, bottom: top + 58, left: 12, right: 348 }).add(
        new Box('row button', { top, bottom: top + 58, left: 12, right: 262 }, { control: true }),
        new Box('↑', { top: top + 9, bottom: top + 49, left: 267, right: 307 }, { control: true }),
        new Box('↓', { top: top + 9, bottom: top + 49, left: 307, right: 347 }, { control: true })
      )
    )
  }
  const sheet = new Box('sheet', { top: 0, bottom: 740, left: 0, right: w }, { layer: 40, modal: true }).add(
    new Box('scroll', { top: 48, bottom: 676, left: 0, right: w }, { overflowY: 'auto', scrollHeight: 2000, clientHeight: 628 }).add(...rows),
    new Box('footer', { top: 676, bottom: 740, left: 0, right: w }, { floor: true })
  )
  // 지금 떠 있는 알림 — 재는 동안 빼야 한다
  const toast = new Box('toast', { top: 624, bottom: 668, left: 57, right: 303 }, { layer: 70 }).add(
    new Box('되돌리기', { top: 628, bottom: 664, left: 223, right: 299 }, { control: true })
  )
  const body = new Box('body', { top: 0, bottom: 740, left: 0, right: w }).add(sheet, toast)
  return { body, toast }
}

describe('toastAlign — keep 되돌리기 off other buttons', () => {
  const sorted = (skip: Box | null): ToastBox => toastBox({ width: 246, action: { left: 166, top: 4, width: 76, height: 36 }, skip })

  it('library ordering at 360px: centred, 되돌리기 would sit on a row ↑ — the toast moves to the left', () => {
    const { body, toast } = orderingList()
    const { doc, win } = world(body, { w: 360, h: 740 })
    const box = sorted(toast)
    const floor = placeFloor(doc, win, box)
    expect(floor).toBe(676)
    expect(toastAlign(doc, win, floor, box)).toBe('start')
  })

  it('stays centred for plain toasts, when nothing is under 되돌리기, and when no side is better', () => {
    const { body, toast } = orderingList()
    const { doc, win } = world(body, { w: 360, h: 740 })
    // 단추 없는 알림은 아무것도 가로채지 않는다
    expect(toastAlign(doc, win, 676, { ...sorted(toast), action: null })).toBe('center')
    // 발판 바로 위가 비어 있는 화면
    const empty = new Box('body', { top: 0, bottom: 740, left: 0, right: 360 }).add(
      new Box('footer', { top: 676, bottom: 740, left: 0, right: 360 }, { floor: true })
    )
    const e = world(empty, { w: 360, h: 740 })
    expect(toastAlign(e.doc, e.win, 676, sorted(null))).toBe('center')
    // 어디에 두어도 되돌리기 아래에 단추가 하나 — 가운데 그대로
    const wide = new Box('body', { top: 0, bottom: 740, left: 0, right: 360 }).add(
      new Box('wide button', { top: 600, bottom: 676, left: 0, right: 360 }, { control: true })
    )
    const w2 = world(wide, { w: 360, h: 740 })
    expect(toastAlign(w2.doc, w2.win, 676, sorted(null))).toBe('center')
  })

  it('a toast as wide as the screen has nowhere to go', () => {
    const { body, toast } = orderingList()
    const { doc, win } = world(body, { w: 360, h: 740 })
    expect(toastAlign(doc, win, 676, { ...sorted(toast), width: 328 })).toBe('center')
  })
})

// ── 0.14 수리 1: 화면 끝 자리·나타나는 움직임·넓은 화면의 시트·글 치는 동안의 맨 위 자리 ─────────────────

describe('placeFloor — the fallback floor is not a footer inside the card', () => {
  it('a bottom safe area over 4px: the toast still goes above the card (the screen-end spot fell inside the card)', () => {
    for (const inset of [6, 34]) {
      const body = screen(promptScroll(704), generateBar(704))
      const { overlay, buttons } = bottomCard(599 - inset, 832)
      body.add(overlay)
      const { doc, win } = world(body)
      const box = toastBox({ insetBottom: inset })
      // 예전: 화면 끝 자리(844 - inset - 8)가 카드(… ~ 832) 안이라 "아래 단추 줄이 있는 시트"로 보고 건너뛰었다 → 단추 줄 위
      const floor = placeFloor(doc, win, box)
      expect(floor).toBe(599 - inset)
      for (const b of buttons) expect(overlaps(band(floor, box), b.getBoundingClientRect())).toBe(false)
    }
  })

  it('a card still sliding in (24px lower, past the screen end): measured at its settled place', () => {
    for (const dy of [24, 12, 3]) {
      const body = screen(promptScroll(704), generateBar(704))
      // 보이는 상자는 dy만큼 아래 — 카드 아래 끝이 화면 끝 자리(836)를 넘는다
      const { overlay, buttons } = bottomCard(599 + dy, 832 + dy)
      overlay.kids[0].opts.transform = `matrix(1, 0, 0, 1, 0, ${dy})`
      body.add(overlay)
      const { doc, win } = world(body)
      // 예전: 836이 카드 안이라 건너뛰어 알림이 그래도 생성 위(784~828)로 떨어졌다가 다음 잴 때 올라갔다
      const floor = placeFloor(doc, win, toastBox())
      expect(floor).toBe(599)
      for (const b of buttons) expect(overlaps(band(floor), { top: b.r.top - dy, bottom: b.r.bottom - dy })).toBe(false)
    }
  })

  it('a full-screen window still sliding in is not taken for a card (the toast does not jump to the top)', () => {
    const body = screen(promptScroll(704), generateBar(704))
    body.add(
      new Box('overlay', { top: 0, bottom: H }, { layer: 55 }).add(
        new Box('curation', { top: 24, bottom: H + 24 }, { modal: true, transform: 'matrix(1, 0, 0, 1, 0, 24)' })
      )
    )
    const { doc, win } = world(body)
    expect(placeFloor(doc, win, toastBox())).toBe(H - 8)
  })

  it('a footer measured inside a card still counts (sheet-like card with its own footer)', () => {
    const body = screen(promptScroll(704), generateBar(704))
    const card = new Box('card', { top: 300, bottom: 832, left: 12, right: 378 }, { modal: true }).add(
      new Box('footer', { top: 770, bottom: 832, left: 12, right: 378 }, { floor: true })
    )
    body.add(new Box('overlay', { top: 0, bottom: H }, { layer: 60 }).add(card))
    const { doc, win } = world(body)
    expect(placeFloor(doc, win, toastBox({ insetBottom: 34 }))).toBe(770)
  })

  it('reads the vertical shift of 2D and 3D matrices; anything else is no shift', () => {
    expect(shiftY('matrix(1, 0, 0, 1, 0, 17.5)')).toBe(17.5)
    expect(shiftY('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 9, 0, 1)')).toBe(9)
    expect(shiftY('none')).toBe(0)
    expect(shiftY(undefined)).toBe(0)
    expect(shiftY('translateY(4px)')).toBe(0)
  })
})

describe('placeFloor — sheets on a wide screen (landscape phone)', () => {
  it('a centred sheet without a footer is not a card: the toast stays at the bottom, not over the sheet header', () => {
    const w = 844
    const h = 390
    const sheet = new Box('cast sets sheet', { top: 20, bottom: 371, left: 134, right: 710 }, { modal: true, sheet: true }).add(
      new Box('header', { top: 21, bottom: 69, left: 134, right: 710 }).add(
        new Box('닫기', { top: 25, bottom: 65, left: 666, right: 706 }, { control: true })
      ),
      new Box('scroll', { top: 69, bottom: 371, left: 134, right: 710 }, { overflowY: 'auto', scrollHeight: 900, clientHeight: 302 })
    )
    const body = new Box('body', { top: 0, bottom: h, left: 0, right: w }).add(
      new Box('content', { top: 0, bottom: h, left: 0, right: w }),
      new Box('overlay', { top: 0, bottom: h, left: 0, right: w }, { layer: 40 }).add(sheet)
    )
    const { doc, win } = world(body, { w, h })
    // 시트(ui.tsx Sheet의 data-toast-sheet)는 확인 카드를 고르는 선택자에서 빠진다 (이 흉내 DOM도 그렇게 고른다)
    expect(MODAL_SELECTOR).toBe('[aria-modal="true"]:not([data-toast-sheet])')
    // 예전: 확인 카드로 보아 시트 위로 올렸다가 화면 맨 위(8~52)에서 멈춰 시트 제목 줄을 덮었다
    expect(placeFloor(doc, win, toastBox())).toBe(h - 8)
  })

  it('a confirm card of the same size is still a card (the toast goes above it)', () => {
    const w = 844
    const h = 390
    const card = new Box('preset switch card', { top: 40, bottom: 350, left: 198, right: 646 }, { modal: true }).add(
      new Box('취소', { top: 300, bottom: 344, left: 214, right: 630 }, { control: true })
    )
    const body = new Box('body', { top: 0, bottom: h, left: 0, right: w }).add(
      new Box('overlay', { top: 0, bottom: h, left: 0, right: w }, { layer: 50 }).add(card)
    )
    const { doc, win } = world(body, { w, h })
    // 위로 올릴 자리가 없어 맨 위에서 멈춘다 — 카드의 단추가 아니라 제목을 덮는다
    expect(placeFloor(doc, win, toastBox())).toBe(8 + 44 + 8)
  })
})

/** 글 치기 모드 화면 + 맨 위 제목 줄 (NAIP · Anlas, 오른쪽은 비었다), 도구 줄의 비우기, 칸 사이의 접기 줄 */
function typingWithHeader(h = 544): { body: Box; base: Box; additional: Box } {
  const t = typingScreen(h)
  const header = new Box('header', { top: 0, bottom: 48 }).add(new Box('anlas', { top: 6, bottom: 42, left: 60, right: 190 }, { control: true }))
  t.body.add(header)
  const [baseBox, additionalBox] = t.body.kids[0].kids[0].kids[0].kids
  baseBox.add(new Box('고정 비우기', { top: 322, bottom: 352, left: 305, right: 370 }, { control: true }))
  additionalBox.add(new Box('가변 비우기', { top: 474, bottom: 506, left: 305, right: 370 }, { control: true }))
  // 고정 칸 아래 「가변」 접기 줄(오른쪽에 최근), 가변 칸 아래 「디테일」 접기 줄
  t.body.kids[0].kids[0].kids[0].add(
    new Box('가변 toggle', { top: 358, bottom: 388, left: 12, right: 320 }, { control: true }),
    new Box('최근', { top: 358, bottom: 388, left: 320, right: 378 }, { control: true }),
    new Box('디테일 toggle', { top: 512, bottom: 544, left: 12, right: 378 }, { control: true })
  )
  return t
}

describe('placeToast — typing: the next field and toolbar near the keyboard (C13 evidence)', () => {
  it('390×544, typing in 고정: 되돌리기 would land on the 가변 붙여넣기 — the toast goes to the top instead', () => {
    const { body, base } = typingWithHeader()
    const { doc, win } = world(body, { h: 544, active: base })
    const box = toastBox()
    // 늘 자리: 화면 끝(536) — 되돌리기(247~323, 488~524)가 가변 칸의 붙여넣기(227~297, 474~506) 위
    expect(placeFloor(doc, win, box)).toBe(536)
    const place = placeToast(doc, win, box)
    expect(place).toEqual({ floor: 8 + 44 + 8, align: 'center', top: true })
  })

  it('390×544, typing in 가변: above the field 되돌리기 would land on 고정 붙여넣기 — the top again', () => {
    const { body, additional } = typingWithHeader()
    const { doc, win } = world(body, { h: 544, active: additional })
    expect(placeFloor(doc, win, toastBox())).toBe(390)
    expect(placeToast(doc, win, toastBox()).top).toBe(true)
  })

  it('360×440, typing in 고정 (the toast was on the 가변 text box): the top', () => {
    const w = 360
    const h = 440
    const { body, base } = typingWithHeader(h)
    const { doc, win } = world(body, { w, h, active: base })
    const box = toastBox()
    const place = placeToast(doc, win, box)
    expect(place.top).toBe(true)
    expect(place.floor).toBe(60)
  })

  it('stays at the usual spot when nothing is under 되돌리기 there, or the top is no better', () => {
    const { body, base } = typingWithHeader()
    // 고정 칸 아래가 빈 화면 (가변 칸을 접었다)
    const area = new Box('고정 textarea', { top: 173, bottom: 318 }, { tagName: 'TEXTAREA' })
    const free = new Box('body', { top: 0, bottom: 544 }).add(
      new Box('고정 box', { top: 172, bottom: 354 }, { fieldBox: true }).add(area),
      new Box('anlas', { top: 6, bottom: 42, left: 60, right: 190 }, { control: true })
    )
    const w1 = world(free, { h: 544, active: area })
    expect(placeToast(w1.doc, w1.win, toastBox())).toEqual({ floor: 536, align: 'center', top: false })
    // 맨 위에도 단추가 빽빽하다 — 어디에 두어도 되돌리기 아래에 둘 (늘 자리의 가장 나은 곳과 같다)
    body.add(
      new Box('top bar', { top: 0, bottom: 56 }, { layer: 1 }).add(
        new Box('a', { top: 0, bottom: 56, left: 0, right: 240 }, { control: true }),
        new Box('b', { top: 0, bottom: 56, left: 240, right: 300 }, { control: true }),
        new Box('c', { top: 0, bottom: 56, left: 300, right: 390 }, { control: true })
      )
    )
    const w2 = world(body, { h: 544, active: base })
    expect(placeToast(w2.doc, w2.win, toastBox()).top).toBe(false)
  })

  it('never at the top over the field being typed in, and never when no one is typing', () => {
    // 치는 칸이 맨 위에 있다 (검색 칸 등)
    const area = new Box('search', { top: 10, bottom: 50 }, { tagName: 'INPUT' })
    Object.assign(area, { type: 'search' })
    const body = new Box('body', { top: 0, bottom: 544 }).add(
      area,
      new Box('row button', { top: 470, bottom: 544 }, { control: true })
    )
    const w1 = world(body, { h: 544, active: area })
    expect(typingTopFloor(w1.doc, w1.win, toastBox())).toBeNull()
    expect(placeToast(w1.doc, w1.win, toastBox()).top).toBe(false)
    // 글을 치지 않는 화면 (라이브러리 순서 바꾸기): 늘 자리 그대로 — 옆으로만 비킨다
    const { body: list, toast } = orderingList()
    const w2 = world(list, { w: 360, h: 740 })
    const box = toastBox({ width: 246, action: { left: 166, top: 4, width: 76, height: 36 }, skip: toast })
    expect(typingTopFloor(w2.doc, w2.win, box)).toBeNull()
    expect(placeToast(w2.doc, w2.win, box)).toEqual({ floor: 676, align: 'start', top: false })
  })

  it('a plain toast (no button) never moves to the top — it cannot take a tap', () => {
    const { body, base } = typingWithHeader()
    const { doc, win } = world(body, { h: 544, active: base })
    expect(placeToast(doc, win, toastBox({ action: null }))).toEqual({ floor: 536, align: 'center', top: false })
  })
})

describe('placeFloor — a card sliding in: its button row is not a docked bar (v014e)', () => {
  /**
   * 토큰 한도 카드 (바탕 여백 12px, 카드 아래 끝은 화면 끝 12px 위). 단추 줄은 카드 아래 테두리 1px 위에서 끝난다
   * (safe-bottom 이 아래 여백을 0으로). 카드만 transform 을 가진다 — 단추 줄은 카드와 함께 밀려 있을 뿐이다
   */
  function slidingCard(dy: number, w = W, h = H): { overlay: Box; noAsk: { top: number; bottom: number } } {
    const top = h - 245
    const noAsk = { top: h - 104, bottom: h - 64 }
    const row = new Box('단추 줄', { top: h - 57 + dy, bottom: h - 13 + dy, left: 29, right: w - 29 }).add(
      new Box('취소', { top: h - 57 + dy, bottom: h - 13 + dy, left: 29, right: w / 2 - 4 }, { control: true }),
      new Box('그래도 생성', { top: h - 57 + dy, bottom: h - 13 + dy, left: w / 2 + 4, right: w - 29 }, { control: true })
    )
    const card = new Box(
      'card',
      { top: top + dy, bottom: h - 12 + dy, left: 12, right: w - 12 },
      { modal: true, transform: `matrix(1, 0, 0, 1, 0, ${dy})` }
    ).add(new Box('다시 묻지 않기', { top: noAsk.top + dy, bottom: noAsk.bottom + dy, left: 29, right: w - 29 }, { control: true }), row)
    return { overlay: new Box('overlay', { top: 0, bottom: h, left: 0, right: w }, { layer: 60 }).add(card), noAsk }
  }

  it('390×844: 11.5–14.5px into the slide the row touches the screen end — the toast still goes above the card', () => {
    for (const dy of [11.5, 13, 14.03, 14.5, 24, 3, 0]) {
      const body = screen(promptScroll(704), generateBar(704))
      const { overlay, noAsk } = slidingCard(dy)
      body.add(overlay)
      const { doc, win } = world(body)
      // 예전: 단추 줄(아래 끝 ≈ 844)을 화면 끝에 붙은 막대로 보고 그 윗변(≈ 801)을 바닥으로 — 카드 안이라 카드 규칙도 건너뛰어
      // 알림이 "다시 묻지 않기" 줄 위(749~793)에 떨어졌다
      const floor = placeFloor(doc, win, toastBox())
      expect(floor).toBe(H - 245)
      expect(overlaps(band(floor), noAsk)).toBe(false)
    }
  })

  it('360×740 too', () => {
    const w = 360
    const h = 740
    for (const dy of [12, 14]) {
      const body = new Box('body', { top: 0, bottom: h, left: 0, right: w }).add(
        new Box('nav', { top: 683, bottom: h, left: 0, right: w }, { floor: true })
      )
      const { overlay, noAsk } = slidingCard(dy, w, h)
      body.add(overlay)
      const { doc, win } = world(body, { w, h })
      const box = toastBox({ width: 242 })
      const floor = placeFloor(doc, win, box)
      expect(floor).toBe(h - 245)
      expect(overlaps(band(floor, box), noAsk)).toBe(false)
    }
  })

  it('a docked bar that is not moving keeps counting (the generate bar on the prompt tab)', () => {
    const body = screen(promptScroll(704), generateBar(704))
    const { doc, win } = world(body)
    expect(toastFloor(doc, win)).toBe(704)
  })
})
