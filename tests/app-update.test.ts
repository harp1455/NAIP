/**
 * 앱 안 업데이트 — 받은 APK를 릴리스 자산의 SHA-256과 견주기, 앱을 벗어나 설치 화면을 못 띄웠을 때(받아 둠),
 * 받는 사이 생성·올리기가 시작됐을 때(설치 화면을 띄우지 않음), 저장소 이름이 바뀌었을 때(301), 네이티브 거절 코드를 한국어로.
 * 네이티브(githubGet·downloadUpdate·openUpdate)는 가짜로 바꾼다. 받기 자체(이어 받기)는 tests/update-download.test.ts
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

const native = vi.hoisted(() => ({ githubGet: vi.fn(), downloadUpdate: vi.fn(), openUpdate: vi.fn() }))
vi.mock('../src/lib/native', async (orig) => ({
  ...(await orig<typeof import('../src/lib/native')>()),
  githubGet: native.githubGet,
  downloadUpdate: native.downloadUpdate,
  openUpdate: native.openUpdate
}))

import { movedRepo, parseRelease, updateErrorText, useUpdate } from '../src/stores/update'
import { useSettings } from '../src/stores/settings'
import { useGeneration } from '../src/stores/generation'
import { useUploads, type JobView } from '../src/remote/uploader'

const SHA = 'd8354f0a3c4e5b6a7d8e9f0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e'

function release(extra: Record<string, unknown> = {}, digest: string | null = `sha256:${SHA}`): string {
  return JSON.stringify({
    tag_name: 'build-99',
    name: 'NAIP 9.9.9 (build 99)',
    body: '',
    html_url: 'https://github.com/harp1455/NAIP/releases/tag/build-99',
    assets: [{ name: 'NAIP-b99.apk', size: 19_175_019, url: 'api-url', browser_download_url: 'dl-url', digest }],
    ...extra
  })
}

beforeEach(() => {
  mem.clear()
  native.githubGet.mockReset()
  native.downloadUpdate.mockReset()
  native.openUpdate.mockReset()
  useGeneration.setState({ running: false })
  useUploads.setState({ job: null })
  useSettings.setState({ updateRepo: 'harp1455/NAIP', githubToken: '' })
  useUpdate.setState({ status: 'idle', info: null, error: null, progress: null, dismissed: false })
})

describe('릴리스 자산의 SHA-256', () => {
  it('GitHub digest("sha256:…")를 소문자 16진수로 읽는다', () => {
    const info = parseRelease(JSON.parse(release({}, `sha256:${SHA.toUpperCase()}`)))
    expect(info?.sha256).toBe(SHA)
  })
  it('digest가 없거나 다른 꼴이면 null (확인 없이 예전처럼)', () => {
    expect(parseRelease(JSON.parse(release({}, null)))?.sha256).toBeNull()
    expect(parseRelease(JSON.parse(release({}, 'md5:abc')))?.sha256).toBeNull()
  })
  it('내려받을 때 SHA-256을 네이티브에 넘긴다', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release() })
    native.downloadUpdate.mockResolvedValue(true)
    native.openUpdate.mockResolvedValue(true)
    await useUpdate.getState().check()
    await useUpdate.getState().install()
    expect(native.downloadUpdate).toHaveBeenCalledTimes(1)
    expect(native.downloadUpdate.mock.calls[0][0]).toBe('dl-url')
    expect(native.downloadUpdate.mock.calls[0][4]).toBe(SHA)
    expect(native.openUpdate).toHaveBeenCalledTimes(1)
    expect(useUpdate.getState().status).toBe('available')
  })
  it('다르면 설치하지 않았다고 한국어로 알린다', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release() })
    native.downloadUpdate.mockRejectedValue(Object.assign(new Error('SHA-256 does not match the release asset'), { code: 'DIGEST_MISMATCH' }))
    await useUpdate.getState().check()
    await useUpdate.getState().install()
    expect(native.openUpdate).not.toHaveBeenCalled()
    expect(useUpdate.getState().status).toBe('error')
    expect(useUpdate.getState().error).toBe('업데이트 실패: 받은 파일이 릴리스의 파일과 다릅니다 (SHA-256) — 설치하지 않았습니다')
  })
})

describe('받는 사이 앱을 벗어나면', () => {
  it('설치 화면을 못 띄웠으면 "받아 둠"으로 두고, 다시 누르면 또 설치를 부른다 (네이티브가 받은 파일을 다시 쓴다)', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release() })
    native.downloadUpdate.mockResolvedValue(true)
    native.openUpdate.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await useUpdate.getState().check()
    await useUpdate.getState().install()
    expect(useUpdate.getState().status).toBe('ready')
    await useUpdate.getState().install()
    expect(native.openUpdate).toHaveBeenCalledTimes(2)
    expect(useUpdate.getState().status).toBe('available')
  })
  it('받다 끊겼으면 앱을 벗어나 끊겼고 다시 누르면 이어 받는다고 알린다 (네트워크 탓으로 돌리지 않는다)', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release() })
    native.downloadUpdate
      .mockRejectedValueOnce(Object.assign(new Error('unexpected end of stream'), { code: 'LEFT_APP' }))
      .mockResolvedValueOnce(true)
    native.openUpdate.mockResolvedValue(true)
    await useUpdate.getState().check()
    await useUpdate.getState().install()
    expect(useUpdate.getState().status).toBe('error')
    expect(useUpdate.getState().error).toBe('업데이트 실패: 앱을 벗어난 사이 내려받기가 끊겼습니다 — 다시 누르면 받던 데서 이어 받습니다')
    expect(useUpdate.getState().error).not.toContain('네트워크')
    expect(native.openUpdate).not.toHaveBeenCalled()
    // 다시 누르면 같은 파일을 또 부른다 — 네이티브가 남겨 둔 만큼에 잇는다
    await useUpdate.getState().install()
    expect(native.downloadUpdate).toHaveBeenCalledTimes(2)
    expect(native.downloadUpdate.mock.calls[1][4]).toBe(SHA)
    expect(useUpdate.getState().status).toBe('available')
  })
})

describe('받는 사이 다른 일이 시작되면', () => {
  const uploadJob = { id: 1, profileId: 'p', label: 'x', projectId: null, policy: 'skip', items: [], checks: [], bytesSent: 0, activeMs: 0, runningSince: null, running: true, paused: false, error: null, finished: false, cancelled: false } as unknown as JobView

  it('생성이 시작됐으면 다 받아도 설치 화면을 띄우지 않고 "받아 둠"으로 둔다 — 끝난 뒤 누르면 연다', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release() })
    // 받는 동안 생성을 시작했다
    native.downloadUpdate.mockImplementation(async () => {
      useGeneration.setState({ running: true })
      return true
    })
    native.openUpdate.mockResolvedValue(true)
    await useUpdate.getState().check()
    await useUpdate.getState().install()
    expect(native.openUpdate).not.toHaveBeenCalled()
    expect(useUpdate.getState().status).toBe('ready')
    // 생성이 끝난 뒤 "설치"
    native.downloadUpdate.mockResolvedValue(true)
    useGeneration.setState({ running: false })
    await useUpdate.getState().install()
    expect(native.openUpdate).toHaveBeenCalledTimes(1)
    expect(useUpdate.getState().status).toBe('available')
  })
  it('R2 올리기가 시작돼도 띄우지 않는다', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release() })
    native.downloadUpdate.mockImplementation(async () => {
      useUploads.setState({ job: uploadJob })
      return true
    })
    await useUpdate.getState().check()
    await useUpdate.getState().install()
    expect(native.openUpdate).not.toHaveBeenCalled()
    expect(useUpdate.getState().status).toBe('ready')
  })
})

describe('저장소 이름이 바뀌었을 때', () => {
  it('GitHub이 새 주소로 보내 준 릴리스면 설정의 저장소 이름을 새 이름으로 바꾼다', async () => {
    native.githubGet.mockResolvedValue({ status: 200, body: release({ html_url: 'https://github.com/harp1455/naip-app/releases/tag/build-99' }) })
    await useUpdate.getState().check()
    expect(useUpdate.getState().status).toBe('available')
    expect(useSettings.getState().updateRepo).toBe('harp1455/naip-app')
  })
  it('대소문자만 다르면 그대로 둔다', () => {
    expect(movedRepo('https://github.com/Harp1455/naip/releases/tag/build-1', 'harp1455/NAIP')).toBeNull()
    expect(movedRepo(undefined, 'harp1455/NAIP')).toBeNull()
    expect(movedRepo('https://example.com/a/b/releases/tag/x', 'harp1455/NAIP')).toBeNull()
  })
  it('따라가지 못한 리다이렉트(301)는 "응답 오류" 대신 저장소 이름을 확인하라고 한다', async () => {
    native.githubGet.mockResolvedValue({ status: 301, body: '' })
    await useUpdate.getState().check()
    expect(useUpdate.getState().error).toContain('저장소가 옮겨진 것 같습니다')
    expect(useUpdate.getState().error).not.toContain('응답 오류')
  })
})

describe('네이티브 오류는 한국어로', () => {
  it('업데이트 확인의 연결 실패', async () => {
    native.githubGet.mockRejectedValue(Object.assign(new Error('request failed: Unable to resolve host "api.github.com"'), { code: 'NETWORK' }))
    await useUpdate.getState().check()
    expect(useUpdate.getState().error).toBe('네트워크 연결이 끊겼습니다 — 연결을 확인하고 다시 시도해 주세요')
  })
  it('내려받기 코드마다', () => {
    expect(updateErrorText({ code: 'DOWNLOAD_HTTP', message: 'download failed (404)' })).toBe('내려받기 응답 오류 (404)')
    expect(updateErrorText({ code: 'INCOMPLETE', message: 'received 1 of 2 bytes' })).toBe('내려받다 끊겼습니다 — 다시 누르면 받던 데서 이어 받습니다')
    expect(updateErrorText({ code: 'NOT_NAIP', message: 'downloaded file is not a NAIP package' })).toBe('받은 파일이 NAIP 앱이 아닙니다 — 설치하지 않았습니다')
    expect(updateErrorText({ code: 'NO_SPACE', message: 'ENOSPC' })).toBe('저장 공간이 부족해 내려받지 못했습니다')
    expect(updateErrorText({ code: 'TIMEOUT', message: 'timeout' })).toBe('응답이 없어 시간이 다 됐습니다 — 다시 시도해 주세요')
  })
  it('코드가 없는 오류(앱이 만든 한국어 문구)는 그대로', () => {
    expect(updateErrorText(new Error('최신 릴리스에 APK가 없습니다'))).toBe('최신 릴리스에 APK가 없습니다')
  })
})
