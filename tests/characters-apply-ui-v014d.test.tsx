/// <reference types="node" />
/**
 * 0.14 점검 마무리 (출연·설정 적용 화면 문구와 누르는 곳) — 서버 렌더링한 HTML로 본다 (브라우저 없이).
 * "이 그림의 캐릭터"는 새로 만든다고 말하고, 출연 세트는 지운 캐릭터를 한 번만 세며, 슬롯 줄은 "다음 차례"를 말줄임으로
 * 자르지 않고, 캐릭터 화면의 새 단추는 40px 높이로 누른다.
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

import { renderToString } from 'react-dom/server'
import { CastSetSheet } from '../src/components/CastSetSheet'
import { CharacterSheet, SlotSubLine } from '../src/components/CharacterSheet'
import { ImportSheet } from '../src/components/ImportSheet'
import { fromSnapshot } from '../src/lib/apply'
import { setSectionsOpen } from '../src/lib/sections'
import { DEFAULT_CAST_OPTIONS, type CastCharacter, type CastSlot } from '../src/nai/cast'
import { migrateCharacters, useCharacters } from '../src/stores/characters'
import { useImporter } from '../src/stores/importer'
import { usePrompt, type Params } from '../src/stores/prompt'

const PARAMS: Params = {
  model: 'nai-diffusion-4-5-full',
  width: 832,
  height: 1216,
  steps: 28,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  variety: false,
  qualityToggle: true,
  ucPreset: 0,
  transparentBackground: false
}
const char = (id: number, name: string, p: Partial<CastCharacter> = {}): CastCharacter => ({
  id,
  name,
  folderId: null,
  base: `girl, ${name}`,
  additional: '',
  detail: '',
  negative: '',
  variations: [],
  ...p
})
const slot = (p: Partial<CastSlot> & { id: number }): CastSlot => ({
  enabled: true,
  mode: 'fixed',
  charId: null,
  candidates: [],
  chance: 50,
  wrap: true,
  center: null,
  ...p
})
const cand = (id: number) => ({ kind: 'char' as const, id, weight: 1 })
const text = (html: string): string => html.replace(/<!-- -->/g, '').replace(/&#x27;/g, "'")

beforeEach(() => {
  usePrompt.setState({ base: '1girl', additional: '', detail: '', negative: '', params: PARAMS, presets: [], activePresetId: null })
  useCharacters.setState({
    ...migrateCharacters({ characters: [char(1, '민지'), char(2, '유나'), char(3, '서연'), char(4, '하린')] }),
    options: { ...DEFAULT_CAST_OPTIONS },
    cursors: {},
    castSets: [],
    cursorEpoch: 0,
    cursorResets: {}
  })
})

describe('설정 불러오기 — 새로 만들 캐릭터 문구', () => {
  it('"이 그림의 캐릭터" says it makes a new copy in 가져온 캐릭터 (not "다시")', () => {
    // 출연 기록이 없는 그림 — 라이브러리에 없는 캐릭터가 나왔다
    useImporter.getState().open(
      fromSnapshot({
        base: '1girl',
        additional: '',
        detail: '',
        negative: '',
        params: { ...PARAMS },
        chars: [{ name: '민지', prompt: 'girl, 민지, swimsuit', negative: '' }]
      }),
      'seed 5'
    )
    const html = text(renderToString(<ImportSheet />))
    expect(html).toContain('라이브러리에 없는 캐릭터 1명(민지)을 「가져온 캐릭터」 폴더에 새로 만듭니다 — 되돌려도 라이브러리에 남습니다.')
    expect(html).not.toContain('다시 만듭니다')
    useImporter.getState().close()
  })
})

describe('출연 세트 목록', () => {
  it('counts a deleted character once and names the draw slot it would leave out; the line is not cut short', () => {
    useCharacters.setState({
      castSets: [
        {
          id: 1,
          name: '교실 넷',
          slots: [slot({ id: 1, mode: 'sequential', candidates: [cand(2), cand(9)] }), slot({ id: 2, mode: 'random', candidates: [cand(9)] })],
          options: { ...DEFAULT_CAST_OPTIONS },
          savedAt: 1
        }
      ]
    })
    const html = text(renderToString(<CastSetSheet onClose={() => {}} />))
    expect(html).toContain('지워진 캐릭터·폴더 1개 (후보가 모두 지워진 슬롯 1개) — 불러올 때 뺍니다')
    expect(html).toMatch(/<span class="block text-\[11px\] text-danger">지워진/)
    // 불러오기·덮어쓰기·이름 바꾸기·삭제는 40px 높이
    expect(html).toMatch(/aria-label="교실 넷 불러오기" class="h-10 /)
  })
})

describe('캐릭터 화면', () => {
  it('splits the slot description into pieces that wrap instead of one truncated line', () => {
    const html = text(renderToString(<SlotSubLine parts={['2번', '순차', '3명', '한 바퀴만', '다음 서연']} className="text-[11px]" />))
    expect(html).not.toMatch(/^<span class="[^"]*truncate/)
    expect(html.match(/<span class="inline-block max-w-full truncate align-top">/g)).toHaveLength(5)
    expect(html).toContain('>다음 서연</span>')
    // 점은 앞 조각에 붙는다 (줄 머리에 오지 않게)
    expect(html).toContain(' · <span')
  })

  it('shows the next turn of a sequential slot in its row, and gives the header and ordering controls 40px', () => {
    useCharacters.setState({
      slots: [slot({ id: 901, mode: 'sequential', wrap: false, candidates: [cand(2), cand(3), cand(4)] })],
      options: { ...DEFAULT_CAST_OPTIONS, scope: 'batch' },
      cursors: { 'slot:901': 1 }
    })
    setSectionsOpen(['char.slots', 'char.library'], true)
    const html = text(renderToString(<CharacterSheet onClose={() => {}} />))
    expect(html).toContain('>다음 서연</span>')
    expect(html).toContain('>한 바퀴만</span>')
    expect(html).toMatch(/class="flex h-10 items-center gap-1 px-1\.5 text-xs text-accent"[^>]*>.*출연 세트/)
    expect(html).toMatch(/<button type="button" class="h-10 px-1\.5 text-xs text-dim">모두 내리기<\/button>/)
    expect(html).toMatch(/<button type="button" class="h-10 px-1\.5 text-xs text-dim">순서 바꾸기<\/button>/)
    expect(html).not.toMatch(/class="h-8 /)
  })
})
