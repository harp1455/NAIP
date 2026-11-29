/// <reference types="node" />
/**
 * 백그라운드 생성 서비스를 띄우고 내리는 순서(GenerationJob.java)를 데스크톱 JVM에서 돌린다.
 * GenerationJob은 Android API를 쓰지 않아 javac로 바로 빌드된다. 시스템(서비스 기록·메인 스레드 큐·시간 한도·뒤 시작 제한)은
 * tests/java/GenerationJobCheck.java가 AOSP ActiveServices의 규칙대로 흉내 낸다. 실제 기기의 타이밍은 여기서 볼 수 없다.
 * JDK가 없는 곳에서는 건너뛴다 (CI는 APK를 빌드하려고 JDK를 설치한 뒤 테스트를 돌린다).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const JAVA = join(ROOT, 'android/app/src/main/java/io/github/harp1455/naip')
const SOURCES = [join(JAVA, 'GenerationJob.java'), join(ROOT, 'tests/java/GenerationJobCheck.java')]
const hasJdk = spawnSync('javac', ['-version'], { stdio: 'ignore' }).status === 0
let out = ''

function scenario(name: string): string {
  const r = spawnSync('java', ['-cp', out, 'io.github.harp1455.naip.GenerationJobCheck', name], { encoding: 'utf8' })
  return r.status === 0 ? 'ok' : r.stdout.trim() || r.stderr.trim()
}

describe.skipIf(!hasJdk)('생성 서비스의 시작·끝 순서 (GenerationJob on a desktop JVM)', () => {
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'naip-job-'))
    const r = spawnSync('javac', ['-encoding', 'UTF-8', '-d', out, ...SOURCES], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`javac failed:\n${r.stdout}${r.stderr}`)
  }, 120_000)
  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('띄우자마자 생성이 끝나도 startForeground를 먼저 부르고 내린다 (밖에서 stopService로 내리면 앱이 죽는다)', () => {
    expect(scenario('stopBeforeStartCommand')).toBe('ok')
  })

  it('C17 (a): 시간 한도 뒤 앱을 열어 다시 띄우는 사이에 생성이 끝나도 앱이 죽지 않고 서비스가 남지 않는다', () => {
    expect(scenario('stopRacesRestartOnResume')).toBe('ok')
  })

  it('C17 (b): 먼저 끝난 생성은 앱을 열어도 다시 띄우지 않는다 (지울 수 없는 진행 알림·wake lock이 남지 않는다)', () => {
    expect(scenario('stopBeforeResumeDoesNotRestart')).toBe('ok')
  })

  it('앱을 연 뒤의 메인 스레드 일 사이 어디에 stopJob이 끼어도', () => {
    expect(scenario('everyStopPositionAfterTimeout')).toBe('ok')
  })

  it('처음 시작한 뒤 어디에 stopJob·새 startJob이 끼어도 (새 생성은 서비스를 가진다)', () => {
    expect(scenario('everyStopStartPositionOnFreshRun')).toBe('ok')
  })

  it('시간 한도: 바로 내리고 웹뷰를 멈추고 한 번 알린다 — 앱을 열면 서비스를 다시 띄운 다음 이어서', () => {
    expect(scenario('timeoutHoldsAndNotifies')).toBe('ok')
  })

  it('생성이 끝난 뒤 늦게 온 시간 한도는 완료 알림을 덮지 않는다', () => {
    expect(scenario('lateTimeoutAfterStopIsQuiet')).toBe('ok')
  })

  it('다시 띄울 때 startForeground가 막혀도(한도가 아직 참) 앱을 죽이지 않는다', () => {
    expect(scenario('refusedStartForegroundDoesNotCrash')).toBe('ok')
  })

  it('생성을 누르고 바로 다른 앱으로 가 서비스를 띄우지 못하면 멈췄다가 앱을 열 때 띄운다', () => {
    expect(scenario('blockedStartInBackgroundHolds')).toBe('ok')
  })

  it('알림의 중지는 웹뷰에 전하고, 끝난 뒤나 엇갈려 온 중지는 서비스만 내린다', () => {
    expect(scenario('notificationStop')).toBe('ok')
    expect(scenario('notificationStopAfterTimeout')).toBe('ok')
  })

  it('새 웹뷰가 올라오면 그 전 생성은 버리고 다시 띄우지 않는다', () => {
    expect(scenario('newWebViewDropsOldRun')).toBe('ok')
  })

  it('액티비티가 없어지면 그 생성의 서비스를 내린다 (띄우는 중이어도) — 새 플러그인의 생성은 건드리지 않는다', () => {
    expect(scenario('activityDestroyed')).toBe('ok')
  })

  it('진행 소식은 서비스가 돌 때만 알림을 쓰고 wake lock을 다시 잡는다', () => {
    expect(scenario('updateOnlyWithService')).toBe('ok')
  })

  it('시스템이 서비스를 내리면 그사이 다시 뜬 진행 알림을 지운다 (서비스 없는 "생성 중" 알림이 남지 않는다)', () => {
    expect(scenario('systemTeardownClearsProgress')).toBe('ok')
  })
})

describe('생성 서비스: Android 코드의 연결 (빌드는 gradle이 확인한다)', () => {
  const service = readFileSync(join(JAVA, 'GenerationService.java'), 'utf8')
  const plugin = readFileSync(join(JAVA, 'NaipNativePlugin.java'), 'utf8')
  const manifest = readFileSync(join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8')

  it('한도를 피하는 꾀를 쓰지 않는다 (서비스 종류는 dataSync 그대로, 서비스 안에서 다시 띄우지 않는다)', () => {
    expect(manifest).toMatch(/foregroundServiceType="dataSync"/)
    expect(manifest).not.toContain('specialUse')
    expect(service).toContain('FOREGROUND_SERVICE_TYPE_DATA_SYNC')
    expect(service).not.toMatch(/SPECIAL_USE|\.startForegroundService\(|[^.\w]startService\(/)
    expect(service).toMatch(/@Override\s+public void onTimeout\(int startId, int fgsType\) \{\s*GenerationJob\.get\(\)\.onTimeout\(this, startId\);/)
  })

  it('서비스를 밖에서 stopService로 내리지 않는다 — 시작·끝·화면 전환은 모두 GenerationJob으로', () => {
    expect(plugin).not.toMatch(/stopService\(/)
    expect(service).not.toMatch(/stopService\(/)
    expect(plugin.match(/startForegroundService\(/g)).toHaveLength(1)
    expect(plugin).toMatch(/handleOnResume\(\) \{[\s\S]*?GenerationJob\.get\(\)\.onResume\(\)/)
    expect(plugin).toMatch(/handleOnPause\(\) \{[\s\S]*?GenerationJob\.get\(\)\.onPause\(\)/)
    expect(plugin).toMatch(/handleOnDestroy\(\) \{[\s\S]*?GenerationJob\.get\(\)\.detach\(jobHost\)/)
    expect(plugin).toMatch(/notifyListeners\("jobHold", data\)/)
    expect(service).toMatch(/onStartCommand[\s\S]*?GenerationJob\.get\(\)\.onStopAction\(this, startId\)[\s\S]*?GenerationJob\.get\(\)\.onStart\(this, startId\)/)
  })
})
