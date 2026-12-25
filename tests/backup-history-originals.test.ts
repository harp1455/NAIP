/// <reference types="node" />
/**
 * 히스토리 백업·복원과 원본 — 합치기가 지금 원본이 없는 기록에 백업의 원본을 채우기, 백업하는 동안 보관 한도 정리가 지운 그림을
 * "원본 없는 기록"으로 담지 않기, 히스토리 바꾸기가 복원을 시작한 뒤 들어온 그림을 지우지 않기.
 */
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'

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

import { bytesSource, historyExportPort, historyImportPort, memorySink, openNaipBackup, restoreHistorySafely, writeNaipBackup } from '../src/backup'
import type { HistoryMeta } from '../src/lib/db'
import { memoryFileStore } from '../src/storage/files'
import { createHistoryRepo } from '../src/storage/history-repo'
import { migrate } from '../src/storage/schema'
import { createSqlJsDriver } from '../src/storage/sqljs'

const THUMB = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2w=='
const H = 1_700_000_000_000

function png(n: number, seed = 1): Blob {
  const b = new Uint8Array(n).map((_, i) => (i * 13 + seed) & 0xff)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  return new Blob([b as BlobPart], { type: 'image/png' })
}

function meta(id: number, patch: Partial<HistoryMeta> & Record<string, unknown> = {}): HistoryMeta {
  return {
    id,
    ts: id,
    thumb: THUMB,
    width: 832,
    height: 1216,
    seed: id % 1000,
    model: 'nai-diffusion-4-5-full',
    kind: 't2i',
    prompt: `1girl, prompt ${id}`,
    negative: 'lowres',
    mime: 'image/png',
    unsaved: 1,
    ...patch
  } as HistoryMeta
}

async function fresh() {
  const driver = await createSqlJsDriver()
  await migrate(driver)
  const files = memoryFileStore()
  return { driver, files, repo: createHistoryRepo(driver, files) }
}

type Fresh = Awaited<ReturnType<typeof fresh>>

async function seeded(n: number): Promise<Fresh> {
  const s = await fresh()
  for (let i = 1; i <= n; i++) await s.repo.add(meta(H + i), png(400 + i, i))
  return s
}

async function fullBackup(s: Fresh): Promise<Uint8Array> {
  const sink = memorySink()
  await writeNaipBackup({}, sink, { mode: 'full', appVersion: '0.18.0', history: historyExportPort(s), historyPageSize: 2 })
  return sink.bytes()
}

describe('history replace only removes what was there when the restore started', () => {
  it('keeps a picture that came in after the restore started even if the backup does not have it', async () => {
    const src = await seeded(2)
    const bytes = await fullBackup(src)
    const dst = await fresh()
    await dst.repo.add(meta(H + 50, { prompt: 'before restore' }), png(300, 5))
    const port = historyImportPort(dst)
    const before = await port.allIds()
    // 복원을 시작한 뒤 들어온 그림
    await dst.repo.add(meta(H + 60, { prompt: 'arrived later' }), png(300, 6))
    const r = await restoreHistorySafely(await openNaipBackup(bytesSource(bytes)), port, { mode: 'replace', originals: true, before })
    expect(r).toMatchObject({ added: 2, removed: 1, removedIds: [H + 50] })
    expect(await dst.repo.get(H + 50)).toBeNull()
    expect(await dst.repo.get(H + 60)).not.toBeNull()
  })
})

describe('history merge fills originals the current records are missing', () => {
  it('puts the backup original into an existing record without one and keeps the record as it is', async () => {
    const src = await seeded(3)
    const bytes = await fullBackup(src)
    const dst = await fresh()
    const port = historyImportPort(dst)
    // 원본 없이 기록만 든 장 (원본을 빼고 복원), 행은 원본을 가리키는데 파일이 사라진 장, 원본이 있는 장
    await port.put({ ...meta(H + 1, { fav: 1, prompt: 'kept on this phone' }), thumb: THUMB }, null)
    await dst.repo.add(meta(H + 2, { prompt: 'file lost' }), png(402, 2))
    await dst.files.remove([`images/${H + 2}.png`])
    await dst.repo.add(meta(H + 3, { prompt: 'has original' }), png(999, 9))
    const r = await restoreHistorySafely(await openNaipBackup(bytesSource(bytes)), port, { mode: 'merge', originals: true })
    expect(r).toMatchObject({ added: 0, filledOriginals: 2, skippedExisting: 1, failed: 0 })
    expect(dst.files.files.get(`images/${H + 1}.png`)).toEqual(src.files.files.get(`images/${H + 1}.png`))
    expect(dst.files.files.get(`images/${H + 2}.png`)).toEqual(src.files.files.get(`images/${H + 2}.png`))
    // 원본이 있던 장은 그대로
    expect(dst.files.files.get(`images/${H + 3}.png`)!.byteLength).toBe(999)
    // 기록(즐겨찾기·프롬프트)은 이 기기 것 그대로, 원본은 읽힌다
    const row1 = await dst.repo.get(H + 1)
    expect(row1).toMatchObject({ fav: 1, prompt: 'kept on this phone' })
    expect(await dst.repo.readOriginal(H + 1, row1!.mime)).not.toBeNull()
    expect((await dst.repo.row(H + 1))!.bytes).toBe(401)
  })

  it('does not fill when the user chose to restore without originals', async () => {
    const src = await seeded(1)
    const bytes = await fullBackup(src)
    const dst = await fresh()
    const port = historyImportPort(dst)
    await port.put({ ...meta(H + 1), thumb: THUMB }, null)
    const r = await restoreHistorySafely(await openNaipBackup(bytesSource(bytes)), port, { mode: 'merge', originals: false })
    expect(r).toMatchObject({ filledOriginals: 0, skippedExisting: 1 })
    expect(dst.files.files.has(`images/${H + 1}.png`)).toBe(false)
  })
})

