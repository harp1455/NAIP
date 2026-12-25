/// <reference types="node" />
/**
 * 업데이트 APK 받기(UpdateDownload.java)를 데스크톱 JVM에서 돌린다 — 받다 끊기면(앱을 벗어나 휴대폰이 앱을 얼림, 연결 끊김)
 * 받은 만큼 남겨 두고 다시 누르면 Range·If-Range로 받던 데서 잇기, 그사이 파일이 바뀌었으면 처음부터, 이은 파일도 SHA-256을
 * 처음부터 견주기, 토큰은 GitHub 요청에만. 저장소는 가짜 연결이 흉내 낸다 (바깥 서버에 묻지 않는다).
 * UpdateDownload는 Android API를 쓰지 않아 javac로 바로 빌드된다. JDK가 없는 곳에서는 건너뛴다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const JAVA = join(ROOT, 'android/app/src/main/java/io/github/harp1455/naip')
const SOURCES = [join(JAVA, 'UpdateDownload.java'), join(JAVA, 'NativeHelpers.java'), join(ROOT, 'tests/java/UpdateDownloadCheck.java')]
const hasJdk = spawnSync('javac', ['-version'], { stdio: 'ignore' }).status === 0
let out = ''

function scenario(name: string): string {
  const r = spawnSync('java', ['-cp', out, 'io.github.harp1455.naip.UpdateDownloadCheck', name], { encoding: 'utf8' })
  return r.status === 0 ? 'ok' : r.stdout.trim() || r.stderr.trim()
}

describe.skipIf(!hasJdk)('업데이트 받기 on a desktop JVM', () => {
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'naip-update-'))
    const r = spawnSync('javac', ['-encoding', 'UTF-8', '-d', out, ...SOURCES], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`javac failed:\n${r.stdout}${r.stderr}`)
  }, 120_000)
  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('끊기면 받은 만큼 남기고, 다시 받으면 받던 데서 잇는다 (남은 것만 받고, 이은 파일도 원래와 같다)', () => {
    expect(scenario('resume')).toBe('ok')
  })
  it('그사이 서버의 파일이 바뀌었으면(If-Range가 맞지 않음) 처음부터 받는다', () => {
    expect(scenario('changed')).toBe('ok')
  })
  it('서버가 Range를 무시하고 전체를 보내도 처음부터 다시 쓴다', () => {
    expect(scenario('ignored')).toBe('ok')
  })
  it('이은 파일이 릴리스의 SHA-256과 다르면 설치 파일로 두지 않고 남긴 것도 지운다', () => {
    expect(scenario('mismatch')).toBe('ok')
  })
  it('다른 릴리스 파일의 조각이나, 맞춰 볼 것(SHA-256·ETag)이 없는 조각에는 잇지 않는다', () => {
    expect(scenario('fresh')).toBe('ok')
  })
  it('예외 없이 덜 온 채 끝나도 남겨 잇고, 이을 데가 없으면(416) 처음부터, 서버 잠깐 오류(5xx)면 남기고 4xx면 지운다', () => {
    expect(scenario('incomplete')).toBe('ok')
  })
  it('저장 공간이 모자라 끊기면 남긴 것을 지운다', () => {
    expect(scenario('noSpace')).toBe('ok')
  })
  it('토큰은 GitHub 요청에만 보내고, 리다이렉트 뒤 요청에도 잇기를 청한다', () => {
    expect(scenario('redirect')).toBe('ok')
  })
  it('Content-Range·전체 크기·ETag 기록을 읽는다', () => {
    expect(scenario('helpers')).toBe('ok')
  })
})
