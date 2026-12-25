/// <reference types="node" />
/**
 * 프롬프트 화면 세로 공간 (U20) — 도구 줄은 마지막으로 누른 칸 아래에만(처음엔 가변), 비우기 되돌리기는 알림으로,
 * 고정 칸은 처음엔 접혀 한 줄 요약과 "펴기"만(접고 편 것은 기억). 캐릭터 패널의 칸도 같은 규칙.
 * 서버 렌더링한 HTML로 본다 (브라우저 없이) — 누르기·포커스는 화면 스모크와 손 점검에서 본다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mem = vi.hoisted(() => {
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
  return m
})

// 서버 렌더링은 스토어의 처음 상태를 읽는다 — 시험에서는 훅이 지금 상태를 읽게 한다 (구독은 필요 없다)
vi.mock('zustand', async () => {
  const actual = await vi.importActual<typeof import('zustand')>('zustand')
  type Init = import('zustand').StateCreator<unknown>
  const make = (init: Init): unknown => {
    const api = actual.createStore<unknown>()(init)
    const hook = (selector: (s: unknown) => unknown = (s) => s): unknown => selector(api.getState())
    return Object.assign(hook, api)
  }
  return { ...actual, create: (init?: Init) => (init ? make(init) : make) }
})

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import {
  activeField,
  FIRST_ACTIVE_FIELD,
  releaseActiveField,
  resetActiveFields,
  setActiveField
} from '../src/lib/activeField'
import { reloadDrawer, setDrawer } from '../src/lib/drawer'
import { reloadSections, SECTIONS_KEY, setSectionsOpen } from '../src/lib/sections'
import { DEFAULT_CAST_OPTIONS, type CastCharacter } from '../src/nai/cast'
import { CastDrawer } from '../src/components/CastDrawer'
import { reloadPick } from '../src/components/CastPanel'
import { PromptEditor, toastClearUndo } from '../src/components/PromptEditor'
import { PromptPanel } from '../src/components/PromptPanel'
import { useCharacters } from '../src/stores/characters'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { runToastAction, useToast } from '../src/stores/toast'

const text = (html: string): string => html.replace(/<!-- -->/g, '')
const panel = (): string => text(renderToString(<PromptPanel open={() => {}} />))
/** 도구 줄이 있는 칸 — 줄마다 "… 붙여넣기" 단추가 하나 */
const rowsIn = (html: string): string[] => [...html.matchAll(/aria-label="([^"]*) 붙여넣기"/g)].map((m) => m[1])
/** 고정 칸 머리 (접기 단추) */
const baseHeader = (html: string): string => /<button type="button" aria-expanded="(?:true|false)"[^>]*><span class="shrink-0">고정<\/span>.*?<\/button>/.exec(html)?.[0] ?? ''

beforeEach(() => {
  mem.clear()
  reloadSections()
  resetActiveFields()
  useToast.getState().hide()
  usePrompt.setState({
    base: 'artist:foo,\n  masterpiece, best quality',
    additional: '1girl, smile',
    detail: '',
    negative: 'lowres',
    seed: '',
    count: 1,
    presets: [],
    activePresetId: null,
    params: withParamDefaults({ model: 'nai-diffusion-4-5-full', width: 832, height: 1216, steps: 23 })
  })
  useCharacters.setState({ folders: [], characters: [], slots: [], options: { ...DEFAULT_CAST_OPTIONS }, cursors: {}, castSets: [] })
})

