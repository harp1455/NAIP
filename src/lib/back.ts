import { useEffect, useRef } from 'react'

/** 열려 있는 시트/뷰어의 닫기 핸들러 스택 — 안드로이드 뒤로가기가 맨 위부터 닫는다 */
const stack: (() => void)[] = []

export function closeTop(): boolean {
  const top = stack[stack.length - 1]
  if (!top) return false
  top()
  return true
}

/**
 * 안드로이드 뒤로 가기: 열린 창(맨 위)부터 닫고, 없으면 첫 화면(프롬프트 탭)으로 가고, 첫 화면이면 앱을 뒤로 보낸다.
 * 앱을 닫지는 않는다 (exitApp은 액티비티를 끝내 웹뷰가 없어진다 — 화면 밖에서 도는 R2 올리기·내보내기가 멈추고,
 * 되돌리기·"실패 N장 다시 생성" 같은 메모리 상태도 사라진다. Android 12+ 의 기본 뒤로 가기도 앱을 뒤로 보낸다)
 */
export function handleBack(atHome: boolean, goHome: () => void, minimize: () => void): 'closed' | 'home' | 'minimized' {
  if (closeTop()) return 'closed'
  if (!atHome) {
    goHome()
    return 'home'
  }
  minimize()
  return 'minimized'
}

export function useBackClose(onClose: () => void): void {
  const ref = useRef(onClose)
  ref.current = onClose
  useEffect(() => {
    const handler = (): void => ref.current()
    stack.push(handler)
    return () => {
      const i = stack.lastIndexOf(handler)
      if (i >= 0) stack.splice(i, 1)
    }
  }, [])
}
