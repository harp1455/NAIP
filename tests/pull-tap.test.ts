/**
 * 끌거나 눌러 여닫는 손잡이(결과 줄·캐릭터 패널) — 누르기는 손을 뗄 때가 아니라 뒤따르는 click에서 여닫는다.
 * 손을 뗄 때 열면 새로 그려진 결과 화면의 단추(바로 저장·즐겨찾기)가 그 click을 받았다.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { tapGate } from '../src/lib/clickGuard'

describe('누르기는 click에서 여닫는다', () => {
  it('누르고(끌지 않고) 떼면 click 한 번에 여닫는다', () => {
    const g = tapGate()
    g.down()
    g.up(false)
    expect(g.click()).toBe(true)
    // 같은 click이 두 번 오지는 않지만, 와도 다시 바꾸지 않는다
    g.down()
    g.up(false)
    expect(g.click()).toBe(true)
  })
  it('끈 뒤의 click(마우스, 조금만 움직인 터치)은 버린다 — 놓은 자리로 이미 정했다', () => {
    const g = tapGate()
    g.down()
    g.up(true)
    expect(g.click()).toBe(false)
    // 다음 누르기는 다시 받는다
    g.down()
    g.up(false)
    expect(g.click()).toBe(true)
  })
  it('취소된 손놀림 뒤의 click은 버린다', () => {
    const g = tapGate()
    g.down()
    g.cancel()
    expect(g.click()).toBe(false)
  })
  it('누르지 않고 온 click(화면 읽기 프로그램)은 받는다', () => {
    expect(tapGate().click()).toBe(true)
  })
})

describe('손을 뗄 때 바로 여닫지 않는다 (결과 줄·캐릭터 패널)', () => {
  // 손을 뗄 때 누르기를 바로 여닫던 코드(settlePull(open, p.moved, …), toggleDrawer를 onUp에서)가 돌아오지 않게
  it('결과 줄은 끌었을 때만 pointerup에서 정하고, 누르기는 onClick에서', () => {
    const src = readFileSync(new URL('../src/components/ResultPull.tsx', import.meta.url), 'utf8')
    const up = src.slice(src.indexOf('const up ='), src.indexOf('const cancel ='))
    expect(up).toContain('if (p.moved) setOpen(')
    expect(up).not.toMatch(/setOpen\(settlePull\(open, p\.moved/)
    expect(src).toMatch(/onClick: click/)
  })
  it('캐릭터 패널 손잡이도 같다', () => {
    const src = readFileSync(new URL('../src/components/CastDrawer.tsx', import.meta.url), 'utf8')
    const up = src.slice(src.indexOf('const onUp ='), src.indexOf('const onCancel ='))
    expect(up).not.toContain('toggleDrawer')
    expect(src).toContain('onClick={onClick}')
  })
})
