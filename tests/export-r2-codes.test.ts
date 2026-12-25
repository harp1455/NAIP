/**
 * ZIP 내보내기와 R2 올리기가 겹쳐도 이미지 코드가 하나로 — ZIP은 시작할 때 코드를 저장하고, R2 올리기는 그 코드를 이어 쓴다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 내보내기 ZIP은 메모리에 쓴다 (기기의 파일 고르기 대신)
const sinks: { name: string; sink: ReturnType<typeof import('../src/backup/io').memorySink> }[] = []
vi.mock('../src/backup/files', async () => {
  const io = await import('../src/backup/io')
  return {
    createFile: vi.fn(async (name: string) => {
      const sink = io.memorySink()
      sinks.push({ name, sink })
      return { name, ...sink, write: sink.write, close: sink.close, abort: sink.abort }
    })
  }
})

import { setStorageForTests, getStorage } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { bytesSource } from '../src/backup/io'
import { ZipReader } from '../src/backup/zip/reader'
import { expandMatrix, useProjects, type Project } from '../src/project'
import { generateRemoteEntries } from '../src/project/remote-plan'
import { runExport } from '../src/project/save'

const project = (id: string): Project => useProjects.getState().projects.find((p) => p.id === id)!

beforeEach(async () => {
  sinks.length = 0
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useProjects.setState({ projects: [], activeId: null, presets: [] })
})

describe('image codes while a ZIP export and an R2 upload overlap', () => {
  it('saves the ZIP codes first, so an upload started meanwhile gives new pictures the next codes', async () => {
    const s = useProjects.getState()
    const id = s.create('봄')
    s.addCharacter(id, { name: '민지' })
    const e = s.addAxis(id, 'expression')!
    s.addValue(id, e, { label: '웃음', slug: 'smile', prompt: 'smile' })
    s.addValue(id, e, { label: '울음', slug: 'cry', prompt: 'crying' })
    const [smile, cry] = expandMatrix(project(id)).combos.map((c) => c.key)
    const { history } = await getStorage()
    for (const [img, key] of [
      [101, smile],
      [102, cry]
    ] as const) {
      await history.add(
        { id: img, ts: img, thumb: '', width: 832, height: 1216, seed: img, model: 'm', kind: 't2i', prompt: `p${img}`, negative: '', mime: 'image/png' },
        new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, img])], { type: 'image/png' })
      )
      s.addImage(id, key, { id: img, ts: img, seed: img, width: 832, height: 1216, mime: 'image/png' }, { fromQueue: false })
    }
    s.setMarks(id, cry, [102], 'adopted')

    let uploaded = false
    await runExport(project(id), [], { target: 'zip', onlyNotExported: false, renameExported: false }, {
      signal: new AbortController().signal,
      onProgress: () => {
        if (uploaded) return
        uploaded = true
        // 내보내는 동안 웃음도 채택하고 R2 올리기를 누른다 (R2Target.upload와 같이 새 코드를 저장)
        useProjects.getState().setMarks(id, smile, [101], 'adopted')
        const plan = generateRemoteEntries(project(id), [], 'cast/')
        useProjects.getState().setCodes(id, plan.newCodes)
      }
    })
    const zip = await ZipReader.open(bytesSource(sinks[0].sink.bytes()))
    const codesFile = [...zip.entries.keys()].find((k) => k.endsWith('_codes.txt'))!
    expect(new TextDecoder().decode(await zip.read(codesFile))).toContain('A001 | 민지 | 울음')
    const after = project(id)
    expect(after.items[cry].codes).toEqual({ 1: 'A001' })
    expect(after.items[smile].codes).toEqual({ 1: 'A002' })
  })
})
