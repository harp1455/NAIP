/**
 * MCP 결과 기록 도구 — 목록·한 장 읽기가 썸네일·경로·요청 id 없이 보낸 프롬프트와 설정을 돌려주는지,
 * 이미지 보내기가 장마다 묻고 승인 뒤 다시 확인하며 흰 바탕을 까는지, 즐겨찾기가 승인 뒤 히스토리 스토어로만 바뀌는지.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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

import type { HistoryMeta } from '../src/lib/db'
import { holdForRestore } from '../src/lib/restoring'
import type { McpCtx } from '../src/mcpCore'
import { RequestError } from '../src/mcpLink'
import { resultHandlers } from '../src/mcpResults'
import { setStorageForTests, type Storage } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useToast } from '../src/stores/toast'
import { useProjects } from '../src/project/store'
import { useCharacters } from '../src/stores/characters'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { tools } from '../mcp/tools.mjs'
import { installFakeDom, type FakeDom } from './helpers/fake-canvas'

const THUMB = 'data:image/jpeg;base64,/9j/AAAA'

function meta(id: number, patch: Partial<HistoryMeta> = {}): HistoryMeta {
  return {
    id,
    ts: id * 1000,
    thumb: THUMB,
    width: 832,
    height: 1216,
    seed: 1000 + id,
    model: 'nai-diffusion-4-5-full',
    kind: 't2i',
    prompt: `1girl, prompt ${id}, best quality`,
    negative: 'lowres, bad anatomy',
    mime: 'image/png',
    unsaved: 1,
    requestId: `req-${id}`,
    ...patch
  }
}

const png = (): Blob => new Blob([new Uint8Array(8).fill(7)], { type: 'image/png' })

let storage: Storage

async function fresh(list: HistoryMeta[]): Promise<void> {
  useProjects.setState({ projects: [] })
  storage = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  for (const m of list) await storage.history.add(m, png())
  useSettings.setState({ historyLimit: 0 })
  useHistory.setState({ viewing: null, viewFrom: 'history', filter: null })
  useGeneration.setState({ latestId: null, pinned: false, running: false, preparing: false, queue: [] })
  useToast.setState({ text: null, action: null })
  await useHistory.getState().init()
}

function ctx(ask: McpCtx['ask'] = async () => {}): McpCtx & { ask: ReturnType<typeof vi.fn> } {
  return {
    ask: vi.fn(ask),
    approver: { live: () => true, ready: () => true, ask: async () => 'approved' }
  } as McpCtx & { ask: ReturnType<typeof vi.fn> }
}

const run = (key: string, a: Record<string, unknown>, c: McpCtx = ctx()) => resultHandlers[key](a, c)
const data = async (key: string, a: Record<string, unknown>, c?: McpCtx) =>
  ((await run(key, a, c)) as { data: Record<string, unknown> }).data

afterEach(() => {
  vi.restoreAllMocks()
})

describe('naip_list_results', () => {
  beforeEach(async () => {
    await fresh([
      meta(1, { fav: 1, saved: 'NAIP/a.png', unsaved: undefined }),
      meta(2, { sceneId: 7, sceneName: '해변' }),
      meta(3, {
        sent: {
          prompt: 'beach, 1girl',
          negative: 'lowres',
          chars: [
            { name: '앨리스', prompt: 'girl, blue hair, source#hug', negative: 'hat', center: { x: 0.3, y: 0.5 } },
            { name: '', prompt: 'boy, target#hug', negative: '' }
          ]
        },
        snap: {
          base: 'beach',
          additional: '{a|b}',
          detail: '',
          negative: 'lowres',
          params: {
            steps: 28,
            cfgScale: 5,
            cfgRescale: 0,
            sampler: 'k_euler_ancestral',
            noiseSchedule: 'karras',
            qualityToggle: true,
            ucPreset: 3,
            variety: false
          },
          chars: []
        },
        project: { projectId: 'p', key: 'k' } as unknown as HistoryMeta['project']
      }),
      meta(4, { kind: 'upscale' }),
      meta(5, { fav: 1 })
    ])
  })

  it('최신순으로 읽고 다음 쪽 커서를 준다', async () => {
    const first = await data('list_results', { limit: 2 })
    expect(first.total).toBe(5)
    expect((first.items as { id: number }[]).map((m) => m.id)).toEqual([5, 4])
    expect(first.nextBeforeId).toBe(4)
    const second = await data('list_results', { limit: 2, beforeId: 4 })
    expect((second.items as { id: number }[]).map((m) => m.id)).toEqual([3, 2])
    const last = await data('list_results', { limit: 2, beforeId: 2 })
    expect((last.items as { id: number }[]).map((m) => m.id)).toEqual([1])
    expect(last.nextBeforeId).toBeNull()
    // 딱 맞게 끝나면 다음 쪽이 없다고 한다
    expect((await data('list_results', { limit: 5 })).nextBeforeId).toBeNull()
    expect((await data('list_results', {})).items).toHaveLength(5)
  })

  it('보낸 프롬프트·캐릭터·설정을 주고 썸네일·경로·요청 id·프로젝트 표시는 주지 않는다', async () => {
    const { items } = await data('list_results', {})
    const json = JSON.stringify(items)
    expect(json).not.toContain('data:')
    expect(json).not.toContain('memory://')
    expect(json).not.toContain('req-')
    expect(json).not.toContain('NAIP/a.png')
    expect(json).not.toContain('"project"')
    const byId = new Map((items as Record<string, unknown>[]).map((m) => [m.id, m]))
    expect(byId.get(3)).toMatchObject({
      prompt: 'beach, 1girl',
      negative: 'lowres',
      characters: [
        { name: '앨리스', prompt: 'girl, blue hair, source#hug', negative: 'hat', center: { x: 0.3, y: 0.5 } },
        { name: '', prompt: 'boy, target#hug', negative: '', center: null }
      ],
      params: {
        steps: 28,
        cfgScale: 5,
        sampler: 'k_euler_ancestral',
        qualityToggle: true,
        ucPreset: 'human_focus',
        transparentBackground: false
      },
      canRegenerate: true,
      canRedraw: false,
      truncated: false
    })
    // 보낸 기록이 없으면 요청 문장, 설정 원본이 없으면 params null
    expect(byId.get(4)).toMatchObject({
      kind: 'upscale',
      prompt: '1girl, prompt 4, best quality',
      characters: [],
      params: null,
      canRegenerate: false
    })
    expect(byId.get(1)).toMatchObject({ fav: true, saved: true })
    expect(byId.get(2)).toMatchObject({ fav: false, saved: false, sceneId: 7, sceneName: '해변' })
    expect(Object.keys(byId.get(1)!)).not.toContain('thumb')
  })

  it('즐겨찾기·씬·종류·검색으로 거른다', async () => {
    const ids = async (a: Record<string, unknown>) => ((await data('list_results', a)).items as { id: number }[]).map((m) => m.id)
    expect(await ids({ fav: true })).toEqual([5, 1])
    expect((await data('list_results', { fav: true })).total).toBe(2)
    expect(await ids({ fav: false })).toEqual([5, 4, 3, 2, 1])
    expect(await ids({ sceneId: 7 })).toEqual([2])
    expect(await ids({ kind: 'upscale' })).toEqual([4])
    expect(await ids({ search: 'Blue Hair, 1GIRL' })).toEqual([3])
    expect(await ids({ search: 'nothing-here' })).toEqual([])
  })

  it('긴 글은 잘라 truncated로 알린다', async () => {
    await fresh([meta(1, { prompt: 'a'.repeat(5000), negative: 'n'.repeat(3000) })])
    const [item] = (await data('list_results', {})).items as { prompt: string; negative: string; truncated: boolean }[]
    expect(item.prompt).toHaveLength(2000)
    expect(item.prompt.endsWith('…')).toBe(true)
    expect(item.negative).toHaveLength(1000)
    expect(item.truncated).toBe(true)
    const full = await data('get_result', { id: 1 })
    expect((full.prompt as string).length).toBe(5000)
    expect(full.truncated).toBe(false)
  })

  it('50장에 캐릭터 6명씩 한글로 꽉 차도 WebSocket 한도(3 MiB)를 넉넉히 밑돈다', async () => {
    const long = '가'.repeat(8000)
    const chars = Array.from({ length: 6 }, () => ({ name: 'c', prompt: long, negative: long }))
    await fresh(Array.from({ length: 51 }, (_, i) => meta(i + 1, { sent: { prompt: long, negative: long, chars } })))
    const out = await data('list_results', { limit: 50 })
    expect(out.items).toHaveLength(50)
    expect(out.nextBeforeId).toBe(2)
    expect(new TextEncoder().encode(JSON.stringify(out)).length).toBeLessThan(2 * 1024 * 1024)
  })

  it('잘못된 인수를 고치는 법과 함께 거절한다', async () => {
    for (const a of [
      { limit: 0 },
      { limit: 51 },
      { limit: 1.5 },
      { beforeId: 'x' },
      { fav: 'yes' },
      { sceneId: 1.2 },
      { kind: 'png' },
      { search: '  ' },
      { search: 'a'.repeat(101) }
    ]) {
      await expect(run('list_results', a)).rejects.toBeInstanceOf(RequestError)
    }
    await expect(run('list_results', { limit: 99 })).rejects.toThrow('limit은 1~50입니다.')
  })
})

describe('naip_get_result', () => {
  beforeEach(async () => {
    await fresh([
      meta(1, {
        prompt: 'masterpiece, beach, 1girl, very aesthetic',
        sceneId: 4,
        sceneName: '해변',
        sent: {
          prompt: 'beach, 1girl',
          negative: 'lowres',
          chars: [{ name: '앨리스', prompt: 'girl, red dress', negative: '' }],
          cast: {
            chars: [{ slotId: 11, charId: 22, variations: [{ group: '옷', label: '빨간 드레스' }] }],
            dropped: ['밥'],
            countFix: { from: '2girls', to: '1girl' }
          }
        },
        snap: {
          base: '# 주석\nbeach',
          additional: '__outfit__',
          detail: 'detail text',
          negative: 'lowres',
          params: { steps: 23, cfgScale: 7, ucPreset: 0, transparentBackground: true },
          chars: [{ name: '앨리스', prompt: 'girl, {red|blue} dress', negative: '' }],
          cast: { plan: {} } as unknown as NonNullable<HistoryMeta['snap']>['cast'],
          scene: { name: '해변', prompt: 'beach', negative: '', size: { width: 1216, height: 832 } }
        }
      })
    ])
  })

  it('보낸 것·최종 요청·입력 원문·뽑기 결과를 준다', async () => {
    const d = await data('get_result', { id: 1 })
    expect(d).toMatchObject({
      id: 1,
      prompt: 'beach, 1girl',
      final: { prompt: 'masterpiece, beach, 1girl, very aesthetic', negative: 'lowres, bad anatomy' },
      snapshot: {
        base: '# 주석\nbeach',
        additional: '__outfit__',
        detail: 'detail text',
        negative: 'lowres',
        characters: [{ name: '앨리스', prompt: 'girl, {red|blue} dress', negative: '', center: null }],
        scene: { name: '해변', prompt: 'beach', negative: '', size: { width: 1216, height: 832 } }
      },
      cast: {
        characters: [{ slotId: 11, charId: 22, variations: [{ group: '옷', label: '빨간 드레스' }] }],
        dropped: ['밥'],
        countFix: { from: '2girls', to: '1girl' }
      },
      params: { steps: 23, cfgScale: 7, ucPreset: 'heavy', transparentBackground: true, sampler: null },
      canRegenerate: true,
      canRedraw: true,
      sceneName: '해변'
    })
    const json = JSON.stringify(d)
    expect(json).not.toContain('req-')
    expect(json).not.toContain('data:')
    expect(json).not.toContain('"plan"')
  })

  it('없는 id·잘못된 id는 거절한다', async () => {
    await expect(run('get_result', { id: 99 })).rejects.toThrow('naip_list_results')
    await expect(run('get_result', {})).rejects.toBeInstanceOf(RequestError)
    await expect(run('get_result', { id: '1' })).rejects.toBeInstanceOf(RequestError)
  })
})

describe('naip_preview', () => {
  let dom: FakeDom
  const bitmaps: { width: number; height: number }[] = []

  beforeEach(async () => {
    await fresh([
      meta(1, { width: 1024, height: 1536, sceneName: '해변', sceneId: 3 }),
      meta(2, { mime: 'image/webp', width: 2048, height: 1024 })
    ])
    dom = installFakeDom()
    bitmaps.length = 0
    // 저장소가 돌려주는 Blob은 매번 새것이라 크기는 기록에서 고른다
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (blob: Blob) => {
      const size = blob.type === 'image/webp' ? { width: 2048, height: 1024 } : { width: 1024, height: 1536 }
      bitmaps.push(size)
      dom.log.push(`bitmap ${size.width}x${size.height}`)
      return { ...size, close: () => dom.log.push('bitmap close') }
    }
  })
  afterEach(() => dom.uninstall())

  it('id 없이 부르면 결과 화면의 현재 그림, 없으면 가장 최근 것을 묻고 흰 바탕 위에 그려 JPEG로 준다', async () => {
    useGeneration.setState({ latestId: 1 })
    const c = ctx()
    const out = await run('preview', {}, c)
    expect(out).toEqual({ image: 'data:image/jpeg;base64,RU5DT0RFRA==' })
    const [summary, action] = c.ask.mock.calls[0] as [string, string]
    expect(summary).toContain('이미지 한 장을 AI에 전송합니다')
    expect(summary).toContain('id 1 · 시드 1001 · 1024×1536')
    expect(summary).toContain('씬: 해변')
    expect(action).toBe('이미지 전송')
    expect(dom.log).toEqual([
      'bitmap 1024x1536',
      'fill #ffffff source-over 0,0,683,1024',
      'draw 0,0,683,1024',
      'encode image/jpeg 0.88 683x1024',
      'bitmap close'
    ])

    // 결과 화면이 고른 그림이 없거나 지워졌으면 가장 최근 기록
    for (const latestId of [null, 99]) {
      useGeneration.setState({ latestId })
      dom.log.length = 0
      const c2 = ctx()
      await run('preview', { maxSide: 512 }, c2)
      expect(c2.ask.mock.calls[0][0]).toContain('id 2 · 시드 1002 · 2048×1024 (긴 변 최대 512px JPEG)')
      expect(dom.log).toContain('encode image/jpeg 0.88 512x256')
    }
  })

  it('id를 주면 그 그림 — 승인 전에는 원본을 읽지 않고, 거절하면 보내지 않는다', async () => {
    const c = ctx(async () => {
      expect(bitmaps).toHaveLength(0)
      throw new RequestError('승인되지 않았거나 만료되었습니다.')
    })
    await expect(run('preview', { id: 1 }, c)).rejects.toThrow('승인되지 않았거나')
    expect(dom.log.filter((l) => l.startsWith('encode'))).toEqual([])
  })

  it('승인하는 동안 지워졌거나 원본 파일이 없으면 알린다', async () => {
    const c = ctx(async () => {
      await useHistory.getState().remove([1])
    })
    await expect(run('preview', { id: 1 }, c)).rejects.toThrow('승인하는 동안 이 결과가 지워졌습니다.')
    await storage.files.remove(['images/2.webp'])
    await expect(run('preview', { id: 2 })).rejects.toThrow('원본 이미지 파일이 없습니다')
  })

  it('없는 기록·잘못된 인수는 묻기 전에 거절한다', async () => {
    const c = ctx()
    await expect(run('preview', { id: 77 }, c)).rejects.toThrow('naip_list_results')
    await expect(run('preview', { maxSide: 100 }, c)).rejects.toThrow('maxSide는 256~1024')
    await expect(run('preview', { maxSide: 2048 }, c)).rejects.toBeInstanceOf(RequestError)
    await expect(run('preview', { id: 'x' }, c)).rejects.toBeInstanceOf(RequestError)
    await fresh([])
    await expect(run('preview', {}, c)).rejects.toThrow('아직 결과 이미지가 없습니다.')
    expect(c.ask).not.toHaveBeenCalled()
  })
})

describe('naip_set_favorite', () => {
  beforeEach(async () => {
    await fresh([meta(1), meta(2, { fav: 1 }), meta(3), meta(4, { fav: 1 })])
  })
  const favs = async () => (await storage.history.ids({ fav: true })).sort((a, b) => a - b)

  it('승인 뒤 즐겨찾기에 넣고, 바뀐 장·그대로인 장·없는 장을 알리며 되돌리기 알림을 띄운다', async () => {
    const c = ctx(async () => {
      // 묻는 동안에는 아직 바꾸지 않는다
      expect(await favs()).toEqual([2, 4])
    })
    const d = await data('set_favorite', { ids: [1, 2, 3, 99, 1], on: true }, c)
    expect(d).toEqual({ changed: [1, 3], unchanged: [2], missing: [99], fav: true, notes: [] })
    expect(await favs()).toEqual([1, 2, 3, 4])
    const [summary, action] = c.ask.mock.calls[0] as [string, string]
    expect(summary.split('\n').slice(0, 2)).toEqual(['즐겨찾기 넣기 · 2장', '즐겨찾기: 아님 → 즐겨찾기'])
    expect(summary).toContain('1 · 시드 1001 · 1girl, prompt 1')
    expect(summary).toContain('건너뜁니다')
    expect(action).toBe('즐겨찾기에 넣기')
    // 화면 목록의 사본도 함께 고친다
    expect(useHistory.getState().recent.find((m) => m.id === 3)?.fav).toBe(1)
    const t = useToast.getState()
    expect(t.text).toBe('AI가 2장을 즐겨찾기에 넣었습니다')
    t.action!.run()
    await vi.waitFor(async () => expect(await favs()).toEqual([2, 4]))
  })

  it('묻는 동안 앱에서 지운 장은 missing, 먼저 바꾼 장은 unchanged로 알린다', async () => {
    const c = ctx(async () => {
      await useHistory.getState().remove([1])
      await useHistory.getState().toggleFav(3)
    })
    const d = await data('set_favorite', { ids: [1, 3], on: true }, c)
    expect(d).toEqual({ changed: [], unchanged: [3], missing: [1], fav: true, notes: [] })
    expect(useToast.getState().text).toBeNull()
  })

  it('빼기도 된다. 이미 모두 그 상태면 묻지 않는다', async () => {
    const d = await data('set_favorite', { ids: [2], on: false })
    expect(d.changed).toEqual([2])
    expect(await favs()).toEqual([4])
    const c = ctx()
    expect(await data('set_favorite', { ids: [1, 2, 3], on: false }, c)).toEqual({
      changed: [],
      unchanged: [1, 2, 3],
      missing: [],
      fav: false,
      notes: []
    })
    expect(c.ask).not.toHaveBeenCalled()
  })

  it('보관 한도가 켜져 있으면 빼기 전에 지워질 수 있는 장수를 승인 창과 notes에 적는다', async () => {
    useSettings.setState({ historyLimit: 3 })
    const c = ctx()
    const d = await data('set_favorite', { ids: [2, 4], on: false }, c)
    expect(d.changed).toEqual([2, 4])
    expect(c.ask.mock.calls[0][0]).toContain('보관 한도가 3장이라')
    expect((d.notes as string[])[0]).toContain('보관 한도가 3장이라')
  })

  it('거절하거나, 묻는 동안 보관 한도가 바뀌었거나, 복원 중이면 바꾸지 않는다', async () => {
    const no = ctx(async () => {
      throw new RequestError('승인되지 않았거나 만료되었습니다.')
    })
    await expect(run('set_favorite', { ids: [1], on: true }, no)).rejects.toThrow('승인되지 않았거나')
    const stale = ctx(async () => {
      useSettings.setState({ historyLimit: 10 })
    })
    await expect(run('set_favorite', { ids: [2], on: false }, stale)).rejects.toThrow('승인하는 동안 앱에서 내용이 바뀌었습니다')
    const release = holdForRestore()
    try {
      await expect(run('set_favorite', { ids: [1], on: true })).rejects.toThrow('복원')
    } finally {
      release()
    }
    expect(await favs()).toEqual([2, 4])
    expect(useToast.getState().text).toBeNull()
  })

  it('잘못된 인수는 묻기 전에 거절한다', async () => {
    const c = ctx()
    for (const a of [
      { on: true },
      { ids: [], on: true },
      { ids: Array.from({ length: 51 }, (_, i) => i), on: true },
      { ids: [1.5], on: true },
      { ids: ['1'], on: true },
      { ids: [1] },
      { ids: [1], on: 'yes' }
    ]) {
      await expect(run('set_favorite', a, c)).rejects.toBeInstanceOf(RequestError)
    }
    expect(c.ask).not.toHaveBeenCalled()
  })
})

describe('naip_apply_result', () => {
  const V45 = 'nai-diffusion-4-5-full'
  const snapParams = {
    model: V45,
    width: 832,
    height: 1216,
    steps: 28,
    cfgScale: 5,
    cfgRescale: 0,
    sampler: 'k_euler_ancestral',
    noiseSchedule: 'karras',
    variety: false,
    qualityToggle: true,
    ucPreset: 3,
    transparentBackground: false
  }

  beforeEach(async () => {
    await fresh([
      // 캐릭터 프롬프트는 있지만 출연 슬롯 설정(snap.cast)은 없는 기록 (예전 기록·직접 쓴 캐릭터)
      meta(10, {
        snap: {
          base: 'beach',
          additional: '',
          detail: '',
          negative: 'lowres',
          params: snapParams,
          chars: [{ name: '앨리스', prompt: 'girl, blue hair', negative: '' }]
        }
      })
    ])
    usePrompt.setState({ base: '', additional: '', detail: '', negative: '', params: withParamDefaults({ model: V45, ucPreset: 0 }) })
    useCharacters.setState({ characters: [], slots: [] })
  })

  it('슬롯 설정이 없는 기록에 castFrom=plan은 묻기 전에 거절한다', async () => {
    const c = ctx()
    await expect(run('apply_result', { id: 10, parts: ['chars'], castFrom: 'plan' }, c)).rejects.toThrow(/castFrom.*image/)
    expect(c.ask).not.toHaveBeenCalled()
    expect(useCharacters.getState().characters).toEqual([])
    // 캐릭터를 고르지 않으면 castFrom은 쓰이지 않는다 — 실제로 쓸 방식(image)을 돌려준다
    const d = await data('apply_result', { id: 10, parts: ['prompt'], castFrom: 'plan' })
    expect(d.castFrom).toBe('image')
  })

  it('negative만 골라도 UC 프리셋이 그 그림대로 바뀐다고 승인 창에 적고, 바뀐 설정을 돌려준다', async () => {
    const c = ctx()
    const d = await data('apply_result', { id: 10, parts: ['negative'] }, c)
    const summary = String(c.ask.mock.calls[0][0])
    expect(summary).toContain('UC 프리셋: heavy → human_focus (네거티브와 함께)')
    expect(usePrompt.getState().params.ucPreset).toBe(3)
    expect((d.params as Record<string, unknown>).ucPreset).toBe('human_focus')
    expect(typeof d.estimatedAnlas).toBe('number')
    // quality를 함께 고르면 따로 적지 않는다 (그 항목이 UC 프리셋을 바꾼다)
    usePrompt.getState().patchParams({ ucPreset: 0 })
    const c2 = ctx()
    await data('apply_result', { id: 10, parts: ['negative', 'quality'] }, c2)
    expect(String(c2.ask.mock.calls[0][0])).not.toContain('네거티브와 함께')
    // 이미 같으면 적지 않는다
    const c3 = ctx()
    await data('apply_result', { id: 10, parts: ['negative'] }, c3)
    expect(String(c3.ask.mock.calls[0][0])).not.toContain('UC 프리셋:')
  })

  it('히스토리 기록에는 바이브가 없어 vibes 항목을 받지 않는다', async () => {
    const c = ctx()
    await expect(run('apply_result', { id: 10, parts: ['prompt', 'vibes'] }, c)).rejects.toThrow(/parts는 .* 중에서/)
    expect(c.ask).not.toHaveBeenCalled()
    const schema = tools.apply_result[1].parts as { safeParse(v: unknown): { success: boolean } }
    expect(schema.safeParse(['prompt']).success).toBe(true)
    expect(schema.safeParse(['vibes']).success).toBe(false)
    expect(tools.apply_result[0]).not.toMatch(/seed, vibes/)
  })
})
