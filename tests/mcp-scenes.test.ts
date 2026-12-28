/// <reference types="node" />
/** MCP 씬 도구 — 값 확인, 앱 승인, 승인하는 동안 바뀐 것 막기, 스토어에 남는 모양 (네트워크는 부르지 않는다) */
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import { sceneHandlers } from '../src/mcpScenes'
import { BUSY, RequestError, type McpCtx } from '../src/mcpCore'
import { useCharacters, type Character } from '../src/stores/characters'
import { useGeneration } from '../src/stores/generation'
import { usePrompt } from '../src/stores/prompt'
import { useScenes, type Scene } from '../src/stores/scenes'
import { runToastAction, useToast } from '../src/stores/toast'
import { tools } from '../mcp/tools.mjs'

const V45 = 'nai-diffusion-4-5-full'
const V5 = 'nai-diffusion-5-full'

const char = (id: number, name: string): Character =>
  ({ id, name, folderId: null, base: '', additional: '', detail: '', negative: '', variations: [] }) as Character

const scene = (id: number, extra: Partial<Scene> = {}): Scene => ({
  id,
  name: `씬${id}`,
  folderId: null,
  prompt: `prompt ${id}`,
  negative: '',
  size: null,
  reserve: 0,
  ...extra
})

let ask: ReturnType<typeof vi.fn<(summary: string, action?: string) => Promise<void>>>
let ctx: McpCtx
const run = (key: string, a: Record<string, unknown> = {}) => sceneHandlers[key](a, ctx)
const data = async (key: string, a: Record<string, unknown> = {}) => (await run(key, a)) as { data: Record<string, unknown> }
const summary = (): string => ask.mock.calls[0][0]
const scenes = () => useScenes.getState().scenes
const find = (id: number) => scenes().find((x) => x.id === id)

beforeEach(() => {
  ask = vi.fn(async (_summary: string, _action?: string) => {})
  ctx = { ask, approver: { live: () => true, ready: () => true, ask: async () => 'approved' } }
  useScenes.setState({
    folders: [{ id: 10, name: '해변' }],
    scenes: [
      scene(1, { folderId: 10, reserve: 3 }),
      scene(2, { cast: [], size: { width: 832, height: 1216 } }),
      // 저장(JSON)을 거친 모양 — 위치 키가 문자열
      scene(3, { cast: [100, 101, 999], castCenters: { '100': { x: 0.3, y: 0.5 } } as unknown as Scene['castCenters'] })
    ]
  })
  useCharacters.setState({ characters: [char(100, '민호'), char(101, '지훈')] })
  usePrompt.setState((p) => ({ params: { ...p.params, model: V45 } }))
  useGeneration.setState({ running: false, preparing: false, queue: [], sceneClaims: {} })
  useToast.getState().hide()
})

describe('list_scenes', () => {
  it('폴더별 수와 출연 방식', async () => {
    useGeneration.setState({ sceneClaims: { 1: 2 } })
    const { data: d } = await data('list_scenes', { offset: 0, limit: 30 })
    expect(d.total).toBe(3)
    expect(d.reserved).toBe(3)
    expect(d.folders).toEqual([{ id: 10, name: '해변', count: 1 }])
    expect(d.items).toEqual([
      { id: 1, name: '씬1', folderId: 10, reserve: 3, claimed: 2, size: null, castMode: 'screen', castCount: 0 },
      { id: 2, name: '씬2', folderId: null, reserve: 0, size: { width: 832, height: 1216 }, castMode: 'none', castCount: 0 },
      // 지워진 캐릭터(999)는 세지 않는다
      { id: 3, name: '씬3', folderId: null, reserve: 0, size: null, castMode: 'fixed', castCount: 2 }
    ])
  })
  it('folderId로 거르기 — null은 폴더 없는 씬', async () => {
    expect(((await data('list_scenes', { folderId: 10 })).data.items as { id: number }[]).map((x) => x.id)).toEqual([1])
    const unfiled = (await data('list_scenes', { folderId: null })).data
    expect(unfiled.total).toBe(2)
    expect((unfiled.items as { id: number }[]).map((x) => x.id)).toEqual([2, 3])
  })
  it('offset·limit', async () => {
    const d = (await data('list_scenes', { offset: 1, limit: 1 })).data
    expect(d.total).toBe(3)
    expect((d.items as { id: number }[]).map((x) => x.id)).toEqual([2])
  })
  it('잘못된 값은 고칠 방법을 알려 준다', async () => {
    await expect(run('list_scenes', { folderId: 77 })).rejects.toThrow(/없는 씬 폴더/)
    await expect(run('list_scenes', { limit: 101 })).rejects.toThrow(RequestError)
    await expect(run('list_scenes', { folderId: 'a' })).rejects.toThrow(/folderId/)
  })
})

