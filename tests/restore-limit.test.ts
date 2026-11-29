/**
 * 히스토리를 넣지 않는 복원과 보관 한도 (0.14 통합 검토 v014e — 예전부터 있던 문제).
 * 앱 설정을 덮어쓰면 다른 기기의 보관 한도가 들어오고, 에셋 프로젝트를 덮어쓰면 지금 프로젝트가 남기던 그림이 풀린다.
 * 경고는 히스토리를 넣을 때만 떠서, 아무 말 없이 복원한 뒤 다음 한 장에서 그림이 지워졌다 (자동 백업에는 히스토리가 없어
 * 되돌리기로도 돌아오지 않는다). 이제 확인 화면(plan.warnings)과 결과 화면(summary.warnings)이 몇 장이 지워지는지 알린다.
 * 실제 앱 경로: openRestoreSource → planFor → applyRestore → useHistory.add (sql.js + 메모리 파일)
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
})

import { bytesSource, memorySink, writeNaipBackup } from '../src/backup'
import * as app from '../src/backup/app'
import { collectStoreData } from '../src/backup/stores'
import type { HistoryMeta } from '../src/lib/db'
import { useProjects } from '../src/project/store'
import { getStorage, setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { nextPruneCount, useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'

const meta = (id: number, fav = false): HistoryMeta =>
  ({
    id,
    ts: id,
    thumb: 'data:image/jpeg;base64,AA',
    width: 1,
    height: 1,
    seed: id,
    model: 'nai-diffusion-4-5-full',
    kind: 't2i',
    prompt: 'p',
    negative: '',
    mime: 'image/png',
    ...(fav ? { fav: 1 } : {})
  }) as HistoryMeta

const blob = (): Blob => new Blob([new Uint8Array(8)], { type: 'image/png' })

async function addImages(n: number, favs: readonly number[] = []): Promise<void> {
  const { history } = await getStorage()
  for (let i = 1; i <= n; i++) await history.add(meta(i, favs.includes(i)), blob())
  await useHistory.getState().init()
}

/** 다른 기기의 가벼운 백업 (히스토리 없음) — 그 기기의 스토어 상태로 */
async function lightBackup(): Promise<Uint8Array> {
  const sink = memorySink()
  await writeNaipBackup(collectStoreData(), sink, { mode: 'light', appVersion: '0.14.0', createdAt: '2026-11-28T00:00:00.000Z' })
  return sink.bytes()
}

/** 생성 한 장 — 넣고 남은 장수 */
async function generateOne(): Promise<number> {
  await useHistory.getState().add(meta(1000), blob())
  return (await (await getStorage()).history.ids({})).length
}

beforeEach(async () => {
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useProjects.setState({ projects: [], activeId: null })
  useSettings.setState({ historyLimit: 0 })
})

