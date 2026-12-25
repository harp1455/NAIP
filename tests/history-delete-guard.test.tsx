/// <reference types="node" />
/**
 * 지우기 전에 무엇이 사라지는지 알리기 — 히스토리 삭제·비우기가 프로젝트의 이름·코드·채택도 지운다는 것,
 * 보관 한도를 낮추면 몇 장이 지워지는지, 프로젝트 삭제의 손실과 되돌리기.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import type { HistoryMeta } from '../src/lib/db'
import { clearHistoryAsk, deleteImagesAsk } from '../src/components/DeleteImagesDialog'
import { HistoryPane } from '../src/components/Panes'
import { restoreDeletedProject } from '../src/components/project/ProjectPane'
import { changeHistoryLimit } from '../src/components/SettingsPane'
import { addImage, deleteProjectQuestion, emptyItem, setMarks } from '../src/project/curation'
import { imageInProjects, projectImageIdSet, projectImageUse, projectLossText } from '../src/project/imageUse'
import { createProject } from '../src/project/model'
import { addPicks, assignPickCodes, patchPick } from '../src/project/sort'
import { keepImagesForUndo, projectKeptImageIds, useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { limitPruneRisk, limitQuestion, useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useToast } from '../src/stores/toast'

function meta(id: number, patch: Partial<HistoryMeta> = {}): HistoryMeta {
  return {
    id,
    ts: id,
    thumb: 'data:image/jpeg;base64,/9j/AAAA',
    width: 832,
    height: 1216,
    seed: id,
    model: 'nai-diffusion-4-5-full',
    kind: 't2i',
    prompt: '1girl',
    negative: '',
    mime: 'image/png',
    unsaved: 1,
    ...patch
  }
}
const png = (): Blob => new Blob([new Uint8Array(4).fill(7)], { type: 'image/png' })

async function fresh(n: number, patch: (i: number) => Partial<HistoryMeta> = () => ({})): Promise<void> {
  const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  for (let i = 1; i <= n; i++) await s.history.add(meta(i, patch(i)), png())
  useSettings.setState({ historyLimit: 0 })
  useProjects.setState({ projects: [], activeId: null })
  await useHistory.getState().init()
}

/** 정리 프로젝트: 1·2를 도윤 평상시·미소로 남기고 코드를 매김, 3은 미선별 */
function sortProject(): Project {
  let p = createProject('정리', {}, 1, 'sort')
  p = addPicks(p, [1, 2, 3].map((id) => ({ id, source: 'history' as const }))).project
  p = patchPick(p, 1, { mark: 'kept', character: '도윤', situation: '평상시' })
  p = patchPick(p, 2, { mark: 'kept', character: '도윤', situation: '미소' })
  return assignPickCodes(p)
}
/** 생성 프로젝트: 조합 하나에 4(채택)·5(탈락) */
function genProject(): Project {
  const p = createProject('도윤 표정', {}, 1)
  let item = addImage(addImage(emptyItem('k'), { id: 4, ts: 4 }), { id: 5, ts: 5 })
  item = setMarks(setMarks(item, [4], 'adopted'), [5], 'rejected')
  return { ...p, items: { k: item } }
}

beforeEach(() => {
  useToast.setState({ text: null, action: null })
})

