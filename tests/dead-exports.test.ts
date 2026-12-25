/// <reference types="node" />
/**
 * 어디서도 쓰지 않는 export(함수·값)가 다시 쌓이지 않게 — src·tests 전체에서 이름이 정의 한 번만 나오면 죽은 코드다.
 * 타입·인터페이스는 보지 않는다. 쓰지 않게 된 것은 지우고, 일부러 남길 것은 아래 목록에 이유와 함께 적는다.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 일부러 남겨 둔 것: 이름 → 이유 */
const KEEP: Record<string, string> = {
  // 같은 파일의 import 줄을 다른 작업이 고치는 중이라, 합친 뒤에 지운다
  PICK_MARKS: 'project/sort.ts — 합친 뒤 지울 것'
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'fixtures' && name !== 'java') walk(p, out)
    } else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('죽은 export', () => {
  it('src의 export 함수·값은 어딘가에서 쓴다', () => {
    const src = walk(join(ROOT, 'src'))
    const files = [...src, ...walk(join(ROOT, 'tests'))]
    const count = new Map<string, number>()
    const text = new Map<string, string>()
    for (const f of files) {
      const t = readFileSync(f, 'utf8')
      text.set(f, t)
      for (const id of t.match(/[A-Za-z_$][\w$]*/g) ?? []) count.set(id, (count.get(id) ?? 0) + 1)
    }
    const dead: string[] = []
    for (const f of src) {
      for (const m of text.get(f)!.matchAll(/^export (?:async )?(?:function\*?|const|let|class) ([A-Za-z_$][\w$]*)/gm)) {
        if ((count.get(m[1]) ?? 0) <= 1 && !(m[1] in KEEP)) dead.push(`${m[1]} (${relative(ROOT, f)})`)
      }
    }
    expect(dead).toEqual([])
  })
})
