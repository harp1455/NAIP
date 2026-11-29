/**
 * 알림(Toast)을 띄울 높이 — 화면 아래에 붙은 막대들(탭 막대·생성 막대·결과 탭의 최근 그림 줄·시트와 뷰어의 아래 단추 줄·
 * 태그 자동완성 줄) 가운데 가장 위의 윗변. 알림은 그 바로 위에 뜬다 — 생성·중지·대기열 같은 단추를 덮지 않게.
 *
 * 막대 높이는 그때그때 다르다 (장 사이 간격 줄, 생성 중 대기 줄, 오류 줄 …). 그래서 정해 둔 px가 아니라 화면에서 잰다:
 * 1. 아래 막대로 알려진 것(아래 탭 막대·footer·자동완성 줄·data-toast-floor) 중 화면 가운데 세로줄에 걸치고,
 *    시트·뷰어에 덮이지 않은 것의 윗변
 * 2. 그 바로 위에 딱 붙은 낮은 줄도 넘는다 (생성 막대, 그 위의 최근 그림 줄) — 세로로 스크롤되는 내용 안은 빼고
 */

/** 재는 데 쓰는 DOM의 일부 (시험에서 흉내 낼 수 있게) */
export interface FloorElement {
  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number; height: number }
  contains(other: FloorElement | null): boolean
  readonly parentElement: FloorElement | null
  readonly scrollHeight: number
  readonly clientHeight: number
}

export interface FloorDocument {
  querySelectorAll(selector: string): ArrayLike<FloorElement>
  elementsFromPoint(x: number, y: number): FloorElement[]
  readonly body: FloorElement | null
}

export interface FloorWindow {
  readonly innerWidth: number
  readonly innerHeight: number
  getComputedStyle(el: FloorElement): { overflowY: string }
}

/** 화면 아래에 붙는 막대로 알려진 것 */
export const FLOOR_SELECTOR = [
  'nav[aria-label="화면"]',
  'footer',
  '[role="listbox"][aria-label="태그 자동완성"]',
  '[data-toast-floor]'
].join(', ')

/** 바닥 위에 붙은 줄로 볼 최대 높이 (화면 높이에 대한 비율) — 그보다 크면 내용(결과 그림 등)이다 */
const DOCKED_MAX = 0.4
/** 화면 위쪽에 있는 것은 아래 막대가 아니다 (넓은 화면의 위쪽 탭 막대 등) */
const LOWER_PART = 0.4

/** (x, y)에서 맨 위에 보이는 요소 — 알림 자신은 빼고 */
function topAt(doc: FloorDocument, x: number, y: number, skip: FloorElement | null): FloorElement | null {
  for (const el of doc.elementsFromPoint(x, y)) if (!skip || !skip.contains(el)) return el
  return null
}

/** 세로로 스크롤되는 상자인지 (가로로만 넘치는 줄은 아니다) */
function scrollsY(el: FloorElement, win: FloorWindow): boolean {
  const o = win.getComputedStyle(el).overflowY
  return (o === 'auto' || o === 'scroll') && el.scrollHeight > el.clientHeight + 1
}

/** floor 바로 위에 붙은 낮은 줄의 윗변 (없으면 null) */
function dockedAbove(doc: FloorDocument, win: FloorWindow, floor: number, skip: FloorElement | null): number | null {
  const vh = win.innerHeight
  const cx = win.innerWidth / 2
  let best: number | null = null
  for (let el = topAt(doc, cx, floor - 1, skip); el && el !== doc.body; el = el.parentElement) {
    // 스크롤되는 내용 안이면 붙은 줄이 아니다
    if (scrollsY(el, win)) return null
    const r = el.getBoundingClientRect()
    if (r.height > vh * DOCKED_MAX) break
    if (r.height > 0 && Math.abs(r.bottom - floor) <= 1.5 && r.left <= cx && r.right >= cx) best = r.top
  }
  return best !== null && best < floor - 1 ? best : null
}

/**
 * 알림의 아래 끝이 놓일 y (화면 위에서부터 px). 아래에 막대가 하나도 없으면 화면 높이.
 * skip: 알림 자신 (재는 동안 막대를 덮고 있어도 막대로 본다)
 */
export function toastFloor(doc: FloorDocument, win: FloorWindow, skip: FloorElement | null = null): number {
  const vh = win.innerHeight
  const cx = win.innerWidth / 2
  let floor = vh
  const found = doc.querySelectorAll(FLOOR_SELECTOR)
  for (let i = 0; i < found.length; i++) {
    const el = found[i]
    const r = el.getBoundingClientRect()
    if (r.height <= 0 || r.top >= floor || r.top < vh * LOWER_PART || r.left > cx || r.right < cx) continue
    // 시트·뷰어에 덮인 막대는 보이지 않는다 — 그 자리에 맨 위로 보이는 것이 이 막대여야
    const hit = topAt(doc, cx, Math.min(r.bottom - 1, r.top + 2), skip)
    if (!hit || !el.contains(hit)) continue
    floor = r.top
  }
  for (let i = 0; i < 4; i++) {
    const above = dockedAbove(doc, win, floor, skip)
    if (above === null) break
    floor = above
  }
  return floor
}