describe('restore without history: the history limit after the restore', () => {
  it('앱 설정 덮어쓰기 brings in a lower limit: the confirm and result screens say how many images the next image deletes', async () => {
    // 다른 기기: 보관 한도 5장
    useSettings.setState({ historyLimit: 5 })
    const bytes = await lightBackup()
    // 이 기기: 한도 없음, 30장 (즐겨찾기 2장)
    useSettings.setState({ historyLimit: 0 })
    await addImages(30, [1, 2])
    const src = await app.openRestoreSource({ name: 'other.naipbackup', source: bytesSource(bytes) })
    for (const choice of [
      { mode: 'overwrite' as const, sections: {} },
      { mode: 'selective' as const, sections: { settings: 'overwrite' as const } }
    ]) {
      const plan = await app.planFor(src, { ...choice, history: 'skip', originals: false })
      expect(plan.history).toBeNull()
      expect(app.historyLimitAfter(plan)).toBe(5)
      // 예전: plan.warnings = [] — 확인 화면에 한도 이야기가 없었다. 다음 한 장이 30+1-5 = 26장을 지운다 (즐겨찾기는 남는다)
      const warning = plan.warnings.find((w) => w.includes('보관 한도'))
      expect(warning).toContain('5장')
      expect(warning).toContain('26장')
    }
    const plan = await app.planFor(src, { mode: 'overwrite', sections: {}, history: 'skip', originals: false })
    const summary = await app.applyRestore(src, plan, { safety: true })
    expect(summary.warnings.some((w) => w.includes('26장'))).toBe(true)
    expect(useSettings.getState().historyLimit).toBe(5)
    expect(await nextPruneCount()).toBe(26)
    // 알린 그대로다
    expect(await generateOne()).toBe(5)
  })

  it('합치기 keeps this phone’s limit: no warning, nothing deleted', async () => {
    useSettings.setState({ historyLimit: 5 })
    const bytes = await lightBackup()
    useSettings.setState({ historyLimit: 0 })
    await addImages(30)
    const src = await app.openRestoreSource({ name: 'other.naipbackup', source: bytesSource(bytes) })
    const plan = await app.planFor(src, { mode: 'merge', sections: {}, history: 'skip', originals: false })
    expect(app.historyLimitAfter(plan)).toBe(0)
    expect(plan.warnings.some((w) => w.includes('보관 한도'))).toBe(false)
    await app.applyRestore(src, plan, { safety: false })
    expect(await generateOne()).toBe(31)
  })

  it('에셋 프로젝트 덮어쓰기: the images the current project kept are no longer kept — warned with the count', async () => {
    useSettings.setState({ historyLimit: 5 })
    // 다른 기기: 그림 없는 프로젝트 하나
    useProjects.getState().create('Other')
    const bytes = await lightBackup()
    // 이 기기: 한도 5장, 프로젝트 그림 12장 (프로젝트가 남겨서 한도를 넘어 있다)
    useProjects.setState({ projects: [], activeId: null })
    const pid = useProjects.getState().create('Mine')
    await addImages(12)
    for (let i = 1; i <= 12; i++) useProjects.getState().addImage(pid, 'k1', { id: i, ts: i, seed: i, width: 1, height: 1, mime: 'image/png' })
    expect(await nextPruneCount()).toBe(0)
    const src = await app.openRestoreSource({ name: 'other.naipbackup', source: bytesSource(bytes) })
    const plan = await app.planFor(src, { mode: 'selective', sections: { projects: 'overwrite' }, history: 'skip', originals: false })
    // 예전: 빨간 "사라지는 것 1개: Mine"뿐 — 그 그림이 다음 생성 때 지워진다는 말은 없었다 (12 + 1 - 5 = 8장)
    expect(plan.warnings.find((w) => w.includes('보관 한도'))).toContain('8장')
    const summary = await app.applyRestore(src, plan, { safety: false })
    expect(summary.warnings.some((w) => w.includes('8장'))).toBe(true)
    expect(await generateOne()).toBe(5)
  })

  it('no new deletions (same limit, history already at it, or under the new limit): no warning', async () => {
    // 한도 5장 그대로, 히스토리 5장 — 다음 생성이 한 장 지우는 것은 복원 전과 같다
    useSettings.setState({ historyLimit: 5 })
    const bytes = await lightBackup()
    await addImages(5)
    const src = await app.openRestoreSource({ name: 'same.naipbackup', source: bytesSource(bytes) })
    const same = await app.planFor(src, { mode: 'overwrite', sections: {}, history: 'skip', originals: false })
    expect(same.warnings.some((w) => w.includes('보관 한도'))).toBe(false)
    // 한도 없음 → 500장, 히스토리 5장: 지워질 것이 없다
    useSettings.setState({ historyLimit: 500 })
    const bytes500 = await lightBackup()
    useSettings.setState({ historyLimit: 0 })
    const src500 = await app.openRestoreSource({ name: 'big.naipbackup', source: bytesSource(bytes500) })
    const under = await app.planFor(src500, { mode: 'overwrite', sections: {}, history: 'skip', originals: false })
    expect(app.historyLimitAfter(under)).toBe(500)
    expect(under.warnings.some((w) => w.includes('보관 한도'))).toBe(false)
  })
})