describe('get_scene', () => {
  it('씬 전체 — 지워진 캐릭터는 exists=false, 위치 키는 숫자로', async () => {
    useGeneration.setState({ sceneClaims: { 3: 1 } })
    const { data: d } = await data('get_scene', { id: 3 })
    expect(d).toMatchObject({
      id: 3,
      name: '씬3',
      folderId: null,
      folderName: null,
      prompt: 'prompt 3',
      negative: '',
      size: null,
      castMode: 'fixed',
      castCount: 2,
      cast: [
        { id: 100, name: '민호', exists: true },
        { id: 101, name: '지훈', exists: true },
        { id: 999, name: null, exists: false }
      ],
      castCenters: [{ characterId: 100, x: 0.3, y: 0.5 }],
      reserve: 0,
      claimed: 1
    })
  })
  it('프롬프트 화면을 따르는 씬은 cast null', async () => {
    const { data: d } = await data('get_scene', { id: 1 })
    expect(d).toMatchObject({ cast: null, castMode: 'screen', castCenters: [], folderName: '해변', reserve: 3, claimed: 0 })
  })
  it('없는 id', async () => {
    await expect(run('get_scene', { id: 5 })).rejects.toThrow(/없는 씬/)
    await expect(run('get_scene', { id: 1.5 })).rejects.toThrow(/id/)
  })
})

