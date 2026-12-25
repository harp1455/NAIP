/**
 * "뽑아 둔 그림 정리" 내보내기 실행(runSortExport) — 계획만이 아니라 실제로 원본을 읽어 갤러리·ZIP에 쓰는 부분.
 * 원본 읽기·갤러리 저장·파일 만들기·메타데이터 지우기는 가짜로 둔다.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const io = vi.hoisted(() => ({
  blobs: new Map<number, Blob>(),
  saved: [] as { folder: string; name: string; bytes: string }[],
  failName: '' as string,
  stripped: 0,
  zip: null as Uint8Array[] | null,
  closed: false,
  onSave: null as null | (() => void)
}))

vi.mock('../src/lib/db', async (orig) => ({
  ...(await orig<typeof import('../src/lib/db')>()),
  getBlob: vi.fn(async (id: number) => io.blobs.get(id) ?? null)
}))
vi.mock('../src/lib/native', async (orig) => ({
  ...(await orig<typeof import('../src/lib/native')>()),
  listSavedImages: vi.fn(async () => []),
  saveImageAt: vi.fn(async (blob: Blob, folder: string, name: string) => {
    if (name === io.failName) throw new Error('저장 공간 부족')
    io.saved.push({ folder, name, bytes: await blob.text() })
    io.onSave?.()
    return { path: `${folder}/${name}`, name, renamed: false }
  })
}))
vi.mock('../src/lib/strip', () => ({
  stripMetadata: vi.fn(async () => {
    io.stripped++
    return new Blob(['clean'], { type: 'image/png' })
  })
}))
vi.mock('../src/backup/files', () => ({
  createFile: vi.fn(async (name: string) => {
    io.zip = []
    return {
      name,
      write: async (chunk: Uint8Array) => void io.zip!.push(chunk.slice()),
      close: async () => void (io.closed = true),
      abort: async () => void (io.zip = null)
    }
  })
}))

import { createProject } from '../src/project/model'
import { addPicks, patchPick, projectPicks } from '../src/project/sort'
import { runSortExport } from '../src/project/sort-save'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { readAllEntries } from './helpers/zip-craft'

function project(list: { id: number; c: string; s: string }[], extra: Partial<Project> = {}): Project {
  let p = { ...createProject('정리', {}, 1000, 'sort'), ...extra }
  p = addPicks(p, list.map((l) => ({ id: l.id, source: 'history' as const })), 2000).project
  for (const l of list) p = patchPick(p, l.id, { mark: 'kept', character: l.c, situation: l.s })
  useProjects.setState({ projects: [p], activeId: p.id })
  return p
}

const exported = (id: string): Record<number, string | undefined> =>
  Object.fromEntries(projectPicks(useProjects.getState().projects.find((p) => p.id === id)!).map((x) => [x.id, x.exported?.path]))

const run = (p: Project, target: 'gallery' | 'zip', signal = new AbortController().signal) =>
  runSortExport(p, { target, folder: '정리' }, { signal, onProgress: () => {} })

beforeEach(() => {
  io.blobs = new Map([
    [1, new Blob(['png-1'], { type: 'image/png' })],
    [2, new Blob(['png-2'], { type: 'image/png' })],
    [3, new Blob(['png-3'], { type: 'image/png' })]
  ])
  io.saved = []
  io.failName = ''
  io.stripped = 0
  io.zip = null
  io.closed = false
  io.onSave = null
})

describe('갤러리로 내보내기', () => {
  it('PNG 원본을 그대로 "캐릭터_상황.png"로 저장하고 장마다 내보냄으로 적는다', async () => {
    const p = project([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '도윤', s: '화남' }])
    const r = await run(p, 'gallery')
    expect(r).toMatchObject({ saved: 2, failed: 0, cancelled: false, where: 'Pictures/NAIP/정리' })
    expect(io.saved).toEqual([
      { folder: '정리', name: '유나_웃음.png', bytes: 'png-1' },
      { folder: '정리', name: '도윤_화남.png', bytes: 'png-2' }
    ])
    expect(exported(p.id)).toEqual({ 1: '정리/유나_웃음.png', 2: '정리/도윤_화남.png' })
  })

  it('중간 한 장이 실패해도 나머지를 이어 쓰고, 저장된 장만 내보냄으로 적는다', async () => {
    const p = project([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '도윤', s: '화남' }, { id: 3, c: '유나', s: '울음' }])
    io.failName = '도윤_화남.png'
    io.blobs.delete(3)
    const r = await run(p, 'gallery')
    expect(r.saved).toBe(1)
    expect(r.failed).toBe(2)
    expect(r.errors.join('\n')).toContain('저장 공간 부족')
    expect(r.errors.join('\n')).toContain('원본을 찾을 수 없습니다')
    expect(exported(p.id)).toEqual({ 1: '정리/유나_웃음.png', 2: undefined, 3: undefined })
  })

  it('메타데이터 지우기를 켜면 모든 장을 지운 PNG로 저장한다', async () => {
    const p = project([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '도윤', s: '화남' }], { exportStripMeta: true })
    await run(p, 'gallery')
    expect(io.stripped).toBe(2)
    expect(io.saved.map((s) => s.bytes)).toEqual(['clean', 'clean'])
  })

  it('취소하면 다음 장부터 멈추고, 이미 저장한 장은 내보냄으로 남는다 (다시 내보낼 때 _2가 생기지 않게)', async () => {
    const p = project([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '도윤', s: '화남' }])
    const ac = new AbortController()
    io.onSave = () => ac.abort()
    const r = await run(p, 'gallery', ac.signal)
    expect(r).toMatchObject({ saved: 1, cancelled: true })
    expect(io.saved).toHaveLength(1)
    expect(exported(p.id)[1]).toBe('정리/유나_웃음.png')
  })
})

describe('ZIP으로 내보내기', () => {
  it('폴더 안에 원본 바이트 그대로 담는다', async () => {
    const p = project([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '도윤', s: '화남' }])
    const r = await run(p, 'zip')
    expect(r).toMatchObject({ saved: 2, failed: 0, cancelled: false, where: '정리.zip' })
    expect(io.saved).toHaveLength(0)
    const bytes = new Uint8Array(io.zip!.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of io.zip!) {
      bytes.set(c, at)
      at += c.length
    }
    const entries = await readAllEntries(bytes)
    const text = (k: string): string => new TextDecoder().decode(entries.get(k))
    expect([...entries.keys()].sort()).toEqual(['정리/도윤_화남.png', '정리/유나_웃음.png'])
    expect(text('정리/유나_웃음.png')).toBe('png-1')
    // 다 쓴 뒤에 장마다 내보냄(ZIP)으로 적는다 — 다시 내보낼 때 이미 내보낸 그림으로 보이게
    expect(io.closed).toBe(true)
    const marks = projectPicks(useProjects.getState().projects.find((x) => x.id === p.id)!).map((x) => [x.id, x.exported?.path, x.exported?.zip])
    expect(marks).toEqual([
      [1, '정리/유나_웃음.png', true],
      [2, '정리/도윤_화남.png', true]
    ])
  })

  it('쓰는 도중 취소하면 아무것도 내보내지 않은 것으로 (저장 0장)', async () => {
    const p = project([{ id: 1, c: '유나', s: '웃음' }, { id: 2, c: '도윤', s: '화남' }])
    const ac = new AbortController()
    const blob1 = io.blobs.get(1)!
    io.blobs.set(1, { ...blob1, type: 'image/png', arrayBuffer: async () => (ac.abort(), blob1.arrayBuffer()) } as unknown as Blob)
    const r = await run(p, 'zip', ac.signal)
    expect(r).toMatchObject({ saved: 0, cancelled: true })
    expect(exported(p.id)).toEqual({ 1: undefined, 2: undefined })
  })
})
