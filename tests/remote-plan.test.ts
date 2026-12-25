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

import { addImage, emptyItem, setMarks, setSlotCodes } from '../src/project/curation'
import { expandMatrix } from '../src/project/matrix'
import { createProject, normalizeProject } from '../src/project/model'
import { DEFAULT_PROTOCOL, protocolItems, urlPattern } from '../src/project/protocol'
import {
  classifyEntries,
  commonPrefix,
  generateRemoteEntries,
  genPathsOf,
  legacyGenPaths,
  sortRemoteEntries,
  sourceSig,
  type UploadEntry
} from '../src/project/remote-plan'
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

  it('cleans names put into the key — a "/" in a situation or name does not make a folder, ?#%& become _', () => {
    const base = project([[1, '도윤😀', '웃음/기쁨'], [2, 'Q&A?', 'smile#']])
    const p = { ...base, sortRemote: { pathTemplate: '{character}/{code}_{situation}', folders: {} } }
    const plan = sortRemoteEntries(p, [webp], 'cast/')
    expect(plan.entries.map((e) => e.key)).toEqual(['cast/도윤😀/01_웃음_기쁨.webp', 'cast/Q_A_/01_smile.webp'])
    // 프로토콜이 주소에서 찾는 폴더도 같은 것
    expect(plan.entries.map((e) => e.info?.folder)).toEqual(['도윤😀', 'Q_A_'])
    expect(plan.entries[0].info?.situation).toBe('웃음/기쁨')
    // 어떤 글자가 %로 바뀌는지 말한다 (Q_A_는 이제 영문뿐)
    expect(plan.warnings[0]).toContain('1장의 주소에 한글·이모지 같은 글자가 있어 %로 바뀝니다')
    const odd = sortRemoteEntries({ ...p, sortRemote: { pathTemplate: '{character}/{code} ({situation})', folders: {} } }, [webp], '')
    expect(odd.warnings[0]).toContain("2장의 주소에 한글·이모지·공백·'('·')' 같은 글자가")
    // 폴더 이름 표에 일부러 적은 하위 폴더는 둔다
    const nested = { ...p, sortRemote: { pathTemplate: '{character}/{code}', folders: { '도윤😀': 'chars/GM?' } } }
    expect(sortRemoteEntries(nested, [webp], '').entries[0].key).toBe('chars/GM_/01.webp')
  })
})

/** 생성해서 고르기 — 민지(슬러그 minji) × 표정 웃음, 목표 2장에 두 장 채택 (칸 1·2) */
function generated(): Project {
  const p = createProject('봄', {}, 1)
  p.id = 'G'
  p.characters = [{ id: 'A', libraryId: null, name: '민지', slug: 'minji', vibeIds: [], refIds: [] }]
  p.axes = [{ id: 'e', kind: 'expression', name: '표정', target: 'character', values: [{ id: 's', label: '웃음', prompt: 'smile' }] }]
  p.defaults = { count: 2, target: 2 }
  const key = expandMatrix(p).combos[0].key
  let item = emptyItem(key)
  for (const id of [11, 12]) item = addImage(item, { id, ts: id, mime: 'image/png' }, { fromQueue: false })
  p.items[key] = setMarks(item, [11, 12], 'adopted')
  return p
}

describe('source signature', () => {
  it('does not change for presets saved before the downscale switch (no mass re-upload), and changes when it is on', () => {
    const e = { imageId: 1, convert: { ...webp, maxBytes: 500 * 1024 }, strip: false }
    expect(sourceSig(e)).toBe('1|webp,1024,,512000,0.9,,')
    expect(sourceSig({ ...e, convert: { ...e.convert, allowDownscale: false } })).toBe(sourceSig(e))
    expect(sourceSig({ ...e, convert: { ...e.convert, allowDownscale: true } })).toBe('1|webp,1024,,512000,0.9,,,down')
  })
})

