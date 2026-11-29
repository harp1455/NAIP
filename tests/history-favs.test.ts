/// <reference types="node" />
/**
 * 0.14 히스토리 즐겨찾기·저장 — 즐겨찾기에서 뺀 그림을 보관 한도 정리가 되돌릴 틈 안에 지우지 않는지(C1·C11),
 * 뺄 때 다음 생성에 지워질 장수를 미리 세는지, 저장 중 메타데이터를 못 읽어도 멈추지 않는지, 원본이 없는 장이
 * 자동 번호를 비우지 않는지, i2i 소스 시트가 필터 밖 원본의 "불러오기" 링크를 보이는지.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어가 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다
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

/** 갤러리에 저장한 이름 (실제 파일 없음) */
const gallery = vi.hoisted(() => ({ names: [] as string[] }))
vi.mock('../src/lib/native', async (importOriginal) => {
  const m = await importOriginal<typeof import('../src/lib/native')>()
  return {
    ...m,
    saveToGallery: vi.fn(async (_blob: Blob, fileName: string, folder?: string) => {
      await new Promise((r) => setTimeout(r, 1))
      gallery.names.push(`${folder ? `${folder}/` : ''}${fileName}`)
    })
  }
})

import type { HistoryMeta } from '../src/lib/db'
import { saveImages, type SaveOptions } from '../src/lib/save'
import { startPlan } from '../src/lib/saveNames'
import { setStorageForTests, type Storage } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { originalPath } from '../src/storage/history-repo'
import { createSqlJsDriver } from '../src/storage/sqljs'
import {
  cleanupKeep,
  countPruned,
  toggleFavNoted,
  UNFAV_KEEP_MS,
  unfavQuestion,
  useHistory
} from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { listedOrigin } from '../src/components/SourceSheet'

const THUMB = 'data:image/jpeg;base64,/9j/AAAA'

function meta(id: number, patch: Partial<HistoryMeta> = {}): HistoryMeta {
  return {
    id,
    ts: id,
    thumb: THUMB,
    width: 832,
    height: 1216,
    seed: 1000 + id,
    model: 'nai-diffusion-4-5-full',
    kind: 't2i',
    prompt: `1girl, prompt ${id}`,
    negative: 'lowres',
    mime: 'image/png',
    unsaved: 1,
    ...patch
  }
}

function png(): Blob {
  return new Blob([new Uint8Array(4).fill(7)], { type: 'image/png' })
}

let files: ReturnType<typeof memoryFileStore>

async function fresh(n: number, patch: (i: number) => Partial<HistoryMeta> = () => ({})): Promise<Storage> {
  files = memoryFileStore()
  const s = await setStorageForTests(await createSqlJsDriver(), files)
  for (let i = 1; i <= n; i++) await s.history.add(meta(i, patch(i)), png())
  useSettings.setState({ historyLimit: 0, nameCounters: {}, saveBase: null, saveFolder: '', stripMeta: false })
  useHistory.setState({ viewing: null, viewFrom: 'history', filter: null })
  await useHistory.getState().init()
  return s
}

const h = useHistory.getState

