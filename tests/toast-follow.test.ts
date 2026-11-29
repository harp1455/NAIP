/**
 * 떠 있는 알림이 다시 재는 때 (src/lib/toastFollow.ts) — 0.14 통합 검토(v014e).
 * 탭은 누를 때(mousedown)와 뗄 때(mouseup) 손가락 밑의 것을 따로 찾는다. 그 사이 알림이 옮겨 가면 click이 둘을 감싼 상자로 가
 * 아무것도 눌리지 않았다:
 * - 글을 치다 알림의 되돌리기를 누르면 버튼이 포커스를 가져가고(focusout·focusin), 알림이 그 자리에서 바로 다시 재어
 *   맨 위 자리에서 늘 자리로 내려갔다 — 되돌리기가 먹지 않았다 (6장 중 6장)
 * - 탭을 바꾸자마자(0.2초 안에) 알림이 갈 자리의 단추를 누르면, 그 단추가 포커스를 받는 순간 알림이 그 위로 옮겨 와 탭이 사라졌다
 * 브라우저의 탭 순서(터치: pointerdown → pointerup → mousedown → 포커스 → mouseup → click)를 그대로 흉내 낸다.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLLOW_MS, followToast, keepFocus, TAP_WAIT_MS, type ToastFollow } from '../src/lib/toastFollow'
import { toastMs } from '../src/stores/toast'

let doc: EventTarget
let win: EventTarget
let calls: boolean[]
let follow: ToastFollow

const fire = (type: string, target: EventTarget = doc): boolean => target.dispatchEvent(new Event(type, { cancelable: true }))

/** 누른 단추가 포커스를 가져가는 기본 동작 (mousedown 을 막지 않았으면) — 칸에서 빠지고 단추로 들어간다 */
const pressDefault = (press: Event): void => {
  if (press.defaultPrevented) return
  fire('focusout')
  fire('focusin')
}

/** 터치 탭 한 번 — 버튼의 onMouseDown 이 있으면 그것도 부른다 */
function tap(onMouseDown?: (e: Event) => void): void {
  fire('pointerdown')
  fire('pointerup')
  const press = new Event('mousedown', { cancelable: true })
  onMouseDown?.(press)
  doc.dispatchEvent(press)
  pressDefault(press)
  fire('mouseup')
  fire('click')
}

beforeEach(() => {
  vi.useFakeTimers()
  doc = new EventTarget()
  win = new EventTarget()
  calls = []
  follow = followToast({ doc: doc as never, win: win as never, own: () => false }, (recheck) => void calls.push(recheck))
})

afterEach(() => {
  follow.stop()
  vi.useRealTimers()
})

