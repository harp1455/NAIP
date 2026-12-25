#!/usr/bin/env node
// 릴리스 직전 검사와 릴리스 노트 — CI의 release 작업(.github/workflows/build-apk.yml)이 부른다.
// 의존성 없이 node 내장 모듈만 쓴다 (release 작업은 npm 패키지를 설치하지 않는다).
//
//   node scripts/release.mjs check <releases.json>
//     직전 릴리스(가장 큰 build-번호)의 커밋이 HEAD의 조상이고, package.json 버전이 직전 릴리스 제목의 버전보다
//     커야 통과한다 — 기능이 빠진 옛 브랜치의 빌드가 더 큰 번호로 '업데이트'에 뜨지 않게. 릴리스가 없으면 통과.
//     releases.json: `gh release list --json tagName,name,isDraft` 또는 REST releases 목록. 직전 버전을 stdout에 쓴다.
//   node scripts/release.mjs notes [직전 버전]
//     CHANGELOG.md에서 직전 버전보다 크고 지금 버전 이하인 절(## x.y.z)을 모두 쓴다 — 건너뛴 버전의 내용도 업데이트 안내에 들어가게.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

/** "1.2.3" 비교: a<b면 음수, 같으면 0, a>b면 양수 */
export function compareVersions(a, b) {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** 릴리스 제목 "NAIP 0.18.0 (build 61)"의 버전 */
export function titleVersion(title) {
  return /\bNAIP\s+v?(\d+\.\d+\.\d+)\b/.exec(title ?? '')?.[1] ?? null
}

/** 가장 큰 build-번호의 릴리스 (초안은 뺀다) */
export function previousRelease(list) {
  let best = null
  for (const r of list) {
    if (r.isDraft || r.draft) continue
    const tag = r.tagName ?? r.tag_name ?? ''
    const build = Number(/^build-(\d+)$/.exec(tag)?.[1])
    if (!Number.isFinite(build)) continue
    if (!best || build > best.build) best = { tag, build, title: r.name ?? '' }
  }
  return best
}

/** CHANGELOG의 "## x.y.z" 절 가운데 since < 버전 <= upto 인 것 (파일 순서 그대로). since가 없으면 upto 절만 */
export function changelogSections(text, since, upto) {
  const out = []
  let cur = null
  for (const line of text.split('\n')) {
    const h = /^## (\d+\.\d+\.\d+)\s*$/.exec(line)
    if (h || /^## /.test(line)) {
      if (cur) out.push(cur)
      const keep = h && (since ? compareVersions(h[1], since) > 0 && compareVersions(h[1], upto) <= 0 : h[1] === upto)
      cur = keep ? [line] : null
      continue
    }
    if (cur) cur.push(line)
  }
  if (cur) out.push(cur)
  return out.map((s) => s.join('\n').trim()).join('\n\n')
}

function git(...args) {
  return spawnSync('git', args, { encoding: 'utf8' })
}

function fail(msg) {
  process.stderr.write(`릴리스 막음: ${msg}\n`)
  process.exit(1)
}

function check(file) {
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const prev = previousRelease(JSON.parse(readFileSync(file, 'utf8')))
  if (!prev) {
    process.stderr.write(`직전 릴리스 없음 — 첫 릴리스로 올린다: ${version}\n`)
    return
  }
  const prevVersion = titleVersion(prev.title)
  if (!prevVersion) fail(`직전 릴리스 제목에서 버전을 읽지 못함: ${prev.tag} "${prev.title}"`)
  const sha = git('rev-parse', '--verify', '--quiet', `refs/tags/${prev.tag}^{commit}`)
  if (sha.status !== 0) fail(`직전 릴리스 태그를 찾지 못함: ${prev.tag} (checkout에 fetch-depth: 0이 필요)`)
  const commit = sha.stdout.trim()
  const anc = git('merge-base', '--is-ancestor', commit, 'HEAD')
  if (anc.status === 1) {
    fail(`직전 릴리스 커밋이 이 커밋의 조상이 아님: ${prev.tag} ${prevVersion} (${commit.slice(0, 7)}) — 그 릴리스를 담은 브랜치에서 이어서 릴리스해야 함`)
  }
  if (anc.status !== 0) fail(`git merge-base 실패: ${anc.stderr.trim()}`)
  if (compareVersions(version, prevVersion) <= 0) {
    fail(`package.json 버전이 직전 릴리스보다 크지 않음: ${version} <= ${prevVersion} (${prev.tag})`)
  }
  process.stderr.write(`통과: 직전 릴리스 ${prev.tag} ${prevVersion} → ${version}\n`)
  process.stdout.write(`${prevVersion}\n`)
}

function notes(since) {
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const text = changelogSections(readFileSync('CHANGELOG.md', 'utf8'), since || null, version)
  if (!text.startsWith(`## ${version}`)) fail(`CHANGELOG.md에 지금 버전의 절이 없음: ## ${version}`)
  process.stdout.write(`${text}\n`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, arg] = process.argv.slice(2)
  if (cmd === 'check' && arg) check(arg)
  else if (cmd === 'notes') notes(arg)
  else fail('쓰는 법: release.mjs check <releases.json> | release.mjs notes [직전 버전]')
}
