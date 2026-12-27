/// <reference types="node" />
/**
 * MCP 프리셋·조각·최근 가변·토큰 수 처리기 (src/mcpLibrary.ts) —
 * 값 확인, 앱 승인(승인·거절), 승인하는 동안 바뀐 것 막기, 스토어에 남는 결과.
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

// 토큰 수는 흉내 낸다 (T5 사전·Qwen 워커는 노드에서 읽지 않는다)
const countMock = vi.hoisted(() => ({
  fn: async (_model: string, texts: readonly string[]): Promise<{ each: number[]; total: number } | null> => {
    const each = texts.map((t) => t.split(/[\s,]+/).filter(Boolean).length)
    return { each, total: each.reduce((a, b) => a + b, 0) }
  }
}))
vi.mock('../src/lib/tokens', async (orig) => ({
  ...(await orig<typeof import('../src/lib/tokens')>()),
  countPromptTokens: vi.fn((model: string, texts: readonly string[]) => countMock.fn(model, texts))
}))

import { libraryHandlers } from '../src/mcpLibrary'
import { RequestError, type McpCtx } from '../src/mcpCore'
import { countPromptTokens } from '../src/lib/tokens'
import { useCharacters } from '../src/stores/characters'
import { useFragments, type Fragment } from '../src/stores/fragments'
import { useGeneration } from '../src/stores/generation'
import { usePrompt, usePromptUndo, type Params, type PromptPreset } from '../src/stores/prompt'
import { useRecentPrompts } from '../src/stores/recentPrompts'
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
const A: PromptPreset = { id: 11, name: '작가 A', base: 'artist:aaa, 1girl', detail: 'soft light', negative: 'lowres', params: PARAMS }
const B: PromptPreset = {
  id: 12,
  name: '작가 B',
  base: 'artist:bbb, 1boy',
  detail: '',
  negative: 'bad hands',
  params: { ...PARAMS, model: 'nai-diffusion-5-full', steps: 23, cfgScale: 7 }
}

type Ask = McpCtx['ask']
function ctx(ask: Ask = async () => {}): McpCtx & { ask: ReturnType<typeof vi.fn> } {
  return { ask: vi.fn(ask), approver: { live: () => true, ready: () => true, ask: async () => 'approved' } } as never
}
const refuse: Ask = async () => {
  throw new RequestError('승인되지 않았거나 만료되었습니다.')
}
async function call(key: string, a: Record<string, unknown> = {}, c = ctx()): Promise<Record<string, unknown>> {
  const r = await libraryHandlers[key](a, c)
  return (r as { data: Record<string, unknown> }).data
}
const summaryOf = (c: ReturnType<typeof ctx>): string => String(c.ask.mock.calls[0]?.[0] ?? '')

/** A를 고른 뒤 고정 칸만 고친 상태 */
function editedA(): void {
  usePrompt.setState({
    base: 'artist:aaa, 1girl, EDITED',
    additional: 'sitting',
    detail: A.detail,
    negative: A.negative,
    params: PARAMS,
    seed: '',
    count: 1,
    presets: [A, B],
    activePresetId: A.id,
    presetSwitch: 'ask'
  })
}

const FOLDERS = [{ id: 1, name: '머리' }]
const FRAGS: Fragment[] = [
  { id: 101, name: 'hair', folderId: 1, content: '# 머리색\nblack hair,\nblonde hair\n/* red hair */\nbrown hair' },
  { id: 102, name: 'eyes', folderId: null, content: 'blue eyes\ngreen eyes' },
  { id: 103, name: 'eyes', folderId: 1, content: 'red eyes' }
]

beforeEach(() => {
  editedA()
  usePromptUndo.setState({ snap: null })
  useFragments.setState({ folders: FOLDERS, fragments: FRAGS })
  useRecentPrompts.setState({ additional: [] })
  useGeneration.setState({ running: false, preparing: false, queue: [] })
  useToast.setState({ text: null, action: null })
  countMock.fn = async (_model, texts) => {
    const each = texts.map((t) => t.split(/[\s,]+/).filter(Boolean).length)
    return { each, total: each.reduce((a, b) => a + b, 0) }
  }
})

