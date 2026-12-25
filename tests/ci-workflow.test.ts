/// <reference types="node" />
/**
 * CI 워크플로(.github/workflows/build-apk.yml)와 버전 표기.
 * - 테스트·빌드(의존성 코드)는 읽기 권한만으로, 토큰을 git 설정에 남기지 않고 돌린다. 릴리스 쓰기 권한은
 *   npm 패키지를 설치하지 않는 release 작업에만 있고, build와 화면 스모크가 통과한 뒤 옛 브랜치·버전을 막는 검사를 거친다.
 * - 버전 네 곳(package.json·package-lock.json·build.gradle versionName·CHANGELOG 첫 절)이 같아야 한다.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8')
const wf = read('.github/workflows/build-apk.yml')
const [head, rest] = wf.split(/\njobs:\n/)
/** 작업 이름 → 그 작업의 글 (두 칸 들여 쓴 "이름:" 줄로 나눈다) */
const jobs: Record<string, string> = {}
for (const part of `\n${rest}`.split(/\n(?= {2}[\w-]+:\n)/).slice(1)) {
  const name = /^ {2}([\w-]+):/.exec(part)![1]
  jobs[name] = part.replace(/^ {2}[\w-]+:\n/, '')
}
const { build, release, browser } = jobs

describe('CI 권한', () => {
  it('워크플로 전체는 읽기만, 쓰기는 release 작업에만', () => {
    expect(head).toMatch(/\npermissions:\n {2}contents: read\n/)
    expect(build).not.toMatch(/contents: write/)
    expect(browser).not.toMatch(/contents: write/)
    expect(release).toMatch(/\n {4}permissions:\n {6}contents: write\n/)
    expect(wf.match(/contents: write/g)).toHaveLength(1)
  })

  it('build 작업은 토큰을 남기지 않고 설치 스크립트를 돌리지 않으며, 토큰을 쓰는 단계가 없다', () => {
    expect(build).toMatch(/actions\/checkout@v\d+\n {8}with:\n {10}persist-credentials: false/)
    expect(build).toContain('npm ci --ignore-scripts')
    expect(build).toContain('npm run lint')
    expect(build).not.toMatch(/github\.token|GITHUB_TOKEN|secrets\./)
    expect(build).not.toMatch(/gh release/)
  })

  it('화면 스모크는 build와 나란히 토큰 없이 돌고, 실패하면 릴리스하지 않는다', () => {
    expect(browser).toMatch(/persist-credentials: false/)
    expect(browser).toContain('npm run test:browser')
    expect(browser).not.toMatch(/github\.token|GITHUB_TOKEN|secrets\./)
    expect(browser).not.toMatch(/\n {4}needs:/)
    // release의 if에 always()·failure() 같은 상태 함수가 없어야 needs가 실패하면 건너뛴다
    expect(release).not.toMatch(/always\(\)|failure\(\)|cancelled\(\)|!cancelled/)
  })

  it('release 작업은 build·화면 스모크 뒤에, 의존성을 설치하지 않고 받은 APK만 올린다', () => {
    expect(release).toMatch(/(^|\n) {4}needs: \[build, browser\]\n/)
    expect(release).toMatch(/persist-credentials: false/)
    expect(release).not.toMatch(/npm (ci|install|test|run)|npx |gradlew/)
    expect(release).toMatch(/actions\/download-artifact@v\d+/)
    expect(release).toContain("contains(github.event.head_commit.message, '[release]')")
  })

  it('올리기 전에 옛 브랜치·버전을 막는 검사를 거치고, 노트는 CHANGELOG에서 만든다', () => {
    expect(release).toMatch(/fetch-depth: 0/)
    const check = release.indexOf('node scripts/release.mjs check')
    const publish = release.indexOf('gh release create')
    expect(check).toBeGreaterThan(0)
    expect(publish).toBeGreaterThan(check)
    // 명령 치환의 실패가 echo에 묻히지 않게 변수에 먼저 받는다 (bash -e)
    expect(release).toMatch(/\n\s+previous=\$\(node scripts\/release\.mjs check releases\.json\)\n/)
    expect(release).toContain('node scripts/release.mjs notes "$PREVIOUS"')
  })

  it('Gradle 의존성을 캐시하고, Node 20용 옛 액션(@v4)을 쓰지 않는다', () => {
    expect(build).toMatch(/actions\/setup-java@v\d+\n {8}with:[\s\S]*?cache: gradle/)
    expect(wf).not.toMatch(/actions\/[\w-]+@v[1-4]\b/)
  })

  it('JDK를 깐 뒤 단위 테스트를 돌려, JDK가 없으면 건너뛰는 Java 시험도 CI에서는 돈다', () => {
    expect(build.indexOf('actions/setup-java@')).toBeGreaterThan(0)
    expect(build.indexOf('run: npm test')).toBeGreaterThan(build.indexOf('actions/setup-java@'))
  })
})

describe('버전 표기가 한 곳도 어긋나지 않는다', () => {
  const version = (JSON.parse(read('package.json')) as { version: string }).version
  it('package.json · package-lock.json · build.gradle · CHANGELOG', () => {
    const lock = JSON.parse(read('package-lock.json')) as { version: string; packages: Record<string, { version?: string }> }
    expect(lock.version).toBe(version)
    expect(lock.packages[''].version).toBe(version)
    expect(/versionName "([^"]+)"/.exec(read('android/app/build.gradle'))?.[1]).toBe(version)
    expect(/^## (\S+)/m.exec(read('CHANGELOG.md'))?.[1]).toBe(version)
  })
})
