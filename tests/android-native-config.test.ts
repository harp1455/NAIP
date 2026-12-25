/// <reference types="node" />
/**
 * 안드로이드 쪽 설정과 플러그인 코드에서 지켜야 할 것 — 기기 없이 파일을 읽어 확인한다 (APK를 여기서 빌드할 수 없다).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8')
const JAVA = 'android/app/src/main/java/io/github/harp1455/naip/'

/** 한 메서드의 본문 (다음 @PluginMethod 앞까지) */
function method(src: string, name: string): string {
  const start = src.indexOf(`public void ${name}(`)
  expect(start).toBeGreaterThan(0)
  const next = src.indexOf('@PluginMethod', start)
  return src.slice(start, next < 0 ? undefined : next)
}

describe('액티비티를 다시 만들지 않는 설정 바뀜', () => {
  it('글꼴 크기·굵기, 화면 크기(밀도), 색 모드를 바꿔도 웹뷰를 새로 띄우지 않는다 (진행 중인 생성·올리기가 끊기지 않게)', () => {
    const changes = /android:configChanges="([^"]+)"/.exec(read('android/app/src/main/AndroidManifest.xml'))?.[1].split('|') ?? []
    for (const c of ['density', 'fontScale', 'fontWeightAdjustment', 'colorMode', 'orientation', 'screenSize', 'uiMode']) expect(changes).toContain(c)
  })
})

describe('FileProvider가 내주는 곳', () => {
  const xml = read('android/app/src/main/res/xml/file_paths.xml').replace(/<!--[\s\S]*?-->/g, '')
  it('외부 저장소와 캐시 전체는 열지 않는다', () => {
    expect(xml).not.toContain('external-path')
    expect(xml).not.toMatch(/path="\.?"/)
  })
  it('클립보드 복사·받은 업데이트·공유 사본 폴더만 연다', () => {
    const paths = [...xml.matchAll(/<cache-path [^>]*path="([^"]+)"/g)].map((m) => m[1]).sort()
    expect(paths).toEqual(['clipboard/', 'share/', 'updates/'])
    // 플러그인들이 쓰는 폴더 이름과 같아야 한다
    const native = read(`${JAVA}NaipNativePlugin.java`)
    expect(native).toContain('new File(getContext().getCacheDir(), "clipboard")')
    expect(native).toContain('new File(getContext().getCacheDir(), "updates")')
    expect(read(`${JAVA}NaipStoragePlugin.java`)).toContain('new File(getContext().getCacheDir(), "share")')
    expect(read('src/lib/native.ts')).toContain('path: `share/${')
  })
})

describe('알림 권한', () => {
  const native = read(`${JAVA}NaipNativePlugin.java`)
  it('생성을 시작할 때마다 묻지 않는다 (설정 화면과 첫 백그라운드 생성 때 한 번)', () => {
    expect(method(native, 'startJob')).not.toMatch(/requestPermissions?\(/)
    expect(native).not.toContain('ActivityCompat.requestPermissions')
  })
  it('Capacitor 권한 창(결과를 받는 길)으로 묻는다', () => {
    expect(native).toMatch(/@Permission\(strings = \{ Manifest\.permission\.POST_NOTIFICATIONS \}, alias = "notifications"\)/)
    expect(method(native, 'requestNotifications')).toContain('requestPermissionForAlias("notifications", call, "notificationsAnswered")')
    expect(native).toMatch(/@PermissionCallback\s+private void notificationsAnswered\(PluginCall call\)/)
  })
})

describe('네이티브 요청', () => {
  const native = read(`${JAVA}NaipNativePlugin.java`)
  it('외부 저장소 요청은 https만 받는다 (평문은 휴대폰이 막아 엉뚱한 "네트워크 끊김"이 된다)', () => {
    const body = method(native, 'httpRequest')
    expect(body).toContain('if (!url.startsWith("https://"))')
    expect(body).not.toContain('"http://"')
  })
  it('업데이트 받기는 받은 크기와 SHA-256을 확인한 뒤에만 옛 파일을 바꾼다 (받기 자체는 tests/update-download.test.ts)', () => {
    const download = read(`${JAVA}UpdateDownload.java`)
    expect(download).toContain('received != total')
    expect(download).toContain('"DIGEST_MISMATCH"')
    expect(download.indexOf('"DIGEST_MISMATCH"')).toBeLessThan(download.indexOf('part.renameTo(apk)'))
    expect(method(native, 'downloadUpdate')).toContain('UpdateDownload.download(')
  })
  it('받기와 설치 화면을 나눈다 — 받는 쪽은 설치 화면을 띄우지 않는다 (JS가 그사이 시작된 생성·올리기를 보고 openUpdate를 부른다)', () => {
    const body = method(native, 'downloadUpdate')
    expect(body).not.toContain('startActivity')
    expect(body).not.toContain('notifyUpdateReady')
    expect(read('src/stores/update.ts')).toMatch(/workBusyNow\(\)[\s\S]*openUpdate\(\)/)
  })
  it('앱이 뒤에 있으면 설치 화면 대신 알림으로 넘긴다', () => {
    const body = method(native, 'openUpdate')
    expect(body).toContain('GenerationJob.get().isForeground()')
    expect(body).toContain('notifyUpdateReady(install)')
  })
  it('받는 사이 앱을 벗어나 끊겼으면 네트워크 탓이 아니라 LEFT_APP으로 알린다', () => {
    expect(native).toMatch(/handleOnPause\(\) \{\s+pauses\+\+;/)
    const body = method(native, 'downloadUpdate')
    expect(body).toContain('int pausedBefore = pauses;')
    expect(body).toContain('"LEFT_APP"')
  })
})

describe('뒤로 가기', () => {
  it('앱을 끝내지 않는다 (exitApp은 웹뷰를 없애 올리기·내보내기와 메모리 상태를 끊는다)', () => {
    expect(read('src/App.tsx')).not.toContain('exitApp')
  })
})

describe('저장소 플러그인의 스레드 풀', () => {
  it('쉬면 스레드를 놓는 풀을 쓰고, 닫지 않는다 (닫으면 이미 줄 선 호출이 거절돼 앱이 죽는다)', () => {
    const storage = read(`${JAVA}NaipStoragePlugin.java`)
    expect(storage).toContain('NativeHelpers.idlePool(1, ')
    expect(storage).toContain('NativeHelpers.idlePool(2, ')
    expect(storage).not.toContain('Executors.new')
    expect(storage).not.toMatch(/Executor\.shutdown\(\)/)
  })
  it('네이티브 플러그인의 저장·복사 줄(io)도 쉬면 스레드를 놓고, 닫지 않는다', () => {
    const native = read(`${JAVA}NaipNativePlugin.java`)
    expect(native).toContain('io = NativeHelpers.idlePool(1, ')
    expect(native).not.toContain('Executors.new')
    expect(native).not.toContain('io.shutdown()')
  })
})
