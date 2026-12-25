/// <reference types="node" />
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
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import { createProject } from '../src/project/model'
import { classifyEntries, commonPrefix, sortRemoteEntries, sourceSig, type UploadEntry } from '../src/project/remote-plan'
import { addPicks, assignPickCodes, patchPick, setPickCode } from '../src/project/sort'
import type { PlatformPreset, Project } from '../src/project/types'
import type { RemoteRecord } from '../src/storage/remote-repo'

const webp: PlatformPreset = { id: 'w', name: 'WebP', format: 'webp', quality: 0.9, maxWidth: 1024 }

function project(rows: [number, string, string][]): Project {
  let p = createProject('헬스장', {}, 1, 'sort')
  p = addPicks(
    p,
    rows.map(([id]) => ({ id, source: 'history' as const, mime: 'image/png' }))
  ).project
  for (const [id, character, situation] of rows) p = patchPick(p, id, { character, situation, mark: 'kept' })
  return assignPickCodes({ ...p, convertPresetId: 'w', sortRemote: { pathTemplate: '{character}/{code}', folders: { 도윤: 'GM' } } })
}

describe('sort mode remote plan', () => {
  it('builds keys from folder names, codes and the preset format', () => {
    const plan = sortRemoteEntries(project([[1, '도윤', '평상시'], [2, '도윤', '미소'], [3, '재혁', '평상시']]), [webp], 'cast/')
    expect(plan.errors).toEqual([])
    expect(plan.entries.map((e) => e.key)).toEqual(['cast/GM/01.webp', 'cast/GM/02.webp', 'cast/재혁/01.webp'])
    expect(plan.entries[0]).toMatchObject({ imageId: 1, mime: 'image/webp', sourceMime: 'image/png', convert: webp, strip: false, ref: 'pick:1', label: '도윤 01 평상시' })
    // 한글 폴더는 주소에서 %로 바뀐다고 알린다
    expect(plan.warnings.join()).toMatch(/재혁\/01\.webp/)
  })

  it('keeps the original format without a preset, or PNG when stripping metadata', () => {
    const p = { ...project([[1, '도윤', '평상시']]), convertPresetId: null }
    expect(sortRemoteEntries(p, [webp], '').entries[0]).toMatchObject({ key: 'GM/01.png', mime: 'image/png', convert: null, strip: false })
    expect(sortRemoteEntries({ ...p, exportStripMeta: true }, [webp], '').entries[0]).toMatchObject({ strip: true, mime: 'image/png' })
  })

  it('blocks two pictures on one address', () => {
    let p = project([[1, '도윤', '평상시'], [2, '도윤', '미소']])
    p = setPickCode(p, 2, '01')
    const plan = sortRemoteEntries(p, [webp], 'cast/')
    expect(plan.errors.join()).toMatch(/같은 주소에 두 장.*cast\/GM\/01\.webp/)
  })

  it('uses every template variable', () => {
    const p = { ...project([[1, '도윤', '평상시']]), sortRemote: { pathTemplate: '{project}/{character}/{situation}_{index}_{code}', folders: {} } }
    expect(sortRemoteEntries(p, [webp], '').entries[0].key).toBe('헬스장/도윤/평상시_1_01.webp')
  })
})

const entry = (key: string, imageId = 1): UploadEntry => ({
  key,
  imageId,
  sourceMime: 'image/png',
  mime: 'image/webp',
  convert: webp,
  strip: false,
  label: key,
  projectId: 'p',
  ref: `pick:${imageId}`
})
const record = (e: UploadEntry, extra: Partial<RemoteRecord> = {}): RemoteRecord => ({
  profileId: 'r',
  key: e.key,
  imageId: e.imageId,
  projectId: 'p',
  ref: e.ref,
  sourceSig: sourceSig(e),
  sha256: 'aa',
  bytes: 1,
  mime: e.mime,
  etag: 'e1',
  uploadedAt: 1,
  checkStatus: null,
  checkedAt: null,
  ...extra
})

describe('classify against records and the remote listing', () => {
  it('tells the seven sync states apart', () => {
    const a = entry('a.webp')
    const b = entry('b.webp')
    const c = entry('c.webp')
    const d = entry('d.webp')
    const gone = entry('e.webp')
    const records = new Map([
      [a.key, record(a)],
      [b.key, record(b, { sourceSig: '999|raw' })],
      [gone.key, record(gone)],
      [d.key, record(d, { etag: 'old' })]
    ])
    const listing = new Map([
      ['a.webp', { key: 'a.webp', size: 1, etag: 'e1', lastModified: 0 }],
      ['b.webp', { key: 'b.webp', size: 1, etag: 'e1', lastModified: 0 }],
      ['c.webp', { key: 'c.webp', size: 1, etag: 'zz', lastModified: 0 }],
      ['d.webp', { key: 'd.webp', size: 1, etag: 'new', lastModified: 0 }]
    ])
    const r = classifyEntries([a, b, c, d, gone, entry('f.webp')], records, listing)
    expect(r.map((x) => x.status)).toEqual(['same', 'local-changed', 'conflict', 'remote-changed', 'remote-deleted', 'new'])
    // 원본도 바뀌고 원격도 바뀌었으면 충돌
    const both = classifyEntries([d], new Map([[d.key, record(d, { etag: 'old', sourceSig: '999|raw' })]]), listing)
    expect(both[0].status).toBe('conflict')
    // 원격 목록을 모르면 기록만 본다
    expect(classifyEntries([a, gone], records, null).map((x) => x.status)).toEqual(['same', 'same'])
  })

  it('marks an address another project uploaded a different picture to', () => {
    const mine = entry('cast/도윤/01.webp', 7)
    const theirs = record(entry('cast/도윤/01.webp', 3), { projectId: 'other' })
    const listing = new Map([[mine.key, { key: mine.key, size: 1, etag: 'e1', lastModified: 0 }]])
    expect(classifyEntries([mine], new Map([[mine.key, theirs]]), listing)[0].status).toBe('other-project')
    // 같은 그림·설정이면 이미 그 파일이다
    expect(classifyEntries([mine], new Map([[mine.key, record(mine, { projectId: 'other' })]]), listing)[0].status).toBe('same')
    // 같은 프로젝트에서 번호를 다시 매긴 것은 로컬 변경 그대로
    expect(classifyEntries([mine], new Map([[mine.key, record(entry(mine.key, 3))]]), listing)[0].status).toBe('local-changed')
  })

  it('finds the folder to list once', () => {
    expect(commonPrefix(['cast/GM/01.webp', 'cast/JH/01.webp'])).toBe('cast/')
    expect(commonPrefix(['cast/GM/01.webp', 'cast/GM/02.webp'])).toBe('cast/GM/')
    expect(commonPrefix(['a.webp', 'cast/b.webp'])).toBe('')
  })
})