describe('followToast — the toast does not move in the middle of a tap', () => {
  it('measures once when the toast shows', () => {
    expect(calls).toEqual([false])
  })

  it('tapping 되돌리기 while typing: the focus change does not re-place the toast before the click lands', () => {
    // 예전: mousedown 의 기본 동작으로 포커스가 칸에서 버튼으로 옮겨 가며 바로 다시 재어, mouseup 은 아래 화면에 떨어졌다
    const before = calls.length
    fire('pointerdown')
    fire('pointerup')
    const press = new Event('mousedown', { cancelable: true })
    doc.dispatchEvent(press)
    pressDefault(press)
    expect(calls.length).toBe(before) // 아직 그 자리 — mouseup·click 도 되돌리기에 간다
    fire('mouseup')
    fire('click')
    expect(calls.length).toBe(before)
    vi.advanceTimersByTime(0)
    expect(calls.length).toBe(before + 1) // 탭이 끝난 뒤에 잰다
  })

  it('the action button keeps the focus in the field (no focus change at all, the keyboard stays up)', () => {
    const press = new Event('mousedown', { cancelable: true })
    keepFocus(press)
    expect(press.defaultPrevented).toBe(true)
    const before = calls.length
    tap(keepFocus)
    // 포커스가 바뀌지 않았으니 다시 잴 일도 없다 (0.2초 간격이 오기 전)
    vi.advanceTimersByTime(FOLLOW_MS - 1)
    expect(calls.length).toBe(before)
  })

  it('a quick tap on a button where the toast is about to land (right after a tab switch): measured after the click', () => {
    // 예전: 그 단추가 포커스를 받는 순간(focusin) 다시 재어 알림이 손가락 밑으로 옮겨 왔다 → mouseup 은 되돌리기, click 은 둘을 감싼 상자
    const before = calls.length
    fire('pointerdown')
    fire('pointerup')
    fire('mousedown')
    fire('focusin')
    expect(calls.length).toBe(before)
    fire('mouseup')
    fire('click')
    expect(calls.length).toBe(before)
    vi.advanceTimersByTime(0)
    expect(calls.length).toBe(before + 1)
  })

  it('mouse (pointerup comes after mousedown): the 0.2 s tick and the two-frame recheck wait for the click too', () => {
    const before = calls.length
    fire('pointerdown')
    fire('mousedown')
    fire('focusin')
    vi.advanceTimersByTime(FOLLOW_MS * 3)
    follow.request(true)
    expect(calls.length).toBe(before)
    fire('pointerup')
    fire('mouseup')
    fire('click')
    vi.advanceTimersByTime(0)
    // 미룬 것은 한 번만, 다시 고르기(recheck)였으면 그대로
    expect(calls.slice(before)).toEqual([true])
  })

  it('a press that never clicks (long press, scroll) lets go a moment after the finger lifts, or at once when cancelled', () => {
    let before = calls.length
    fire('pointerdown')
    vi.advanceTimersByTime(1000)
    fire('pointerup')
    vi.advanceTimersByTime(TAP_WAIT_MS - 1)
    expect(calls.length).toBe(before)
    vi.advanceTimersByTime(1)
    expect(calls.length).toBe(before + 1)

    before = calls.length
    fire('pointerdown')
    vi.advanceTimersByTime(FOLLOW_MS)
    fire('pointercancel')
    vi.advanceTimersByTime(0)
    expect(calls.length).toBe(before + 1)
  })

  it('with nothing pressed it follows at once, as before: focus, resize, sheet-in, the 0.2 s tick', () => {
    let n = calls.length
    fire('focusin')
    expect(calls.length).toBe(++n)
    fire('focusout')
    expect(calls.length).toBe(++n)
    fire('resize', win)
    expect(calls.length).toBe(++n)
    fire('animationstart')
    expect(calls.length).toBe(++n)
    vi.advanceTimersByTime(FOLLOW_MS)
    expect(calls.length).toBe(++n)
    follow.request(true)
    expect(calls.at(-1)).toBe(true)
  })

  it("the toast's own appear animation is not a reason to measure; stop() ends everything", () => {
    follow.stop()
    follow = followToast({ doc: doc as never, win: win as never, own: () => true }, (recheck) => void calls.push(recheck))
    const n = calls.length
    fire('animationstart')
    expect(calls.length).toBe(n)
    follow.stop()
    fire('focusin')
    fire('resize', win)
    vi.advanceTimersByTime(FOLLOW_MS * 5)
    expect(calls.length).toBe(n)
  })
})

describe('toastMs — how long a toast stays', () => {
  const unfavNote = '즐겨찾기에서 뺐습니다 — 보관 한도가 1,000장이라 다음 생성 때 지워질 수 있습니다'

  it('the result-tab unfavourite prune warning stays 4 s like the same note in the viewer (was 2 s)', () => {
    expect(unfavNote.length).toBeGreaterThan(30)
    expect(toastMs(unfavNote, false, false)).toBe(4000)
  })

  it('short notes, errors and toasts with a button keep their times', () => {
    expect(toastMs('복사했습니다', false, false)).toBe(2000)
    expect(toastMs('저장하지 못했습니다', true, false)).toBe(3500)
    expect(toastMs(unfavNote, true, false)).toBe(4000)
    expect(toastMs('시드를 무작위로 바꿨습니다', false, true)).toBe(6000)
    expect(toastMs(unfavNote, false, true)).toBe(6000)
  })
})
