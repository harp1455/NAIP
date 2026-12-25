/**
 * 뽑아 둔 그림 정리 내보내기 — 파일 형식(원본 그대로·변환 프리셋)과 이름을 고친 뒤 다시 내보낼 때의 지난 파일.
 * 네이티브 저장·지우기는 메모리 갤러리로, 변환은 가짜 변환기로 흉내 낸다 (실제 기기·네트워크 없음)
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 메모리 갤러리 — 경로(대소문자 무시) → 저장한 파일 */
const gallery = new Map<string, { path: string; type: string; bytes: number }>()
const deleted: string[] = []

vi.mock('../src/lib/native', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/native')>()
  return {
    ...orig,
    listSavedImages: vi.fn(async () => [...gallery.values()].map((g) => g.path)),
    saveImageAt: vi.fn(async (blob: Blob, folder: string, fileName: string, overwrite = false) => {
      const path = folder ? `${folder}/${fileName}` : fileName
      const had = gallery.has(path.toLowerCase())
      if (had && !overwrite) throw new Error(`이미 있음: ${path}`)
      gallery.set(path.toLowerCase(), { path, type: blob.type, bytes: blob.size })
      return { uri: `content://${path}`, name: fileName, path, overwritten: had, renamed: false }
    }),
    deleteSavedImage: vi.fn(async (path: string) => {
      deleted.push(path)
      return gallery.delete(path.toLowerCase())
    })
  }
})

const converted: string[] = []
/** 이 기기가 만들 수 없는 형식 (브라우저처럼 PNG로 대신 만든다) */
let unsupported: string | null = null
vi.mock('../src/project/convert', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/project/convert')>()
  return {
    ...orig,
    convertInWorker: vi.fn(async (_blob: Blob, opts: { format: 'png' | 'jpeg' | 'webp' }) => {
      converted.push(opts.format)
      const format = opts.format === unsupported ? 'png' : opts.format
      const blob = new Blob([new Uint8Array([1, 2, 3])], { type: orig.FORMAT_MIME[format] })
      const warnings = format !== opts.format ? ['이 기기는 WEBP 인코딩을 지원하지 않아 PNG로 만들었습니다'] : []
      return { blob, format, width: 10, height: 10, bytes: 3, scale: 1, encodes: 1, reachedTarget: null, warnings }
    })
  }
})

// ZIP은 메모리에 쓴다 (기기의 파일 고르기 대신)
const sinks: ReturnType<typeof import('../src/backup/io').memorySink>[] = []
vi.mock('../src/backup/files', async () => {
  const io = await import('../src/backup/io')
  return {
    createFile: vi.fn(async (name: string) => {
      const sink = io.memorySink()
      sinks.push(sink)
      return { name, ...sink, write: sink.write, close: sink.close, abort: sink.abort }
    })
  }
})

import { bytesSource } from '../src/backup/io'
import { ZipReader } from '../src/backup/zip/reader'
import { setStorageForTests, getStorage } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { createProject } from '../src/project/model'
import { addPicks, patchPick, planSortExport } from '../src/project/sort'
import { buildSortPlan, runSortExport, sortExportExt, sortExportPreset } from '../src/project/sort-save'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'

function picks(list: { id: number; c: string; s: string; mime?: string }[]): Project {
  let p = addPicks(createProject('f', {}, 1, 'sort'), list.map((l) => ({ id: l.id, source: 'history' as const, ...(l.mime ? { mime: l.mime } : {}) }))).project
  for (const l of list) p = patchPick(p, l.id, { character: l.c, situation: l.s, mark: 'kept' })
  return p
}

describe('sort export plan — formats and renamed pictures', () => {
  it('keeps each original format without a preset, and uses one format for all with a preset', () => {
    const p = picks([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '유나', s: '울음', mime: 'image/jpeg' }, { id: 3, c: '유나', s: '잠', mime: 'image/webp' }])
    const raw = planSortExport(p)
    expect(raw.entries.map((e) => [e.path, e.convert])).toEqual([
      ['f/유나_웃음.png', false],
      ['f/유나_울음.jpg', false],
      ['f/유나_잠.webp', false]
    ])
    const webp = planSortExport(p, { ext: 'webp' })
    expect(webp.entries.map((e) => [e.path, e.convert])).toEqual([
      ['f/유나_웃음.webp', true],
      ['f/유나_울음.webp', true],
      ['f/유나_잠.webp', false]
    ])
  })

  it('the same name in another format still gets _2', () => {
    const p = picks([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '유나', s: '웃음', mime: 'image/jpeg' }])
    const plan = planSortExport(p)
    expect(plan.entries.map((e) => e.path)).toEqual(['f/유나_웃음.png', 'f/유나_웃음_2.jpg'])
    expect(plan.clashes).toEqual([{ base: '유나_웃음', count: 2 }])
  })

  it('marks a picture whose name changed after export while its last gallery file is still on the device', () => {
    let p = picks([{ id: 1, c: '도윤', s: '웃은' }, { id: 2, c: '도윤', s: '미소' }])
    p = { ...p, picks: p.picks!.map((x) => ({ ...x, exported: { path: `f/도윤_${x.situation}.png`, at: 1 } })) }
    p = patchPick(p, 1, { situation: '웃음' })
    const plan = planSortExport(p, { existing: ['f/도윤_웃은.png', 'f/도윤_미소.png'] })
    expect(plan.entries.map((e) => [e.path, e.own, e.previous])).toEqual([
      ['f/도윤_웃음.png', false, 'f/도윤_웃은.png'],
      ['f/도윤_미소.png', true, undefined]
    ])
    // 기기에 없거나(지워짐) ZIP으로만 낸 경로는 지난 파일로 보지 않는다
    expect(planSortExport(p, { existing: ['f/도윤_미소.png'] }).entries[0].previous).toBeUndefined()
    const zipped = { ...p, picks: p.picks!.map((x) => (x.id === 1 ? { ...x, exported: { path: 'f/도윤_웃은.png', at: 1, zip: true as const } } : x)) }
    expect(planSortExport(zipped, { existing: ['f/도윤_웃은.png'] }).entries[0].previous).toBeUndefined()
    // 다른 그림이 이번에 그 경로를 쓰면 지우지 않는다
    const swapped = patchPick(patchPick(p, 1, { situation: '미소' }), 2, { situation: '웃은' })
    const both = planSortExport(swapped, { existing: ['f/도윤_웃은.png', 'f/도윤_미소.png'] })
    expect(both.entries.every((e) => e.previous === undefined || !both.entries.some((x) => x.path === e.previous))).toBe(true)
  })
})