describe('add_scene', () => {
  it('이전처럼 이름·프롬프트·네거티브만 — 프롬프트 화면의 출연을 따른다 (cast 키 없음)', async () => {
    const { data: d } = await data('add_scene', { name: ' 해질녘 ', prompt: 'sunset', negative: 'blurry' })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(summary()).toContain('씬 만들기 · 해질녘')
    expect(summary()).toContain('출연: 프롬프트 화면의 출연을 따름')
    expect(summary()).toContain('예약: 0장')
    expect(ask.mock.calls[0][1]).toBe('만들기')
    const made = find(d.id as number)!
    expect(made).toMatchObject({ name: '해질녘', prompt: 'sunset', negative: 'blurry', size: null, folderId: null, reserve: 0 })
    expect('cast' in made).toBe(false)
    expect('castCenters' in made).toBe(false)
    expect(scenes().at(-1)).toBe(made)
    expect(d).toMatchObject({ name: '해질녘', reserve: 0, castMode: 'screen' })
  })
  it('폴더·크기·출연·위치·예약 — 위치는 V4.5 격자로 맞춘다', async () => {
    const { data: d } = await data('add_scene', {
      name: '둘이',
      prompt: 'two boys',
      folderId: 10,
      width: 1216,
      height: 832,
      cast: [101, 100],
      castCenters: [
        { characterId: 100, x: 0.33, y: 0.52 },
        { characterId: 101, x: 0.74, y: 0.5 }
      ],
      reserve: 5
    })
    const made = find(d.id as number)!
    expect(made).toMatchObject({
      folderId: 10,
      size: { width: 1216, height: 832 },
      cast: [101, 100],
      castCenters: { 100: { x: 0.3, y: 0.5 }, 101: { x: 0.7, y: 0.5 } },
      reserve: 5
    })
    expect(d.reserve).toBe(5)
    expect(d.castMode).toBe('fixed')
    expect(summary()).toContain('폴더: 해변')
    expect(summary()).toContain('해상도: 1216×832')
    expect(summary()).toContain('출연: 지훈, 민호')
    expect(summary()).toContain('위치: 민호 (0.3, 0.5), 지훈 (0.7, 0.5)')
    expect(summary()).toContain('예약: 5장')
    expect((d.notes as string[]).join('\n')).toMatch(/격자/)
  })
  it('V5는 0.001 단위로 둔다', async () => {
    usePrompt.setState((p) => ({ params: { ...p.params, model: V5 } }))
    const { data: d } = await data('add_scene', {
      name: 'a',
      prompt: 'b',
      cast: [100],
      castCenters: [{ characterId: 100, x: 0.33333, y: 0.5 }]
    })
    expect(find(d.id as number)!.castCenters).toEqual({ 100: { x: 0.333, y: 0.5 } })
    expect(d.notes).toEqual([])
  })
  it('cast []는 캐릭터 없이, null은 프롬프트 화면을 따름', async () => {
    const none = (await data('add_scene', { name: 'a', prompt: 'b', cast: [] })).data
    expect(find(none.id as number)).toMatchObject({ cast: [], castCenters: {} })
    expect(none.castMode).toBe('none')
    const screen = (await data('add_scene', { name: 'c', prompt: 'd', cast: null })).data
    expect('cast' in find(screen.id as number)!).toBe(false)
  })
  it.each([
    [{ name: 'a', prompt: '  ' }, /prompt/],
    [{ name: '', prompt: 'b' }, /name/],
    [{ name: 'a', prompt: 'b', width: 832 }, /함께/],
    [{ name: 'a', prompt: 'b', width: 2048, height: 2048 }, /너무 큽니다/],
    [{ name: 'a', prompt: 'b', width: 830, height: 1216 }, /64/],
    [{ name: 'a', prompt: 'b', folderId: 77 }, /없는 씬 폴더/],
    [{ name: 'a', prompt: 'b', cast: [100, 555] }, /없는 id입니다: 555/],
    [{ name: 'a', prompt: 'b', cast: [100, 100] }, /두 번/],
    [{ name: 'a', prompt: 'b', cast: 'all' }, /cast는/],
    [{ name: 'a', prompt: 'b', castCenters: [{ characterId: 100, x: 0.5, y: 0.5 }] }, /cast를 정할 때만/],
    [{ name: 'a', prompt: 'b', cast: [100], castCenters: [{ characterId: 101, x: 0.5, y: 0.5 }] }, /cast에 없습니다/],
    [{ name: 'a', prompt: 'b', cast: [100], castCenters: [{ characterId: 100, x: 1.5, y: 0.5 }] }, /0~1/],
    [{ name: 'a', prompt: 'b', reserve: 1000 }, /reserve/]
  ])('값이 틀리면 묻지 않고 거절 %#', async (args, message) => {
    await expect(run('add_scene', args)).rejects.toThrow(message)
    expect(ask).not.toHaveBeenCalled()
    expect(scenes()).toHaveLength(3)
  })
  it('승인하지 않으면 만들지 않는다', async () => {
    ask.mockRejectedValueOnce(new RequestError('승인되지 않았거나 만료되었습니다.'))
    await expect(run('add_scene', { name: 'a', prompt: 'b' })).rejects.toThrow(/승인되지/)
    expect(scenes()).toHaveLength(3)
  })
  it('승인하는 동안 고른 폴더가 바뀌면 만들지 않는다', async () => {
    ask.mockImplementationOnce(async () => useScenes.getState().renameFolder(10, '산'))
    await expect(run('add_scene', { name: 'a', prompt: 'b', folderId: 10 })).rejects.toThrow(/승인하는 동안/)
    expect(scenes()).toHaveLength(3)
  })
  it('생성 중에는 묻지 않고 거절', async () => {
    useGeneration.setState({ running: true })
    await expect(run('add_scene', { name: 'a', prompt: 'b' })).rejects.toThrow(BUSY)
    expect(ask).not.toHaveBeenCalled()
  })
  it('승인하는 동안 생성이 시작되면 만들지 않는다', async () => {
    ask.mockImplementationOnce(async () => void useGeneration.setState({ running: true }))
    await expect(run('add_scene', { name: 'a', prompt: 'b' })).rejects.toThrow(BUSY)
    expect(scenes()).toHaveLength(3)
  })
})

