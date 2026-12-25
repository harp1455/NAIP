/// <reference types="node" />
/**
 * 분류로 히스토리 그림을 조합에 배정하는 동안 누른 즐겨찾기 — 둘 중 하나가 옛 meta로 다른 쪽 표시를 덮어 지우지 않는지
 * (DB 읽기가 느린 휴대폰처럼 읽기 뒤에 틈을 둔다)
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'

;(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage ??= {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
})()

import * as db from '../src/lib/db'
import { tagHistoryImages } from '../src/project/assign'
import { getStorage, setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useHistory } from '../src/stores/history'

const tag = { projectId: 'P', key: 'character:x', coords: { character: 'x' } }

function meta(id: number): db.HistoryMeta {
  return { id, ts: id, thumb: '', width: 8, height: 8, seed: id, model: 'm', kind: 't2i', prompt: 'p', negative: '', mime: 'image/png', unsaved: 1 }
}

beforeEach(async () => {
  const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  for (const id of [1, 2, 3]) await s.history.add(meta(id), new Blob([new Uint8Array(4)], { type: 'image/png' }))
  await useHistory.getState().init()
  // 읽은 뒤 20ms 늦게 돌려준다 — 그 사이에 다른 쓰기가 끼어들 틈
  const { history } = await getStorage()
  const get = history.get.bind(history)
  history.get = async (id: number) => {
    const m = await get(id)
    await new Promise((r) => setTimeout(r, 20))
    return m
  }
})

describe('assigning history images to a project while starring one of them', () => {
  it('keeps the star pressed during the assignment', async () => {
    const assigning = tagHistoryImages([1, 2, 3].map((id) => ({ id, tag })))
    await new Promise((r) => setTimeout(r, 5))
    const starred = useHistory.getState().toggleFav(1)
    await Promise.all([assigning, starred])
    expect(await starred).toBe(true)
    expect(await db.getMeta(1)).toMatchObject({ fav: 1, project: tag })
    expect(await db.getMeta(3)).toMatchObject({ project: tag })
  })

  it('keeps the project tag when the star was pressed just before', async () => {
    const starred = useHistory.getState().toggleFav(2)
    await new Promise((r) => setTimeout(r, 5))
    const assigning = tagHistoryImages([{ id: 2, tag }])
    await Promise.all([assigning, starred])
    expect(await db.getMeta(2)).toMatchObject({ fav: 1, project: tag })
    // 열린 두 목록(히스토리·결과)의 사본에도 표시가 붙는다
    expect(useHistory.getState().items.find((m) => m.id === 2)).toMatchObject({ fav: 1, project: tag })
    expect(useHistory.getState().recent.find((m) => m.id === 2)).toMatchObject({ fav: 1, project: tag })
  })
})
