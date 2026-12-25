/// <reference types="node" />
/**
 * 휴대폰 플러그인들이 같이 쓰는 도우미(NativeHelpers.java)를 데스크톱 JVM에서 돌린다 — 업데이트 APK의 SHA-256 확인,
 * 업데이트 확인의 리다이렉트(GitHub API 안에서만), 저장 공간 부족 알아보기, 공유 사본 치우기, 쉬면 스레드를 놓는 풀.
 * NativeHelpers는 Android API를 쓰지 않아 javac로 바로 빌드된다. JDK가 없는 곳에서는 건너뛴다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCES = [
  join(ROOT, 'android/app/src/main/java/io/github/harp1455/naip/NativeHelpers.java'),
  join(ROOT, 'tests/java/NativeHelpersCheck.java')
]
const hasJdk = spawnSync('javac', ['-version'], { stdio: 'ignore' }).status === 0
let out = ''

function scenario(name: string): string {
  const r = spawnSync('java', ['-cp', out, 'io.github.harp1455.naip.NativeHelpersCheck', name], { encoding: 'utf8' })
  return r.status === 0 ? 'ok' : r.stdout.trim() || r.stderr.trim()
}

describe.skipIf(!hasJdk)('NativeHelpers on a desktop JVM', () => {
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'naip-helpers-'))
    const r = spawnSync('javac', ['-encoding', 'UTF-8', '-d', out, ...SOURCES], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`javac failed:\n${r.stdout}${r.stderr}`)
  }, 120_000)
  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('릴리스 자산 digest와 받은 파일의 SHA-256을 같은 꼴로 견준다', () => {
    expect(scenario('sha256')).toBe('ok')
  })

  it('업데이트 확인은 GitHub API 안의 리다이렉트만 따라간다 (토큰이 다른 곳으로 가지 않게)', () => {
    expect(scenario('redirects')).toBe('ok')
  })

  it('저장 공간 부족(ENOSPC)을 알아본다', () => {
    expect(scenario('noSpace')).toBe('ok')
  })

  it('하루 지난 공유 사본만 지운다', () => {
    expect(scenario('prune')).toBe('ok')
  })

  it('저장소 플러그인의 풀은 순서를 지키고, 쉬면 스레드를 놓고, 그 뒤에도 일을 받는다', () => {
    expect(scenario('idlePool')).toBe('ok')
  }, 20_000)
})
