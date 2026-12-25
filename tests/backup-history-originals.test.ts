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
