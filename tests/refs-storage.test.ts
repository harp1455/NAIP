/// <reference types="node" />
/**
 * 바이브·레퍼런스·마스크 저장 (IndexedDB kv) —
 * 그림 본문은 항목마다 따로 두고 바뀐 것만 다시 쓰는지, 예전 형식도 읽어 옮기는지,
 * 쓰기가 실패하면 알리고 다음에 다시 쓰는지
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { debouncedIdbStorage, idbStorage, openIdb, type KvCodec } from '../src/lib/db'
import { REFS_FORMAT, useRefs, type CharRef, type Vibe } from '../src/stores/refs'
import { useToast } from '../src/stores/toast'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** 모아서 쓰는 저장(400ms)이 끝날 때까지 */
const settle = () => wait(600)

const big = (seed: string) => seed.repeat(50_000)
const vibe = (id: number, patch: Partial<Vibe> = {}): Vibe => ({
  id,
  name: `v${id}`,
  image: big(`V${id}`),
  thumb: 'data:image/png;base64,AA',
  strength: 0.6,
  infoExtracted: 1,
  enabled: true,
  encodings: { 'm|1': big(`E${id}`) },
  ...patch
})
const ref = (id: number): CharRef => ({ id, name: `r${id}`, image: big(`R${id}`), thumb: '', type: 'character', strength: 1, fidelity: 1, enabled: true })

async function kvKeys(): Promise<string[]> {
  const db = await openIdb()
  return new Promise((resolve) => {
    const req = db.transaction('kv').objectStore('kv').getAllKeys()
    req.onsuccess = () => resolve((req.result as string[]).filter((k) => k.startsWith('naip-refs')).sort())
  })
}

/** kv에 쓴 값의 크기 (글자 수) — 무엇을 다시 썼는지 보려고 */
function spyPuts(): { puts: { key: string; size: number }[]; stop: () => void } {
  const puts: { key: string; size: number }[] = []
  const put = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    puts.push({ key: String(key), size: typeof value === 'string' ? value.length : JSON.stringify(value).length })
    return put.call(this, value, key)
  })
  return { puts, stop: () => spy.mockRestore() }
}

describe('vibe and reference storage', () => {
  beforeEach(async () => {
    await useRefs.persist.rehydrate()
    useRefs.setState({ vibes: [], charRefs: [] })
    await settle()
  })

  it('keeps image bodies out of the main record and rewrites only what changed', async () => {
    useRefs.setState({ vibes: [vibe(1), vibe(2)], charRefs: [ref(3)] })
    await settle()
    const main = (await idbStorage.getItem('naip-refs'))!
    // 이름 칸에는 그림 본문이 없다
    expect(main.length).toBeLessThan(2000)
    expect(JSON.parse(main)).toMatchObject({ format: REFS_FORMAT, state: { vibes: [{ id: 1, strength: 0.6 }, { id: 2 }], charRefs: [{ id: 3 }] } })
    expect(await kvKeys()).toEqual(['naip-refs', 'naip-refs:ref:3', 'naip-refs:vibe:1', 'naip-refs:vibe:2'])

    // 강도·켜기만 바꾸면 본문은 다시 쓰지 않는다
    const spy = spyPuts()
    try {
      useRefs.getState().patchVibe(1, { strength: 0.3 })
      useRefs.getState().patchCharRef(3, { enabled: false })
      await settle()
      expect(spy.puts.map((p) => p.key)).toEqual(['naip-refs'])
      // 인코딩이 붙으면 그 바이브만
      spy.puts.length = 0
      useRefs.getState().setVibeEncoding(2, 'm|2', 'ENC')
      await settle()
      expect(spy.puts.map((p) => p.key).sort()).toEqual(['naip-refs', 'naip-refs:vibe:2'])
    } finally {
      spy.stop()
    }

    // 다시 켜면 본문까지 그대로 돌아온다
    await useRefs.persist.rehydrate()
    const s = useRefs.getState()
    expect(s.vibes.map((v) => [v.id, v.strength, v.image.length])).toEqual([
      [1, 0.3, big('V1').length],
      [2, 0.6, big('V2').length]
    ])
    expect(s.vibes[1].encodings).toEqual({ 'm|1': big('E2'), 'm|2': 'ENC' })
    expect(s.charRefs[0]).toMatchObject({ id: 3, enabled: false, image: big('R3') })
  })

  it('drops the body of a removed vibe', async () => {
    useRefs.setState({ vibes: [vibe(1), vibe(2)], charRefs: [] })
    await settle()
    useRefs.getState().removeVibe(1)
    await settle()
    expect(await kvKeys()).toEqual(['naip-refs', 'naip-refs:vibe:2'])
  })

  it('keeps everything in one record when two entries share an id', async () => {
    useRefs.setState({ vibes: [vibe(5), vibe(5, { image: big('W5') })], charRefs: [] })
    await settle()
    expect(await kvKeys()).toEqual(['naip-refs'])
    await useRefs.persist.rehydrate()
    expect(useRefs.getState().vibes.map((v) => v.image.slice(0, 2))).toEqual(['V5', 'W5'])
  })

  it('reads the older single-record format and moves it over on the next change', async () => {
    await idbStorage.setItem('naip-refs', JSON.stringify({ state: { vibes: [vibe(7)], charRefs: [ref(8)] }, version: 0 }))
    await useRefs.persist.rehydrate()
    expect(useRefs.getState().vibes[0].image).toBe(big('V7'))
    useRefs.getState().patchVibe(7, { enabled: false })
    await settle()
    expect(await kvKeys()).toEqual(['naip-refs', 'naip-refs:ref:8', 'naip-refs:vibe:7'])
    expect(JSON.parse((await idbStorage.getItem('naip-refs'))!).format).toBe(REFS_FORMAT)
    await useRefs.persist.rehydrate()
    expect(useRefs.getState().vibes[0]).toMatchObject({ id: 7, enabled: false, image: big('V7'), encodings: { 'm|1': big('E7') } })
    expect(useRefs.getState().charRefs[0].image).toBe(big('R8'))
  })
})

