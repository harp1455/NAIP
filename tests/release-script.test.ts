/// <reference types="node" />
/**
 * CI의 릴리스 검사(scripts/release.mjs): 다른 브랜치가 먼저 이어 올렸거나 버전이 크지 않으면 막고, 옛 브랜치에서
 * 검사 없이 올라간 릴리스는 경고만 하고 넘어간다. 릴리스 노트에는 직전 릴리스 다음 버전부터의 CHANGELOG 절을 모두 넣는다.
 * 임시 git 저장소에서 돌린다.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../scripts/release.mjs', import.meta.url))
let dir = ''

function git(...args: string[]): string {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: dir,
    encoding: 'utf8'
  })
  if (r.status !== 0) throw new Error(r.stderr)
  return r.stdout.trim()
}

const CHANGELOG = ['# 변경 내역', '', '## 0.3.0', '셋', '', '## 0.2.0', '둘', '- 둘의 항목', '', '## 0.1.0', '하나', '', '## 0.0.9 이전 (요약)', '옛것', ''].join('\n')

/** checked: 이 검사(scripts/release.mjs)가 든 커밋 — 없으면 검사가 생기기 전의 옛 워크플로 브랜치 */
function commit(version: string, msg: string, checked = false): void {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }))
  writeFileSync(join(dir, 'CHANGELOG.md'), CHANGELOG)
  if (checked) {
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    writeFileSync(join(dir, 'scripts', 'release.mjs'), '// 검사\n')
  }
  git('add', '.')
  git('commit', '-q', '--allow-empty', '-m', msg)
}

function run(...args: string[]): { code: number; out: string; err: string } {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8' })
  return { code: r.status ?? -1, out: r.stdout.trim(), err: r.stderr.trim() }
}

function releases(list: { tagName: string; name: string; isDraft?: boolean }[]): string {
  const file = join(dir, 'releases.json')
  writeFileSync(file, JSON.stringify(list.map((r) => ({ isDraft: false, ...r }))))
  return file
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'naip-release-'))
  git('init', '-q', '-b', 'main')
  commit('0.1.0', 'a')
  git('tag', 'build-1')
})
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

