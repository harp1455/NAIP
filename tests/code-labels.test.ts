/// <reference types="node" />
/**
 * 테스트와 주석은 기능으로 묶는다 — 언제 고쳤는지(버전·검토 회차·계획 단계)로 묶으면 관련 테스트를 찾지 못한다.
 * 테스트 파일 이름에 버전(v014d)·회차(-r1)·"고친 것"(-fixes·-followup)을 붙이지 않고, 테스트 이름에 검토 번호((C4), C17 (a):)를,
 * src·안드로이드 주석에 저장소에 없는 계획 단계("Phase 5")를 남기지 않는다. 배경은 describe 문구나 커밋 메시지에 적는다.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function walk(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'fixtures' && name !== 'node_modules' && name !== 'build') walk(p, ext, out)
    } else if (ext.test(name)) out.push(p)
  }
  return out
}

describe('기능으로 묶은 이름', () => {
  it('테스트 파일 이름에 버전·회차·"고친 것"을 붙이지 않는다', () => {
    const named = readdirSync(join(ROOT, 'tests')).filter((n) => /\.test\.tsx?$/.test(n))
    expect(named.length).toBeGreaterThan(100)
    expect(named.filter((n) => /v\d{3}|-r\d+\.|-(fixes|followup)\./.test(n))).toEqual([])
  })

  it('테스트 이름에 검토 번호를 붙이지 않는다', () => {
    const bad: string[] = []
    for (const f of walk(join(ROOT, 'tests'), /\.test\.tsx?$/)) {
      for (const m of readFileSync(f, 'utf8').matchAll(/^\s*(?:describe|it|test)\((['"`])(.*?)\1/gm)) {
        const title = m[2]
        if (/\((?:[A-Z]\d{1,2})(?:[,·] ?[A-Z]\d{1,2})*(?: evidence)?\)|^[A-Z]\d{1,2}(?:·[A-Z]\d{1,2})*(?: \([a-z]\))?:|checker probe|v0\d\d/.test(title)) {
          bad.push(`${relative(ROOT, f)}: ${title}`)
        }
      }
    }
    expect(bad).toEqual([])
  })

  it('src·안드로이드 주석에 계획 단계("Phase 5")를 남기지 않는다', () => {
    const files = [...walk(join(ROOT, 'src'), /\.tsx?$/), ...walk(join(ROOT, 'android/app/src'), /\.java$/)]
    expect(files.length).toBeGreaterThan(50)
    expect(files.filter((f) => /Phase \d/.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))).toEqual([])
  })
})