describe('sort export run', () => {
  const blobs: Record<number, Blob> = {}
  async function addHistory(id: number, mime: string): Promise<void> {
    const { history } = await getStorage()
    blobs[id] = new Blob([new Uint8Array(id === 2 ? [0xff, 0xd8, 0xff, 1, 2, 3, 4, 5] : [0x89, 0x50, 0x4e, 0x47, id])], { type: mime })
    await history.add({ id, ts: id, thumb: '', width: 832, height: 1216, seed: id, model: 'm', kind: 't2i', prompt: '', negative: '', mime }, blobs[id])
  }
  const project = (id: string): Project => useProjects.getState().projects.find((p) => p.id === id)!
  const run = (id: string, removePrevious = false) =>
    runSortExport(project(id), { target: 'gallery', folder: '정리', removePrevious }, { signal: new AbortController().signal, onProgress: () => {} })

  beforeEach(async () => {
    gallery.clear()
    deleted.length = 0
    converted.length = 0
    sinks.length = 0
    unsupported = null
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    useProjects.setState({ projects: [], activeId: null, presets: [] })
  })

  function setup(): string {
    const s = useProjects.getState()
    const id = s.create('정리', {}, 'sort')
    s.addPicks(id, [{ id: 1, source: 'history', mime: 'image/png' }, { id: 2, source: 'file', mime: 'image/jpeg', fileName: 'a.jpg' }])
    s.patchPick(id, 1, { character: '도윤', situation: '웃은', mark: 'kept' })
    s.patchPick(id, 2, { character: '도윤', situation: '교실', mark: 'kept' })
    return id
  }

  it('saves the original bytes and format without a preset (a JPG stays a JPG)', async () => {
    await addHistory(1, 'image/png')
    await addHistory(2, 'image/jpeg')
    const id = setup()
    const r = await run(id)
    expect(r).toMatchObject({ saved: 2, failed: 0 })
    expect(converted).toEqual([])
    expect(gallery.get('정리/도윤_교실.jpg')).toEqual({ path: '정리/도윤_교실.jpg', type: 'image/jpeg', bytes: blobs[2].size })
    expect(gallery.get('정리/도윤_웃은.png')?.bytes).toBe(blobs[1].size)
  })

  it('converts every picture with the chosen preset', async () => {
    await addHistory(1, 'image/png')
    await addHistory(2, 'image/jpeg')
    const id = setup()
    const presetId = useProjects.getState().savePreset({ name: '채팅', format: 'webp', maxWidth: 512 })
    useProjects.getState().patch(id, { sortExportPresetId: presetId })
    const r = await run(id)
    expect(r).toMatchObject({ saved: 2, failed: 0 })
    expect(converted).toEqual(['webp', 'webp'])
    expect([...gallery.values()].map((g) => [g.path, g.type])).toEqual([
      ['정리/도윤_웃은.webp', 'image/webp'],
      ['정리/도윤_교실.webp', 'image/webp']
    ])
  })

  it('the R2 upload preset does not change gallery or ZIP files (they keep the originals)', async () => {
    await addHistory(1, 'image/png')
    await addHistory(2, 'image/jpeg')
    const id = setup()
    // R2 화면에서 고른 채팅용 WebP
    const r2 = useProjects.getState().savePreset({ name: '채팅', format: 'webp', maxWidth: 512 })
    useProjects.getState().patch(id, { convertPresetId: r2 })
    expect(sortExportPreset(project(id), useProjects.getState().presets)).toBeNull()
    expect(sortExportExt(project(id), useProjects.getState().presets)).toEqual({})
    const r = await run(id)
    expect(r).toMatchObject({ saved: 2, failed: 0 })
    expect(converted).toEqual([])
    expect([...gallery.values()].map((g) => [g.path, g.type]).sort()).toEqual([
      ['정리/도윤_교실.jpg', 'image/jpeg'],
      ['정리/도윤_웃은.png', 'image/png']
    ])
    // 지운 프리셋은 두 칸 모두에서 풀린다
    const own = useProjects.getState().savePreset({ name: '작게', format: 'jpeg' })
    useProjects.getState().patch(id, { sortExportPresetId: own })
    useProjects.getState().removePreset(own)
    useProjects.getState().removePreset(r2)
    expect(project(id)).toMatchObject({ sortExportPresetId: null, convertPresetId: null })
  })

  it('ZIP: keeps a JPG as JPG, and names a file by the format the device could really make', async () => {
    await addHistory(1, 'image/png')
    await addHistory(2, 'image/jpeg')
    const id = setup()
    const zip = async (): Promise<string[]> => {
      const r = await runSortExport(project(id), { target: 'zip', folder: '정리' }, { signal: new AbortController().signal, onProgress: () => {} })
      expect(r).toMatchObject({ saved: 2, failed: 0 })
      const z = await ZipReader.open(bytesSource(sinks[sinks.length - 1].bytes()))
      return [...z.entries.keys()].sort()
    }
    expect(await zip()).toEqual(['정리/도윤_교실.jpg', '정리/도윤_웃은.png'])
    unsupported = 'webp'
    const presetId = useProjects.getState().savePreset({ name: '채팅', format: 'webp' })
    useProjects.getState().patch(id, { sortExportPresetId: presetId })
    expect(await zip()).toEqual(['정리/도윤_교실.png', '정리/도윤_웃은.png'])
    expect(project(id).picks!.map((x) => x.exported)).toMatchObject([
      { path: '정리/도윤_웃은.png', zip: true },
      { path: '정리/도윤_교실.png', zip: true }
    ])
  })

  it('after a rename, keeps the last file unless asked, and then removes only it after the new file is written', async () => {
    await addHistory(1, 'image/png')
    await addHistory(2, 'image/jpeg')
    const id = setup()
    await run(id)
    useProjects.getState().patchPick(id, 1, { situation: '웃음' })
    const kept = await run(id)
    expect(kept.saved).toBe(2)
    expect(kept.warnings.some((w) => w.includes('지난 파일이 갤러리에 남아 있습니다'))).toBe(true)
    expect(deleted).toEqual([])
    expect(gallery.has('정리/도윤_웃은.png')).toBe(true)
    // 기록은 새 경로로 — 그래서 남긴 옛 파일은 다음부터 지울 수 없다 (이번에 고르게 알린다)
    useProjects.getState().patchPick(id, 1, { situation: '미소' })
    const removed = await run(id, true)
    expect(removed.warnings).toContain('이름·형식이 바뀐 1장의 지난 파일을 지웠습니다')
    expect(deleted).toEqual(['정리/도윤_웃음.png'])
    expect([...gallery.values()].map((g) => g.path).sort()).toEqual(['정리/도윤_교실.jpg', '정리/도윤_미소.png', '정리/도윤_웃은.png'])
    expect(project(id).picks!.find((x) => x.id === 1)!.exported?.path).toBe('정리/도윤_미소.png')
  })

  it('a ZIP export in between keeps the gallery record (own file rewritten, renamed file still found)', async () => {
    await addHistory(1, 'image/png')
    await addHistory(2, 'image/jpeg')
    const id = setup()
    await run(id)
    const zip = await runSortExport(project(id), { target: 'zip', folder: '정리' }, { signal: new AbortController().signal, onProgress: () => {} })
    expect(zip).toMatchObject({ saved: 2, failed: 0 })
    // 갤러리 기록이 그대로 — ZIP 안 경로로 덮지 않는다
    expect(project(id).picks!.map((x) => x.exported)).toMatchObject([{ path: '정리/도윤_웃은.png' }, { path: '정리/도윤_교실.jpg' }])
    expect(project(id).picks!.some((x) => x.exported?.zip)).toBe(false)
    // 이름을 안 바꿨으면 제 파일을 새로 쓴다 (_2 없이)
    const again = await buildSortPlan(project(id), '정리', 'gallery')
    expect(again.entries.map((e) => [e.path, e.own, e.renamed])).toEqual([
      ['정리/도윤_웃은.png', true, false],
      ['정리/도윤_교실.jpg', true, false]
    ])
    // 이름을 고치면 지난 갤러리 파일을 알아보고, 고르면 새 파일을 쓴 뒤 지운다
    useProjects.getState().patchPick(id, 1, { situation: '웃음' })
    const renamed = await buildSortPlan(project(id), '정리', 'gallery')
    expect(renamed.entries[0]).toMatchObject({ path: '정리/도윤_웃음.png', previous: '정리/도윤_웃은.png' })
    await run(id, true)
    expect(deleted).toEqual(['정리/도윤_웃은.png'])
    expect([...gallery.values()].map((g) => g.path).sort()).toEqual(['정리/도윤_교실.jpg', '정리/도윤_웃음.png'])
  })
})
