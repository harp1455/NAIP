/**
 * 복원이 프롬프트 칸을 앱을 열 때와 같은 모양으로 넣는지 — 손으로 고친 백업의 숫자 seed·모르는 키·빠진 params 칸.
 * 예전에는 seed가 숫자로 들어가 다음 생성에서 seed.trim()이 멈췄고, 앱을 다시 열어도 그대로였다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import { planRestore } from '../src/backup'
import { applyRestorePlan, normalizeBackupData } from '../src/backup/stores'
import type { BackupData } from '../src/backup/types'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { sampleData } from './helpers/sample'

function restorePrompt(prompt: Record<string, unknown>): void {
  const data = { ...sampleData(), prompt } as unknown as BackupData
  applyRestorePlan(planRestore({}, normalizeBackupData(data), { mode: 'overwrite' }))
}

beforeEach(() => {
  usePrompt.setState({ base: 'now', seed: '', count: 1, params: withParamDefaults({}), activePresetId: null, presetSwitch: 'ask' })
})

describe('프롬프트 섹션 복원', () => {
  it('숫자 seed는 글자로, 모르는 키는 넣지 않고, params 빈칸은 기본값으로', () => {
    restorePrompt({ base: 'masterpiece', seed: 12345, junk: 'x', params: { model: 'nai-diffusion-4-5-full', steps: 20 } })
    const s = usePrompt.getState() as unknown as Record<string, unknown>
    expect(s.base).toBe('masterpiece')
    expect(s.seed).toBe('12345')
    expect(() => (s.seed as string).trim()).not.toThrow()
    expect('junk' in s).toBe(false)
    expect(s.params).toEqual({ ...withParamDefaults({}), model: 'nai-diffusion-4-5-full', steps: 20 })
  })

  it('형식이 틀린 칸은 지금 값을 그대로 둔다', () => {
    restorePrompt({ base: 42, seed: { x: 1 }, count: 'many', activePresetId: 'a', presetSwitch: 'nope', params: 'bad' })
    const s = usePrompt.getState()
    expect(s.base).toBe('now')
    expect(s.seed).toBe('')
    expect(s.count).toBe(1)
    expect(s.activePresetId).toBeNull()
    expect(s.presetSwitch).toBe('ask')
    expect(s.params).toEqual(withParamDefaults({}))
    expect(typeof s.set).toBe('function')
  })

  it('맞는 값은 그대로 넣는다', () => {
    restorePrompt({ base: 'a', additional: 'b', detail: 'c', negative: 'd', seed: '7', count: 4, activePresetId: 12, presetSwitch: 'saveNew' })
    expect(usePrompt.getState()).toMatchObject({ base: 'a', additional: 'b', detail: 'c', negative: 'd', seed: '7', count: 4, activePresetId: 12, presetSwitch: 'saveNew' })
  })
})
