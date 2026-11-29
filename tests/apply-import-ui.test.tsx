/// <reference types="node" />
/**
 * 설정 적용·프리셋 화면 문구와 알림 위치 — 서버 렌더링한 HTML로 본다 (브라우저 없이).
 * 알림은 아래쪽에 뜨고 버튼만 눌리며, 긴 프리셋 이름은 이름만 줄고 동사는 남고, 가변·배경 투명이 무엇이 되는지 말한다.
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
import { Toast } from '../src/components/Toast'
import { PresetSwitchDialog } from '../src/components/PresetSwitchDialog'
import { ImportSheet } from '../src/components/ImportSheet'
import { fromSnapshot } from '../src/lib/apply'
import { migrateCharacters, useCharacters } from '../src/stores/characters'
import { useImporter } from '../src/stores/importer'
import { usePrompt, type Params, type PromptPreset } from '../src/stores/prompt'
import { toast, useToast } from '../src/stores/toast'

const PARAMS: Params = {
  model: 'nai-diffusion-5-full',
  width: 832,
  height: 1216,
  steps: 23,
  cfgScale: 5,
  cfgRescale: 0,
  sampler: 'k_euler_ancestral',
  noiseSchedule: 'karras',
  variety: false,
  qualityToggle: true,
  ucPreset: 0,
  transparentBackground: true
}
const LONG = '수채화 일러스트 작가 조합 — 부드러운 빛 버전 2번 (최종 수정본)'
const A: PromptPreset = { id: 11, name: LONG, base: 'artist:aaa', detail: '', negative: '', params: PARAMS }

beforeEach(() => {
  usePrompt.setState({ base: 'artist:aaa, EDIT', additional: '', detail: '', negative: '', params: PARAMS, presets: [A], activePresetId: A.id })
  useCharacters.setState({ ...migrateCharacters({}), cursors: {} })
  useToast.setState({ text: null, action: null })
})

describe('toast', () => {
  it('sits at the bottom (measured above the bars — tests/toast-floor.test.ts) and only its button takes taps', () => {
    toast('저장하지 않고 옮겼습니다', false, { label: '되돌리기', run: () => {} })
    const html = renderToString(<Toast />)
    expect(html).not.toContain('top-14')
    // 재기 전(서버 렌더링)에는 화면 아래 — 정해 둔 막대 높이(128px)를 쓰지 않는다
    expect(html).not.toContain('128px')
    expect(html).toContain('bottom-[calc(env(safe-area-inset-bottom)+16px)]')
    // 글자 상자는 눌리지 않는다 (아래 프리셋 버튼 등을 그대로 누를 수 있게) — 버튼만
    expect(html.match(/pointer-events-auto/g)).toHaveLength(1)
    expect(html).toMatch(/<button[^>]*class="pointer-events-auto[^"]*"[^>]*>되돌리기<\/button>/)
  })
})

describe('preset switch dialog', () => {
  it('truncates only the long preset name; the action words stay visible', () => {
    const html = renderToString(
      <PresetSwitchDialog target={{ ...A, id: 12, name: '작가 B' }} onChoose={() => {}} onCancel={() => {}} />
    )
    const plain = html.replace(/<!-- -->/g, '')
    expect(plain).toContain(`<span class="truncate">「${LONG}</span><span class="shrink-0">」에 저장하고 이동</span>`)
  })
})

describe('import sheet wording', () => {
  it('names 배경 투명 in the group label, and says 가변 goes to the screen only, not into the preset', () => {
    useImporter.getState().open(
      fromSnapshot(
        { base: '1girl', additional: 'smile', detail: '', negative: '', params: { ...PARAMS }, chars: [] },
        5,
        { width: 832, height: 1216, model: PARAMS.model }
      ),
      'seed 5'
    )
    const html = renderToString(<ImportSheet />)
    expect(html).toContain('퀄리티 태그 · UC 프리셋 · 배경 투명')
    expect(html).toContain('가변 프롬프트는 화면에만 넣고 프리셋에는 저장하지 않습니다')
    // 고친 고정을 바꾸는 것도 미리 알린다
    expect(html).toContain('저장하지 않은 내용을 바꿉니다')
    useImporter.getState().close()
  })

  it('leaves 씬 프롬프트 off and says why; names the characters it would re-create before applying', () => {
    useCharacters.setState({
      ...migrateCharacters({
        characters: [{ id: 1, name: '민지', folderId: null, base: 'girl', additional: '', detail: '', negative: '', variations: [] }]
      }),
      cursors: {}
    })
    const gone = { id: 3, name: '지운 캐릭터', folderId: null, base: 'boy', additional: '', detail: '', negative: '', variations: [] }
    const plan = migrateCharacters({
      characters: [gone],
      slots: [{ id: 9, enabled: true, mode: 'fixed', charId: 3, candidates: [], chance: 50, wrap: true, center: null }]
    })
    useImporter.getState().open(
      fromSnapshot(
        {
          base: '1girl',
          additional: '',
          detail: '',
          negative: '',
          params: { ...PARAMS },
          chars: [{ name: '지운 캐릭터', prompt: 'boy', negative: '' }],
          scene: { name: '해변', prompt: 'beach', negative: '', size: { width: 1216, height: 832 } },
          cast: { plan: { slots: plan.slots, options: plan.options, characters: plan.characters } }
        },
        5,
        { width: 1216, height: 832, model: PARAMS.model, sceneName: '해변' }
      ),
      '해변'
    )
    const html = renderToString(<ImportSheet />).replace(/<!-- -->/g, '')
    expect(html).toMatch(/role="checkbox" aria-checked="false"[^>]*>(?:(?!role="checkbox").)*씬 프롬프트/)
    expect(html).toContain('해상도  1216×832')
    // 캐릭터는 슬롯이 없어 기본으로 체크된다 — 다시 만들 캐릭터를 미리 말한다
    expect(html).toContain('그사이 지운 캐릭터 1명(지운 캐릭터)을 라이브러리에 다시 만듭니다 — 되돌려도 라이브러리에 남습니다.')
    useImporter.getState().close()
  })

  it('does not name 배경 투명 when the image was not sent transparent', () => {
    useImporter.getState().open(
      fromSnapshot(
        { base: '1girl', additional: '', detail: '', negative: '', params: { ...PARAMS, model: 'nai-diffusion-4-5-full' }, chars: [] },
        5,
        { width: 832, height: 1216, model: 'nai-diffusion-4-5-full' }
      ),
      'seed 5'
    )
    const html = renderToString(<ImportSheet />)
    expect(html).not.toContain('배경 투명')
    useImporter.getState().close()
  })
})
