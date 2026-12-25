/// <reference types="node" />
/** 씬 탭 "예약 비우기" 되돌리기 — 그사이 다시 예약한 씬은 덮지 않는다 (네트워크는 부르지 않는다) */
import 'fake-indexeddb/auto'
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import { useScenes, type Scene } from '../src/stores/scenes'
import { runToastAction, useToast } from '../src/stores/toast'
import { clearReserveWithUndo } from '../src/components/ScenePane'

const scene = (id: number, reserve: number): Scene => ({ id, name: `씬${id}`, prompt: '', negative: '', folderId: null, reserve }) as Scene
const reserves = () => useScenes.getState().scenes.map((x) => x.reserve)

beforeEach(() => {
  useScenes.setState({ folders: [], scenes: [scene(1, 3), scene(2, 0), scene(3, 5), scene(4, 2)] })
  useToast.getState().hide()
})

describe('예약 비우기 되돌리기', () => {
  it('보이는 씬의 예약을 비우고, 되돌리면 비우기 전 장수로', () => {
    clearReserveWithUndo([1, 2, 3])
    expect(reserves()).toEqual([0, 0, 0, 2])
    expect(useToast.getState().text).toBe('예약 8장을 비웠습니다')
    runToastAction(useToast.getState().action!)
    expect(reserves()).toEqual([3, 0, 5, 2])
  })
  it('그사이 다시 예약한 씬은 그대로 둔다 (장수를 더 늘리지 않는다)', () => {
    clearReserveWithUndo([1, 3])
    useScenes.getState().setReserve(3, 1)
    runToastAction(useToast.getState().action!)
    expect(reserves()).toEqual([3, 0, 1, 2])
  })
  it('비울 예약이 없으면 알림도 없다', () => {
    clearReserveWithUndo([2])
    expect(useToast.getState().text).toBeNull()
  })
})
