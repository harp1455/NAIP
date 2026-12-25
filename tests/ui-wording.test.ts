/// <reference types="node" />
/**
 * 같은 것은 같은 말로 — 화면마다 다르게 부르던 이름이 다시 갈라지지 않게 소스에서 본다.
 * 씬도 캐릭터·조각처럼 "폴더", 기기 폴더는 실제 이름(Pictures/NAIP·Download/NAIP), "재생성 필요" 상태를 고르는 계획은
 * "재생성 필요만", 비워도 되는 칸은 "선택"(고르기로도 읽힌다) 대신 "비워도 됨", 개수 배지는 경고색이 아니다,
 * 자동완성 줄의 "전체"는 무엇의 전체인지(출처) 함께 보인다.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

/** src 전체에서 글귀가 든 파일 */
function filesWith(text: string): string[] {
  return walk(join(ROOT, 'src'))
    .filter((f) => readFileSync(f, 'utf8').includes(text))
    .map((f) => relative(ROOT, f))
}

describe('같은 것을 같은 말로', () => {
  it('씬도 캐릭터·조각처럼 "폴더"라고 부른다', () => {
    expect(read('src/components/ScenePane.tsx')).not.toContain('묶음')
    expect(read('src/stores/scenes.ts')).not.toContain('묶음')
    expect(read('src/components/ScenePane.tsx')).toContain("window.prompt('새 폴더 이름', '')")
  })

  it('기기 폴더는 다른 화면과 같은 실제 이름으로', () => {
    expect(filesWith('사진/NAIP')).toEqual([])
    expect(filesWith('다운로드/NAIP')).toEqual([])
  })

  it('"재생성 필요" 상태인 조합을 고르는 계획은 "재생성 필요만"', () => {
    expect(filesWith('실패한 것만')).toEqual([])
    expect(read('src/components/project/PlanSheet.tsx')).toContain("label: '재생성 필요만'")
  })

  it('비워도 되는 캐릭터 네거티브는 "선택"이 아니라 "비워도 됨"', () => {
    const editor = read('src/components/CharacterEditor.tsx')
    expect(editor).not.toContain('hint="선택"')
    expect(editor).toContain('title="네거티브" hint="제외할 요소 (비워도 됨)"')
  })

  it('캐릭터·이미지·바이브·레퍼런스 개수 배지는 경고색(빨강)이 아니다', () => {
    const panel = read('src/components/PromptPanel.tsx')
    expect(panel).not.toMatch(/rounded-full bg-danger/)
    expect(panel).toMatch(/rounded-full bg-accent px-1 text-\[10px\] font-semibold text-accent-fg/)
  })

  it('자동완성 줄의 출처 단추는 "출처"를 함께 보인다 (터치에서는 title이 보이지 않는다)', () => {
    const editor = read('src/components/PromptEditor.tsx')
    expect(editor).toContain('<span className="text-[10px] text-dim">출처</span>')
    expect(editor).toContain('aria-label={`자동완성 출처: ${SOURCE_LABEL[props.source]} — 눌러 바꾸기`}')
  })
})
