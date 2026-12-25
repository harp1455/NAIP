/// <reference types="node" />
/**
 * 새 프로젝트는 프롬프트 탭에서 다듬은 고정 프롬프트·네거티브를 화풍·공통 네거티브로 가져온다 (만들기 시트의 스위치, 기본 켬) —
 * 전에는 모델·해상도만 가져와 빈 화풍으로 시작해 밋밋한 그림이 나왔다
 */
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
})

import { createFromScreen } from '../src/components/project/ProjectPane'
import { useProjects } from '../src/project/store'
import { usePrompt } from '../src/stores/prompt'

const project = (id: string) => useProjects.getState().projects.find((p) => p.id === id)!

describe('새 프로젝트 만들기', () => {
  it('프롬프트 탭의 고정 프롬프트 → 화풍, 네거티브 → 공통 네거티브 (설정도 그대로)', () => {
    usePrompt.setState({ base: '  artist:abc, masterpiece  ', negative: ' lowres ', params: { ...usePrompt.getState().params, width: 832, height: 1216 } })
    const p = project(createFromScreen('봄', 'generate', true))
    expect(p.stylePrompt).toBe('artist:abc, masterpiece')
    expect(p.negative).toBe('lowres')
    expect([p.params.width, p.params.height]).toEqual([832, 1216])
  })

  it('끄면 예전처럼 빈 화풍 (설정만)', () => {
    usePrompt.setState({ base: 'artist:abc', negative: 'lowres' })
    const p = project(createFromScreen('여름', 'generate', false))
    expect(p.stylePrompt).toBe('')
    expect(p.negative).toBe('')
  })
})
