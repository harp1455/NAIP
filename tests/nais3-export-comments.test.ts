/**
 * NAIS3 내보내기 — NAIS3 는 # 줄만 지우고(칸·씬을 ", "로 이은 뒤에) 꺼 둔 글(/* *\/)은 모른다.
 * 내보낸 글을 NAIS3 규칙으로 정리했을 때 NAIP 가 보내는 글과 같아야 한다.
 */
import { describe, expect, it } from 'vitest'
import { naipToNais3, type BackupData } from '../src/backup'
import { PARAMS } from './helpers/sample'

/** NAIS3 src/shared/nai-presets.ts removeComments */
const nais3Send = (t: string): string =>
  t
    .split('\n')
    .filter((l) => !l.trimStart().startsWith('#'))
    .join('\n')
/** NAIS3 src/shared/scene-request.ts appendPrompt */
const appendPrompt = (base: string, add: string): string => {
  const b = base.trim().replace(/,\s*$/, '')
  const a = add.trim().replace(/^,\s*/, '')
  return !b ? a : !a ? b : `${b}, ${a}`
}

describe('NAIS3 내보내기의 # 주석·꺼 둔 글', () => {
  it('캐릭터: 끝 줄 # 메모가 뒤 칸을 삼키지 않고, 꺼 둔 글은 빠짐', () => {
    const plan = naipToNais3({
      characters: {
        folders: [],
        characters: [
          { id: 5, name: '도윤', folderId: null, base: '1boy, muscular\n# 메모: 근육 강조', additional: 'smile, /* sweat, */ blush', detail: '', negative: 'bad, /*ugly*/', variations: [] }
        ],
        slots: [{ id: 1, mode: 'fixed', charId: 5, enabled: true, center: null, candidates: [] }],
        options: {}
      }
    })
    const row = plan.output.tables.character_prompts![0]
    expect(nais3Send(String(row.prompt))).toBe('1boy, muscular, smile, blush')
    expect(nais3Send(String(row.negative_prompt))).toBe('bad')
    expect(plan.lost.find((l) => l.scope === '캐릭터' && l.text.includes('/* */'))?.items).toEqual(['도윤'])
  })

  it('가운데 # 메모는 남기고 NAIS3 가 보낼 글은 같게', () => {
    const plan = naipToNais3({
      characters: {
        folders: [],
        characters: [{ id: 5, name: 'A', folderId: null, base: 'a,\n# 메모\nb', additional: 'c', detail: '', negative: '', variations: [] }],
        slots: [],
        options: {}
      }
    })
    const row = plan.output.tables.character_prompts![0]
    expect(row.prompt).toBe('a,\n# 메모\nb, c')
    expect(nais3Send(String(row.prompt))).toBe('a,\nb, c')
    // 바뀐 게 없으면 알리지 않는다
    expect(plan.lost.some((l) => l.text.includes('/* */'))).toBe(false)
  })

  it('첫 줄 # 메모는 앞 칸 뒤에 붙어 나가지 않게 뗌', () => {
    const plan = naipToNais3({
      characters: {
        folders: [],
        characters: [{ id: 5, name: 'A', folderId: null, base: 'a', additional: '# 메모\nb', detail: '', negative: '', variations: [] }],
        slots: [],
        options: {}
      }
    })
    expect(nais3Send(String(plan.output.tables.character_prompts![0].prompt))).toBe('a, b')
  })

  it('프리셋: 고정 끝 # 줄이 디테일을 지우지 않음 (prompt·prompt_parts_json 둘 다)', () => {
    const plan = naipToNais3({
      presets: { presets: [{ id: 1, name: 'p', base: 'a, b\n# note', detail: 'detail tags', negative: 'lowres, /* blurry */', params: PARAMS }] }
    })
    const row = plan.output.tables.prompt_presets![0]
    expect(nais3Send(String(row.prompt))).toBe('a, b, detail tags')
    expect(nais3Send(String(row.negative_prompt))).toBe('lowres')
    const parts = JSON.parse(String(row.prompt_parts_json)) as { base: string; additional: string; detail: string }
    // NAIS3 mergePromptParts 는 칸을 그대로 ", "로 잇는다
    const merged = [parts.base, parts.additional, parts.detail].filter((p) => p.trim()).join(', ')
    expect(nais3Send(merged)).toBe('a, b, detail tags')
  })

  it('작업 중인 프롬프트와 씬: 꺼 둔 nsfw 는 가지 않고, 씬을 이어도 주석이 삼키지 않음', () => {
    const data: BackupData = {
      prompt: { base: 'best quality, /*nsfw, */ 2boys\n# 장면 메모', additional: '', detail: '', negative: 'lowres', params: PARAMS, seed: '' },
      scenes: { folders: [], scenes: [{ id: 2, name: '해변', folderId: null, prompt: '# 씬 메모\nbeach', negative: '', size: { width: 832, height: 1216 }, reserve: 0 }] }
    }
    const plan = naipToNais3(data)
    const main = JSON.parse(plan.output.mainParams!) as { prompt: string; promptParts: { base: string; additional: string; detail: string } }
    expect(nais3Send(main.prompt)).toBe('best quality, 2boys')
    const scene = plan.output.tables.gen_scenes![0]
    expect(nais3Send(appendPrompt(main.prompt, String(scene.prompt)))).toBe('best quality, 2boys, beach')
    expect(nais3Send(appendPrompt(main.promptParts.detail, String(scene.prompt)))).toBe('beach')
    expect(plan.lost.some((l) => l.scope === '작업 중인 프롬프트' && l.text.includes('/* */'))).toBe(true)
    expect(plan.lost.find((l) => l.scope === '씬' && l.text.includes('/* */'))?.items).toEqual(['해변'])
  })

  it('조각: 꺼 둔 줄은 후보에서 빠짐', () => {
    const plan = naipToNais3({
      fragments: { folders: [], fragments: [{ id: 1, name: 'pose', folderId: null, content: 'standing\n/* sitting */\n# 메모\nkneeling' }] }
    })
    const content = String(plan.output.tables.fragments![0].content)
    const lines = content
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
    expect(lines).toEqual(['standing', 'kneeling'])
    expect(plan.lost.find((l) => l.scope === '조각' && l.text.includes('꺼 둔 글'))?.items).toEqual(['pose'])
  })
})