describe('a failed IndexedDB write', () => {
  const listeners: (() => void)[] = []
  beforeEach(() => {
    listeners.length = 0
    useToast.setState({ text: null, error: false })
    ;(globalThis as Record<string, unknown>).document = {
      visibilityState: 'hidden',
      addEventListener: (_type: string, fn: () => void) => listeners.push(fn)
    }
  })
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).document
  })

  function codec(fail: { left: number }): KvCodec<{ n: number }> & { disk: Map<string, number> } {
    const disk = new Map<string, number>()
    return {
      disk,
      read: async (name) => (disk.has(name) ? { state: { n: disk.get(name)! } } : null),
      write: async (name, value) => {
        await wait(5)
        if (fail.left > 0) {
          fail.left--
          throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
        }
        disk.set(name, value.state.n)
      },
      remove: async (name) => void disk.delete(name)
    }
  }

  it('tells the user and writes the value again when the app goes to the background', async () => {
    const fail = { left: 1 }
    const c = codec(fail)
    const storage = debouncedIdbStorage(10, { codec: c, label: '바이브·레퍼런스' })
    storage.setItem('k', { state: { n: 1 } })
    await wait(60)
    expect(c.disk.has('k')).toBe(false)
    expect(useToast.getState()).toMatchObject({ error: true, text: expect.stringContaining('바이브·레퍼런스을(를) 저장하지 못했습니다') })
    // 아직 쓰지 못한 값은 버리지 않는다 (다시 불러와도 그것이 보인다)
    expect(await storage.getItem('k')).toEqual({ state: { n: 1 } })
    for (const fn of listeners) fn()
    await wait(30)
    expect(c.disk.get('k')).toBe(1)
  })

  it('writes the newer value instead when the state changed after the failed write started', async () => {
    const fail = { left: 1 }
    const c = codec(fail)
    const storage = debouncedIdbStorage(10, { codec: c, label: '보관한 마스크' })
    storage.setItem('k', { state: { n: 1 } })
    await wait(12)
    storage.setItem('k', { state: { n: 2 } })
    await wait(60)
    expect(c.disk.get('k')).toBe(2)
    for (const fn of listeners) fn()
    await wait(30)
    expect(c.disk.get('k')).toBe(2)
  })
})
