/**
 * MCP 캐릭터·출연 슬롯 도구 — 라이브러리 읽기·만들기·고치기, 슬롯 바꾸기(이름으로 찾기·새로 만들기·칸 고치기·위치 맞추기),
 * 순차 자리 이어 가기, 상호작용 태그 짝 확인, 되돌리기 알림, 승인 뒤 다시 확인, 출연 세트.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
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

import { castHandlers, interactionNotes } from '../src/mcpCast'
import type { McpCtx } from '../src/mcpCore'
import { RequestError } from '../src/mcpLink'
import { DEFAULT_CAST_OPTIONS, type CastCharacter } from '../src/nai/cast'
import { newSlot, useCharacters } from '../src/stores/characters'
import { useGeneration } from '../src/stores/generation'
import { usePrompt } from '../src/stores/prompt'
import { useToast } from '../src/stores/toast'

const ch = (id: number, name: string, p: Partial<CastCharacter> = {}): CastCharacter => ({
  id,
  name,
  folderId: null,
  base: `1boy, ${name.toLowerCase()}`,
  additional: '',
  detail: '',
  negative: '',
  variations: [],
  ...p
})

function ctx(ask: McpCtx['ask'] = async () => {}) {
  const fn = vi.fn(ask)
  return { ask: fn, approver: { live: () => true, ready: () => true, ask: async () => 'approved' as const } }
}

type Data = Record<string, unknown>
const run = async (key: string, a: Record<string, unknown>, c = ctx()): Promise<Data> =>
  ((await castHandlers[key](a, c)) as { data: Data }).data

beforeEach(() => {
  useCharacters.setState({
    folders: [{ id: 50, name: '근육', open: true } as never],
    characters: [ch(1, 'Taro', { folderId: 50 }), ch(2, 'Jiro')],
    slots: [],
    options: { ...DEFAULT_CAST_OPTIONS },
    cursors: {},
    castSets: []
  })
  usePrompt.getState().setModel('nai-diffusion-5-full')
  useGeneration.setState({ running: false, preparing: false, queue: [] })
  useToast.setState({ text: null, action: null })
})

describe('라이브러리', () => {
  it('목록은 폴더·검색으로 거르고 출연 상태를 붙인다', async () => {
    useCharacters.setState({ slots: [newSlot({ charId: 1 })] })
    const d = await run('list_characters', { folderId: 50 })
    expect(d.total).toBe(1)
    expect((d.items as Data[])[0]).toMatchObject({ id: 1, name: 'Taro', cast: 'on', folder: '근육' })
    expect((await run('list_characters', { query: 'jiro' })).total).toBe(1)
  })

  it('save_characters는 한 번 묻고, 준 칸만 고치고, 새 캐릭터를 만들고, 되돌리기로 돌아간다', async () => {
    const c = ctx()
    const d = await run(
      'save_characters',
      { characters: [{ id: 1, additional: 'smile' }, { name: 'Saburo', base: '1boy, saburo, muscular', folderId: 50 }] },
      c
    )
    expect(c.ask).toHaveBeenCalledTimes(1)
    const saved = d.saved as Data[]
    expect(saved[0]).toMatchObject({ id: 1, created: false, sampleCaption: '1boy, taro, smile' })
    expect(saved[1]).toMatchObject({ name: 'Saburo', created: true })
    const lib = useCharacters.getState().characters
    expect(lib.find((x) => x.id === 1)?.base).toBe('1boy, taro')
    expect(lib.find((x) => x.name === 'Saburo')?.folderId).toBe(50)
    useToast.getState().action!.run()
    const back = useCharacters.getState().characters
    expect(back.find((x) => x.id === 1)?.additional).toBe('')
    expect(back.some((x) => x.name === 'Saburo')).toBe(false)
  })

  it('없는 id·없는 폴더·이름 없는 새 캐릭터는 묻기 전에 거절한다', async () => {
    const c = ctx()
    await expect(run('save_characters', { characters: [{ id: 999, base: 'x' }] }, c)).rejects.toBeInstanceOf(RequestError)
    await expect(run('save_characters', { characters: [{ name: 'A', folderId: 7 }] }, c)).rejects.toBeInstanceOf(RequestError)
    await expect(run('save_characters', { characters: [{ base: 'x' }] }, c)).rejects.toBeInstanceOf(RequestError)
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('변형 그룹은 기존 id를 지키고 새 항목에는 새 id를 준다', async () => {
    useCharacters.setState({
      characters: [
        ch(1, 'Taro', {
          variations: [{ id: 10, kind: 'outfit', name: '옷', mode: 'sequential', fixedId: null, items: [{ id: 11, label: '', prompt: 'suit', weight: 1 }] }]
        })
      ]
    })
    await run('save_characters', {
      characters: [{ id: 1, variations: [{ id: 10, kind: 'outfit', mode: 'sequential', items: [{ id: 11, prompt: 'suit' }, { prompt: 'tank top' }] }] }]
    })
    const g = useCharacters.getState().characters[0].variations[0]
    expect(g.id).toBe(10)
    expect(g.items[0].id).toBe(11)
    expect(g.items[1].id).not.toBe(11)
    expect(g.name).toBe('옷')
  })

  it('승인하는 동안 라이브러리가 바뀌면 덮어쓰지 않는다', async () => {
    const c = ctx(async () => {
      useCharacters.getState().saveCharacter({ ...ch(2, 'Jiro'), base: 'changed' })
    })
    await expect(run('save_characters', { characters: [{ id: 1, base: 'x' }] }, c)).rejects.toThrow('바뀌었습니다')
    expect(useCharacters.getState().characters[0].base).toBe('1boy, taro')
  })
})

describe('출연 슬롯', () => {
  it('이름·id로 고정 슬롯을 만들고, 없는 이름은 새 캐릭터로, 칸은 라이브러리에 저장한다', async () => {
    const d = await run('set_cast', {
      slots: [
        { character: 'Taro', additional: 'source#hug', center: { x: 0.31, y: 0.5 } },
        { character: 2, additional: 'target#hug' },
        { character: 'Hanzo', base: '1boy, hanzo, beard', additional: 'watching' }
      ],
      folderId: 50
    })
    const s = useCharacters.getState()
    expect(s.slots).toHaveLength(3)
    expect(s.slots[0]).toMatchObject({ mode: 'fixed', charId: 1, center: { x: 0.31, y: 0.5 } })
    const hanzo = s.characters.find((x) => x.name === 'Hanzo')!
    expect(hanzo).toMatchObject({ folderId: 50, base: '1boy, hanzo, beard', additional: 'watching' })
    expect(s.slots[2].charId).toBe(hanzo.id)
    expect(s.characters.find((x) => x.id === 1)?.additional).toBe('source#hug')
    expect(d.created).toEqual([{ id: hanzo.id, name: 'Hanzo' }])
    expect(d.notes).toEqual([])
    expect(d.maxCharacters).toBe(32)
  })

  it('V4.x는 위치를 5×5 칸으로 맞춘다', async () => {
    usePrompt.getState().setModel('nai-diffusion-4-5-full')
    await run('set_cast', { slots: [{ character: 1, center: { x: 0.33, y: 0.62 } }] })
    expect(useCharacters.getState().slots[0].center).toEqual({ x: 0.3, y: 0.7 })
  })

  it('상호작용 태그 짝이 없으면 알린다', () => {
    expect(
      interactionNotes([
        { name: 'A', caption: '1boy, source#hug, smile' },
        { name: 'B', caption: '1boy, mutual#kiss' }
      ])
    ).toEqual(['source#hug에 짝인 target#hug가 다른 슬롯에 없습니다.', 'mutual#kiss가 한 캐릭터에만 있습니다.'])
    expect(interactionNotes([{ name: 'A', caption: 'source#hug' }, { name: 'B', caption: 'x, target#hug' }])).toEqual([])
  })

  it('뽑기 슬롯은 후보를 이름·폴더로 받고, 같은 id·같은 모드의 순차 자리는 이어 간다', async () => {
    const seq = newSlot({ mode: 'sequential', candidates: [{ kind: 'folder', id: 50, weight: 1 }], wrap: true })
    useCharacters.setState({ slots: [seq], cursors: { [`slot:${seq.id}`]: 3 } })
    await run('set_cast', {
      slots: [
        { id: seq.id, candidates: [{ folderId: 50 }, { character: 'Jiro', weight: 2 }] },
        { mode: 'chance', candidates: [{ character: 1 }], chance: 30 }
      ]
    })
    const s = useCharacters.getState()
    expect(s.slots[0].id).toBe(seq.id)
    expect(s.slots[0].candidates).toEqual([
      { kind: 'folder', id: 50, weight: 1 },
      { kind: 'char', id: 2, weight: 2 }
    ])
    expect(s.slots[1]).toMatchObject({ mode: 'chance', chance: 30 })
    expect(s.cursors[`slot:${seq.id}`]).toBe(3)

    await run('set_cast', { slots: [{ id: seq.id, mode: 'random' }] })
    expect(useCharacters.getState().cursors[`slot:${seq.id}`]).toBeUndefined()
  })

  it('append는 준 슬롯만 더하고, 되돌리기는 전 슬롯으로 돌린다', async () => {
    const first = newSlot({ charId: 1 })
    useCharacters.setState({ slots: [first] })
    await run('set_cast', { slots: [{ character: 'Jiro', enabled: false }], append: true })
    expect(useCharacters.getState().slots.map((x) => x.charId)).toEqual([1, 2])
    expect(useCharacters.getState().slots[1].enabled).toBe(false)
    useToast.getState().action!.run()
    expect(useCharacters.getState().slots.map((x) => x.id)).toEqual([first.id])
  })

  it('[]는 모두 내리고, options만 주면 뽑기 설정만 바꾼다', async () => {
    useCharacters.setState({ slots: [newSlot({ charId: 1 })] })
    await run('set_cast', { options: { scope: 'batch', allowDuplicates: true } })
    expect(useCharacters.getState().slots).toHaveLength(1)
    expect(useCharacters.getState().options).toMatchObject({ scope: 'batch', allowDuplicates: true })
    await run('set_cast', { slots: [] })
    expect(useCharacters.getState().slots).toEqual([])
  })

  it('이름이 둘이면·뽑기 슬롯에 칸을 주면·후보가 없으면·생성 중이면 거절한다', async () => {
    useCharacters.setState({ characters: [ch(1, 'Taro'), ch(3, 'Taro')] })
    const c = ctx()
    await expect(run('set_cast', { slots: [{ character: 'Taro' }] }, c)).rejects.toThrow('2명')
    await expect(run('set_cast', { slots: [{ mode: 'random', candidates: [{ character: 1 }], base: 'x' }] }, c)).rejects.toBeInstanceOf(RequestError)
    await expect(run('set_cast', { slots: [{ mode: 'random' }] }, c)).rejects.toThrow('candidates')
    await expect(run('set_cast', { slots: [{ mode: 'random', candidates: [{ character: 'Nobody' }] }] }, c)).rejects.toThrow('Nobody')
    useGeneration.setState({ running: true })
    await expect(run('set_cast', { slots: [] }, c)).rejects.toThrow('생성')
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('켜진 슬롯이 모델 한도를 넘으면 알린다', async () => {
    usePrompt.getState().setModel('nai-diffusion-4-5-full')
    const d = await run('set_cast', { slots: Array.from({ length: 7 }, () => ({ character: 1 })), options: { allowDuplicates: true } })
    expect((d.notes as string[]).some((n) => n.includes('6'))).toBe(true)
  })

  it('get_cast는 슬롯 번호·캐릭터·후보·문제를 돌려준다', async () => {
    useCharacters.setState({
      slots: [newSlot({ charId: 1 }), newSlot({ mode: 'random', candidates: [{ kind: 'char', id: 99, weight: 1 }] })]
    })
    const d = await run('get_cast', {})
    const slots = d.slots as Data[]
    expect(slots[0]).toMatchObject({ index: 1, mode: 'fixed', character: { id: 1, name: 'Taro' }, caption: '1boy, taro' })
    expect(slots[1].problem).toBeTruthy()
    expect(d.positions).toBe('free')
  })
})

describe('출연 세트', () => {
  it('저장·목록·불러오기·되돌리기', async () => {
    useCharacters.setState({ slots: [newSlot({ charId: 1 }), newSlot({ charId: 2 })] })
    const { id } = await run('save_cast_set', { name: '둘' })
    const list = (await castHandlers.list_cast_sets({}, ctx())) as { data: Data[] }
    expect(list.data[0]).toMatchObject({ id, name: '둘', slots: 2, summary: 'Taro, Jiro' })
    const before = useCharacters.getState().slots
    useCharacters.setState({ slots: [] })
    const d = await run('load_cast_set', { id })
    expect((d.slots as Data[]).length).toBe(2)
    useToast.getState().action!.run()
    expect(useCharacters.getState().slots).toEqual([])
    expect(before).toHaveLength(2)
  })

  it('name과 overwriteId는 하나만', async () => {
    await expect(run('save_cast_set', {})).rejects.toBeInstanceOf(RequestError)
    await expect(run('save_cast_set', { name: 'a', overwriteId: 1 })).rejects.toBeInstanceOf(RequestError)
  })
})
