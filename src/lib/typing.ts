/**
 * 글을 치는 동안 — 입력칸에 포커스가 있고 키보드 때문에 화면이 줄었을 때 — body 에 `typing` 을 붙인다.
 * index.css 가 그동안 아래 탭·생성 줄(.typing-hide)과 프로젝트 화면 고르기를 숨겨, 작은 휴대폰에서도 입력칸이 넉넉히 보이게 한다.
 * - 키보드가 없으면(화면이 줄지 않았으면) 포커스가 있어도 숨기지 않는다
 * - 포커스가 빠지거나(blur) 키보드를 내리면(뒤로가기로 키보드만 닫아도) 바로 되돌린다
 */
export const TYPING_CLASS = 'typing'
/** 화면 높이가 이보다 많이 줄어야 키보드로 본다 (주소창·작은 변화는 무시) */
export const KEYBOARD_MIN_PX = 150

/** DOM 요소 중 여기서 보는 것만 (테스트에서 흉내 내기 쉽게) */
export interface FocusLike {
  tagName?: string
  type?: string
  readOnly?: boolean
  disabled?: boolean
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

/** 글을 치는 동안 숨기는 것 (index.css) — 그 안의 칸(생성 줄의 장수 등)을 누른 것이면 숨기지 않는다 */
export const TYPING_HIDE = '.typing-hide'

const TEXT_INPUTS = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'password', 'number'])

/** 키보드를 띄우는 입력칸인가 (체크박스·범위·버튼은 아니다) */
export function isTextEntry(el: FocusLike | null | undefined): boolean {
  if (!el || el.readOnly || el.disabled) return false
  const tag = (el.tagName ?? '').toUpperCase()
  if (tag === 'TEXTAREA') return true
  if (tag === 'INPUT') return TEXT_INPUTS.has((el.type ?? '').toLowerCase())
  return el.isContentEditable === true
}

export interface TypingEnv {
  /** 지금 포커스가 있는 요소 */
  active(): FocusLike | null
  /** 지금 보이는 높이 (키보드가 열리면 준다) */
  height(): number
  /** 화면 너비 — 바뀌면(돌리기) 기준 높이를 새로 잡는다 */
  width(): number
  /**
   * 기기 화면 높이 (지금 방향, 키보드와 상관없음). 모르면 0 — 키보드를 연 채 화면을 돌렸을 때
   * 새 방향의 기준 높이를 어림하는 데만 쓴다
   */
  screenHeight?(): number
  /** typing 을 켜고 끈다 (바뀔 때만 부른다) */
  set(on: boolean): void
}

/**
 * 기준 높이(키보드가 없을 때의 높이)와 지금 높이·포커스로 typing 을 정한다.
 * - 글 칠 칸에 포커스가 없을 때의 높이를 그대로 기준으로 삼는다 — 화면 나누기 등으로 창이 줄어도
 *   (키보드 없이) 칸을 누르기만 해서는 숨기지 않는다 (하드웨어 키보드 포함)
 * - 포커스가 있는 동안에는 기준을 늘리기만 한다 (키보드가 열려 준 높이를 기준으로 삼지 않게)
 * - 키보드를 연 채 화면을 돌리면 새 방향의 키보드 없는 높이를 모른다 — 기기 화면 높이에서
 *   돌리기 전 화면 밖에 있던 높이(상태 표시줄·탐색 줄)를 빼서 어림한다. 모르면 지금 높이 (숨기지 않는 쪽)
 */
export function createTypingWatch(env: TypingEnv): { update: () => boolean; readonly on: boolean } {
  const screen = (): number => {
    const v = env.screenHeight?.() ?? 0
    return Number.isFinite(v) && v > 0 ? v : 0
  }
  let baseWidth = env.width()
  let base = env.height()
  /** 키보드가 없을 때 화면에서 보이는 칸 밖의 높이 (상태 표시줄·탐색 줄). 모르면 null */
  let chrome: number | null = null
  const learn = (h: number): void => {
    base = h
    const sh = screen()
    chrome = sh >= h ? sh - h : null
  }
  learn(base)
  let on = false
  return {
    get on() {
      return on
    },
    update() {
      const w = env.width()
      const h = env.height()
      const el = env.active()
      const field = isTextEntry(el)
      if (w !== baseWidth) {
        baseWidth = w
        const sh = screen()
        // 칸에 포커스가 있으면 키보드가 열려 있을 수 있다 — 어림한 기준과 지금 높이 중 큰 것
        if (field && chrome !== null && sh > 0) base = Math.max(h, sh - chrome)
        else base = h
      }
      if (!field) learn(h)
      else if (h > base) base = h
      // 숨길 줄 안의 칸이면(생성 줄의 장수 칸) 숨기지 않는다 — 숨기면 치던 칸이 사라진다
      const next = field && !el?.closest?.(TYPING_HIDE) && base - h > KEYBOARD_MIN_PX
      if (next !== on) {
        on = next
        env.set(on)
      }
      return on
    }
  }
}

/** 기기 화면 높이 (지금 방향). 웹뷰가 돌려도 width·height 를 바꾸지 않는 경우가 있어 방향으로 고른다 */
export function screenHeightOf(win: Pick<Window, 'screen'>): number {
  const s = win.screen as (Screen & { orientation?: { type?: string } }) | undefined
  if (!s || !s.width || !s.height) return 0
  const type = s.orientation?.type
  if (!type) return s.height
  return type.startsWith('landscape') ? Math.min(s.width, s.height) : Math.max(s.width, s.height)
}

/** 브라우저에 붙인다 — 떼는 함수를 돌려준다 */
export function watchTyping(win: Window = window): () => void {
  const doc = win.document
  const vv = win.visualViewport
  const watch = createTypingWatch({
    active: () => doc.activeElement,
    height: () => Math.min(win.innerHeight, vv?.height ?? win.innerHeight),
    width: () => win.innerWidth,
    screenHeight: () => screenHeightOf(win),
    set: (on) => doc.body.classList.toggle(TYPING_CLASS, on)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  // focusout 순간에는 activeElement 가 아직 body 라서, 다음 칸으로 옮겨 가는 중인지 한 박자 뒤에 본다
  const later = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => watch.update(), 0)
  }
  const now = (): void => void watch.update()
  doc.addEventListener('focusin', now)
  doc.addEventListener('focusout', later)
  win.addEventListener('resize', now)
  vv?.addEventListener('resize', now)
  return () => {
    clearTimeout(timer)
    doc.removeEventListener('focusin', now)
    doc.removeEventListener('focusout', later)
    win.removeEventListener('resize', now)
    vv?.removeEventListener('resize', now)
    doc.body.classList.remove(TYPING_CLASS)
  }
}
