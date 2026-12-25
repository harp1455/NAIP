/**
 * 화면 켜 두기 — 일마다 따로 켜고 끈다 (생성이 끝나도 아직 도는 R2 올리기의 화면은 켜 둔 채로).
 * R2 올리기·내보내기 동안에도 켜 두고("생성 중 화면 켜 두기" 설정), 그런 일이 도는 동안은 앱 업데이트 설치를 막는다.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
  const m = new Map<string, string>()
  const store = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).localStorage = store
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return store
})

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { keepAwakeKeys, setKeepAwake } from '../src/lib/native'
import { useWorkBusy, watchWorkAwake } from '../src/lib/workAwake'
import { useExportRun } from '../src/components/project/ExportView'
import { useUploads, type JobView } from '../src/remote/uploader'
import { useGeneration } from '../src/stores/generation'
import { useSettings } from '../src/stores/settings'

const job = (running: boolean): JobView =>
  ({ id: 1, profileId: 'p', label: 'x', projectId: null, policy: 'skip', items: [], checks: [], bytesSent: 0, activeMs: 0, runningSince: null, running, paused: false, error: null, finished: false, cancelled: false }) as JobView
const exporting = { projectId: 'p', projectName: '프로젝트', controller: new AbortController(), progress: { done: 0, total: 3, label: '' } }

beforeEach(() => {
  mem.clear()
  for (const k of keepAwakeKeys()) setKeepAwake(false, k)
  useSettings.setState({ keepAwake: true })
  useUploads.setState({ job: null })
  useExportRun.setState({ running: null })
  useGeneration.setState({ running: false })
})
afterEach(() => {
  for (const k of keepAwakeKeys()) setKeepAwake(false, k)
})

describe('일마다 따로 켜 두기', () => {
  it('생성이 끝나 꺼도 다른 일이 바라면 켜 둔 채로', () => {
    setKeepAwake(true)
    setKeepAwake(true, 'upload')
    setKeepAwake(false)
    expect(keepAwakeKeys()).toEqual(['upload'])
    setKeepAwake(false, 'upload')
    expect(keepAwakeKeys()).toEqual([])
  })
})

describe('R2 올리기·내보내기 동안', () => {
  it('도는 동안만 켜 두고, 끝나면 끈다', () => {
    const stop = watchWorkAwake()
    useUploads.setState({ job: job(true) })
    expect(keepAwakeKeys()).toContain('upload')
    useExportRun.setState({ running: exporting })
    expect(keepAwakeKeys()).toEqual(expect.arrayContaining(['upload', 'export']))
    useUploads.setState({ job: job(false) })
    useExportRun.setState({ running: null })
    expect(keepAwakeKeys()).toEqual([])
    stop()
  })
  it('"화면 켜 두기"를 꺼 두었으면 켜지 않는다', () => {
    useSettings.setState({ keepAwake: false })
    const stop = watchWorkAwake()
    useUploads.setState({ job: job(true) })
    expect(keepAwakeKeys()).toEqual([])
    useSettings.setState({ keepAwake: true })
    expect(keepAwakeKeys()).toEqual(['upload'])
    stop()
    expect(keepAwakeKeys()).toEqual([])
  })
})

/** 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 상태를 거기에 둔다 */
function busyNow(): string {
  const stores = [useGeneration, useUploads, useExportRun] as const
  const kept = stores.map((s) => ({ ...s.getInitialState() }))
  stores.forEach((s) => Object.assign(s.getInitialState(), s.getState()))
  try {
    const Probe = (): string => useWorkBusy() ?? 'none'
    return renderToString(createElement(Probe))
  } finally {
    stores.forEach((s, i) => Object.assign(s.getInitialState(), kept[i]))
  }
}

describe('업데이트 설치를 막는 일', () => {
  it('생성·R2 올리기·내보내기 중이면 그 이름, 아니면 없음', () => {
    expect(busyNow()).toBe('none')
    useExportRun.setState({ running: exporting })
    expect(busyNow()).toBe('내보내기')
    useUploads.setState({ job: job(true) })
    expect(busyNow()).toBe('R2 올리기')
    useGeneration.setState({ running: true })
    expect(busyNow()).toBe('생성')
  })
  it('멈춘 올리기는 막지 않는다', () => {
    useUploads.setState({ job: job(false) })
    expect(busyNow()).toBe('none')
  })
})