describe('히스토리 삭제 — 프로젝트에서 함께 빠지는 것', () => {
  it('프로젝트마다 이름 붙인 장·코드·채택을 센다', () => {
    const projects = [sortProject(), genProject()]
    expect(projectImageUse(new Set([1, 2, 3, 4, 5, 9]), projects)).toEqual([
      { name: '정리', images: 3, named: 2, coded: 2, adopted: 0 },
      { name: '도윤 표정', images: 2, named: 0, coded: 0, adopted: 1 }
    ])
    expect(imageInProjects(4, projects)).toBe(true)
    expect(imageInProjects(9, projects)).toBe(false)
  })
  it('확인 글에 프로젝트 이름과 숫자, 코드가 다시 쓰일 수 있다는 것을 적는다', () => {
    const text = projectLossText(projectImageUse(new Set([1, 4]), [sortProject(), genProject()]))!
    expect(text).toContain('「정리」 이름 붙인 1장·코드 1개')
    expect(text).toContain('「도윤 표정」 채택 1장')
    expect(text).toContain('이미지 코드도 함께 사라지고')
    expect(projectLossText([])).toBeNull()
  })
  it('프로젝트 그림이 없으면 예전처럼 확인 한 번, 있으면 남기고 지울 id를 따로', () => {
    const projects = [sortProject(), genProject()]
    expect(deleteImagesAsk([7, 8], '선택한 2장', projects)).toBeNull()
    const q = deleteImagesAsk([1, 4, 7, 8], '선택한 4장', projects)!
    expect(q.keep).toEqual([7, 8])
    expect(q.message).toContain('선택한 4장 중 2장은 프로젝트에 들어 있습니다.')
    expect(q.message).toContain('되돌릴 수 없습니다')
    expect(deleteImagesAsk([2], '이 이미지', projects)!.message).toContain('이 이미지는 프로젝트에 들어 있습니다.')
  })
  it('히스토리 비우기도 프로젝트 그림을 남기는 id를 준다', () => {
    const q = clearHistoryAsk([1, 2, 3, 4, 5, 6, 7], [sortProject(), genProject()])!
    expect(q.keep).toEqual([6, 7])
    expect(q.message).toContain('7장 중 5장은 프로젝트에 들어 있습니다')
    expect(clearHistoryAsk([6, 7], [sortProject()])).toBeNull()
  })
  it('남기고 지우면 프로젝트의 이름·코드가 그대로다', async () => {
    await fresh(4)
    useProjects.setState({ projects: [sortProject()] })
    const q = deleteImagesAsk([1, 2, 4], '선택한 3장')!
    await useHistory.getState().remove(q.keep)
    const picks = useProjects.getState().projects[0].picks!
    expect(picks.map((x) => [x.id, x.character, x.code])).toEqual([
      [1, '도윤', '01'],
      [2, '도윤', '02'],
      [3, undefined, undefined]
    ])
    expect(useHistory.getState().total).toBe(3)
  })
  it('히스토리 칸에 프로젝트 표시', async () => {
    await fresh(3)
    useProjects.setState({ projects: [genProject(), { ...sortProject(), picks: sortProject().picks!.filter((x) => x.id === 2) }] })
    const kept = { ...useHistory.getInitialState() }
    const keptP = { ...useProjects.getInitialState() }
    Object.assign(useHistory.getInitialState(), useHistory.getState())
    Object.assign(useProjects.getInitialState(), useProjects.getState())
    try {
      const html = renderToString(createElement(HistoryPane))
      expect(html.match(/title="프로젝트에 든 그림"/g)).toHaveLength(1)
    } finally {
      Object.assign(useHistory.getInitialState(), kept)
      Object.assign(useProjects.getInitialState(), keptP)
    }
  })
})

