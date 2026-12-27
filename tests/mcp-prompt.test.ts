/// <reference types="node" />
/**
 * MCP 메인 프롬프트·생성 설정 처리기 (src/mcpPrompt.ts, src/mcpParams.ts) —
 * UC 프리셋 이름 확인, 승인 창 글 비교(긴 프롬프트의 바뀐 곳), 모델이 받는 것(caps),
 * 되돌리기 한 단계를 지키는 것, V5 Full (Medium)의 네거티브·고정값 안내.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  const g = globalThis as Record<string, unknown>
  g.window ??= globalThis
  g.localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
})

import { RequestError, type McpCtx } from '../src/mcpCore'
import { changeLines, effectiveParams, paramsChange } from '../src/mcpParams'
import { capsView, promptHandlers } from '../src/mcpPrompt'
import { textChange } from '../src/mcpText'
import { useGeneration } from '../src/stores/generation'
import { usePrompt, usePromptUndo, type Params, type PromptSnapshot } from '../src/stores/prompt'
import { useSource } from '../src/stores/source'
import { useToast } from '../src/stores/toast'
import { tools } from '../mcp/tools.mjs'

const PARAMS: Params = {
  model: 'nai-diffusion-4-5-full',
  width: 832,
  height: 1216,
  steps: 28,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  variety: false,
  qualityToggle: true,
  ucPreset: 0,
  transparentBackground: false
}

/** 300자쯤 되는 고정 칸 (태그를 쉼표로 잇는다) */
const LONG = Array.from({ length: 30 }, (_, i) => `tag${String(i).padStart(3, '0')}`).join(', ')

type Data = Record<string, unknown>
type Ask = McpCtx['ask']
function ctx(ask: Ask = async () => {}): McpCtx & { ask: ReturnType<typeof vi.fn> } {
  return { ask: vi.fn(ask), approver: { live: () => true, ready: () => true, ask: async () => 'approved' } } as never
}
async function call(key: string, a: Data = {}, c = ctx()): Promise<Data> {
  return ((await promptHandlers[key](a, c)) as { data: Data }).data
}
const summaryOf = (c: ReturnType<typeof ctx>): string => String(c.ask.mock.calls[0]?.[0] ?? '')

const KEPT: PromptSnapshot = {
  base: '버린 프롬프트, 1girl',
  detail: '',
  negative: 'lowres',
  params: PARAMS,
  activePresetId: null,
  additional: 'sitting',
  seed: '42'
}

beforeEach(() => {
  usePrompt.setState({
    base: LONG,
    additional: 'smile',
    detail: '',
    negative: 'lowres',
    params: PARAMS,
    seed: '',
    count: 1,
    presets: [],
    activePresetId: null
  })
  usePromptUndo.setState({ snap: null })
  useSource.setState({ image: null, mask: null })
  useGeneration.setState({ running: false, preparing: false, queue: [] })
  useToast.setState({ text: null, action: null })
})

describe('ucPreset 이름', () => {
  it('Object 원형의 이름(__proto__·constructor·toString)은 받지 않는다', () => {
    for (const name of ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty']) {
      expect(() => paramsChange(PARAMS, { ucPreset: name }), name).toThrow(RequestError)
    }
    expect(paramsChange(PARAMS, { ucPreset: 'human_focus' })?.params.ucPreset).toBe(3)
  })

  it('set_prompt도 묻기 전에 거절하고 아무것도 바꾸지 않는다', async () => {
    const c = ctx()
    await expect(call('set_prompt', { ucPreset: 'constructor' }, c)).rejects.toThrow(RequestError)
    expect(c.ask).not.toHaveBeenCalled()
    expect(usePrompt.getState().params.ucPreset).toBe(0)
  })
})

