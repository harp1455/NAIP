/// <reference types="node" />
/**
 * 분류로 가져온 JPEG — 메타데이터를 남긴 채 갤러리 저장·공유하면 이름도 .jpg (내용과 맞게).
 * 앱 안 원본 경로(images/<id>.png)는 예전 그대로 두고, 백업 복원도 JPEG을 PNG로 바꿔 적지 않는다.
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

const flags = vi.hoisted(() => ({ native: true }))
const gallery = vi.hoisted(() => ({
  stored: [] as { mime: string; fileName: string }[],
  web: [] as { type: string; fileName: string }[],
  shared: [] as { mime: string; fileName: string }[],
  copied: [] as string[]
}))
vi.mock('../src/lib/native', async (orig) => {
  const m = await orig<typeof import('../src/lib/native')>()
  return {
    ...m,
    get isNative() {
      return flags.native
    },
    saveToGallery: vi.fn(async (blob: Blob, fileName: string) => void gallery.web.push({ type: blob.type, fileName })),
    shareImages: vi.fn(async (files: { blob: Blob; fileName: string }[]) => void files.forEach((f) => gallery.shared.push({ mime: f.blob.type, fileName: f.fileName })))
  }
})
vi.mock('../src/storage/export', async (orig) => ({
  ...(await orig<typeof import('../src/storage/export')>()),
  saveStoredToGallery: vi.fn(async (_id: number, mime: string, fileName: string) => void gallery.stored.push({ mime, fileName })),
  shareStoredImages: vi.fn(async (items: { mime: string; fileName: string }[]) => void items.forEach((i) => gallery.shared.push({ mime: i.mime, fileName: i.fileName }))),
  copyStoredImage: vi.fn(async (_id: number, mime: string) => void gallery.copied.push(mime))
}))

import type { HistoryMeta } from '../src/lib/db'
import * as db from '../src/lib/db'
import { fileNameFor, imageExt } from '../src/lib/native'
import { saveImages, type SaveOptions } from '../src/lib/save'
import { copyImage, shareHistoryImages } from '../src/lib/share'
import { startPlan } from '../src/lib/saveNames'
import { historyImportPort, recordToMeta } from '../src/backup/ports'
import { checkStorage, recoverOrphans } from '../src/storage/check'
import { originalPath } from '../src/storage/history-repo'
import { setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

const meta = (id: number, mime: string): HistoryMeta => ({
  id,
  ts: id,
  thumb: '',
  width: 8,
  height: 8,
  seed: id,
  model: '',
  kind: 't2i',
  prompt: '',
  negative: '',
  mime,
  unsaved: 1
})

const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: '민호' }

async function fresh(): Promise<void> {
  const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  await s.history.add(meta(1, 'image/jpeg'), new Blob([JPEG], { type: 'image/jpeg' }))
  await s.history.add(meta(2, 'image/png'), new Blob([PNG], { type: 'image/png' }))
  useSettings.setState({ nameCounters: {}, historyLimit: 0 })
  await useHistory.getState().init()
}

beforeEach(() => {
  gallery.stored.length = 0
  gallery.web.length = 0
  gallery.shared.length = 0
  gallery.copied.length = 0
  flags.native = true
})

describe('내보내는 이름의 확장자', () => {
  it('JPEG은 jpg, WebP는 webp, 그 밖은 png', () => {
    expect(imageExt('image/jpeg')).toBe('jpg')
    expect(imageExt('image/webp')).toBe('webp')
    expect(imageExt('image/png')).toBe('png')
    expect(fileNameFor(1, 5, 'image/jpeg')).toMatch(/_5\.jpg$/)
    expect(fileNameFor(1, 5, 'image/png')).toMatch(/_5\.png$/)
  })

  it('앱 안 원본 경로는 예전 그대로 (이미 가져온 JPEG을 계속 읽게)', () => {
    expect(originalPath(1, 'image/jpeg')).toBe('images/1.png')
  })

  it('휴대폰에서 메타데이터를 남기고 저장하면 JPEG은 .jpg 이름에 image/jpeg로', async () => {
    await fresh()
    const done = new Map<number, string>()
    const failure = await saveImages([1, 2], opts, startPlan(opts, {}, 2), done, { load: (ids) => db.getMetas(ids) })
    expect(failure).toBeNull()
    expect(gallery.stored).toEqual([
      { mime: 'image/jpeg', fileName: '민호_01.jpg' },
      { mime: 'image/png', fileName: '민호_02.png' }
    ])
    expect(done.get(1)).toBe('민호_01.jpg')
  })

  it('웹 경로도 그림 형식대로 이름을 붙임', async () => {
    flags.native = false
    await fresh()
    const done = new Map<number, string>()
    await saveImages([1], opts, startPlan(opts, {}, 1), done, { load: (ids) => db.getMetas(ids) })
    expect(gallery.web).toEqual([{ type: 'image/jpeg', fileName: '민호_01.jpg' }])
  })

  it('메타데이터를 남기고 공유하면 JPEG은 .jpg 이름으로, 복사도 image/jpeg로', async () => {
    await fresh()
    const metas = await db.getMetas([1, 2])
    useSettings.setState({ shareStripMeta: false })
    await shareHistoryImages(metas)
    flags.native = false
    await shareHistoryImages(metas.slice(0, 1))
    expect(gallery.shared.map((x) => [x.mime, x.fileName.split('.').pop()])).toEqual([
      ['image/jpeg', 'jpg'],
      ['image/png', 'png'],
      ['image/jpeg', 'jpg']
    ])
    flags.native = true
    await copyImage(metas[0])
    expect(gallery.copied).toEqual(['image/jpeg'])
  })
})

describe('백업 복원의 형식', () => {
  it('JPEG 원본은 JPEG으로 남김', () => {
    expect(recordToMeta({ id: 5, mime: 'image/png' }, JPEG).mime).toBe('image/jpeg')
    expect(recordToMeta({ id: 5, mime: 'image/jpeg' }, PNG).mime).toBe('image/png')
    expect(recordToMeta({ id: 5, mime: 'image/jpeg' }, null).mime).toBe('image/jpeg')
    expect(recordToMeta({ id: 5, mime: 'text/html' }, null).mime).toBe('image/png')
  })

  it('합치기가 원본 없는 JPEG 기록에 원본을 채워도 JPEG으로 남김', async () => {
    const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    const port = historyImportPort(s)
    const row = async (id: number) =>
      (await s.driver.query<{ mime: string; file: string | null }>('SELECT mime, file FROM images WHERE id = ?', [id]))[0]
    await port.put({ id: 7, ts: 7, mime: 'image/jpeg' }, null)
    await port.fillOriginal!(7, JPEG)
    expect(await row(7)).toEqual({ mime: 'image/jpeg', file: 'images/7.png' })
    // 내용을 알 수 없는 원본이면 기록의 JPEG을 그대로 둔다
    await port.put({ id: 8, ts: 8, mime: 'image/jpeg' }, null)
    await port.fillOriginal!(8, new Uint8Array([1, 2, 3, 4]))
    expect(await row(8)).toEqual({ mime: 'image/jpeg', file: 'images/8.png' })
    // PNG로 적힌 기록이라도 원본이 JPEG이면 JPEG
    await port.put({ id: 9, ts: 9, mime: 'image/png' }, null)
    await port.fillOriginal!(9, JPEG)
    expect(await row(9)).toEqual({ mime: 'image/jpeg', file: 'images/9.png' })
    expect((await s.history.get(7))?.mime).toBe('image/jpeg')
  })
})

describe('기록 없는 원본 되살리기의 형식', () => {
  const describeStub = async () => ({ width: 1, height: 1, seed: 0, model: '', prompt: '', negative: '', thumb: 'data:image/jpeg;base64,/9j/2w==' })

  it('images/<id>.png 에 있는 JPEG은 JPEG으로 되살림', async () => {
    const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    await s.files.write('images/21.png', new Blob([JPEG]))
    await s.files.write('images/22.png', new Blob([PNG]))
    // 경로 규칙(JPEG은 .png)에 맞지 않는 형식이면 이름대로 둔다
    await s.files.write('images/23.webp', new Blob([JPEG]))
    const report = await checkStorage(s)
    expect(await recoverOrphans(s, report.orphanOriginals, describeStub, { ids: async () => [] })).toEqual({ recovered: 3, waiting: 0, present: 0 })
    expect((await s.history.get(21))?.mime).toBe('image/jpeg')
    expect((await s.history.get(22))?.mime).toBe('image/png')
    expect((await s.history.get(23))?.mime).toBe('image/webp')
  })
})