describe('보관 한도를 낮출 때', () => {
  it('다음 생성 때 지워질 장수와 그중 저장하지 않은 장수를 센다', async () => {
    // 6장: 1·2는 갤러리에 저장함, 6은 즐겨찾기
    await fresh(6, (i) => (i <= 2 ? { saved: `NAIP/${i}.png`, unsaved: undefined } : i === 6 ? { fav: 1 } : {}))
    // 한도 3 → 다음 한 장을 넣으면 7장 → 4장을 지운다 (즐겨찾기 6은 빼고 오래된 것부터 1·2·3·4)
    expect(await limitPruneRisk(3)).toEqual({ total: 4, unsaved: 2 })
    expect(await limitPruneRisk(10)).toEqual({ total: 0, unsaved: 0 })
    const text = limitQuestion(3, { total: 4, unsaved: 2 })!
    expect(text).toContain('3장으로 낮출까요?')
    expect(text).toContain('4장이 원본째 앱에서 지워집니다 (그중 갤러리에 저장하지 않은 것 2장)')
    expect(limitQuestion(3, { total: 0, unsaved: 0 })).toBeNull()
    expect(limitQuestion(3, null)).toContain('셀 수 없습니다')
  })
  it('묻고, 아니라고 하면 한도를 바꾸지 않는다 — 올리거나 끄는 것은 묻지 않는다', async () => {
    await fresh(6)
    const confirm = vi.fn(() => false)
    ;(globalThis as Record<string, unknown>).confirm = confirm
    try {
      expect(await changeHistoryLimit(3)).toBe(false)
      expect(useSettings.getState().historyLimit).toBe(0)
      expect(confirm).toHaveBeenCalledTimes(1)
      confirm.mockReturnValue(true)
      expect(await changeHistoryLimit(3)).toBe(true)
      expect(useSettings.getState().historyLimit).toBe(3)
      // 그 자리에서 지우지 않는다 (다음 생성 때)
      expect(useHistory.getState().total).toBe(6)
      confirm.mockClear()
      expect(await changeHistoryLimit(1000)).toBe(true)
      expect(await changeHistoryLimit(0)).toBe(true)
      expect(confirm).not.toHaveBeenCalled()
      // 지울 것이 없는 한도로 낮추는 것도 묻지 않는다
      expect(await changeHistoryLimit(500)).toBe(true)
      expect(confirm).not.toHaveBeenCalled()
    } finally {
      delete (globalThis as Record<string, unknown>).confirm
    }
  })
  it('다음 생성에서 여러 장을 한꺼번에 지우면 알린다', async () => {
    await fresh(6)
    useSettings.setState({ historyLimit: 3 })
    await useHistory.getState().add(meta(100), png())
    expect(useHistory.getState().total).toBe(3)
    expect(useToast.getState().text).toBe('보관 한도(3장)를 넘어 오래된 이미지 4장을 앱에서 지웠습니다')
    // 한 장씩 밀려나는 것은 조용히
    useToast.setState({ text: null })
    await useHistory.getState().add(meta(101), png())
    expect(useToast.getState().text).toBeNull()
  })
})

describe('프로젝트 삭제', () => {
  it('사라지는 선별 작업을 숫자로 적고 되돌리기를 알린다', () => {
    const p = sortProject()
    const loss = projectImageUse(projectImageIdSet([p]), [p])[0]
    const text = deleteProjectQuestion(p.name, 0, 0, loss)
    expect(text).toContain('캐릭터 이름·상황 2장, 이미지 코드 2개와')
    expect(text).toContain('"되돌리기"')
    expect(text).toContain('만든 그림은 히스토리에 그대로 남습니다')
    const g = genProject()
    expect(deleteProjectQuestion(g.name, 0, 0, projectImageUse(projectImageIdSet([g]), [g])[0])).toContain('채택 1장과')
  })
  it('되돌릴 틈 동안 그 프로젝트가 남기던 그림을 보관 한도 정리에서 지키고, 되살리면 그사이 지운 그림은 뺀다', async () => {
    await fresh(4)
    const p = sortProject()
    useProjects.setState({ projects: [p] })
    keepImagesForUndo(projectKeptImageIds({ projects: [p] }))
    useProjects.getState().remove(p.id)
    expect(projectKeptImageIds().has(1)).toBe(true)
    // 지운 사이 히스토리에서 2를 지웠다
    await useHistory.getState().remove([2])
    await restoreDeletedProject(p)
    const back = useProjects.getState().projects
    expect(back).toHaveLength(1)
    expect(back[0].picks!.map((x) => x.id)).toEqual([1, 3])
    expect(back[0].picks![0]).toMatchObject({ character: '도윤', code: '01' })
    // 두 번 눌러도 하나만
    await restoreDeletedProject(p)
    expect(useProjects.getState().projects).toHaveLength(1)
  })
})