describe('릴리스 검사 (check)', () => {
  it('직전 릴리스를 이은 커밋이고 버전이 크면 통과하고 직전 버전을 알려 준다', () => {
    commit('0.2.0', 'b')
    const r = run('check', releases([{ tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' }]))
    expect(r.code).toBe(0)
    expect(r.out).toBe('0.1.0')
  })

  it('릴리스가 하나도 없으면 통과', () => {
    const r = run('check', releases([]))
    expect(r.code).toBe(0)
    expect(r.out).toBe('')
  })

  it('버전을 올리지 않았으면 막는다', () => {
    commit('0.1.0', 'b')
    const r = run('check', releases([{ tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' }]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('버전이 직전 릴리스보다 크지 않음')
  })

  it('다른 브랜치가 직전 릴리스를 이어 먼저 올렸으면(이 브랜치가 뒤처짐) 버전이 커도 막는다', () => {
    commit('0.2.0', 'b', true)
    git('tag', 'build-2')
    git('checkout', '-q', '-b', 'old', 'build-1')
    commit('0.3.0', 'c', true)
    const r = run('check', releases([
      { tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' },
      { tagName: 'build-2', name: 'NAIP 0.2.0 (build 2)' }
    ]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('이 커밋에 없는 더 새 릴리스가 있음: build-2')
    expect(r.err).toContain('그 브랜치를 병합한 뒤 릴리스해야 함')
    // 검사를 거친 릴리스는 지우라고 하지 않는다
    expect(r.err).not.toContain('gh release delete')
  })

  it('이 검사를 거친 릴리스는 직전 릴리스를 담지 않았어도 앞선 것으로 보고 막는다', () => {
    git('checkout', '-q', '-b', 'side')
    commit('0.2.0', 'b', true)
    git('tag', 'build-3')
    git('checkout', '-q', 'main')
    commit('0.1.1', 'rogue')
    git('tag', 'build-2')
    commit('0.3.0', 'c', true)
    const r = run('check', releases([
      { tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' },
      { tagName: 'build-2', name: 'NAIP 0.1.1 (build 2)' },
      { tagName: 'build-3', name: 'NAIP 0.2.0 (build 3)' }
    ]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('build-3')
    expect(r.err).toContain('병합한 뒤')
  })

  // 옛 워크플로가 남은 브랜치(검사 없음)에서 [release]로 올라간 릴리스 — 0.16 브랜치의 build-62 "0.16.1" 같은 것
  function rogue(versions: string[]): void {
    git('checkout', '-q', '-b', 'new')
    commit('0.2.0', 'b')
    git('tag', 'build-2')
    git('checkout', '-q', '-b', 'old', 'build-1')
    versions.forEach((v, i) => {
      commit(v, `rogue ${i}`)
      git('tag', `build-${3 + i}`)
    })
    git('checkout', '-q', 'new')
  }
  const rogueList = (versions: string[]) =>
    releases([
      { tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' },
      { tagName: 'build-2', name: 'NAIP 0.2.0 (build 2)' },
      ...versions.map((v, i) => ({ tagName: `build-${3 + i}`, name: `NAIP ${v} (build ${3 + i})` }))
    ])

  it('직전 릴리스를 담지 않은 옛 브랜치에서 검사 없이 올라간 릴리스는 막지 않고, 지우라고 경고한다', () => {
    rogue(['0.1.1', '0.2.1'])
    commit('0.2.1', 'c', true)
    const r = run('check', rogueList(['0.1.1', '0.2.1']))
    expect(r.code).toBe(0)
    expect(r.out).toBe('0.2.0')
    expect(r.err).toMatch(/::warning::build-3 "NAIP 0\.1\.1 \(build 3\)" \(\w{7}\): 직전 릴리스\(build-2\)를 담지 않은/)
    expect(r.err).toContain('옛 브랜치에서 잘못 올린 릴리스로 보임')
    expect(r.err).toContain('gh release delete build-3 --cleanup-tag')
    expect(r.err).toContain('gh release delete build-4 --cleanup-tag')
    // 그 브랜치에서 이어 올리라고 하지 않는다
    expect(r.err).not.toContain('병합한 뒤')
  })

  it('옛 브랜치의 릴리스가 있어도 버전은 이 커밋이 잇는 직전 릴리스보다 커야 한다', () => {
    rogue(['0.1.1'])
    commit('0.2.0', 'c', true)
    const r = run('check', rogueList(['0.1.1']))
    expect(r.code).toBe(1)
    expect(r.err).toContain('0.2.0 <= 0.2.0 (build-2)')
  })

  it('직전 릴리스를 이었지만 검사 없이 올라간 릴리스는 막고, 병합하거나 확인 뒤 지우라고 알린다', () => {
    git('checkout', '-q', '-b', 'pr', 'build-1')
    commit('0.1.1', 'rogue from pr branch')
    git('tag', 'build-2')
    git('checkout', '-q', 'main')
    commit('0.2.0', 'c', true)
    const r = run('check', releases([
      { tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' },
      { tagName: 'build-2', name: 'NAIP 0.1.1 (build 2)' }
    ]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('검사가 없는 옛 워크플로로 올라감')
    expect(r.err).toContain('사용자에게 확인한 뒤 `gh release delete build-2 --cleanup-tag`')
  })

  it('옛 브랜치 릴리스를 병합해 들여왔으면, 번호가 더 커도 버전은 가장 높은 릴리스보다 커야 한다', () => {
    rogue(['0.1.1'])
    git('merge', '-q', '--no-edit', '-s', 'ours', 'old')
    commit('0.2.0', 'c', true)
    const list = rogueList(['0.1.1'])
    const same = run('check', list)
    expect(same.code).toBe(1)
    expect(same.err).toContain('0.2.0 <= 0.2.0 (build-2)')
    commit('0.2.1', 'd', true)
    const r = run('check', list)
    expect(r.code).toBe(0)
    expect(r.out).toBe('0.2.0')
    expect(r.err).not.toContain('::warning::')
  })

  it('이 커밋이 잇는 릴리스가 하나도 없으면 막는다', () => {
    git('checkout', '-q', '--orphan', 'lone')
    commit('0.5.0', 'lone')
    const r = run('check', releases([{ tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' }]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('잇는 릴리스가 하나도 없음')
  })

  it('직전 릴리스는 목록 순서가 아니라 가장 큰 번호로 고르고, 초안·다른 태그는 뺀다', () => {
    commit('0.2.0', 'b')
    git('tag', 'build-2')
    commit('0.3.0', 'c')
    const r = run('check', releases([
      { tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' },
      { tagName: 'v9', name: 'NAIP 9.0.0' },
      { tagName: 'build-9', name: 'NAIP 9.0.0 (build 9)', isDraft: true },
      { tagName: 'build-2', name: 'NAIP 0.2.0 (build 2)' }
    ]))
    expect(r.code).toBe(0)
    expect(r.out).toBe('0.2.0')
  })

  it('직전 릴리스 태그가 없으면(얕은 checkout) 막는다', () => {
    commit('0.2.0', 'b')
    const r = run('check', releases([{ tagName: 'build-7', name: 'NAIP 0.1.0 (build 7)' }]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('태그를 찾지 못함')
  })
})

describe('릴리스 노트 (notes)', () => {
  it('직전 버전 다음부터 지금 버전까지의 절을 모두 넣는다 (건너뛴 버전 포함)', () => {
    commit('0.3.0', 'c')
    const r = run('notes', '0.1.0')
    expect(r.code).toBe(0)
    expect(r.out).toBe('## 0.3.0\n셋\n\n## 0.2.0\n둘\n- 둘의 항목')
  })

  it('직전 버전이 없으면 지금 버전의 절만', () => {
    commit('0.2.0', 'b')
    expect(run('notes').out).toBe('## 0.2.0\n둘\n- 둘의 항목')
    expect(run('notes', '').out).toBe('## 0.2.0\n둘\n- 둘의 항목')
  })

  it('CHANGELOG에 지금 버전 절이 없으면 실패한다 (CI는 커밋 메시지로 대신 쓴다)', () => {
    commit('0.4.0', 'd')
    expect(run('notes', '0.3.0').code).toBe(1)
  })
})