describe('승인 창 글 비교', () => {
  it('짧은 값은 두 쪽 그대로', () => {
    expect(changeLines({ steps: 28, sampler: 'k_euler' }, { steps: 23, sampler: 'k_euler_ancestral' })).toEqual([
      'steps: 28 → 23',
      'sampler: k_euler → k_euler_ancestral'
    ])
    expect(textChange('', 'smile')).toBe('(빈 칸) → smile')
  })

  it('긴 프롬프트 끝에 붙인 태그가 보인다', () => {
    const line = textChange(LONG, LONG + ', nsfw, gore')
    expect(line).toContain(', nsfw, gore')
    expect(line.length).toBeLessThan(LONG.length)
    const [before, after] = line.split(' → ')
    expect(before).not.toContain('nsfw')
    expect(after).toContain('nsfw, gore')
  })

  it('긴 프롬프트 가운데서 바뀐 태그를 통째로 보인다', () => {
    const changed = LONG.replace('tag015', 'tag015x').replace('tag016', 'gore')
    const line = textChange(LONG, changed)
    expect(line).toContain('「tag015, tag016」')
    expect(line).toContain('「tag015x, gore」')
    // 같은 앞뒤는 줄인다
    expect(line).not.toContain('tag000')
    expect(line).not.toContain('tag029')
  })

  it('앞을 지우거나 통째로 바꿔도 바뀐 곳이 보인다', () => {
    expect(textChange(LONG, LONG.slice('tag000, '.length))).toContain('「tag000, 」')
    const other = 'completely different prompt, '.repeat(6)
    const line = textChange(LONG, other)
    expect(line).toContain(LONG)
    expect(line).toContain(other)
  })

  it('바뀐 곳이 아주 길면 앞뒤만 보이고 줄인 글자 수를 적는다', () => {
    const huge = 'x'.repeat(7000)
    const line = textChange('', huge)
    expect(line).toMatch(/생략/)
    expect(line.length).toBeLessThan(5000)
  })

  it('줄인 가운데에서 바뀐 태그도 더한·뺀 태그로 보인다', () => {
    const tags = Array.from({ length: 700 }, (_, i) => `tag${String(i).padStart(4, '0')}`)
    const after = [...tags]
    after[0] = 'solo'
    after[699] = 'smile'
    after.splice(350, 0, 'nsfw')
    const line = textChange(tags.join(', '), after.join(', '))
    expect(line).toMatch(/생략/)
    expect(line).toMatch(/더한 태그: [^·]*nsfw/)
    expect(line).toMatch(/뺀 태그: [^·]*tag0000/)
    expect(line.length).toBeLessThan(10000)
    // 순서만 바꾼 긴 변경도 알린다
    expect(textChange(tags.join(', '), [...tags].reverse().join(', '))).toContain('태그 순서만 바뀌었습니다')
  })

  it('줄인 가운데의 태그는 보내는 문장(주석·끈 부분 뺌)으로 견주고, 긴 문장 태그는 다른 곳부터 보인다', () => {
    const filler = Array.from({ length: 400 }, (_, i) => `f${String(i).padStart(4, '0')}`).join(', ')
    // 주석 줄을 풀면 그 줄의 태그가 모두 더한 태그로
    const before = `first, ${filler},\n# solo, nsfw, gore\n${filler}, last`
    const after = `changed, ${filler},\nsolo, nsfw, gore\n${filler}, changed2`
    const line = textChange(before, after)
    expect(line).toMatch(/더한 태그: [^·]*nsfw/)
    expect(line).not.toContain('# solo')
    // 끈 부분 /* */ 도 같다
    expect(textChange(`a, ${filler}, /*solo, nsfw, gore*/, ${filler}, z`, `b, ${filler}, solo, nsfw, gore, ${filler}, y`)).toMatch(/더한 태그: [^·]*nsfw/)
    // 긴 문장 태그의 뒤를 고치면 다른 곳이 보인다
    const phrase = 'a girl with very long flowing silver hair standing alone in the gentle evening rain'
    const l2 = textChange(`first, ${filler}, ${phrase}, ${filler}, last`, `changed, ${filler}, ${phrase} completely nude, ${filler}, changed2`)
    expect(l2).toMatch(/더한 태그: [^·]*completely nude/)
    // 구분 기호·띄어쓰기만, 주석만 바꾼 것
    const t700 = Array.from({ length: 700 }, (_, i) => `t${i}`)
    expect(textChange(t700.join(', '), t700.join(',\n'))).toContain('구분 기호·띄어쓰기만 바뀌었습니다')
    expect(textChange(`# memo one\n${filler}\n${filler}\n# end one`, `# memo two\n${filler}\n${filler}\n# end two`)).toContain('주석·끈 부분만 바뀜')
  })

  it('앱에서 쓴 아주 긴 프롬프트(태그 수십만 개)도 요약에서 멈추지 않는다', () => {
    const line = textChange('a,'.repeat(130000), '1girl, solo')
    expect(line).toMatch(/더한 태그: 1girl, solo/)
    expect(line).toMatch(/뺀 태그: a, a/)
    expect(line.length).toBeLessThan(20000)
  })

  it('이모지(서로게이트 쌍)를 반으로 자르지 않는다', () => {
    const a = LONG + ', 😀'
    const b = LONG + ', 😃'
    const line = textChange(a, b)
    expect(line).toContain('😀')
    expect(line).toContain('😃')
    expect(line).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/)
  })

  it('set_prompt 승인 창에 117자 뒤의 바뀐 곳이 보인다', async () => {
    const c = ctx()
    await call('set_prompt', { base: LONG + ', nsfw, gore' }, c)
    expect(summaryOf(c)).toContain('nsfw, gore')
    expect(usePrompt.getState().base).toBe(LONG + ', nsfw, gore')
  })
})