describe('update_scene', () => {
  it('바꾼 항목만 이전 → 이후로 묻고, 예약은 그대로', async () => {
    const { data: d } = await data('update_scene', { id: 1, name: '바닷가', prompt: 'sea', folderId: null, size: { width: 1024, height: 1024 } })
    expect(summary().split('\n')).toEqual([
      '씬 수정 · 씬1',
      '이름: 씬1 → 바닷가',
      '폴더: 해변 → 없음',
      '프롬프트: prompt 1 → sea',
      '해상도: 메인 해상도를 따름 → 1024×1024'
    ])
    expect(find(1)).toMatchObject({ name: '바닷가', prompt: 'sea', folderId: null, size: { width: 1024, height: 1024 }, reserve: 3 })
    expect('cast' in find(1)!).toBe(false)
    expect(d).toMatchObject({ id: 1, applied: true, changed: ['name', 'folderId', 'prompt', 'size'] })
    expect((d.scene as { reserve: number }).reserve).toBe(3)
  })
  it('빈 문자열은 지우기, size null은 메인 해상도', async () => {
    await run('update_scene', { id: 2, prompt: '', size: null })
    expect(find(2)).toMatchObject({ prompt: '', size: null, cast: [] })
    expect(summary()).toContain('프롬프트: prompt 2 → (비어 있음)')
  })
  it('cast null은 프롬프트 화면을 따름 — cast·위치 키를 뺀다', async () => {
    await run('update_scene', { id: 3, cast: null })
    const sc = find(3)!
    expect('cast' in sc).toBe(false)
    expect('castCenters' in sc).toBe(false)
    expect(summary()).toContain('출연: 민호, 지훈, #999(지워짐) → 프롬프트 화면의 출연을 따름')
  })
  it('cast를 바꾸면 남는 캐릭터의 위치만 둔다', async () => {
    await run('update_scene', { id: 3, cast: [101, 100] })
    expect(find(3)).toMatchObject({ cast: [101, 100], castCenters: { 100: { x: 0.3, y: 0.5 } } })
    await run('update_scene', { id: 3, cast: [101] })
    expect(find(3)!.castCenters).toEqual({})
  })
  it('castCenters는 위치를 통째로 바꾼다', async () => {
    const { data: d } = await data('update_scene', { id: 3, castCenters: [{ characterId: 101, x: 0.9, y: 0.1 }] })
    expect(find(3)!.castCenters).toEqual({ 101: { x: 0.9, y: 0.1 } })
    expect(find(3)!.cast).toEqual([100, 101, 999])
    expect(d.changed).toEqual(['castCenters'])
    expect(summary()).toContain('위치: 민호 (0.3, 0.5) → 지훈 (0.9, 0.1)')
  })
  it('프롬프트 화면을 따르는 씬에 위치만 주면 거절', async () => {
    await expect(run('update_scene', { id: 1, castCenters: [] })).rejects.toThrow(/cast를 정한 씬에만/)
    expect(ask).not.toHaveBeenCalled()
  })
  it('같은 값이면 묻지 않고 applied=false', async () => {
    const { data: d } = await data('update_scene', { id: 3, name: '씬3', castCenters: [{ characterId: 100, x: 0.3, y: 0.5 }] })
    expect(d).toMatchObject({ applied: false, changed: [] })
    expect(ask).not.toHaveBeenCalled()
  })
  it('승인하는 동안 그 씬이 바뀌면 덮어쓰지 않는다', async () => {
    ask.mockImplementationOnce(async () => useScenes.getState().setReserve(1, 9))
    await expect(run('update_scene', { id: 1, name: '바닷가' })).rejects.toThrow(/승인하는 동안/)
    expect(find(1)).toMatchObject({ name: '씬1', reserve: 9 })
  })
  it('승인하는 동안 다른 씬이 바뀌는 것은 괜찮다', async () => {
    ask.mockImplementationOnce(async () => useScenes.getState().setReserve(2, 4))
    await run('update_scene', { id: 1, name: '바닷가' })
    expect(find(1)!.name).toBe('바닷가')
    expect(find(2)!.reserve).toBe(4)
  })
  it('cast를 빼면 지금 출연 그대로 — 도구 설명과 오류 문구도 그렇게 말한다', async () => {
    await run('update_scene', { id: 3, name: '씬3b' })
    expect(find(3)).toMatchObject({ name: '씬3b', cast: [100, 101, 999] })
    const err = (a: Record<string, unknown>) => run('update_scene', a).then(() => '', (e: Error) => e.message)
    const shape = await err({ id: 3, cast: 'all' })
    expect(shape).toMatch(/null로/)
    expect(shape).toMatch(/그대로 두려면 생략/)
    expect(shape).not.toMatch(/생략하거나 null/)
    // get_scene의 cast를 그대로 보내면 지워진 id(exists=false) 때문에 거절된다 — 생략하라고 알린다
    expect(await err({ id: 3, cast: [100, 101, 999] })).toMatch(/없는 id입니다: 999.*cast를 생략/)
    const update = tools.update_scene[0]
    expect(update).toMatch(/cast 생략 = 지금 출연 그대로/)
    expect(update).not.toMatch(/생략\(또는 null\)/)
    expect(tools.add_scene[0]).toMatch(/생략\(또는 null\)하면 프롬프트 화면/)
    // add_scene의 오류 문구는 그대로
    await expect(run('add_scene', { name: 'a', prompt: 'b', cast: 'all' })).rejects.toThrow(/생략하거나 null/)
  })
  it('없는 씬·바꿀 수 없는 값', async () => {
    await expect(run('update_scene', { id: 5, name: 'x' })).rejects.toThrow(/없는 씬/)
    await expect(run('update_scene', { id: 1, size: { width: 100, height: 64 } })).rejects.toThrow(/64/)
    await expect(run('update_scene', { id: 1, size: 'main' })).rejects.toThrow(/size/)
    await expect(run('update_scene', { id: 1, cast: [7] })).rejects.toThrow(/없는 id/)
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('delete_scene · duplicate_scene', () => {
  it('지우기 — 되돌릴 수 없음과 예약 장수를 보여 준다', async () => {
    const { data: d } = await data('delete_scene', { id: 1 })
    expect(summary()).toContain('씬 삭제 · 씬1')
    expect(summary()).toContain('되돌릴 수 없습니다')
    expect(summary()).toContain('예약: 3장 (함께 없어집니다)')
    expect(ask.mock.calls[0][1]).toBe('삭제')
    expect(find(1)).toBeUndefined()
    expect(d).toEqual({ deleted: 1, name: '씬1', droppedReserve: 3 })
  })
  it('승인하지 않으면 지우지 않는다', async () => {
    ask.mockRejectedValueOnce(new RequestError('승인되지 않았거나 만료되었습니다.'))
    await expect(run('delete_scene', { id: 1 })).rejects.toThrow(RequestError)
    expect(find(1)).toBeDefined()
  })
  it('복제 — 바로 뒤에 예약 0장으로, 새 id', async () => {
    const { data: d } = await data('duplicate_scene', { id: 1 })
    expect(scenes().map((x) => x.name)).toEqual(['씬1', '씬1 복사', '씬2', '씬3'])
    expect(d).toMatchObject({ id: scenes()[1].id, name: '씬1 복사', reserve: 0, sourceId: 1 })
    expect(ask.mock.calls[0][1]).toBe('복제')
  })
  it('승인하는 동안 지워진 씬은 복제하지 않는다', async () => {
    ask.mockImplementationOnce(async () => useScenes.getState().deleteScene(1))
    await expect(run('duplicate_scene', { id: 1 })).rejects.toThrow(/승인하는 동안/)
    expect(scenes()).toHaveLength(2)
  })
})

describe('set_scene_reserves', () => {
  it('정하기와 비우기 — 비운 것은 앱 알림에서 되돌릴 수 있다', async () => {
    const { data: d } = await data('set_scene_reserves', { set: [{ id: 2, reserve: 4 }, { id: 3, reserve: 999 }], clear: [1] })
    expect(summary().split('\n').slice(0, 4)).toEqual(['씬 예약 변경 · 3개', '씬2: 0 → 4장', '씬3: 0 → 999장', '씬1: 3 → 0장 (비우기)'])
    expect(scenes().map((x) => x.reserve)).toEqual([0, 4, 999])
    expect(d.items).toEqual([
      { id: 2, name: '씬2', reserve: 4 },
      { id: 3, name: '씬3', reserve: 999 },
      { id: 1, name: '씬1', reserve: 0 }
    ])
    expect(useToast.getState().text).toBe('예약 3장을 비웠습니다')
    runToastAction(useToast.getState().action!)
    expect(find(1)!.reserve).toBe(3)
  })
  it('같은 값이면 묻지 않는다', async () => {
    const { data: d } = await data('set_scene_reserves', { set: [{ id: 1, reserve: 3 }], clear: [2] })
    expect(d.applied).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })
  it.each([
    [{}, /set 또는 clear/],
    [{ set: [{ id: 1, reserve: 1000 }] }, /reserve/],
    [{ set: [{ id: 1, reserve: 1.5 }] }, /reserve/],
    [{ set: [{ id: 5, reserve: 1 }] }, /없는 씬/],
    [{ clear: [5] }, /없는 씬/],
    [{ set: [{ id: 1, reserve: 1 }], clear: [1] }, /두 번/],
    [{ clear: Array.from({ length: 101 }, () => 1) }, /최대 100/]
  ])('잘못된 값 %#', async (args, message) => {
    await expect(run('set_scene_reserves', args)).rejects.toThrow(message)
    expect(ask).not.toHaveBeenCalled()
  })
  it('승인하는 동안 그 씬의 예약이 바뀌면 덮어쓰지 않는다', async () => {
    ask.mockImplementationOnce(async () => useScenes.getState().bumpReserve([2], 1))
    await expect(run('set_scene_reserves', { set: [{ id: 2, reserve: 5 }] })).rejects.toThrow(/승인하는 동안/)
    expect(find(2)!.reserve).toBe(1)
  })
})

describe('add_scene_folder', () => {
  it('폴더를 만들고 id를 돌려준다', async () => {
    const { data: d } = await data('add_scene_folder', { name: ' 실내 ' })
    expect(summary()).toBe('씬 폴더 만들기 · 실내')
    expect(useScenes.getState().folders.at(-1)).toEqual({ id: d.id, name: '실내' })
    // 만든 폴더로 바로 씬을 넣을 수 있다
    await run('add_scene', { name: 'a', prompt: 'b', folderId: d.id })
    expect(scenes().at(-1)!.folderId).toBe(d.id)
  })
  it('같은 이름이 있으면 알려 준다', async () => {
    const { data: d } = await data('add_scene_folder', { name: '해변' })
    expect(summary()).toContain('같은 이름의 폴더가 이미 있습니다')
    expect(d.note).toBeTruthy()
  })
  it('빈 이름은 거절', async () => {
    await expect(run('add_scene_folder', { name: '  ' })).rejects.toThrow(/name/)
    expect(ask).not.toHaveBeenCalled()
  })
})