describe('도구 줄은 마지막으로 누른 칸 아래에만', () => {
  it('처음엔 가변 칸, 누른 칸으로 옮겨 가고, 프롬프트 화면과 캐릭터 패널은 따로 센다', () => {
    expect(FIRST_ACTIVE_FIELD).toBe('additional')
    expect(activeField('prompt')).toBe('additional')
    setActiveField('prompt', 'detail')
    expect(activeField('prompt')).toBe('detail')
    expect(activeField('cast')).toBe('additional')
    setActiveField('cast', 'base')
    expect(activeField('prompt')).toBe('detail')
    // 앱을 다시 열면 (기억하지 않는다) 다시 가변
    resetActiveFields()
    expect(activeField('prompt')).toBe('additional')
    expect(activeField('cast')).toBe('additional')
  })

  it('줄이 있던 칸을 접으면 가변 칸으로 돌아오고, 다른 칸을 접으면 그대로', () => {
    setActiveField('prompt', 'base')
    releaseActiveField('prompt', 'detail')
    expect(activeField('prompt')).toBe('base')
    releaseActiveField('prompt', 'base')
    expect(activeField('prompt')).toBe('additional')
  })

  it('프롬프트 화면에는 도구 줄이 하나 — 처음엔 가변 칸 아래, 디테일을 누르면 디테일 아래로', () => {
    expect(rowsIn(panel())).toEqual(['가변 프롬프트'])
    setActiveField('prompt', 'detail')
    expect(rowsIn(panel())).toEqual(['디테일 프롬프트'])
    setActiveField('prompt', 'negative')
    expect(rowsIn(panel())).toEqual(['네거티브 프롬프트'])
    // 고정 칸을 펴고 누르면 그 아래로
    setSectionsOpen(['prompt.base'], true)
    setActiveField('prompt', 'base')
    expect(rowsIn(panel())).toEqual(['고정 프롬프트'])
  })

  it('도구 줄을 나눠 쓰지 않는 칸(창 안의 입력 칸)은 예전처럼 늘 보인다', () => {
    const editor = (toolRow?: { shown: boolean; activate: () => void }): string =>
      renderToString(createElement(PromptEditor, { value: 'a, b', onChange: () => {}, label: '씬 프롬프트', toolRow }))
    expect(rowsIn(editor())).toEqual(['씬 프롬프트'])
    expect(rowsIn(editor({ shown: true, activate: () => {} }))).toEqual(['씬 프롬프트'])
    const hidden = editor({ shown: false, activate: () => {} })
    expect(rowsIn(hidden)).toEqual([])
    expect(hidden).not.toContain('비우기')
    // 입력 칸과 칠하기 층은 그대로
    expect(hidden).toContain('aria-label="씬 프롬프트"')
  })

  it('캐릭터 패널의 칸도 같은 규칙 — 처음엔 가변 칸 아래 하나, 누른 칸으로 옮겨 간다', () => {
    reloadPick()
    reloadDrawer()
    const c: CastCharacter = { id: 1, name: '도윤', folderId: null, base: 'black hair', additional: 'smile', detail: '', negative: '', variations: [] }
    useCharacters.setState({ characters: [c] })
    setDrawer({ open: true, height: 400 })
    const drawer = (): string => text(renderToString(createElement(CastDrawer, { openAdvanced: () => {} })))
    expect(rowsIn(drawer())).toEqual(['도윤 가변 프롬프트'])
    setActiveField('cast', 'base')
    expect(rowsIn(drawer())).toEqual(['도윤 고정 프롬프트'])
    // 프롬프트 화면의 줄은 따로 — 여전히 가변
    expect(rowsIn(panel())).toEqual(['가변 프롬프트'])
  })

  it('비우기 되돌리기는 알림으로 — 비우기 전 글로 되돌리고, 그사이 새로 적었으면 덮지 않는다', () => {
    let now = ''
    let restored: string | null = null
    toastClearUndo('가변 프롬프트', '1girl, smile', () => now, (v) => (restored = v))
    expect(useToast.getState().text).toBe('가변 프롬프트를 비웠습니다')
    expect(useToast.getState().action?.label).toBe('되돌리기')
    runToastAction(useToast.getState().action!)
    expect(restored).toBe('1girl, smile')

    restored = null
    toastClearUndo('가변 프롬프트', '1girl, smile', () => now, (v) => (restored = v))
    now = 'new'
    runToastAction(useToast.getState().action!)
    expect(restored).toBeNull()
    expect(useToast.getState().text).toBe('그사이 새로 적은 글이 있어 되돌리지 않았습니다')
  })
})

describe('고정 칸은 처음엔 접힘', () => {
  it('새로 깔면 접혀 있고, 머리에 한 줄 요약(넘치면 …)과 "펴기" — 머리는 44px', () => {
    const html = panel()
    expect(html).not.toContain('aria-label="고정 프롬프트"')
    const head = baseHeader(html)
    expect(head).toContain('aria-expanded="false"')
    // 줄바꿈·빈칸은 한 칸으로 모은 한 줄, 넘치면 말줄임
    expect(head).toMatch(/<span class="min-w-0 flex-1 truncate">artist:foo, masterpiece, best quality<\/span>/)
    expect(head).toContain('펴기')
    expect(head).toContain('min-h-11')
  })

  it('비어 있으면 "비어 있음"', () => {
    usePrompt.setState({ base: '  \n ' })
    expect(baseHeader(panel())).toContain('비어 있음')
  })

  it('다른 칸(가변·디테일·네거티브)은 예전처럼 펼쳐져 있다', () => {
    const html = panel()
    for (const label of ['가변 프롬프트', '디테일 프롬프트', '네거티브 프롬프트']) expect(html).toContain(`aria-label="${label}"`)
  })

  it('펴 둔 것·접어 둔 것을 기억한다 — 앱을 다시 열어도 그대로', () => {
    setSectionsOpen(['prompt.base'], true)
    expect(JSON.parse(mem.get(SECTIONS_KEY)!)).toMatchObject({ 'prompt.base': true })
    reloadSections()
    let html = panel()
    expect(html).toContain('aria-label="고정 프롬프트"')
    expect(baseHeader(html)).toContain('aria-expanded="true"')
    expect(baseHeader(html)).not.toContain('펴기')

    setSectionsOpen(['prompt.base'], false)
    reloadSections()
    html = panel()
    expect(html).not.toContain('aria-label="고정 프롬프트"')
    expect(baseHeader(html)).toContain('펴기')
  })
})