describe('backup while the history limit cleanup removes pictures', () => {
  it('leaves out a picture removed after its page was read instead of keeping it as a record without original', async () => {
    const src = await seeded(5)
    const port = historyExportPort(src)
    const original = port.original.bind(port)
    let first = true
    // 첫 원본을 읽는 순간 같은 페이지의 3번을 정리가 지운다
    port.original = async (record) => {
      if (first) {
        first = false
        await src.repo.remove([H + 3])
      }
      return original(record)
    }
    const sink = memorySink()
    const r = await writeNaipBackup({}, sink, { mode: 'full', appVersion: '0.18.0', history: port, historyPageSize: 500 })
    expect(r).toMatchObject({ skippedOriginals: 0, removedDuringBackup: 1 })
    expect(r.manifest.counts).toMatchObject({ history: 4, historyOriginals: 4 })
    const reader = await openNaipBackup(bytesSource(sink.bytes()))
    const ids: number[] = []
    for await (const page of reader.historyPages()) ids.push(...page.map((l) => l.record.id))
    expect(ids).toEqual([H + 1, H + 2, H + 4, H + 5])
  })

  it('still keeps the record of a picture whose original file alone is missing', async () => {
    const src = await seeded(2)
    await src.files.remove([`images/${H + 2}.png`])
    const sink = memorySink()
    const r = await writeNaipBackup({}, sink, { mode: 'full', appVersion: '0.18.0', history: historyExportPort(src) })
    expect(r).toMatchObject({ skippedOriginals: 1, removedDuringBackup: 0 })
    expect(r.manifest.counts.history).toBe(2)
  })
})

describe('opening a full backup does not read the originals twice', () => {
  async function withOriginals(): Promise<{ bytes: Uint8Array; originalBytes: number }> {
    const s = await fresh()
    for (let i = 1; i <= 4; i++) await s.repo.add(meta(H + i), png(200_000 + i, i))
    const bytes = await fullBackup(s)
    return { bytes, originalBytes: 4 * 200_000 }
  }

  it('checks originals by size only when opening and by content when they go in', async () => {
    const { bytes, originalBytes } = await withOriginals()
    let read = 0
    const source = bytesSource(bytes)
    const counting = { size: source.size, read: async (at: number, n: number) => {
      const b = await source.read(at, n)
      read += b.byteLength
      return b
    } }
    const { setStorageForTests } = await import('../src/storage')
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    const app = await import('../src/backup/app')
    const src = await app.openRestoreSource({ name: 'full.naipbackup', source: counting })
    expect(src.problems).toEqual([])
    expect(src.history).toMatchObject({ records: 4, originals: 4 })
    // 원본 바이트는 열 때 읽지 않는다
    expect(read).toBeLessThan(bytes.byteLength - originalBytes + 64 * 1024)
  })

  it('a damaged original is still caught when it is restored (and a full verify still finds it)', async () => {
    const { bytes } = await withOriginals()
    const { rewriteZip } = await import('./helpers/zip-craft')
    const broken = await rewriteZip(bytes, (path, data) => (path === `history/originals/${H + 2}.png` ? data.map((b, i) => (i === 40 ? b ^ 1 : b)) : data))
    const reader = await openNaipBackup(bytesSource(broken))
    expect((await reader.verify({ skipOriginals: true })).problems).toEqual([])
    expect((await reader.verify()).problems.map((p) => p.path)).toEqual([`history/originals/${H + 2}.png`])
    await expect(reader.readOriginal(`history/originals/${H + 2}.png`)).rejects.toThrow('SHA-256')
    const dst = await fresh()
    const r = await restoreHistorySafely(reader, historyImportPort(dst), { mode: 'merge', originals: true })
    expect(r).toMatchObject({ added: 4, missingOriginals: 1 })
    expect(r.problems.map((p) => p.path)).toEqual([`history/originals/${H + 2}.png`])
  })
})
