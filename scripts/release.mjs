#!/usr/bin/env node
// 릴리스 직전 검사와 릴리스 노트 — CI의 release 작업(.github/workflows/build-apk.yml)이 부른다.
// 의존성 없이 node 내장 모듈만 쓴다 (release 작업은 npm 패키지를 설치하지 않는다).
//
//   node scripts/release.mjs check <releases.json>
//     직전 릴리스 = HEAD의 조상인 릴리스 가운데 가장 큰 build-번호. package.json 버전이 이 커밋이 잇는 릴리스들의
//     버전보다 커야 통과한다 — 기능이 빠진 옛 브랜치의 빌드가 더 큰 번호로 '업데이트'에 뜨지 않게. 릴리스가 없으면 통과.
//     직전 릴리스보다 번호가 크지만 이 커밋에 없는 릴리스는
//       - 직전 릴리스를 담았거나 이 검사를 거쳤으면(다른 브랜치가 먼저 이어 올림) 막는다 — 그 브랜치를 병합한 뒤에 올린다.
//       - 둘 다 아니면 이 검사가 없는 옛 워크플로로 옛 브랜치에서 올라간 것이라 경고만 하고 통과한다
//         (이번 릴리스가 --latest라 앱 업데이트에는 더 뜨지 않는다). 막으면 그 릴리스 하나로 정상 릴리스가 모두 막힌다.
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

/** build-번호 태그의 릴리스만, 번호 순 (초안은 뺀다) */
export function buildReleases(list) {
  const out = []
  for (const r of list) {
    if (r.isDraft || r.draft) continue
    const tag = r.tagName ?? r.tag_name ?? ''
    const build = Number(/^build-(\d+)$/.exec(tag)?.[1])
    if (!Number.isFinite(build)) continue
    out.push({ tag, build, title: r.name ?? '' })
  }
  return out.sort((a, b) => a.build - b.build)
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

function warn(msg) {
  // ::warning:: 은 Actions 실행 화면에 경고로 뜬다
  process.stderr.write(`::warning::${msg}\n`)
}

/** a가 b의 조상(또는 같음)인지 */
function isAncestor(a, b) {
  const r = git('merge-base', '--is-ancestor', a, b)
  if (r.status === 0) return true
  if (r.status === 1) return false
  fail(`git merge-base 실패: ${r.stderr.trim()}`)
}

/** 그 커밋에 이 검사가 있었는지 — 없으면 이 검사가 생기기 전의 워크플로가 검사 없이 올린 릴리스 */
function hasCheck(commit) {
  return git('cat-file', '-e', `${commit}:scripts/release.mjs`).status === 0
}

const label = (r) => `${r.tag} "${r.title}" (${r.commit.slice(0, 7)})`

function check(file) {
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version
  const list = buildReleases(JSON.parse(readFileSync(file, 'utf8')))
  if (!list.length) {
    process.stderr.write(`직전 릴리스 없음 — 첫 릴리스로 올린다: ${version}\n`)
    return
  }
  for (const r of list) {
    const sha = git('rev-parse', '--verify', '--quiet', `refs/tags/${r.tag}^{commit}`)
    if (sha.status !== 0) fail(`릴리스 태그를 찾지 못함: ${r.tag} (checkout에 fetch-depth: 0이 필요)`)
    r.commit = sha.stdout.trim()
    r.ancestor = isAncestor(r.commit, 'HEAD')
  }
  const mine = list.filter((r) => r.ancestor)
  if (!mine.length) {
    fail(`이 커밋이 잇는 릴리스가 하나도 없음 (가장 최근: ${label(list[list.length - 1])}) — 릴리스를 담은 브랜치를 병합한 뒤 릴리스해야 함`)
  }
  const prev = mine[mine.length - 1]
  if (!titleVersion(prev.title)) fail(`직전 릴리스 제목에서 버전을 읽지 못함: ${prev.tag} "${prev.title}"`)

  // 직전 릴리스보다 번호가 크지만 이 커밋에 없는 릴리스: 이 검사를 거쳤거나 직전 릴리스를 이었으면 다른 브랜치가 앞선 것이라 막고,
  // 둘 다 아니면(직전 릴리스를 담지 않은 옛 브랜치에서 검사 없이 올라감) 아래에서 경고만 한다
  const later = list.filter((r) => !r.ancestor && r.build > prev.build)
  for (const r of later) r.checked = hasCheck(r.commit)
  const ahead = later.filter((r) => r.checked || isAncestor(prev.commit, r.commit))
  if (ahead.length) {
    const r = ahead[ahead.length - 1]
    fail(
      r.checked
        ? `이 커밋에 없는 더 새 릴리스가 있음: ${label(r)} — 다른 브랜치에서 이 검사를 거쳐 올라간 릴리스라, 그 브랜치를 병합한 뒤 릴리스해야 함`
        : `이 커밋에 없는 더 새 릴리스가 있음: ${label(r)} — 직전 릴리스(${prev.tag})를 이었지만 이 검사가 없는 옛 워크플로로 올라감. ` +
            `그 브랜치를 병합한 뒤 릴리스하거나, 잘못 올린 것이면 사용자에게 확인한 뒤 \`gh release delete ${r.tag} --cleanup-tag\`로 지우고 다시 릴리스`
    )
  }

  // 버전은 이 커밋이 잇는 릴리스 가운데 가장 높은 것보다 커야 한다 (병합해 들어온 옛 릴리스가 번호만 크더라도)
  let base = prev
  for (const r of mine) {
    const v = titleVersion(r.title)
    if (v && compareVersions(v, titleVersion(base.title)) > 0) base = r
  }
  const baseVersion = titleVersion(base.title)
  if (compareVersions(version, baseVersion) <= 0) {
    fail(`package.json 버전이 직전 릴리스보다 크지 않음: ${version} <= ${baseVersion} (${base.tag})`)
  }
  for (const r of later) {
    warn(
      `${label(r)}: 직전 릴리스(${prev.tag})를 담지 않은 커밋에서 올라감 — 이 검사가 없는 옛 브랜치에서 잘못 올린 릴리스로 보임. ` +
        `이번 릴리스가 최신이 되어 앱 업데이트에는 더 뜨지 않음. 사용자에게 확인한 뒤 \`gh release delete ${r.tag} --cleanup-tag\`로 지울 것`
    )
  }
  process.stderr.write(`통과: 직전 릴리스 ${base.tag} ${baseVersion} → ${version}\n`)
  process.stdout.write(`${baseVersion}\n`)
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
