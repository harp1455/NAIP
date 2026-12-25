/**
 * 생성해서 고르기의 ZIP 내보내기 기록 — ZIP으로만 받은 그림은 기기(갤러리)에 파일이 없다.
 * 갤러리 "아직 안 내보낸 것만"에 들어가고, 내보내기 완료로 치지 않으며, 같은 경로의 기기 파일을 제 것으로 알고 덮어쓰지 않는다
 */
import { describe, expect, it } from 'vitest'
import { addImage, emptyItem, forgetExportedPath, itemStatus, markExported, setMarks } from '../src/project/curation'
import { exportCandidates, planExport, previousExportPath } from '../src/project/export'
import { unexportedAdopted } from '../src/project/guide'
import { expandMatrix } from '../src/project/matrix'
import { createProject } from '../src/project/model'
import type { Project } from '../src/project/types'

function project(): { p: Project; key: string } {
  const base = createProject('봄', {}, 1)
  const p: Project = {
    ...base,
    characters: [{ id: 'c1', name: '민지', libraryId: null, vibeIds: [], refIds: [] }],
    naming: { ...base.naming, rootFolder: '봄', folderMode: 'flat', fileTemplate: '{character}' }
  }
  const key = expandMatrix(p).combos[0].key
  let item = addImage(emptyItem(key), { id: 1, ts: 1, mime: 'image/png' }, { fromQueue: false })
  item = setMarks(item, [1], 'adopted')
  return { p: { ...p, items: { [key]: item } }, key }
}

describe('ZIP-only export records', () => {
  it('are marked zip and do not count as exported to the device', () => {
    const { p, key } = project()
    const item = markExported(p.items[key], 1, '봄/민지.png', 5, 10, true)
    expect(item.images[0].exported).toEqual({ path: '봄/민지.png', at: 5, bytes: 10, zip: true })
    // 칸 경로는 기기 기록만
    expect(item.slotPaths).toBeUndefined()
    expect(itemStatus(item, 1)).toBe('adopted')
    const q: Project = { ...p, items: { [key]: item } }
    expect(unexportedAdopted(q, expandMatrix(q).combos)).toBe(1)
    // 갤러리 "아직 안 내보낸 것만"에는 들어가고, 다음 ZIP의 "아직 안 내보낸 것만"에서는 빠진다
    expect(exportCandidates(q, { onlyNotExported: true, device: true })).toHaveLength(1)
    expect(exportCandidates(q, { onlyNotExported: true })).toHaveLength(0)
    // 갤러리에 저장하면 그때 완료
    const saved = markExported(item, 1, '봄/민지.png', 6)
    expect(saved.images[0].exported?.zip).toBeUndefined()
    expect(itemStatus(saved, 1)).toBe('exported')
  })

  it('a gallery export does not take a same-path device file for its own (no overwrite)', () => {
    const { p, key } = project()
    const q: Project = { ...p, items: { [key]: markExported(p.items[key], 1, '봄/민지.png', 5, undefined, true) } }
    // 기기에 같은 경로의 파일이 없으면 ZIP 때 이름 그대로 (ZIP과 갤러리의 이름이 어긋나지 않게)
    const renamed: Project = { ...p, items: { [key]: markExported(p.items[key], 1, '봄/민지_zip.png', 5, undefined, true) } }
    expect(planExport(renamed, { existing: [], device: true }).entries[0].path).toMatchObject({ path: '봄/민지_zip.png', status: 'ok' })
    // 기기에 같은 경로의 파일이 있다 (다른 프로젝트·복제본의 것일 수 있다) — 덮어쓰지 않고 번호를 붙인다
    const gallery = planExport(q, { existing: ['봄/민지.png'], device: true })
    expect(gallery.entries[0].path.status).toBe('renamed')
    expect(gallery.entries[0].path.path).toBe('봄/민지_2.png')
    expect(previousExportPath(q, key, q.items[key].images[0], true)).toBeUndefined()
    // 다음 ZIP은 지난 ZIP 이름을 그대로 쓴다
    expect(previousExportPath(q, key, q.items[key].images[0])).toBe('봄/민지.png')
    expect(planExport(q, {}).entries[0].path.path).toBe('봄/민지.png')
  })

  it('a ZIP export keeps the gallery record, and gallery cleanups leave ZIP records alone', () => {
    const { p, key } = project()
    const onDevice = markExported(p.items[key], 1, '봄/민지.png', 5)
    expect(onDevice.slotPaths).toEqual({ 1: '봄/민지.png' })
    // 이름을 새로 지은 ZIP — 갤러리 기록(기기 파일을 알아보는 근거)은 그대로
    const zipped = markExported(onDevice, 1, '봄/민지_새.png', 6, undefined, true)
    expect(zipped).toBe(onDevice)
    // 다른 조합의 그림이 기기의 같은 경로를 썼을 때 ZIP 기록은 지우지 않는다
    const zipOnly = markExported(p.items[key], 1, '봄/민지.png', 5, undefined, true)
    expect(forgetExportedPath(zipOnly, '봄/민지.png', 99)).toBe(zipOnly)
    expect(forgetExportedPath(onDevice, '봄/민지.png', 99).images[0].exported).toBeUndefined()
  })
})