beforeEach(() => {
  gallery.names.length = 0
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** 되돌릴 틈이 지난 뒤로 시계를 돌린다 */
function afterKeepWindow(): void {
  const now = Date.now() + UNFAV_KEEP_MS + 1000
  vi.spyOn(Date, 'now').mockReturnValue(now)
}

describe('C1·C11: 즐겨찾기 빼기와 보관 한도 정리', () => {
  it('C1: 즐겨찾기 120장(한도 20)을 모두 빼도 바로 다음 생성이 지우지 않고, 되돌리기가 120장 모두 되살린다', async () => {
    const s = await fresh(120, () => ({ fav: 1 }))
    useSettings.setState({ historyLimit: 20 })
    const ids = await h().favoriteIds()
    // 빼기 전에: 다음 생성 때 지워질 수 있는 장수 (121 − 20 = 101)
    expect(await h().pruneRisk(ids)).toBe(101)
    const changed = await h().setFav(ids, false)
    expect(changed).toHaveLength(120)
    // 되돌리기 알림이 떠 있는 동안 돌고 있던 생성의 다음 장이 들어온다
    await h().add(meta(1000), png())
    expect(await s.history.count({})).toBe(121)
    const back = await h().setFav(changed, true)
    expect(back).toHaveLength(120)
    expect(await s.history.count({ fav: true })).toBe(120)
  })

  it('C1: 되돌릴 틈이 지난 뒤의 생성은 물을 때 알린 장수만큼 지운다 (알리지 않고 더 지우지 않는다)', async () => {
    const s = await fresh(120, () => ({ fav: 1 }))
    useSettings.setState({ historyLimit: 20 })
    const ids = await h().favoriteIds()
    const risk = await h().pruneRisk(ids)
    await h().setFav(ids, false)
    afterKeepWindow()
    await h().add(meta(1000), png())
    expect(120 - (await s.history.ids({})).filter((id) => id <= 120).length).toBe(risk)
    expect(await s.history.count({})).toBe(20)
  })

  it('C11: 한도 6·즐겨찾기 6장을 모두 빼고 3장이 들어와도 되돌리기가 6장 모두 되살린다', async () => {
    const s = await fresh(6, () => ({ fav: 1 }))
    useSettings.setState({ historyLimit: 6 })
    const changed = await h().setFav([1, 2, 3, 4, 5, 6], false)
    for (const id of [7, 8, 9]) await h().add(meta(id), png())
    const back = await h().setFav(changed, true)
    expect(back).toEqual([1, 2, 3, 4, 5, 6])
    expect((await s.history.ids({ fav: true })).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('되돌릴 틈 동안에는 새로 들어온 그림도 대신 지우지 않는다 (한도를 잠시 넘긴다). 틈이 지나면 오래된 것부터 한도까지', async () => {
    const s = await fresh(6, () => ({ fav: 1 }))
    useSettings.setState({ historyLimit: 6 })
    await h().setFav([1, 2, 3, 4, 5, 6], false)
    for (const id of [7, 8, 9]) await h().add(meta(id), png())
    expect((await s.history.ids({})).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
    afterKeepWindow()
    await h().add(meta(10), png())
    expect((await s.history.ids({})).sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10])
  })

  it('지운 그림·히스토리 비우기는 남겨 두기에서도 거둔다', async () => {
    await fresh(4, () => ({ fav: 1 }))
    await h().setFav([1, 2], false)
    expect(cleanupKeep().has(1)).toBe(true)
    await h().remove([1])
    expect(cleanupKeep().has(1)).toBe(false)
    expect(cleanupKeep().has(2)).toBe(true)
    await h().clear()
    expect(cleanupKeep().has(2)).toBe(false)
  })

  it('한 장 빼기도 되돌릴 틈 동안 남긴다. 다시 넣으면 남겨 두기를 거둔다', async () => {
    const s = await fresh(3, () => ({ fav: 1 }))
    useSettings.setState({ historyLimit: 3 })
    expect(await h().toggleFav(1)).toBe(false)
    expect(cleanupKeep().has(1)).toBe(true)
    await h().add(meta(4), png())
    expect(await s.history.get(1)).not.toBeNull()
    expect(await h().toggleFav(1)).toBe(true)
    expect(cleanupKeep().has(1)).toBe(false)
    // 없는 그림
    expect(await h().toggleFav(999)).toBeNull()
  })

  it('남겨 두는 것은 되돌릴 틈까지 — 지나면 보통 그림처럼 오래된 것부터 정리된다', async () => {
    const s = await fresh(3, () => ({ fav: 1 }))
    useSettings.setState({ historyLimit: 3 })
    await h().toggleFav(1)
    afterKeepWindow()
    expect(cleanupKeep().has(1)).toBe(false)
    await h().add(meta(4), png())
    expect(await s.history.get(1)).toBeNull()
  })

  it('pruneRisk: 한도가 꺼져 있거나 자리가 남으면 0, 더 오래된 보통 그림이 먼저 지워지면 그만큼 적다', async () => {
    // 1~5 보통, 6~8 즐겨찾기
    await fresh(8, (i) => (i > 5 ? { fav: 1 } : {}))
    expect(await h().pruneRisk([6, 7, 8])).toBe(0) // 한도 꺼짐
    useSettings.setState({ historyLimit: 20 })
    expect(await h().pruneRisk([6, 7, 8])).toBe(0) // 자리가 남는다
    useSettings.setState({ historyLimit: 8 })
    // 다음 생성은 1장을 지운다 — 더 오래된 보통 그림(1)이 먼저
    expect(await h().pruneRisk([6, 7, 8])).toBe(0)
    useSettings.setState({ historyLimit: 2 })
    // 9 − 2 = 7장: 보통 1~5, 그다음 6·7
    expect(await h().pruneRisk([6, 7, 8])).toBe(2)
    expect(await h().pruneRisk([])).toBe(0)
  })

  it('countPruned: oldestIds와 같은 규칙 (즐겨찾기·남길 그림 제외, 오래된 것부터, target은 즐겨찾기가 아닌 것으로)', () => {
    const all = [9, 8, 7, 6, 5, 4, 3, 2, 1]
    const favs = new Set([1, 2, 3, 4])
    expect(countPruned(all, favs, new Set([1, 2]), new Set(), 2)).toBe(2)
    expect(countPruned(all, favs, new Set([3, 4]), new Set([3]), 2)).toBe(1) // 3은 남길 그림 → 4와 5
    expect(countPruned(all, favs, new Set([9]), new Set(), 3)).toBe(0) // 5,6,7이 먼저
    expect(countPruned(all, favs, new Set([9]), new Set(), 0)).toBe(0)
    expect(countPruned(all, favs, new Set(), new Set(), 5)).toBe(0)
  })

  it('물을 글: 지워질 장수와 되돌릴 틈을 말한다 (셀 수 없으면 한도만)', () => {
    const q = unfavQuestion(1200, 1101, 100)
    expect(q).toContain('선택한 1,200장을 즐겨찾기에서 뺄까요?')
    expect(q).toContain('보관 한도가 100장이라 이 중 1,101장은 다음 생성 때 지워질 수 있습니다')
    expect(q).toContain(`${UNFAV_KEEP_MS / 60_000}분 동안은 지우지 않으니`)
    expect(unfavQuestion(3, null, 20)).toContain('보관 한도(20장)가 켜져 있어')
  })

  it('한 장 빼기: 다음 생성 때 지워질 수 있을 때만 알린다', async () => {
    await fresh(3, () => ({ fav: 1 }))
    const said: string[] = []
    const say = (t: string): void => void said.push(t)
    await toggleFavNoted(3, say) // 한도 꺼짐
    expect(said).toEqual([])
    useSettings.setState({ historyLimit: 3 })
    await toggleFavNoted(1, say)
    expect(said).toEqual(['즐겨찾기에서 뺐습니다 — 보관 한도가 3장이라 다음 생성 때 지워질 수 있습니다'])
    await toggleFavNoted(1, say) // 다시 넣기
    expect(said).toHaveLength(1)
  })
})

describe('저장 시트: 메타데이터 읽기 실패와 원본 없는 장', () => {
  const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: 'm' }

  it('메타데이터를 못 읽으면 던지지 않고 실패로 돌려준다 — 다시 하면 남은 장부터 이어서 번호를 매긴다', async () => {
    await fresh(70)
    const ids = Array.from({ length: 70 }, (_, i) => i + 1)
    const plan = startPlan(opts, {}, ids.length)
    const done = new Map<number, string>()
    let calls = 0
    const failing = async (part: number[]): Promise<HistoryMeta[]> => {
      if (++calls === 2) throw new Error('database is locked')
      return (await import('../src/lib/db')).getMetas(part)
    }
    const failure = await saveImages(ids, opts, plan, done, { load: failing, onMissing: () => {} })
    expect(failure?.message).toBe('database is locked')
    expect(done.size).toBe(60)
    const again = await saveImages(ids, opts, plan, done, { load: failing, onMissing: () => {} })
    expect(again).toBeNull()
    expect(done.size).toBe(70)
    expect(done.get(61)).toBe('m_61.png')
  })

  it('원본 파일이 없는 장은 번호를 차지하지 않는다 (m_01, m_02, m_03)', async () => {
    await fresh(4)
    files.files.delete(originalPath(2, 'image/png'))
    const plan = startPlan(opts, {}, 4)
    const done = new Map<number, string>()
    const missing: number[] = []
    const failure = await saveImages([1, 2, 3, 4], opts, plan, done, {
      load: async (part) => (await import('../src/lib/db')).getMetas(part),
      onMissing: (id) => missing.push(id)
    })
    expect(failure).toBeNull()
    expect(missing).toEqual([2])
    expect(gallery.names.sort()).toEqual(['m_01.png', 'm_02.png', 'm_03.png'])
    expect(useSettings.getState().nameCounters['/m']).toBe(3)
  })

  it('건너뛰기를 주지 않으면(바로 저장) 원본 없는 장은 예전처럼 실패로 멈춘다', async () => {
    await fresh(1)
    files.files.delete(originalPath(1, 'image/png'))
    const failure = await saveImages([1], opts, startPlan(opts, {}, 1), new Map(), {
      load: async (part) => (await import('../src/lib/db')).getMetas(part)
    })
    expect(failure?.message).toBe('원본 파일이 없는 그림입니다')
  })
})

describe('i2i 소스 시트: 원본 설정 불러오기 링크', () => {
  it('히스토리 필터 밖이라 히스토리 목록에 없어도 결과 탭 목록에서 원본을 찾는다', () => {
    const origin = meta(5)
    expect(listedOrigin({ items: [], recent: [origin] }, 5)).toBe(origin)
    expect(listedOrigin({ items: [origin], recent: [] }, 5)).toBe(origin)
    expect(listedOrigin({ items: [meta(4)], recent: [meta(6)] }, 5)).toBeUndefined()
    expect(listedOrigin({ items: [origin], recent: [origin] }, null)).toBeUndefined()
  })
})
