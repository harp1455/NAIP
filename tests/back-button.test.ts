/**
 * 안드로이드 뒤로 가기 — 열린 창이 없으면 프롬프트 탭으로, 프롬프트 탭이면 앱을 뒤로 보낸다 (끝내지 않는다).
 */
import { describe, expect, it, vi } from 'vitest'
import { handleBack } from '../src/lib/back'

describe('뒤로 가기', () => {
  it('다른 탭(설정·히스토리 등)에서는 먼저 프롬프트 탭으로 간다', () => {
    const home = vi.fn()
    const minimize = vi.fn()
    expect(handleBack(false, home, minimize)).toBe('home')
    expect(home).toHaveBeenCalledTimes(1)
    expect(minimize).not.toHaveBeenCalled()
  })
  it('프롬프트 탭에서는 앱을 뒤로 보낸다 — 생성 중이 아니어도 (올리기·내보내기·되돌리기가 이어지게)', () => {
    const home = vi.fn()
    const minimize = vi.fn()
    expect(handleBack(true, home, minimize)).toBe('minimized')
    expect(minimize).toHaveBeenCalledTimes(1)
    expect(home).not.toHaveBeenCalled()
  })
})
