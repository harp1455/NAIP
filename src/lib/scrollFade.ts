import { useCallback, useRef } from 'react'

/** 가로로 더 밀 수 있으면(오른쪽에 가려진 것이 있으면) true — 끝까지 밀었거나 다 보이면 false */
export function hasMoreRight(el: { scrollLeft: number; clientWidth: number; scrollWidth: number }): boolean {
  return el.scrollLeft + el.clientWidth < el.scrollWidth - 1
}

/**
 * 가로로 미는 칩 줄의 끝을 흐리게 — 오른쪽에 가려진 칩이 있을 때만 data-more 를 단다 (SCROLL_FADE 클래스와 함께 쓴다).
 * 좁은 화면에서 칩이 잘려 보이는데 밀 수 있다는 표시가 없었다
 */
export function useScrollFade(): (el: HTMLElement | null) => void {
  const cleanup = useRef<(() => void) | null>(null)
  return useCallback((el: HTMLElement | null) => {
    cleanup.current?.()
    cleanup.current = null
    if (!el) return
    const update = (): void => {
      if (hasMoreRight(el)) el.dataset.more = ''
      else delete el.dataset.more
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    ro?.observe(el)
    // 칩이 늘거나 줄어도 (숫자가 바뀌어도) 다시 본다
    const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(update)
    mo?.observe(el, { childList: true, subtree: true, characterData: true })
    cleanup.current = () => {
      el.removeEventListener('scroll', update)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [])
}

/** useScrollFade 와 함께 다는 클래스 — 가려진 칩이 있으면 오른쪽 끝 28px 를 흐린다 */
export const SCROLL_FADE = 'data-[more]:[mask-image:linear-gradient(to_right,#000_calc(100%-28px),transparent)]'