describe('list_presets', () => {
  it('고른 프리셋·저장하지 않은 칸·짧은 미리보기', async () => {
    usePrompt.setState({ presets: [{ ...A, base: 'x'.repeat(300) }, B] })
    const d = await call('list_presets', { offset: 0, limit: 30 })
    expect(d).toMatchObject({ activeId: 11, activeName: '작가 A', unsaved: ['고정'], total: 2, undoAvailable: false })
    const items = d.items as Record<string, unknown>[]
    expect(items[0]).toMatchObject({ id: 11, active: true, model: 'nai-diffusion-4-5-full', steps: 28, cfgScale: 5, sampler: 'k_euler_ancestral' })
    expect(String(items[0].base).length).toBe(120)
    expect(items[1]).toMatchObject({ id: 12, active: false, model: 'nai-diffusion-5-full', steps: 23, base: B.base })
    const full = await call('list_presets', { offset: 0, limit: 1, includeText: true })
    expect((full.items as Record<string, unknown>[])[0].base).toBe('x'.repeat(300))
    expect((full.items as unknown[]).length).toBe(1)
  })

  it('예전 프리셋의 빠진 설정은 기본값으로', async () => {
    const old = { ...A, params: { model: 'nai-diffusion-4-5-full', width: 1024 } as unknown as Params }
    usePrompt.setState({ presets: [old] })
    const d = await call('list_presets', {})
    expect((d.items as Record<string, unknown>[])[0]).toMatchObject({ width: 1024, height: 1216, steps: 28 })
  })

  it('잘못된 값은 거절한다', async () => {
    await expect(call('list_presets', { limit: 0 })).rejects.toThrow(RequestError)
    await expect(call('list_presets', { includeText: 'yes' })).rejects.toThrow('includeText')
  })
})

