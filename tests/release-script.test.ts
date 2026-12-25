/// <reference types="node" />
/**
 * CI의 릴리스 검사(scripts/release.mjs): 직전 릴리스 커밋이 조상이 아니거나 버전이 크지 않으면 막고,
 * 릴리스 노트에는 직전 릴리스 다음 버전부터의 CHANGELOG 절을 모두 넣는다. 임시 git 저장소에서 돌린다.
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

function commit(version: string, msg: string): void {
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ version }))
  writeFileSync(join(dir, 'CHANGELOG.md'), CHANGELOG)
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

  it('직전 릴리스가 이 커밋의 조상이 아니면(옛 브랜치) 버전이 커도 막는다', () => {
    commit('0.2.0', 'b')
    git('tag', 'build-2')
    git('checkout', '-q', '-b', 'old', 'build-1')
    commit('0.3.0', 'c')
    const r = run('check', releases([
      { tagName: 'build-1', name: 'NAIP 0.1.0 (build 1)' },
      { tagName: 'build-2', name: 'NAIP 0.2.0 (build 2)' }
    ]))
    expect(r.code).toBe(1)
    expect(r.err).toContain('조상이 아님')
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
