/**
 * 떠 있는 알림(Toast)이 자리를 다시 재는 때 — 0.2초마다, 창 크기가 바뀔 때(키보드), 창·시트가 나타나기 시작할 때(sheet-in),
 * 포커스가 바뀔 때(글 치기 시작·끝).
 *
 * 누르는 동안(누른 때부터 그 탭의 click까지)은 옮기지 않는다. 탭은 누를 때(mousedown)와 뗄 때(mouseup) 손가락 밑의 것을
 * 따로 찾고, 둘이 다르면 click은 둘을 함께 감싼 상자로 가 아무것도 눌리지 않는다. 누른 단추가 포커스를 가져가면
 * (focusin·focusout) 알림이 그 자리에서 바로 다시 재어 옮겨 가, 그 사이에 알림이 손가락 밑으로 오거나 손가락 밑에서
 * 빠졌다 — 글을 치다 누른 되돌리기가 먹지 않았고, 탭을 바꾸자마자 누른 단추도 먹지 않았다.
 * 그 사이 다시 재야 했으면 탭이 끝난 바로 뒤에 잰다
 */

/** addEventListener 가 있는 것 (document·window, 시험에서는 EventTarget) */
export interface FollowTarget {
  addEventListener(type: string, listener: (e: Event) => void, options?: { capture?: boolean }): void
  removeEventListener(type: string, listener: (e: Event) => void, options?: { capture?: boolean }): void
}

/** 아래 화면의 단추보다 먼저 듣는다 (React 는 앱 뿌리에서 듣는다) */
const CAPTURE = { capture: true }

export interface ToastFollow {
  /** 다시 잰다 — 누르는 중이면 탭이 끝난 뒤에. recheck: 바닥이 그대로여도 자리를 다시 고른다 */
  request(recheck?: boolean): void
  stop(): void
}

/** 떠 있는 동안 다시 재는 간격 */
export const FOLLOW_MS = 200
/**
 * 손을 뗀 뒤 그 탭의 click을 기다리는 가장 긴 시간. 터치는 손을 뗀(pointerup) 다음에 mousedown·mouseup·click이 온다.
 * click이 오지 않는 누르기(길게 누르기 등)도 이만큼 뒤에는 다시 잰다
 */
export const TAP_WAIT_MS = 300

/**
 * 알림의 버튼(되돌리기)을 누를 때 포커스를 가져가지 않는다 — 글을 치던 칸에 포커스(키보드)가 그대로 남는다.
 * 버튼의 onMouseDown 에 단다 (프롬프트 편집기의 도구 줄과 같이)
 */
export function keepFocus(e: { preventDefault(): void }): void {
  e.preventDefault()
}

/**
 * 알림이 떠 있는 동안 measure 를 부를 때를 정한다. 처음 한 번은 바로 잰다.
 * own: 알림 자신 안의 것인가 (알림 자신이 나타나는 움직임에는 다시 재지 않는다)
 */
export function followToast(
  target: { doc: FollowTarget; win: FollowTarget; own: (node: EventTarget | null) => boolean },
  measure: (recheck: boolean) => void
): ToastFollow {
  const { doc, win, own } = target
  /** 누르는 중 (pointerdown부터 그 탭의 click까지) */
  let held = false
  /** 누르는 동안 다시 재려 했다 — 'recheck'면 자리도 다시 고른다 */
  let missed: 'none' | 'measure' | 'recheck' = 'none'
  let timer: ReturnType<typeof setTimeout> | undefined
  const request = (recheck = false): void => {
    if (!held) return measure(recheck)
    if (recheck) missed = 'recheck'
    else if (missed === 'none') missed = 'measure'
  }
  const tick = (): void => request()
  const onAnimation = (e: Event): void => {
    if (!own(e.target)) request()
  }
  const hold = (): void => {
    held = true
    clearTimeout(timer)
  }
  /** ms 뒤에 누르기를 끝낸다 — 그 사이 미룬 것이 있으면 그때 잰다 */
  const release = (ms: number): void => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      held = false
      const was = missed
      missed = 'none'
      if (was !== 'none') measure(was === 'recheck')
    }, ms)
  }
  const onUp = (): void => release(TAP_WAIT_MS)
  // 스크롤로 바뀐 누르기 — click은 오지 않는다
  const onCancel = (): void => release(0)
  // 탭이 끝났다 — 이 click을 처리한 다음에 잰다 (창을 여는 단추면 그 창까지 보고)
  const onClick = (): void => {
    if (held) release(0)
  }
  measure(false)
  const interval = setInterval(tick, FOLLOW_MS)
  win.addEventListener('resize', tick)
  doc.addEventListener('animationstart', onAnimation, CAPTURE)
  doc.addEventListener('focusin', tick)
  doc.addEventListener('focusout', tick)
  doc.addEventListener('pointerdown', hold, CAPTURE)
  doc.addEventListener('pointerup', onUp, CAPTURE)
  doc.addEventListener('pointercancel', onCancel, CAPTURE)
  doc.addEventListener('click', onClick, CAPTURE)
  return {
    request,
    stop: () => {
      clearInterval(interval)
      clearTimeout(timer)
      win.removeEventListener('resize', tick)
      doc.removeEventListener('animationstart', onAnimation, CAPTURE)
      doc.removeEventListener('focusin', tick)
      doc.removeEventListener('focusout', tick)
      doc.removeEventListener('pointerdown', hold, CAPTURE)
      doc.removeEventListener('pointerup', onUp, CAPTURE)
      doc.removeEventListener('pointercancel', onCancel, CAPTURE)
      doc.removeEventListener('click', onClick, CAPTURE)
    }
  }
}
