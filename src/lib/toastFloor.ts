import { isTextEntry, type FocusLike } from './typing'

/**
 * 알림(Toast)을 띄울 자리. 알림은 맨 위 층(화면·시트·확인 창)에서 사람이 다음에 누를 것을 덮지 않는 곳에 뜬다.
 *
 * 바닥(floor) — 알림 아래 끝이 놓일 높이. 그 아래는 덮지 않는다 (placeFloor):
 * 1. 화면 아래에 붙은 막대들(탭 막대·생성 막대·결과 탭의 최근 그림 줄·시트와 뷰어의 아래 단추 줄·태그 자동완성 줄)
 *    가운데 가장 위의 윗변 — 생성·중지·대기열 같은 단추를 덮지 않게 (toastFloor).
 *    막대 높이는 그때그때 다르다 (장 사이 간격 줄, 생성 중 대기 줄, 오류 줄 …). 그래서 정해 둔 px가 아니라 화면에서 잰다:
 *    - 아래 막대로 알려진 것(아래 탭 막대·footer·자동완성 줄·data-toast-floor) 중 화면 가운데 세로줄에 걸치고,
 *      시트·뷰어에 덮이지 않은 것의 윗변
 *    - 그 바로 위에 딱 붙은 낮은 줄도 넘는다 (생성 막대, 그 위의 최근 그림 줄) — 세로로 스크롤되는 내용 안은 빼고
 * 2. 맨 위에 열린 확인 카드(aria-modal — 토큰 한도·저장하지 않은 내용·프리셋 옮기기 …)와 겹치면 카드 위, 어두운 바탕에 뜬다.
 *    알림이 카드의 단추(그래도 생성·취소·계속 편집)를 덮으면 그 단추를 누른 손가락이 알림의 되돌리기를 누른다.
 *    아래 단추 줄(footer)이 있는 시트는 1처럼 그 줄 위다
 * 3. 글을 치고 있는 칸(포커스가 있는 입력칸과 그 도구 줄, data-field-box)과 겹치면 그 칸 위 — 키보드 바로 위의 칸을 덮지 않게
 * 4. 위로 올릴 자리가 없으면 화면 맨 위(상태 표시줄 아래)에서 멈춘다
 *
 * 가로 자리(toastAlign) — 보통 가운데. 알림의 버튼(되돌리기) 아래에 누를 것(목록 오른쪽의 ↑↓·복제 단추 등)이 오면
 * 그것이 덜 오는 왼쪽·오른쪽으로 비킨다 — 그 단추를 누르려던 손가락이 되돌리기를 누르지 않게
 */

/** 재는 데 쓰는 DOM의 일부 (시험에서 흉내 낼 수 있게) */
export interface FloorElement {
  getBoundingClientRect(): { top: number; bottom: number; left: number; right: number; height: number }
  contains(other: FloorElement | null): boolean
  readonly parentElement: FloorElement | null
  readonly scrollHeight: number
  readonly clientHeight: number
  /** 자신부터 위로 selector에 맞는 첫 요소 */
  closest?(selector: string): FloorElement | null
}