describe('apply_preset', () => {
  it('저장하지 않은 내용이 있으면 unsaved 없이 옮기지 않는다', async () => {
    const c = ctx()
    await expect(call('apply_preset', { id: B.id }, c)).rejects.toThrow(/고정.*unsaved/)
    expect(c.ask).not.toHaveBeenCalled()
    expect(usePrompt.getState().activePresetId).toBe(A.id)
  })

  it('discard — 승인 창에 바뀌는 것을 보이고, 옮긴 뒤 되돌릴 수 있다', async () => {
    const c = ctx()
    const d = await call('apply_preset', { id: B.id, unsaved: 'discard' }, c)
    const summary = summaryOf(c)
    expect(summary).toContain('프리셋 적용 · 작가 B')
    expect(summary).toContain('버립니다')
    expect(summary).toContain('steps: 28 → 23')
    expect(summary).toContain('modelLabel: V4.5 Full → V5 Full')
    expect(summary).toContain('가변·시드')
    const s = usePrompt.getState()
    expect(s.base).toBe(B.base)
    expect(s.additional).toBe('sitting')
    expect(s.activePresetId).toBe(B.id)
    expect(d).toMatchObject({ applied: true, savedTo: null, savedAsNew: false, undoable: true })
    expect((d.params as Record<string, unknown>).model).toBe('nai-diffusion-5-full')
    expect(typeof d.estimatedAnlas).toBe('number')
    expect(usePromptUndo.getState().snap?.base).toBe('artist:aaa, 1girl, EDITED')
    expect(useToast.getState().action?.label).toBe('되돌리기')
  })

  it('save_active — 지금 프리셋에 덮어쓰고 옮긴다', async () => {
    const c = ctx()
    const d = await call('apply_preset', { id: B.id, unsaved: 'save_active' }, c)
    expect(summaryOf(c)).toContain('「작가 A」에 덮어씁니다')
    expect(d).toMatchObject({ savedTo: '작가 A', savedAsNew: false })
    expect(usePrompt.getState().presets.find((x) => x.id === A.id)?.base).toBe('artist:aaa, 1girl, EDITED')
  })

  it('save_active로 지금 프리셋을 다시 부르면 저장만 하고 화면은 그대로', async () => {
    const c = ctx()
    const d = await call('apply_preset', { id: A.id, unsaved: 'save_active' }, c)
    expect(summaryOf(c)).toContain('(프롬프트·생성 설정이 지금과 같습니다)')
    expect(d).toMatchObject({ savedTo: '작가 A', undoable: false })
    expect(usePrompt.getState()).toMatchObject({ base: 'artist:aaa, 1girl, EDITED', activePresetId: A.id })
  })

  it('save_new — 새 프리셋으로 저장하고 id를 돌려준다', async () => {
    const d = await call('apply_preset', { id: B.id, unsaved: 'save_new', newName: '  고친 A  ' })
    const made = usePrompt.getState().presets.find((x) => x.id === d.savedId)
    expect(made).toMatchObject({ name: '고친 A', base: 'artist:aaa, 1girl, EDITED' })
    expect(d).toMatchObject({ savedTo: '고친 A', savedAsNew: true })
    expect(usePrompt.getState().activePresetId).toBe(B.id)
  })

  it('save_active는 고른 프리셋이 있어야 하고, newName은 save_new에서만', async () => {
    usePrompt.setState({ activePresetId: null })
    await expect(call('apply_preset', { id: B.id, unsaved: 'save_active' })).rejects.toThrow('save_active')
    await expect(call('apply_preset', { id: B.id, unsaved: 'discard', newName: 'x' })).rejects.toThrow('newName')
    await expect(call('apply_preset', { id: B.id, unsaved: 'keep' })).rejects.toThrow('unsaved')
    await expect(call('apply_preset', { id: 999, unsaved: 'discard' })).rejects.toThrow('없는 프리셋')
    await expect(call('apply_preset', { id: '12' })).rejects.toThrow(RequestError)
  })

  it('저장하지 않은 내용이 없으면 그냥 옮긴다 (알림 없음)', async () => {
    usePrompt.setState({ base: A.base })
    const d = await call('apply_preset', { id: B.id })
    expect(d).toMatchObject({ applied: true, undoable: false })
    expect(usePrompt.getState().activePresetId).toBe(B.id)
    expect(useToast.getState().text).toBeNull()
  })

  it('고른 프리셋 그대로면 묻지 않는다', async () => {
    usePrompt.setState({ base: A.base })
    const c = ctx()
    const d = await call('apply_preset', { id: A.id }, c)
    expect(d.applied).toBe(false)
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('거절하면 바꾸지 않는다', async () => {
    await expect(call('apply_preset', { id: B.id, unsaved: 'discard' }, ctx(refuse))).rejects.toThrow('승인되지')
    expect(usePrompt.getState()).toMatchObject({ activePresetId: A.id, base: 'artist:aaa, 1girl, EDITED' })
  })

  it('승인하는 동안 앱에서 고치면 덮어쓰지 않는다', async () => {
    const c = ctx(async () => usePrompt.getState().set({ base: 'typed meanwhile' }))
    await expect(call('apply_preset', { id: B.id, unsaved: 'discard' }, c)).rejects.toThrow('바뀌었습니다')
    expect(usePrompt.getState()).toMatchObject({ activePresetId: A.id, base: 'typed meanwhile' })
  })

  it('생성 중이면 거절한다', async () => {
    useGeneration.setState({ running: true })
    const c = ctx()
    await expect(call('apply_preset', { id: B.id, unsaved: 'discard' }, c)).rejects.toThrow('생성')
    expect(c.ask).not.toHaveBeenCalled()
  })
})

describe('save_preset', () => {
  it('name과 overwriteId 중 하나만', async () => {
    await expect(call('save_preset', {})).rejects.toThrow('하나만')
    await expect(call('save_preset', { name: 'x', overwriteId: A.id })).rejects.toThrow('하나만')
    await expect(call('save_preset', { name: '   ' })).rejects.toThrow('name')
    await expect(call('save_preset', { overwriteId: 5 })).rejects.toThrow('없는 프리셋')
  })

  it('새 프리셋 — 저장하고 고른 상태가 된다', async () => {
    const c = ctx()
    const d = await call('save_preset', { name: '새 것' }, c)
    expect(summaryOf(c)).toContain('새 프리셋 저장 · 새 것')
    const s = usePrompt.getState()
    expect(s.presets).toHaveLength(3)
    expect(d).toMatchObject({ name: '새 것', active: true })
    expect(s.activePresetId).toBe(d.id)
    expect(s.presets.find((x) => x.id === d.id)?.base).toBe('artist:aaa, 1girl, EDITED')
  })

  it('덮어쓰기 — 되돌릴 수 없다고 알리고, 덮어쓰기 전 내용을 돌려준다', async () => {
    const c = ctx()
    const d = await call('save_preset', { overwriteId: B.id }, c)
    const summary = summaryOf(c)
    expect(summary).toContain('프리셋 덮어쓰기 · 작가 B')
    expect(summary).toContain('되돌릴 수 없습니다')
    expect(summary).toContain('지금 고른 프리셋은 「작가 A」 그대로')
    expect(usePrompt.getState().presets.find((x) => x.id === B.id)).toMatchObject({ base: 'artist:aaa, 1girl, EDITED', params: PARAMS })
    expect(d).toMatchObject({ id: B.id, overwritten: true, active: false })
    expect((d.replaced as Record<string, unknown>).base).toBe(B.base)
  })

  it('같은 내용이면 묻지 않고 덮어쓰지 않는다', async () => {
    usePrompt.setState({ base: A.base })
    const c = ctx()
    const d = await call('save_preset', { overwriteId: A.id }, c)
    expect(d.overwritten).toBe(false)
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('거절하면 저장하지 않는다', async () => {
    await expect(call('save_preset', { name: 'x' }, ctx(refuse))).rejects.toThrow(RequestError)
    expect(usePrompt.getState().presets).toHaveLength(2)
  })
})

describe('undo_prompt', () => {
  it('되돌릴 것이 없으면 알린다', async () => {
    const c = ctx()
    await expect(call('undo_prompt', {}, c)).rejects.toThrow('되돌릴 이전 프롬프트가 없습니다')
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('프리셋을 옮기기 전으로 되돌리고, 다시 되돌릴 수 있다', async () => {
    await call('apply_preset', { id: B.id, unsaved: 'discard' })
    const c = ctx()
    const d = await call('undo_prompt', {}, c)
    expect(summaryOf(c)).toContain('고정: artist:bbb, 1boy → artist:aaa, 1girl, EDITED')
    expect(summaryOf(c)).toContain('고른 프리셋: 「작가 B」 → 「작가 A」')
    expect(usePrompt.getState()).toMatchObject({ base: 'artist:aaa, 1girl, EDITED', activePresetId: A.id })
    expect(d).toMatchObject({ undone: true, castRestored: false, redoAvailable: false, preset: { id: A.id, name: '작가 A' } })
    expect(useToast.getState().text).toBe('이전 프롬프트로 되돌렸습니다')
  })

  it('거절하거나 그사이 바뀌면 되돌리지 않는다', async () => {
    await call('apply_preset', { id: B.id, unsaved: 'discard' })
    await expect(call('undo_prompt', {}, ctx(refuse))).rejects.toThrow(RequestError)
    expect(usePrompt.getState().base).toBe(B.base)
    const c = ctx(async () => {
      useCharacters.setState({ slots: [] })
    })
    await expect(call('undo_prompt', {}, c)).rejects.toThrow('바뀌었습니다')
    expect(usePrompt.getState().base).toBe(B.base)
    expect(usePromptUndo.getState().snap).not.toBeNull()
  })
})

describe('list_fragments', () => {
  it('폴더·참조 이름·가려진 이름·주석을 뺀 줄', async () => {
    const d = await call('list_fragments', { offset: 0, limit: 50 })
    expect(d.total).toBe(3)
    expect(d.folders).toEqual([{ id: 1, name: '머리', count: 2 }])
    expect(d.unfiled).toBe(1)
    const [hair, eyes, eyes2] = d.items as Record<string, unknown>[]
    expect(hair).toMatchObject({
      ref: '<머리/hair>',
      bareRef: '<hair>',
      shadowed: false,
      folder: '머리',
      lines: 3,
      sample: ['black hair', 'blonde hair', 'brown hair']
    })
    expect(hair.content).toBeUndefined()
    expect(eyes).toMatchObject({ ref: '<eyes>', bareRef: '<eyes>', folderId: null })
    // 폴더 없는 eyes가 <eyes>를 가져간다
    expect(eyes2).toMatchObject({ ref: '<머리/eyes>', bareRef: null, shadowed: false })
  })

  it('폴더로 거르고 내용을 함께 읽는다', async () => {
    const root = await call('list_fragments', { folderId: null, includeContent: true })
    expect((root.items as Record<string, unknown>[]).map((x) => x.id)).toEqual([102])
    expect((root.items as Record<string, unknown>[])[0].content).toBe('blue eyes\ngreen eyes')
    const inFolder = await call('list_fragments', { folderId: 1, offset: 1, limit: 1 })
    expect(inFolder.total).toBe(2)
    expect((inFolder.items as Record<string, unknown>[]).map((x) => x.id)).toEqual([103])
    await expect(call('list_fragments', { folderId: 77 })).rejects.toThrow('없는 폴더')
    await expect(call('list_fragments', { folderId: 'a' })).rejects.toThrow('folderId')
  })
})

describe('save_fragment', () => {
  it('새 조각 — 승인 뒤 만들고 참조 이름을 돌려준다', async () => {
    const c = ctx()
    const d = await call('save_fragment', { name: 'pose', content: 'sitting\r\nstanding\n# 메모' }, c)
    expect(summaryOf(c)).toContain('조각 추가 · <pose>')
    expect(summaryOf(c)).toContain('선택지 2줄')
    const saved = useFragments.getState().fragments.find((f) => f.id === d.id)
    expect(saved).toMatchObject({ name: 'pose', folderId: null, content: 'sitting\nstanding\n# 메모' })
    expect(d).toMatchObject({ ref: '<pose>', bareRef: '<pose>', lines: 2 })
    expect(d.replaced).toBeUndefined()
  })

  it('고치기 — 폴더를 빼면 그대로 두고, 고치기 전 내용을 돌려준다', async () => {
    const c = ctx()
    const d = await call('save_fragment', { id: 101, name: 'hair', content: 'silver hair' }, c)
    expect(summaryOf(c)).toContain('조각 수정 · <머리/hair>')
    expect(summaryOf(c)).toContain('3줄 → 1줄')
    expect(useFragments.getState().fragments.find((f) => f.id === 101)).toMatchObject({ folderId: 1, content: 'silver hair' })
    expect(d).toMatchObject({ id: 101, ref: '<머리/hair>', lines: 1, replaced: { name: 'hair', folderId: 1, content: FRAGS[0].content } })
  })

  it('이름을 바꾸면 옛 참조가 바뀌지 않는다고 알린다', async () => {
    const d = await call('save_fragment', { id: 101, name: 'hair2', content: FRAGS[0].content })
    expect((d.notes as string[]).join('\n')).toContain('<머리/hair>는 바뀌지 않습니다')
  })

  it('<이름>이 다른 조각으로 넘어가면 알린다', async () => {
    const c = ctx()
    const d = await call('save_fragment', { name: 'hair', folderId: null, content: 'pink hair' }, c)
    expect(summaryOf(c)).toContain('<hair>: <머리/hair> → 이 조각')
    expect((d.notes as string[])[0]).toContain('<hair>')
  })

  it('잘못된 이름·폴더·id·겹치는 경로는 거절한다', async () => {
    const c = ctx()
    await expect(call('save_fragment', { name: '<x>', content: '' }, c)).rejects.toThrow('이름')
    await expect(call('save_fragment', { name: '*seq', content: '' }, c)).rejects.toThrow('*로 시작')
    await expect(call('save_fragment', { name: 'a/b', content: '' }, c)).rejects.toThrow('이름')
    await expect(call('save_fragment', { name: 'x', content: 'y'.repeat(500_001) }, c)).rejects.toThrow('500000')
    await expect(call('save_fragment', { name: 'x', folderId: 9, content: '' }, c)).rejects.toThrow('없는 폴더')
    await expect(call('save_fragment', { id: 555, name: 'x', content: '' }, c)).rejects.toThrow('없는 조각')
    await expect(call('save_fragment', { name: 'HAIR', folderId: 1, content: 'x' }, c)).rejects.toThrow('같은 경로')
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('같은 내용이면 묻지 않는다', async () => {
    const c = ctx()
    const d = await call('save_fragment', { id: 102, name: 'eyes', content: 'blue eyes\ngreen eyes' }, c)
    expect(d.changed).toBe(false)
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('생성 중에도 고칠 수 있다 (배치는 사본을 쓴다)', async () => {
    useGeneration.setState({ running: true })
    await call('save_fragment', { id: 102, name: 'eyes', content: 'gold eyes' })
    expect(useFragments.getState().fragments.find((f) => f.id === 102)?.content).toBe('gold eyes')
  })

  it('거절하거나 그사이 바뀌면 저장하지 않는다', async () => {
    await expect(call('save_fragment', { name: 'pose', content: 'x' }, ctx(refuse))).rejects.toThrow(RequestError)
    const c = ctx(async () => useFragments.getState().saveFragment({ id: 102, name: 'eyes', folderId: null, content: 'mine' }))
    await expect(call('save_fragment', { id: 102, name: 'eyes', content: 'ai' }, c)).rejects.toThrow('바뀌었습니다')
    const s = useFragments.getState()
    expect(s.fragments).toHaveLength(3)
    expect(s.fragments.find((f) => f.id === 102)?.content).toBe('mine')
  })
})

describe('delete_fragment', () => {
  it('지우고 다시 만들 수 있게 내용을 돌려준다', async () => {
    usePrompt.setState({ additional: 'smile, <EYES>' })
    const c = ctx()
    const d = await call('delete_fragment', { id: 102 }, c)
    const summary = summaryOf(c)
    expect(summary).toContain('조각 삭제 · <eyes>')
    expect(summary).toContain('가변 칸이 이 조각을 부릅니다')
    // 폴더 없는 eyes가 없어지면 <eyes>는 머리/eyes를 부른다
    expect(summary).toContain('<eyes>는 이제 <머리/eyes>를 부릅니다')
    expect(useFragments.getState().fragments.map((f) => f.id)).toEqual([101, 103])
    expect(d.deleted).toEqual({ id: 102, name: 'eyes', folderId: null, folder: null, ref: '<eyes>', content: 'blue eyes\ngreen eyes' })
  })

  it('앱에서 만든 긴 조각(8000자 넘음)도 지운 뒤 돌려받은 내용으로 다시 만들 수 있다', async () => {
    const long = Array.from({ length: 600 }, (_, i) => `artist:name_${i}, extra tag`).join('\n')
    expect(long.length).toBeGreaterThan(12_000)
    useFragments.getState().saveFragment({ name: 'artists', folderId: null, content: long })
    const made = useFragments.getState().fragments.find((f) => f.name === 'artists')!
    const c = ctx()
    const d = await call('delete_fragment', { id: made.id }, c)
    const deleted = d.deleted as Record<string, unknown>
    expect(deleted.content).toBe(long)
    expect(deleted.contentCut).toBeUndefined()
    expect(summaryOf(c)).not.toContain('다시 만들 수 없습니다')
    // 서버 스키마와 처리기 모두 받는다
    const schema = tools.save_fragment[1].content as { safeParse(v: unknown): { success: boolean } }
    expect(schema.safeParse(long).success).toBe(true)
    const back = await call('save_fragment', { name: 'artists', content: deleted.content })
    expect(useFragments.getState().fragments.find((f) => f.id === back.id)?.content).toBe(long)
  })

  it('돌려줄 수 없을 만큼 긴 조각은 승인 창과 결과에 다시 만들 수 없다고 적고, 내용은 앞부분만 준다', async () => {
    const huge = 'x, '.repeat(200_000)
    useFragments.getState().saveFragment({ name: 'huge', folderId: null, content: huge })
    const made = useFragments.getState().fragments.find((f) => f.name === 'huge')!
    const c = ctx()
    const d = await call('delete_fragment', { id: made.id }, c)
    expect(summaryOf(c)).toContain('AI가 다시 만들 수 없습니다')
    const deleted = d.deleted as Record<string, unknown>
    expect(deleted.contentCut).toBe(true)
    expect((deleted.content as string).length).toBe(500_000)
    expect((d.notes as string[]).join('\n')).toContain('다시 만들 수 없습니다')

    // 고칠 때도 같다
    useFragments.getState().saveFragment({ name: 'huge', folderId: null, content: huge })
    const again = useFragments.getState().fragments.find((f) => f.name === 'huge')!
    const c2 = ctx()
    const r = await call('save_fragment', { id: again.id, name: 'huge', content: 'small' }, c2)
    expect(summaryOf(c2)).toContain('AI가 되돌릴 수 없습니다')
    expect(summaryOf(c2)).not.toContain('고치기 전 내용은 AI에게 돌려줍니다')
    expect(r.replaced).toMatchObject({ contentCut: true })
    expect(((r.replaced as Record<string, unknown>).content as string).length).toBe(500_000)
  })

  it('거절하면 지우지 않고, 없는 id는 묻지 않는다', async () => {
    await expect(call('delete_fragment', { id: 101 }, ctx(refuse))).rejects.toThrow(RequestError)
    expect(useFragments.getState().fragments).toHaveLength(3)
    const c = ctx()
    await expect(call('delete_fragment', { id: 999 }, c)).rejects.toThrow('없는 조각')
    expect(c.ask).not.toHaveBeenCalled()
  })
})

describe('list_recent_prompts', () => {
  it('최근 것부터, 지금 가변과 같은 것 표시', async () => {
    useRecentPrompts.setState({
      additional: [
        { text: 'sitting', ts: 3 },
        { text: 'standing', ts: 2 },
        { text: 'running', ts: 1 }
      ]
    })
    const r = (await libraryHandlers.list_recent_prompts({ limit: 2 }, ctx())) as { data: unknown }
    expect(r.data).toEqual([
      { text: 'sitting', ts: 3, current: true },
      { text: 'standing', ts: 2, current: false }
    ])
    await expect(call('list_recent_prompts', { limit: 21 })).rejects.toThrow('limit')
  })
})

describe('count_tokens', () => {
  it('글마다 세고 한도와 비교한다 (모델 생략 = 지금 모델)', async () => {
    const d = await call('count_tokens', { texts: ['a, b, c', 'd'] })
    expect(d).toEqual({ model: 'nai-diffusion-4-5-full', limit: 512, each: [3, 1], total: 4, over: false })
    expect(vi.mocked(countPromptTokens)).toHaveBeenLastCalledWith('nai-diffusion-4-5-full', ['a, b, c', 'd'])
    countMock.fn = async () => ({ each: [1500], total: 1500 })
    const v5 = await call('count_tokens', { texts: ['long'], model: 'nai-diffusion-5-full' })
    expect(v5).toMatchObject({ limit: 1471, over: true })
  })

  it('잘못된 값과 셀 수 없는 경우', async () => {
    await expect(call('count_tokens', { texts: [] })).rejects.toThrow('texts')
    await expect(call('count_tokens', { texts: Array(9).fill('a') })).rejects.toThrow('texts')
    await expect(call('count_tokens', { texts: ['x'.repeat(8001)] })).rejects.toThrow('texts')
    await expect(call('count_tokens', { texts: ['a'], model: 'nai-diffusion-3' })).rejects.toThrow('model')
    countMock.fn = async () => null
    await expect(call('count_tokens', { texts: ['a'] })).rejects.toThrow('토큰을 세지 못했습니다')
    countMock.fn = async () => {
      throw new Error('worker')
    }
    await expect(call('count_tokens', { texts: ['a'] })).rejects.toThrow('토큰을 세지 못했습니다')
  })
})