describe('generate mode remote plan', () => {
  it('keys are {project}/{character}/{code} by default — one adoption change does not shift the other picture to another address', () => {
    let p = generated()
    const first = generateRemoteEntries(p, [], 'cast/')
    expect(first.entries.map((e) => [e.imageId, e.key])).toEqual([
      [11, 'cast/봄/minji/A001.png'],
      [12, 'cast/봄/minji/A002.png']
    ])
    // 올리면 코드를 저장한다 (R2Target.upload → setCodes)
    const key = Object.keys(p.items)[0]
    p = { ...p, items: { [key]: setSlotCodes(p.items[key], Object.fromEntries(first.newCodes.map((c) => [c.slot, c.code]))) } }
    // 첫 그림을 탈락시켜도 둘째 그림의 주소는 그대로 (전에는 {index}가 밀려 …_01로 갔다)
    p = { ...p, items: { [key]: setMarks(p.items[key], [11], 'rejected') } }
    expect(generateRemoteEntries(p, [], 'cast/').entries.map((e) => [e.imageId, e.key])).toEqual([[12, 'cast/봄/minji/A002.png']])
  })

  it('the chat protocol folds the addresses into one format line', () => {
    const plan = generateRemoteEntries({ ...generated(), slug: 'spring', convertPresetId: 'w' }, [webp], 'cast/')
    expect(plan.entries.map((e) => e.key)).toEqual(['cast/spring/minji/A001.webp', 'cast/spring/minji/A002.webp'])
    expect(urlPattern(protocolItems(plan.entries, 'https://img.example.com'), 'https://img.example.com')?.text).toBe(
      'https://img.example.com/cast/spring/minji/{code}.webp'
    )
  })

  it('another project with the same character does not land on the same keys (codes restart at A001 per project)', () => {
    const a = generateRemoteEntries({ ...generated(), slug: 'spring' }, [], 'cast/')
    const b = generateRemoteEntries({ ...generated(), id: 'H', name: '여름', slug: 'summer' }, [], 'cast/')
    expect(b.entries.map((e) => e.key)).toEqual(['cast/summer/minji/A001.png', 'cast/summer/minji/A002.png'])
    expect(a.entries.some((x) => b.entries.some((y) => y.key === x.key))).toBe(false)
  })

  it('the old rule (export naming) is still there', () => {
    const p = { ...generated(), remote: { profileId: null, policy: 'skip' as const, genPaths: 'export' as const } }
    expect(generateRemoteEntries(p, [], '').entries.map((e) => e.key)).toEqual(['봄/minji/minji_웃음_01.png', '봄/minji/minji_웃음_02.png'])
  })

  it('a project saved before the address rule keeps the addresses it uploaded with (no silent re-upload to new keys)', () => {
    // 0.18.0까지 저장한 프로젝트 — remote가 없거나 genPaths 없이 있다
    const { remote: _, ...saved } = JSON.parse(JSON.stringify(generated())) as Project
    const old = normalizeProject(saved)
    expect(old.remote).toBeUndefined()
    expect(genPathsOf(old)).toBe('export')
    expect(generateRemoteEntries(old, [], 'cast/').entries.map((e) => e.key)).toEqual(['cast/봄/minji/minji_웃음_01.png', 'cast/봄/minji/minji_웃음_02.png'])
    const touched = normalizeProject({ ...saved, remote: { profileId: 'r1', policy: 'skip' } })
    expect(touched.remote).toEqual({ profileId: 'r1', policy: 'skip' })
    expect(genPathsOf(touched)).toBe('export')
    // 새 프로젝트는 처음부터 캐릭터/코드
    expect(genPathsOf(createProject('새 프로젝트'))).toBe('code')
    expect(genPathsOf(normalizeProject(JSON.parse(JSON.stringify(createProject('새 프로젝트')))))).toBe('code')
  })

  it('an old project gets project/character/code only when nothing says it was uploaded', () => {
    const { remote: _, ...bare } = generated()
    expect(legacyGenPaths(bare, false)).toBe('code')
    // 이 프로젝트의 R2 기록·올리기 작업이 있다
    expect(legacyGenPaths(bare, true)).toBe('export')
    // R2 설정이나 채팅용 글 설정을 바꾼 적이 있다 (0.18.0의 R2 화면에서)
    expect(legacyGenPaths({ ...bare, remote: { profileId: null, policy: 'overwrite' } }, false)).toBe('export')
    expect(legacyGenPaths({ ...bare, protocol: DEFAULT_PROTOCOL }, false)).toBe('export')
  })

  it('code keys use the naming separator for spaces, so the URL gets no %20', () => {
    const p = generated()
    p.name = '봇 이미지 1차'
    p.characters = [{ ...p.characters[0], name: '김 도윤', slug: undefined }]
    expect(generateRemoteEntries(p, [], 'cast/').entries.map((e) => e.key)).toEqual(['cast/봇_이미지_1차/김_도윤/A001.png', 'cast/봇_이미지_1차/김_도윤/A002.png'])
    // 내보내기 이름 규칙의 폴더와 같은 모양 (구분자 -)
    expect(generateRemoteEntries({ ...p, naming: { ...p.naming, separator: '-' } }, [], '').entries[0].key).toBe('봇-이미지-1차/김-도윤/A001.png')
    // 공백 바꾸기를 꺼도 주소에는 공백을 넣지 않는다
    expect(generateRemoteEntries({ ...p, naming: { ...p.naming, replaceSpaces: false } }, [], '').entries[0].key).toBe('봇_이미지_1차/김_도윤/A001.png')
    // 경고는 한글만 (공백 없음)
    expect(generateRemoteEntries(p, [], 'cast/').warnings[0]).toContain('한글 같은 글자가')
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