export interface FloorDocument {
  querySelectorAll(selector: string): ArrayLike<FloorElement>
  elementsFromPoint(x: number, y: number): FloorElement[]
  readonly body: FloorElement | null
  /** 포커스가 있는 요소 (글을 치는 칸) */
  readonly activeElement?: (FloorElement & FocusLike) | null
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

/** 열린 창 (확인 카드·시트). 화면을 다 덮는 시트는 그 아래 단추 줄이 바닥이다 */
export const MODAL_SELECTOR = '[aria-modal="true"]'

/** 글 칠 칸과 그 도구 줄(강조·붙여넣기·비우기)을 함께 감싼 상자 — 없으면 칸만 본다 */
export const FIELD_BOX_SELECTOR = '[data-field-box]'

/** 누를 수 있는 것 — 알림이 덮으면 보이지 않거나(글자 부분) 탭을 가로챈다(버튼 부분) */
export const CONTROL_SELECTOR = [
  'button:not(:disabled)',
  'a[href]',
  'input:not(:disabled):not([type="hidden"])',
  'textarea:not(:disabled)',
  'select:not(:disabled)',
  'label',
  'summary',
  '[contenteditable="true"]',
  ...['button', 'option', 'checkbox', 'radio', 'switch', 'tab', 'slider', 'menuitem'].map(
    (r) => `[role="${r}"]:not([aria-disabled="true"])`
  )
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
  /** 큰 상자(내용)를 지났다 — 그보다 위의 것은 줄이 아니지만, 스크롤되는 상자 안인지는 끝까지 본다 */
  let tall = false
  for (let el = topAt(doc, cx, floor - 1, skip); el && el !== doc.body; el = el.parentElement) {
    // 스크롤되는 내용 안이면 붙은 줄이 아니다 (스크롤해서 마침 바닥에 닿은 칸·제목 줄 등)
    if (scrollsY(el, win)) return null
    if (tall) continue
    const r = el.getBoundingClientRect()
    if (r.height > vh * DOCKED_MAX) {
      tall = true
      continue
    }
    if (r.height > 0 && Math.abs(r.bottom - floor) <= 1.5 && r.left <= cx && r.right >= cx) best = r.top
  }
  return best !== null && best < floor - 1 ? best : null
}

/**
 * 아래 막대들의 윗변 (화면 위에서부터 px). 아래에 막대가 하나도 없으면 화면 높이.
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

// ── 자리 잡기 (막대 + 확인 창 + 글 치는 칸, 가로 자리) ─────────────────────────────

/** 알림의 크기와 여백 */
export interface ToastBox {
  /** 알림(둥근 상자) 너비·높이 */
  width: number
  height: number
  /** 버튼(되돌리기 등)의 자리 — 알림 왼쪽 위에서부터. 버튼이 없으면 null. 알림에서 누를 수 있는 곳은 여기뿐이다 */
  action: { left: number; top: number; width: number; height: number } | null
  /** 바닥(막대·창)과 알림 사이 */
  gap: number
  /** 화면 양옆 여백 (가로로 옮길 때 이만큼 띄운다) */
  margin: number
  /** 화면 위·아래 안전 영역 (상태 표시줄·탐색 줄) */
  insetTop: number
  insetBottom: number
  /** 알림 자신 (재는 동안 막대를 덮고 있어도 막대로 본다) */
  skip: FloorElement | null
}

export type ToastAlign = 'center' | 'start' | 'end'

/** 아래에 막대가 없을 때·화면 맨 위에서 멈출 때 화면 끝과 알림 사이 (gap과 더해 16px) */
const EDGE = 8

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

/**
 * 화면을 덮는 시트·창인가 (휴대폰의 시트, 선별 화면) — 확인 카드가 아니다. 시트는 화면 위 끝에 딱 붙고,
 * 확인 카드는 바탕 여백(12px)만큼 떨어져 있거나, 화면보다 길면 위로 넘친다
 */
function fullScreen(r: { top: number; height: number }, vh: number): boolean {
  return Math.abs(r.top) <= 1 && r.height >= vh * 0.6
}

/** el 안의 (x, y)에서 맨 위로 보이는 것이 el 안의 것인가 — 다른 창에 덮이지 않았나 */
function shown(doc: FloorDocument, el: FloorElement, x: number, y: number, skip: FloorElement | null): boolean {
  const hit = topAt(doc, x, y, skip)
  return !!hit && el.contains(hit)
}

/** 알림이 floor 위에 놓일 때의 세로 범위와 r이 겹치나 */
function overlapsBand(r: { top: number; bottom: number }, floor: number, box: ToastBox): boolean {
  const bottom = floor - box.gap
  return r.top < bottom && r.bottom > bottom - box.height
}

/** 맨 위에 열린 확인 카드와 겹치면 그 카드의 윗변 */
function clearModalCard(doc: FloorDocument, win: FloorWindow, floor: number, box: ToastBox): number {
  const vh = win.innerHeight
  const cx = win.innerWidth / 2
  const found = doc.querySelectorAll(MODAL_SELECTOR)
  let next = floor
  for (let i = 0; i < found.length; i++) {
    const el = found[i]
    const r = el.getBoundingClientRect()
    if (r.height <= 0 || fullScreen(r, vh)) continue
    // 카드 안의 아래 단추 줄(footer)이 바닥이면 시트와 같다 — 그 줄 위에 뜬다
    if (floor > r.top && floor < r.bottom) continue
    if (!overlapsBand(r, floor, box)) continue
    if (!shown(doc, el, clamp(cx, r.left + 1, r.right - 1), Math.max(r.top, 0) + 2, box.skip)) continue
    next = Math.min(next, r.top)
  }
  return next
}

/** 글을 치고 있는 칸(과 그 도구 줄)과 겹치면 그 칸의 윗변 */
function clearFocusedField(doc: FloorDocument, win: FloorWindow, floor: number, box: ToastBox): number {
  const el = doc.activeElement
  if (!el || !isTextEntry(el)) return floor
  const field = el.closest?.(FIELD_BOX_SELECTOR) ?? el
  const r = field.getBoundingClientRect()
  const top = Math.max(r.top, 0)
  const bottom = Math.min(r.bottom, floor)
  // 화면 밖이거나 막대 뒤, 또는 알림 자리와 겹치지 않는다
  if (bottom <= top || !overlapsBand(r, floor, box)) return floor
  // 다른 창에 덮인 칸 (칸에 포커스를 둔 채 창이 열렸다)
  if (!shown(doc, field, clamp(win.innerWidth / 2, r.left + 1, r.right - 1), (top + bottom) / 2, box.skip)) return floor
  return Math.min(floor, r.top)
}

/**
 * 알림 아래 끝 + gap 이 놓일 y (화면 위에서부터 px) — 막대·확인 카드·글 치는 칸을 덮지 않는 가장 낮은 곳.
 * 아래에 아무것도 없으면 화면 아래 안전 영역 위. 화면 위(안전 영역 아래)를 넘지는 않는다 —
 * 올릴 자리가 없으면 맨 위에서 카드·칸의 윗부분(제목·첫 줄)을 덮는다. 아래쪽 단추·도구 줄보다 낫다
 */
export function placeFloor(doc: FloorDocument, win: FloorWindow, box: ToastBox): number {
  const vh = win.innerHeight
  let floor = toastFloor(doc, win, box.skip)
  if (floor >= vh) floor = vh - box.insetBottom - EDGE
  floor = clearModalCard(doc, win, floor, box)
  floor = clearFocusedField(doc, win, floor, box)
  return Math.max(floor, box.insetTop + EDGE + box.height + box.gap)
}

/** 상자 (left, top, width, height) 아래에서 맨 위로 보이는 누를 것들 — 12px 간격으로 찍어 본다 */
function controlsUnder(doc: FloorDocument, left: number, top: number, width: number, height: number, skip: FloorElement | null): Set<FloorElement> {
  const out = new Set<FloorElement>()
  const right = left + width
  const bottom = top + height
  const ys = [top + 3, (top + bottom) / 2, bottom - 3]
  const xs: number[] = []
  for (let x = left + 3; x < right - 3; x += 12) xs.push(x)
  xs.push(right - 3)
  for (const x of xs) {
    for (const y of ys) {
      const c = topAt(doc, x, y, skip)?.closest?.(CONTROL_SELECTOR)
      if (c) out.add(c)
    }
  }
  return out
}

/** 알림을 (left, top)에 놓았을 때 그 아래 누를 것 — 알림 전체, 버튼 아래 */
function coveredControls(
  doc: FloorDocument,
  left: number,
  top: number,
  box: ToastBox
): { all: Set<FloorElement>; action: Set<FloorElement> } {
  const a = box.action
  return {
    all: controlsUnder(doc, left, top, box.width, box.height, box.skip),
    action: a ? controlsUnder(doc, left + a.left, top + a.top, a.width, a.height, box.skip) : new Set()
  }
}

/**
 * 가로 자리 — 알림의 버튼(되돌리기) 아래에 오는 누를 것이 가장 적은 곳. 그 자리를 누르면 그것 대신 되돌리기가 눌린다
 * (목록 오른쪽의 ↑↓·복제 단추, 칸 아래의 붙여넣기 등). 버튼이 없는 알림은 아무것도 가로채지 않으므로 늘 가운데.
 * 가운데가 다른 곳만큼 좋으면 가운데 — 덜 좋을 때만 옆으로 비키고, 그때는 알림 전체가 덮는 것이 적은 쪽 (같으면 왼쪽)
 */
export function toastAlign(doc: FloorDocument, win: FloorWindow, floor: number, box: ToastBox): ToastAlign {
  if (!box.action) return 'center'
  const vw = win.innerWidth
  const width = Math.min(box.width, vw - 2 * box.margin)
  const center = (vw - width) / 2
  // 거의 꽉 찬 알림은 옮길 곳이 없다
  if (center - box.margin < EDGE) return 'center'
  const top = floor - box.gap - box.height
  const sized = { ...box, width }
  const mid = coveredControls(doc, center, top, sized)
  if (mid.action.size === 0) return 'center'
  let best: ToastAlign = 'center'
  let bestAction = mid.action.size
  let bestAll = mid.all.size
  const sides: [ToastAlign, number][] = [
    ['start', box.margin],
    ['end', vw - box.margin - width]
  ]
  for (const [align, left] of sides) {
    const { all, action } = coveredControls(doc, left, top, sized)
    if (action.size < bestAction || (best !== 'center' && action.size === bestAction && all.size < bestAll)) {
      best = align
      bestAction = action.size
      bestAll = all.size
    }
  }
  return best
}
