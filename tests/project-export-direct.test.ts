/**
 * 휴대폰 갤러리 내보내기에서 변환·메타데이터 지우기가 없으면 원본 파일을 그대로 복사하는지 (그림을 base64로 넘기지 않음),
 * 목록의 prompt 열에 쓸 것을 묶어서 읽는지 (장마다 행 전체를 읽지 않음). 네이티브 플러그인은 가짜 (기기 없음)
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ copied: [] as Record<string, unknown>[], base64: [] as string[], texts: [] as string[] }))

vi.mock('../src/lib/native', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../src/lib/native')>()
  return {
    ...orig,
    isNative: true,
    listSavedImages: vi.fn(async () => []),
    saveImageAt: vi.fn(async (_blob: Blob, folder: string, fileName: string) => {
      calls.base64.push(`${folder}/${fileName}`)
      return { uri: 'content://x', name: fileName, path: `${folder}/${fileName}`, overwritten: false, renamed: false }
    }),
    saveTextAt: vi.fn(async (text: string, _mime: string, folder: string, fileName: string) => {
      calls.texts.push(text)
      return { uri: 'content://t', name: fileName, path: `${folder}/${fileName}`, overwritten: false, renamed: false }
    })
  }
})
vi.mock('../src/storage/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/storage/native')>()),
  NaipStorage: {
    saveFileToGallery: vi.fn(async (o: Record<string, unknown>) => {
      calls.copied.push(o)
      if (String(o.path).startsWith('images/404.')) throw new Error('save failed: 원본 파일이 없습니다')
      if (String(o.path).startsWith('images/409.')) throw Object.assign(new Error('cannot overwrite'), { code: 'OVERWRITE_DENIED' })
      return { uri: 'content://c', name: o.fileName, path: `${String(o.folderPath)}/${String(o.fileName)}`, renamed: false, overwritten: false, bytes: 1234 }
    })
  }
}))
vi.mock('../src/lib/strip', () => ({ stripMetadata: vi.fn(async () => new Blob(['clean'], { type: 'image/png' })) }))

import * as db from '../src/lib/db'
import { expandMatrix, useProjects, type Project } from '../src/project'
import { promptLookup, runExport, type ExportSettings } from '../src/project/save'
import { getStorage, setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'

const project = (id: string): Project => useProjects.getState().projects.find((p) => p.id === id)!
const all: ExportSettings = { target: 'gallery', onlyNotExported: false, renameExported: false }
const run = (id: string) => runExport(project(id), [], all, { signal: new AbortController().signal, onProgress: () => {} })

beforeEach(async () => {
  calls.copied.length = 0
  calls.base64.length = 0
  calls.texts.length = 0
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useProjects.setState({ projects: [], activeId: null, presets: [] })
})

async function setup(name: string, ids: number[]): Promise<string> {
  const s = useProjects.getState()
  const id = s.create(name)
  s.addCharacter(id, { name: '민지' })
  const e = s.addAxis(id, 'expression')!
  s.addValue(id, e, { label: '웃음', prompt: 'smile' })
  const [key] = expandMatrix(project(id)).combos.map((c) => c.key)
  const { history } = await getStorage()
  for (const img of ids) {
    await history.add(
      { id: img, ts: img, thumb: '', width: 8, height: 8, seed: img, model: 'm', kind: 't2i', prompt: `p${img}`, negative: '', mime: 'image/png', sent: { prompt: `sent ${img}`, negative: '', chars: [] } },
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, img % 256])], { type: 'image/png' })
    )
    s.addImage(id, key, { id: img, ts: img, seed: img, width: 8, height: 8, mime: 'image/png' }, { fromQueue: false })
  }
  s.setMarks(id, key, ids, 'adopted')
  return id
}

describe('gallery export of untouched originals on the phone', () => {
  it('copies the original files instead of sending them through the web view', async () => {
    const id = await setup('복사', [11, 12])
    useProjects.getState().patch(id, { manifest: { ...project(id).manifest, columns: ['code', 'path', 'prompt'] } })
    const metas = vi.spyOn(db, 'getMetas')
    const r = await run(id)
    expect(r).toMatchObject({ saved: 2, failed: 0 })
    expect(calls.base64).toEqual([])
    expect(calls.copied.map((c) => [c.path, c.folderPath, c.fileName, c.overwrite])).toEqual([
      ['images/11.png', '복사/민지', '민지_웃음_01.png', false],
      ['images/12.png', '복사/민지', '민지_웃음_02.png', false]
    ])
    // 기록과 목록 파일에는 실제 경로·크기·보낸 프롬프트
    expect(project(id).items[Object.keys(project(id).items)[0]].images.map((i) => [i.exported?.path, i.exported?.bytes])).toEqual([
      ['복사/민지/민지_웃음_01.png', 1234],
      ['복사/민지/민지_웃음_02.png', 1234]
    ])
    expect(calls.texts[0]).toContain('sent 11')
    // 장마다 행 전체(설정 원본 등)를 읽지 않는다
    expect(metas).not.toHaveBeenCalled()
    metas.mockRestore()
  })

  it('still converts through the web view when the metadata must be removed', async () => {
    const id = await setup('지우기', [21])
    useProjects.getState().patch(id, { exportStripMeta: true })
    const r = await run(id)
    expect(r).toMatchObject({ saved: 1, failed: 0 })
    expect(calls.copied).toEqual([])
    expect(calls.base64).toEqual(['지우기/민지/민지_웃음_01.png'])
  })

  it('counts a missing original and an overwrite refusal as failures and goes on', async () => {
    const id = await setup('실패', [404, 409, 31])
    const r = await run(id)
    expect(r).toMatchObject({ saved: 1, failed: 2 })
    expect(r.errors).toEqual([
      '실패/민지/민지_웃음_01.png: 원본을 찾을 수 없습니다 (히스토리에서 지워짐)',
      '실패/민지/민지_웃음_02.png: 덮어쓸 수 없습니다 — 같은 이름의 파일이 다른 앱(또는 앱을 다시 설치하기 전)의 것입니다'
    ])
  })
})

describe('prompt lookup for the manifest', () => {
  it('reads the prompts in chunks in export order', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => i + 1)
    const load = vi.fn(async (part: number[]) => part.filter((i) => i % 7).map((i) => ({ id: i, prompt: `p${i}`, mime: 'image/png' })))
    const promptOf = promptLookup(ids, load)
    for (const i of ids) expect((await promptOf(i))?.prompt ?? null).toBe(i % 7 ? `p${i}` : null)
    expect(load.mock.calls.map((c) => c[0].length)).toEqual([100, 100, 50])
  })
})
