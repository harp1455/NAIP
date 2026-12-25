/**
 * 앱 업데이트: 번호(build-N)만 크고 버전은 이 앱보다 옛것인 릴리스(기능·저장소 스키마가 빠진 브랜치에서 올린 빌드)는
 * 업데이트로 띄우지 않고 경고만 한다. 깔면 새 저장소를 열지 못해 앱 전체가 막힐 수 있다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ release: {} as Record<string, unknown>, installs: 0 }))
vi.mock('../src/lib/native', () => ({
  githubGet: vi.fn(async () => ({ status: 200, body: JSON.stringify(calls.release) })),
  downloadUpdate: vi.fn(async () => {
    calls.installs++
    return true
  }),
  openUpdate: vi.fn(async () => true)
}))

import { compareVersions, CURRENT_BUILD, releaseKind, useUpdate } from '../src/stores/update'
import { useSettings } from '../src/stores/settings'

function release(build: number, version: string): Record<string, unknown> {
  return {
    tag_name: `build-${build}`,
    name: `NAIP ${version} (build ${build})`,
    body: 'notes',
    assets: [{ name: `NAIP-${version}-b${build}.apk`, size: 10, url: 'u', browser_download_url: 'd' }]
  }
}

describe('releaseKind', () => {
  const current = { build: 61, version: '0.18.0' }
  it('번호가 크고 버전도 같거나 크면 업데이트', () => {
    expect(releaseKind({ build: 62, title: 'NAIP 0.18.1 (build 62)' }, current)).toBe('newer')
    expect(releaseKind({ build: 62, title: 'NAIP 0.18.0 (build 62)' }, current)).toBe('newer')
    expect(releaseKind({ build: 70, title: 'NAIP 1.0.0 (build 70)' }, current)).toBe('newer')
  })
  it('번호는 크지만 버전이 옛것이면 older (옛 브랜치의 릴리스)', () => {
    expect(releaseKind({ build: 62, title: 'NAIP 0.16.1 (build 62)' }, current)).toBe('older')
    expect(releaseKind({ build: 62, title: 'NAIP 0.17.9 (build 62)' }, current)).toBe('older')
  })
  it('번호가 같거나 작으면 최신', () => {
    expect(releaseKind({ build: 61, title: 'NAIP 0.18.0 (build 61)' }, current)).toBe('same')
    expect(releaseKind({ build: 40, title: 'NAIP 0.19.0 (build 40)' }, current)).toBe('same')
  })
  it('제목에 버전이 없으면 번호로만 본다', () => {
    expect(releaseKind({ build: 62, title: 'build 62' }, current)).toBe('newer')
  })
  it('버전 비교는 자리마다 숫자로 (0.10 > 0.9)', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0)
    expect(compareVersions('0.18.0', '0.18.0')).toBe(0)
    expect(compareVersions('0.16.1', '0.18.0')).toBeLessThan(0)
  })
})

describe('업데이트 확인', () => {
  beforeEach(() => {
    calls.installs = 0
    useSettings.setState({ updateRepo: 'owner/naip', githubToken: '' })
    useUpdate.setState({ status: 'idle', info: null, error: null, progress: null, dismissed: false })
  })

  it('옛 버전 릴리스는 available이 아니라 older이고, 설치하지 않는다', async () => {
    calls.release = release(CURRENT_BUILD + 5, '0.0.1')
    await useUpdate.getState().check()
    expect(useUpdate.getState().status).toBe('older')
    await useUpdate.getState().install()
    expect(calls.installs).toBe(0)
  })

  it('새 버전 릴리스는 available', async () => {
    calls.release = release(CURRENT_BUILD + 5, '99.0.0')
    await useUpdate.getState().check()
    expect(useUpdate.getState().status).toBe('available')
    await useUpdate.getState().install()
    expect(calls.installs).toBe(1)
  })
})
