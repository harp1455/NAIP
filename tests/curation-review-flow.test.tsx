/**
 * 선별 — 여러 장 표시 바꾸기의 되돌리기(채택 칸·코드까지 그대로), 채택 목표를 넘길 때 묻기,
 * 빠른 선별에서 목표를 채우면 채택 자리가 "다음 조합"이 되고, 다 골랐다는 알림은 그림 위에 (아래 패널이 커지지 않게)
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { ReviewView } from '../src/components/project/CurationSheet'
import { addImage, adoptedAfter, emptyItem, markImages, overTargetQuestion, setMarks, setSlotCodes, undoMarks } from '../src/project/curation'
import { expandMatrix } from '../src/project/matrix'
import { createProject } from '../src/project/model'
import { projectKeptImageIds, useProjects } from '../src/project/store'
import type { AssetItem, Project } from '../src/project/types'

function item(n: number): AssetItem {
  let it = emptyItem('k')
  for (let id = 1; id <= n; id++) it = addImage(it, { id, ts: id }, { fromQueue: false })
  return it
}
const slots = (it: AssetItem): Record<number, number | undefined> => Object.fromEntries(it.images.map((i) => [i.id, i.slot]))

describe('marking several pictures at once', () => {
  it('can be undone, and re-adopted pictures get back their own slots (so codes stay with them)', () => {
    let it = setMarks(item(4), [2], 'adopted')
    it = setMarks(it, [1], 'adopted')
    it = setSlotCodes(it, { 1: 'A001', 2: 'A002' })
    expect(slots(it)).toEqual({ 1: 2, 2: 1, 3: undefined, 4: undefined })
    // 보류를 누르려다 탈락 — 채택 두 장의 칸이 풀린다
    const r = markImages(it, [1, 2, 3], 'rejected')
    expect(r.item.images.map((i) => i.mark)).toEqual(['rejected', 'rejected', 'rejected', 'unreviewed'])
    expect(r.undo.changes).toEqual([
      { id: 1, from: 'adopted', to: 'rejected', slot: 2, version: 1 },
      { id: 2, from: 'adopted', to: 'rejected', slot: 1, version: 1 },
      { id: 3, from: 'unreviewed', to: 'rejected' }
    ])
    const back = undoMarks(r.item, r.undo)
    expect(back.images.map((i) => i.mark)).toEqual(['adopted', 'adopted', 'unreviewed', 'unreviewed'])
    // 고른 순서대로 칸을 다시 주면 1번이 1칸(A001)을 가져간다 — 그때의 칸으로
    expect(slots(back)).toEqual({ 1: 2, 2: 1, 3: undefined, 4: undefined })
    expect(back.codes).toEqual({ 1: 'A001', 2: 'A002' })
  })

  it('does not take a slot another picture got in the meantime', () => {
    let it = setMarks(item(3), [1], 'adopted')
    const r = markImages(it, [1], 'hold')
    it = setMarks(r.item, [3], 'adopted')
    expect(slots(it)[3]).toBe(1)
    const back = undoMarks(it, r.undo)
    expect(slots(back)).toEqual({ 1: 2, 2: undefined, 3: 1 })
  })

  it('keeps pictures rejected this way for the undo window, and records nothing when nothing changes', () => {
    useProjects.setState({ projects: [], activeId: null, presets: [] })
    const s = useProjects.getState()
    const id = s.create('봄')
    s.addCharacter(id, { name: '민지' })
    const key = expandMatrix(useProjects.getState().projects[0]).combos[0].key
    s.addImage(id, key, { id: 901, ts: 1 }, { fromQueue: false })
    s.addImage(id, key, { id: 902, ts: 2 }, { fromQueue: false })
    const undo = s.markImages(id, key, [901, 902], 'rejected')
    expect(undo?.changes).toHaveLength(2)
    expect([...projectKeptImageIds()]).toEqual(expect.arrayContaining([901, 902]))
    expect(s.markImages(id, key, [901], 'rejected')).toBeNull()
    s.undoMarks(id, [undo!])
    expect(useProjects.getState().projects[0].items[key].images.map((i) => i.mark)).toEqual(['unreviewed', 'unreviewed'])
  })
})

describe('adopting past the target', () => {
  it('asks only when the adoption goes over the target', () => {
    const it = setMarks(item(3), [1], 'adopted')
    expect(adoptedAfter(it, [2])).toBe(2)
    expect(adoptedAfter(it, [1])).toBe(1)
    expect(overTargetQuestion(it, [1], 1)).toBeNull()
    expect(overTargetQuestion(it, [2], 2)).toBeNull()
    expect(overTargetQuestion(it, [2], 1)).toContain('채택 목표 1장을 넘겨 2장을 채택할까요?')
    expect(overTargetQuestion(it, [2, 3], 2)).toContain('3장을 채택')
  })
})

describe('quick review once the target is met', () => {
  function setup(): { p: Project; key: string } {
    const base = createProject('봄', {}, 1)
    const p0: Project = { ...base, characters: [{ id: 'c1', name: '민지', libraryId: null, vibeIds: [], refIds: [] }] }
    const key = expandMatrix(p0).combos[0].key
    return { p: { ...p0, items: { [key]: setMarks(item(3), [1], 'adopted') } }, key }
  }
  const render = (p: Project, key: string, start: number, next = true): string =>
    renderToStaticMarkup(
      <ReviewView
        project={p}
        itemKey={key}
        label="민지"
        images={p.items[key].images}
        start={start}
        quick
        target={1}
        sequential
        next={next ? { key: 'x', label: '민지 · 울음', left: 2 } : undefined}
        onNext={() => {}}
        onClose={() => {}}
      />
    )

  it('turns the adopt button into "next combination" on the adopted picture', () => {
    const { p, key } = setup()
    const html = render(p, key, 0)
    expect(html).toContain('다음 조합')
    expect(html).not.toContain('채택</button>')
    // 다른 그림에서는 채택 (누르면 목표를 넘기는지 묻는다)
    expect(render(p, key, 1)).toMatch(/채택<\/button>/)
    // 선별하기의 마지막 조합이면 마치기
    expect(render(p, key, 0, false)).toContain('마치기')
  })

  it('shows the "done" notice over the picture and folds description and the rest into a pull-up panel', () => {
    const { p, key } = setup()
    const html = render(p, key, 0)
    const notice = html.indexOf('채택 목표를 채웠습니다')
    const bottom = html.indexOf('safe-bottom')
    expect(notice).toBeGreaterThan(0)
    expect(notice).toBeLessThan(bottom)
    expect(html).toContain('aria-label="더보기 열기"')
    // 설명 칸은 접힌 패널 안 (닫혀 있으면 inert)
    const panel = html.indexOf('inert')
    expect(panel).toBeGreaterThan(bottom)
    expect(html.indexOf('aria-label="설명"')).toBeGreaterThan(panel)
  })
})

beforeEach(() => useProjects.setState({ projects: [], activeId: null, presets: [] }))
