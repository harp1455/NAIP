/// <reference types="node" />
/**
 * 휴대폰에서 메타데이터를 남기고 저장(원본 파일 그대로 복사)할 때 원본 파일이 없는 기록 — 0.13.0 옮기기에서 건너뛴 장 등.
 * NaipStoragePlugin.saveFileToGallery는 그때 갤러리에 아무것도 만들지 않고 "save failed: 원본 파일이 없습니다"로 거절한다.
 * 그 장만 건너뛰고 나머지는 한 번에 저장해야 한다 (다시 눌러도 저장할 수 없는 장 때문에 한 장씩만 저장되지 않게).
 */
import 'fake-indexeddb/auto'
import { beforeEach, expect, it, vi } from 'vitest'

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

/** 갤러리에 저장한 이름과, 원본 파일이 없는 id / 한 번만 실패할 id */
const gallery = vi.hoisted(() => ({ names: [] as string[], missing: new Set<number>(), failOnce: new Set<number>() }))
vi.mock('../src/lib/native', async (orig) => ({ ...(await orig<typeof import('../src/lib/native')>()), isNative: true }))
vi.mock('../src/storage/export', async (orig) => ({
  ...(await orig<typeof import('../src/storage/export')>()),
  // NaipStoragePlugin.saveFileToGallery가 거절하는 글과 같게
  saveStoredToGallery: vi.fn(async (id: number, _mime: string, fileName: string, folder?: string) => {
    await new Promise((r) => setTimeout(r, 2))
    if (gallery.missing.has(id)) throw new Error('save failed: 원본 파일이 없습니다')
    if (gallery.failOnce.delete(id)) throw new Error('save failed: No space left on device')
    gallery.names.push(`${folder ? `${folder}/` : ''}${fileName}`)
  })
}))

import type { HistoryMeta } from '../src/lib/db'
import * as db from '../src/lib/db'
import { isMissingOriginalRejection, quickSave, saveImages, type SaveOptions } from '../src/lib/save'
import { startPlan } from '../src/lib/saveNames'
import { setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'

function meta(id: number): HistoryMeta {
  return { id, ts: id, thumb: '', width: 8, height: 8, seed: id, model: 'm', kind: 't2i', prompt: 'p', negative: '', mime: 'image/png', unsaved: 1 }
}

async function fresh(n: number): Promise<void> {
  const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  for (let i = 1; i <= n; i++) await s.history.add(meta(i), new Blob([new Uint8Array(4)], { type: 'image/png' }))
  useSettings.setState({ nameCounters: {}, historyLimit: 0 })
  await useHistory.getState().init()
}

const load = (ids: number[]): Promise<HistoryMeta[]> => db.getMetas(ids)
const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: 'c' }

beforeEach(() => {
  gallery.names.length = 0
  gallery.missing.clear()
  gallery.failOnce.clear()
})

it('tells the "no original file" rejection apart from other save failures', () => {
  expect(isMissingOriginalRejection(new Error('save failed: 원본 파일이 없습니다'))).toBe(true)
  expect(isMissingOriginalRejection(new Error('save failed: No space left on device'))).toBe(false)
  expect(isMissingOriginalRejection(new Error('MediaStore insert failed'))).toBe(false)
  expect(isMissingOriginalRejection('원본 파일이 없습니다')).toBe(false)
})

it('skips a record without its original file on the first try and saves all the others', async () => {
  await fresh(8)
  // 가장 오래된 장(오래된 것부터 저장하므로 맨 처음)이 옮기기에서 원본을 잃은 기록
  gallery.missing.add(1)
  const ids = [1, 2, 3, 4, 5, 6, 7, 8]
  const done = new Map<number, string>()
  const missing: number[] = []
  const failure = await saveImages(ids, opts, startPlan(opts, {}, ids.length), done, { load, onMissing: (id) => missing.push(id) })
  expect(failure).toBeNull()
  expect(missing).toEqual([1])
  expect([...done.keys()].sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8])
  expect(gallery.names).toHaveLength(7)
  // 건너뛴 장은 저장됨으로 표시하지 않는다
  expect((await db.getMeta(1))!.saved).toBeUndefined()
  expect((await db.getMeta(2))!.saved).toMatch(/^c_0\d\.png$/)
})

it('still stops on other phone save failures so "남은 N장 저장" can retry them', async () => {
  await fresh(4)
  gallery.failOnce.add(2)
  const ids = [1, 2, 3, 4]
  const plan = startPlan(opts, {}, ids.length)
  const done = new Map<number, string>()
  const missing: number[] = []
  const first = await saveImages(ids, opts, plan, done, { load, onMissing: (id) => missing.push(id) })
  expect(first?.message).toContain('No space left')
  expect(missing).toEqual([])
  expect(done.has(2)).toBe(false)
  expect(await saveImages(ids, opts, plan, done, { load, onMissing: (id) => missing.push(id) })).toBeNull()
  expect([...gallery.names].sort()).toEqual(['c_01.png', 'c_02.png', 'c_03.png', 'c_04.png'])
})

it('quick save on the phone reports a missing original in plain words', async () => {
  await fresh(1)
  gallery.missing.add(1)
  const [m] = await db.getMetas([1])
  await expect(quickSave(m, { ...opts, base: 'q' })).rejects.toThrow('원본 파일이 없는 그림입니다')
  expect(useSettings.getState().nameCounters).toEqual({})
})
