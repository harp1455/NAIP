/**
 * 알림 높이 — 화면 아래에 붙은 막대들 바로 위 (src/lib/toastFloor.ts).
 * 막대 높이가 바뀌어도(생성 중 대기 줄 등) 생성·중지 단추를 덮지 않고, 결과 탭의 최근 그림 줄도 넘으며,
 * 시트·뷰어가 덮은 막대는 보지 않는다. 브라우저 없이 상자 배치를 흉내 낸다.
 */
import { describe, expect, it } from 'vitest'
import { toastFloor, type FloorDocument, type FloorElement, type FloorWindow } from '../src/lib/toastFloor'

class Box implements FloorElement {
  parentElement: Box | null = null
  readonly kids: Box[] = []
  constructor(
    readonly name: string,
    readonly r: { top: number; bottom: number; left?: number; right?: number },
    readonly opts: { floor?: boolean; layer?: number; overflowY?: string; scrollHeight?: number; clientHeight?: number } = {}
  ) {}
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

function world(body: Box): { doc: FloorDocument; win: FloorWindow } {
  const doc: FloorDocument = {
    body,
    querySelectorAll: () => body.all().filter((b) => b.opts.floor),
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
    innerWidth: W,
    innerHeight: H,
    getComputedStyle: (el) => ({ overflowY: (el as Box).opts.overflowY ?? 'visible' })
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