describe('caps', () => {
  it('V5 Curated 인페인트는 V4.5 인페인트 모델로 가도 Variety+·노이즈 스케줄은 화면의 V5 모델을 따른다', () => {
    const caps = capsView('nai-diffusion-5-curated', true)
    expect(caps.sentModel).toBe('nai-diffusion-4-5-curated-inpainting')
    expect(caps.variety).toBe(false)
    expect(caps.noiseScheduleSelection).toBe(false)
    // set_prompt가 받는 것과 같게
    const p = { ...PARAMS, model: 'nai-diffusion-5-curated' }
    expect(() => paramsChange(p, { variety: true }, true)).toThrow(RequestError)
    expect(effectiveParams(p, true)).toMatchObject({ variety: false, noiseSchedule: 'karras' })
    expect(capsView('nai-diffusion-4-5-full', true)).toMatchObject({ variety: true, noiseScheduleSelection: true })
  })

  it('get_prompt의 caps도 인페인트 중 화면 모델을 따른다', async () => {
    usePrompt.setState({ params: { ...PARAMS, model: 'nai-diffusion-5-curated', steps: 23, cfgScale: 7 } })
    useSource.setState({ image: 'AAAA', mask: 'BBBB' })
    const d = await call('get_prompt')
    expect(d.caps).toMatchObject({ sentModel: 'nai-diffusion-4-5-curated-inpainting', variety: false, noiseScheduleSelection: false })
  })
})

describe('되돌리기 한 단계', () => {
  it('장수만 바꾸면 잡아 둔 되돌리기를 덮지 않고, 알림에 되돌리기 버튼이 없다', async () => {
    usePromptUndo.setState({ snap: KEPT })
    await call('set_prompt', { count: 4 })
    expect(usePrompt.getState().count).toBe(4)
    expect(usePromptUndo.getState().snap).toBe(KEPT)
    expect(useToast.getState().text).toBeTruthy()
    expect(useToast.getState().action).toBeNull()
  })

  it('지금과 같은 값이면 잡아 둔 되돌리기를 덮지 않는다', async () => {
    usePromptUndo.setState({ snap: KEPT })
    const c = ctx()
    await call('set_prompt', { base: LONG, negative: 'lowres', steps: 28, seed: null }, c)
    expect(summaryOf(c)).toContain('(값이 지금과 같습니다)')
    expect(usePromptUndo.getState().snap).toBe(KEPT)
    expect(useToast.getState().action).toBeNull()
  })

  it('바뀌면 바꾸기 전 것을 잡아 두고 되돌릴 수 있다', async () => {
    usePromptUndo.setState({ snap: KEPT })
    await call('set_prompt', { additional: 'cry', seed: 7 })
    const snap = usePromptUndo.getState().snap
    expect(snap).toMatchObject({ base: LONG, additional: 'smile', seed: '' })
    expect(useToast.getState().action?.label).toBe('되돌리기')
    useToast.getState().action!.run()
    expect(usePrompt.getState()).toMatchObject({ additional: 'smile', seed: '' })
  })
})

describe('V5 Full (Medium)', () => {
  const MEDIUM = 'nai-diffusion-5-full-medium'

  it('caps는 네거티브를 보내지 않는다고 알린다', () => {
    expect(capsView(MEDIUM).sendsNegative).toBe(false)
    expect(capsView('nai-diffusion-5-full').sendsNegative).toBe(true)
  })

  it('Medium에서 네거티브를 넣으면 보내지 않는다고 알린다', async () => {
    usePrompt.setState({ params: { ...PARAMS, model: MEDIUM, steps: 23, cfgScale: 7 } })
    const c = ctx()
    const d = await call('set_prompt', { negative: 'bad hands, extra fingers' }, c)
    expect(summaryOf(c)).toMatch(/Medium.*네거티브/)
    expect((d.notes as string[]).join('\n')).toMatch(/Medium.*네거티브/)
    expect((d.caps as Data).sendsNegative).toBe(false)
  })

  it('Medium으로 바꿀 때 네거티브가 있으면 알린다', async () => {
    const d = await call('set_prompt', { model: MEDIUM })
    expect((d.notes as string[]).join('\n')).toMatch(/Medium.*네거티브/)
  })

  it('다른 모델에서 네거티브를 넣으면 그런 알림이 없다', async () => {
    const d = await call('set_prompt', { negative: 'bad hands' })
    expect((d.notes as string[]).join('\n')).not.toMatch(/네거티브/)
  })

  it('get_options는 Medium이 실제로 보내는 고정값을 보인다', async () => {
    const d = await call('get_options')
    const models = d.models as Data[]
    const medium = models.find((m) => m.value === MEDIUM)!
    expect(medium.defaults).toMatchObject({ steps: 14, sampler: 'k_euler_ancestral', ucPreset: 'heavy', cfgRescale: null })
    const full = models.find((m) => m.value === 'nai-diffusion-5-full')!
    expect(full.defaults).toMatchObject({ steps: 23 })
    expect(full.defaults).not.toHaveProperty('ucPreset')
  })

  it('set_prompt 설명에 Medium이 네거티브를 보내지 않는다고 적혀 있다', () => {
    expect(String(tools.set_prompt[0])).toMatch(/Medium[^.]*네거티브/)
  })
})
