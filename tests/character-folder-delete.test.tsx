/// <reference types="node" />
/**
 * 캐릭터 폴더 지우기 — 한 창에서 고르기(폴더만 / 캐릭터까지 / 그만두기), 캐릭터까지 지울 때 쓰는 곳 알리기, 지운 뒤 되돌리기.
 * 예전에는 확인 창이 두 번 떠 두 번째의 "확인"이 캐릭터 영구 삭제, "취소"도 폴더는 지웠고 되돌릴 수 없었다.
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
import { DEFAULT_CAST_OPTIONS, type CastCharacter, type CastSlot } from '../src/nai/cast'
import { useProjects } from '../src/project/store'
import { useCharacters } from '../src/stores/characters'
import { useScenes } from '../src/stores/scenes'
import { runToastAction, useToast } from '../src/stores/toast'
import { charactersUsage } from '../src/components/CharacterEditor'
import { FolderDeleteDialog, removeFolder } from '../src/components/LibraryTree'

const char = (id: number, name: string, folderId: number | null): CastCharacter => ({
  id,
  name,
  folderId,
  base: `${name} base`,
  additional: '',
  detail: '',
  negative: '',
  variations: [{ id: 50 + id, kind: 'outfit', name: '', mode: 'sequential', fixedId: null, items: [{ id: 1, label: 'a', prompt: 'a', weight: 1 }] }]
})
const slot = (id: number, p: Partial<CastSlot> = {}): CastSlot => ({
  id,
  enabled: true,
  mode: 'fixed',
  charId: null,
  candidates: [],
  chance: 50,
  wrap: true,
  center: null,
  ...p
})
const st = () => useCharacters.getState()

function reset(): void {
  useCharacters.setState({
    folders: [
      { id: 10, name: '크랙' },
      { id: 11, name: '학생' }
    ],
    characters: [char(1, '민지', 10), char(2, '하린', null), char(3, '도윤', 10), char(4, '서연', 11)],
    slots: [slot(1, { charId: 1 }), slot(2, { mode: 'random', candidates: [{ kind: 'folder', id: 10, weight: 1 }, { kind: 'char', id: 2, weight: 1 }] })],
    options: { ...DEFAULT_CAST_OPTIONS },
    cursors: { 'var:1:51': 2, 'var:4:54': 1 },
    castSets: [],
    cursorEpoch: 0,
    cursorResets: {}
  } as never)
}

beforeEach(() => {
  reset()
  useProjects.setState({ projects: [], activeId: null, presets: [] })
  useScenes.setState({ scenes: [], folders: [] })
  useToast.getState().hide()
})

describe('폴더 지우기 — 되돌리기', () => {
  it('캐릭터까지 지운 것을 폴더·캐릭터·자리·출연 슬롯·순서 자리째 되돌린다', () => {
    const before = st()
    removeFolder(before.folders[0], true)
    expect(st().folders.map((f) => f.name)).toEqual(['학생'])
    expect(st().characters.map((c) => c.name)).toEqual(['하린', '서연'])
    expect(st().slots).toHaveLength(1)
    expect(st().cursors).toEqual({ 'var:4:54': 1 })
    const t = useToast.getState()
    expect(t.text).toBe('「크랙」 폴더와 캐릭터 2명을 지웠습니다')
    expect(t.action?.label).toBe('되돌리기')
    runToastAction(t.action!)
    expect(st().folders).toEqual(before.folders)
    expect(st().characters).toEqual(before.characters)
    expect(st().slots).toEqual(before.slots)
    expect(st().cursors).toEqual(before.cursors)
  })

  it('폴더만 지우면 캐릭터는 미분류로 — 되돌리면 다시 그 폴더로', () => {
    const before = st()
    removeFolder(before.folders[0], false)
    expect(st().characters.filter((c) => c.folderId === null).map((c) => c.name)).toEqual(['민지', '하린', '도윤'])
    expect(useToast.getState().text).toBe('「크랙」 폴더를 지웠습니다 — 캐릭터 2명은 미분류로')
    runToastAction(useToast.getState().action!)
    expect(st().folders).toEqual(before.folders)
    expect(st().characters).toEqual(before.characters)
    // 폴더 후보도 되돌아온다
    expect(st().slots).toEqual(before.slots)
  })

  it('되돌리기 전에 바꾼 것은 덮지 않는다 — 옮긴 캐릭터·바꾼 슬롯은 그대로', () => {
    const r = st().deleteFolder(10, false)!
    st().moveCharacter(3, 11)
    st().toggleFixed(4)
    const slots = st().slots
    st().restoreFolder(r)
    expect(st().characters.find((c) => c.id === 1)?.folderId).toBe(10)
    expect(st().characters.find((c) => c.id === 3)?.folderId).toBe(11)
    expect(st().slots).toBe(slots)
  })

  it('없는 폴더는 null', () => {
    expect(st().deleteFolder(999, true)).toBeNull()
  })
})

describe('폴더 지우기 창', () => {
  it('한 창에 폴더만 / 캐릭터까지 / 그만두기를 두고, 캐릭터까지 지울 때 쓰는 곳을 알린다', () => {
    useProjects.setState({
      projects: [{ id: 'p1', name: '봄 이벤트', characters: [{ id: 'c1', libraryId: 3, name: '도윤', vibeIds: [], refIds: [] }] }] as never
    })
    useScenes.setState({ scenes: [{ id: 5, cast: [1] }] as never })
    const init = useCharacters.getInitialState()
    const kept = init.characters
    Object.assign(init, { characters: st().characters })
    try {
      const html = renderToString(createElement(FolderDeleteDialog, { folder: { id: 10, name: '크랙' }, onDone: () => {} }))
      expect(html).toContain('「크랙」 폴더 지우기')
      expect(html).toContain('캐릭터 2명이 있습니다')
      expect(html).toContain('폴더만 지우기 (캐릭터는 미분류로)')
      expect(html).toContain('캐릭터 2명까지 지우기')
      expect(html).toContain('그만두기')
      expect(html).toContain('「봄 이벤트」')
      expect(html).toContain('씬 1개에 출연합니다')
      const empty = renderToString(createElement(FolderDeleteDialog, { folder: { id: 77, name: '빈 것' }, onDone: () => {} }))
      expect(empty).toContain('빈 폴더입니다')
      expect(empty).not.toContain('까지 지우기')
    } finally {
      Object.assign(init, { characters: kept })
    }
  })

  it('여러 캐릭터의 쓰는 곳을 한데 모은다', () => {
    st().saveCastSet('셋')
    useProjects.setState({
      projects: [
        { id: 'p1', name: 'A', characters: [{ id: 'c1', libraryId: 1, name: '민지', vibeIds: [], refIds: [] }] },
        { id: 'p2', name: 'B', characters: [{ id: 'c2', libraryId: 4, name: '서연', vibeIds: [], refIds: [] }] }
      ] as never
    })
    const lines = charactersUsage([1, 3])
    expect(lines[0]).toContain('「A」')
    expect(lines[0]).not.toContain('「B」')
    expect(lines[0]).toContain('이 캐릭터들을')
    expect(lines.join('\n')).toContain('출연 세트 1개')
    expect(charactersUsage([4]).join('\n')).toContain('이 캐릭터를')
  })
})
