/**
 * 설정의 알림 줄 — 알림이 꺼져 있을 때만 보이고, 물어볼 수 있으면 "켜기", 두 번 거부했거나 앱 알림을 꺼 두었으면 "설정 열기".
 */
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { NotifyRow, notifyStore } from '../src/components/NotifyRow'
import type { NotifyState } from '../src/lib/native'

function render(state: NotifyState | null): string {
  const kept = { ...notifyStore.getInitialState() }
  Object.assign(notifyStore.getInitialState(), { state })
  try {
    return renderToString(createElement(NotifyRow))
  } finally {
    Object.assign(notifyStore.getInitialState(), kept)
  }
}

describe('알림 줄', () => {
  it('알림이 켜져 있거나 아직 모르면 보이지 않는다', () => {
    expect(render('granted')).toBe('')
    expect(render(null)).toBe('')
  })
  it('물어볼 수 있으면 "켜기"와 무엇이 안 보이는지', () => {
    const html = render('prompt')
    expect(html).toContain('알림이 꺼져 있습니다')
    expect(html).toContain('중지')
    expect(html).toContain('시간 한도')
    expect(html).toContain('>켜기<')
  })
  it('더 물을 수 없으면 앱 알림 설정을 여는 단추', () => {
    expect(render('denied')).toContain('>설정 열기<')
  })
})
