/// <reference types="node" />
/**
 * 설정 적용(설정 불러오기) — 0.14 점검에서 나온 것들:
 * 출연 슬롯을 지우지 않기(그때 슬롯 설정 되살리기·라이브러리 캐릭터 다시 쓰기·되돌리기), 씬 그림의 씬 프롬프트·해상도,
 * 보내지 않은 배경 투명, 저장하지 않은 내용 경고, 고친 지금 프리셋을 다시 누르면 늘 묻기.
 * 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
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

const sent: { input: string; parameters: Record<string, unknown> }[] = []
vi.mock('../src/nai/client', async () => {
  const { buildGenerateImagePayload } = await vi.importActual<typeof import('../src/nai/payload')>('../src/nai/payload')
  class NaiHttpError extends Error {
    status = 0
    retryAfterMs?: number
  }
  return {
    NaiHttpError,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(),
    generateImage: vi.fn(async (_t: string, request: import('../src/nai/types').GenerationRequest, opts: import('../src/nai/payload').BuildOptions) => {
      const payload = buildGenerateImagePayload(request, opts)
      sent.push(payload)
      return {
        image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
        payload,
        stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
      }
    })
  }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => 'MASK',
  processCharRefImage: async () => '',
  processCharRefImageV5: async () => '',
  resizeToPngBase64: async () => 'SRC',
  toPngBase64: async () => ({ base64: 'SRC', width: 832, height: 1216 }),
  blobToBase64: async () => '',
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))

import {
  appendToPart,
  applyImport,
  availableParts,
  castCreates,
  defaultCastFrom,
  defaultParts,
  fromSnapshot,
  importLoses,
  type Importable
} from '../src/lib/apply'
import type { HistoryMeta, SettingsSnapshot } from '../src/lib/db'
import { NAI_V5_FULL, inpaintingModelFor } from '../src/nai/models'
import type { CastCharacter, CastPlan, CastSlot } from '../src/nai/cast'
import { migrateCharacters, useCharacters } from '../src/stores/characters'
import { recordedSnap, useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import {
  autoSwitchChoice,
  mergePromptParts,
  undoChangesCast,
  undoPromptReplace,
  usePrompt,
  usePromptUndo,
  type Params,
  type PromptPreset
} from '../src/stores/prompt'
import { useScenes } from '../src/stores/scenes'
import { useSettings } from '../src/stores/settings'
import { useSource } from '../src/stores/source'
import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'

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
const A: PromptPreset = { id: 11, name: '작가 A', base: 'artist:aaa, 1girl', detail: 'soft light', negative: 'lowres', params: PARAMS }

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
const outfit = (mode: 'random' | 'fixed'): CastCharacter['variations'] => [
  {
    id: 50,
    kind: 'outfit',
    name: '',
    mode,
    fixedId: 52,
    items: [
      { id: 51, label: '교복', prompt: 'school uniform', weight: 1 },
      { id: 52, label: '수영복', prompt: 'swimsuit', weight: 1 }
    ]
  }
]

const minji = char(1, '민지', { variations: outfit('random') })
const haneul = char(2, '하늘')
/** 사용자가 공들인 뽑기 슬롯: 민지 3 : 하늘 1, 위치 지정 */
const RANDOM_SLOT = slot({
  id: 900,
  mode: 'random',
  candidates: [
    { kind: 'char', id: 1, weight: 3 },
    { kind: 'char', id: 2, weight: 1 }
  ],
  center: { x: 0.3, y: 0.5 }
})

const snapOf = (p: Partial<SettingsSnapshot> = {}): SettingsSnapshot => ({
  base: '1girl',
  additional: '',
  detail: '',
  negative: 'lowres',
  params: { ...PARAMS },
  chars: [],
  ...p
})

const meta = (p: Partial<HistoryMeta> = {}): HistoryMeta => ({
  id: 1,
  ts: 1,
  thumb: '',
  width: 832,
  height: 1216,
  seed: 77,
  model: PARAMS.model,
  kind: 't2i',
  prompt: '',
  negative: '',
  mime: 'image/png',
  ...p
})

function resetStores(): void {
  usePromptUndo.setState({ snap: null })
  usePrompt.setState({
    base: A.base,
    additional: '',
    detail: A.detail,
    negative: A.negative,
    params: PARAMS,
    seed: '',
    count: 1,
    presets: [A],
    activePresetId: A.id,
    presetSwitch: 'ask'
  })
  useCharacters.setState({ ...migrateCharacters({ characters: [minji, haneul], slots: [RANDOM_SLOT] }), cursors: {}, cursorEpoch: 0 })
}

beforeEach(resetStores)

// ── 1. 고친 지금 프리셋을 다시 누르기

describe('tapping the active preset while it has unsaved edits', () => {
  it('always asks, even in the automatic save modes (never overwrites the preset silently)', () => {
    const s = { ...usePrompt.getState(), base: 'artist:aaa, 1girl, EDIT' }
    for (const presetSwitch of ['saveActive', 'saveNew'] as const) {
      expect(autoSwitchChoice({ ...s, presetSwitch }, new Date(), A.id)).toBeNull()
      // 다른 프리셋으로 옮길 때는 설정대로
      expect(autoSwitchChoice({ ...s, presetSwitch, presets: [A, { ...A, id: 12, name: 'B' }] }, new Date(), 12)).not.toBeNull()
    }
    // target을 주지 않는 예전 호출은 그대로
    expect(autoSwitchChoice({ ...s, presetSwitch: 'saveActive' })).toBe('saveActive')
  })
})

// ── 2. 배경 투명 · 해상도 · 씬 프롬프트

describe('설정 적용 from a history image', () => {
  it('only offers 배경 투명 when it was actually sent (model check, inpaint model from the image)', () => {
    const on = snapOf({ params: { ...PARAMS, transparentBackground: true } })
    // V4.5: 켜 둔 값만 남고 보내지 않았다
    expect(fromSnapshot(on, 1, meta()).params.transparentBackground).toBe(false)
    expect(fromSnapshot(on).params.transparentBackground).toBe(false)
    const v5 = snapOf({ params: { ...PARAMS, model: NAI_V5_FULL, transparentBackground: true } })
    expect(fromSnapshot(v5, 1, meta({ model: NAI_V5_FULL })).params.transparentBackground).toBe(true)
    expect(fromSnapshot(v5).params.transparentBackground).toBe(true)
    // V5 Curated 인페인트는 V4.5 인페인트 모델로 가서 실리지 않았다 — 그림의 model로 안다
    const curated = 'nai-diffusion-5-curated'
    const cur = snapOf({ params: { ...PARAMS, model: curated, transparentBackground: true } })
    expect(fromSnapshot(cur, 1, meta({ model: inpaintingModelFor(curated), kind: 'inpaint' })).params.transparentBackground).toBe(
      inpaintingModelFor(curated) === curated
    )
  })

  it('uses the size of the image itself (i2i source size); a scene image keeps the main size and offers the scene size with 씬', () => {
    // 씬이 아닌 그림(i2i 소스 크기로 보낸 장 등)은 그림 크기 그대로
    const i2i = fromSnapshot(snapOf(), 5, meta({ width: 1024, height: 1024, kind: 'i2i' }))
    expect([i2i.params.width, i2i.params.height]).toEqual([1024, 1024])
    expect(i2i.scene).toBeUndefined()
    // 예전 기록의 씬 그림: 기본은 0.13.1처럼 메인 해상도, 씬 해상도는 "씬" 항목으로 따로 (씬 프롬프트 원문은 기록에 없다)
    const old = fromSnapshot(snapOf(), 5, meta({ width: 1216, height: 832, sceneName: '해변' }))
    expect([old.params.width, old.params.height]).toEqual([832, 1216])
    expect(old.scene).toEqual({ name: '해변', prompt: '', negative: '', size: { width: 1216, height: 832 } })
    expect(availableParts(old)).toContain('scene')
    expect(defaultParts(old, []).has('scene')).toBe(false)
    applyImport(old, defaultParts(old, []), null)
    expect([usePrompt.getState().params.width, usePrompt.getState().params.height]).toEqual([832, 1216])
    resetStores()
    applyImport(old, new Set(['scene']), null)
    expect([usePrompt.getState().params.width, usePrompt.getState().params.height]).toEqual([1216, 832])
    // 씬이 메인 해상도로 만든 장(씬 해상도 없음)·그림 정보 없이 부르는 예전 방식은 메인 해상도
    expect(fromSnapshot(snapOf(), 5, meta({ sceneName: '해변' })).scene).toBeUndefined()
    expect(fromSnapshot(snapOf()).params.width).toBe(832)
  })

  it('offers the scene prompt on its own (off by default) and appends it where it was sent (end of 디테일 / 네거티브)', () => {
    const data = fromSnapshot(
      snapOf({ detail: 'soft light', scene: { name: '해변', prompt: 'beach, sunset', negative: 'indoors' } }),
      5,
      meta({ sceneName: '해변' })
    )
    expect(availableParts(data)).toEqual(expect.arrayContaining(['prompt', 'scene', 'negative']))
    // 기본으로 체크하지 않는다 — 메인 프롬프트·새 프리셋에 들어가면 씬 탭에서 만들 때 두 번 붙는다
    expect(defaultParts(data, []).has('scene')).toBe(false)
    applyImport(data, defaultParts(data, []), 'B')
    expect(usePrompt.getState().detail).toBe('soft light')
    expect(usePrompt.getState().presets.find((x) => x.name === 'B')?.detail).toBe('soft light')
    resetStores()
    applyImport(data, new Set(['prompt', 'scene', 'negative']), null)
    const s = usePrompt.getState()
    expect(s.detail).toBe('soft light, beach, sunset')
    expect(s.negative).toBe('lowres, indoors')
    expect(mergePromptParts(s)).toBe('1girl, soft light, beach, sunset')
    // 씬만 고르면 지금 디테일 끝에 — 같은 그림을 다시 적용해도 두 번 붙지 않는다
    resetStores()
    applyImport(data, new Set(['scene']), null)
    expect(usePrompt.getState().detail).toBe('soft light, beach, sunset')
    applyImport(data, new Set(['scene']), null)
    expect(usePrompt.getState().detail).toBe('soft light, beach, sunset')
    expect(usePrompt.getState().negative).toBe('lowres, indoors')
  })

  it('does not append tags that are already there in that order', () => {
    expect(appendToPart('soft light, beach, sunset', 'beach, sunset')).toBe('soft light, beach, sunset')
    expect(appendToPart('beach,  sunset\n# 메모', 'beach, sunset')).toBe('beach,  sunset\n# 메모')
    // 순서가 다르거나 일부만 있으면 보낸 그대로 붙인다
    expect(appendToPart('soft light, beach', 'beach, sunset')).toBe('soft light, beach, beach, sunset')
    // 주석 안에 있는 것은 없는 것이다
    expect(appendToPart('soft light\n# beach, sunset', 'beach, sunset')).toBe('soft light, beach, sunset\n# beach, sunset')
  })

  it('reads the scene prompt of older images that only kept it with the cast (cast.scene)', () => {
    const old = snapOf({ cast: { plan: { slots: [], options: migrateCharacters({}).options, characters: [] }, scene: { prompt: 'rain', negative: '' } } })
    const data = fromSnapshot(old, 5, meta({ sceneName: '비' }))
    expect(data.scene).toEqual({ name: '비', prompt: 'rain', negative: '' })
    // 씬이 아닌 그림·빈 씬 프롬프트는 항목이 없다
    expect(availableParts(fromSnapshot(snapOf(), 5, meta()))).not.toContain('scene')
    expect(fromSnapshot(snapOf({ scene: { name: 'x', prompt: ' ', negative: '' } })).scene).toBeUndefined()
  })

  it('does not hide the appended text inside a trailing # comment line', () => {
    expect(appendToPart('', 'beach')).toBe('beach')
    expect(appendToPart('soft light,', 'beach')).toBe('soft light, beach')
    expect(appendToPart('soft light\n# 메모', 'beach')).toBe('soft light, beach\n# 메모')
    expect(appendToPart('# 메모만', 'beach')).toBe('beach\n# 메모만')
    expect(appendToPart('soft light', '  ')).toBe('soft light')
  })
})

describe('recording a scene image', () => {
  it('keeps the main settings and records the scene prompt and the scene size apart; a regenerate keeps the original', () => {
    const base = snapOf()
    const rec = recordedSnap(base, { width: 1216, height: 832 }, { name: '해변', prompt: 'beach', negative: '' })
    expect([rec.params.width, rec.params.height]).toEqual([832, 1216])
    expect(rec.scene).toEqual({ name: '해변', prompt: 'beach', negative: '', size: { width: 1216, height: 832 } })
    // 메인 해상도로 보낸 씬은 크기를 남기지 않는다. 글 없이 크기만 다른 씬은 크기만
    expect(recordedSnap(base, { width: 832, height: 1216 }, { name: '해변', prompt: 'beach', negative: '' }).scene).toEqual({
      name: '해변',
      prompt: 'beach',
      negative: ''
    })
    expect(recordedSnap(base, { width: 1216, height: 832 }, { name: '가로', prompt: '', negative: '' }).scene).toEqual({
      name: '가로',
      prompt: '',
      negative: '',
      size: { width: 1216, height: 832 }
    })
    expect(recordedSnap(base, { width: 832, height: 1216 }, { name: '빈 씬', prompt: '', negative: '' })).toBe(base)
    // 다시 생성은 씬 원문 없이(보낸 문장에 이미 들어 있다) 원본 스냅샷을 물려받는다
    expect(recordedSnap(rec, { width: 1216, height: 832 }, { name: '해변', prompt: '', negative: '' }).scene).toEqual(rec.scene)
    expect(recordedSnap(base, { width: 1216, height: 832 })).toBe(base)
    // 씬 원문이 비어 있는 기록이어도 예전 cast.scene의 글을 읽는다
    const castScene = snapOf({
      scene: { name: '비', prompt: '', negative: '', size: { width: 1216, height: 832 } },
      cast: { plan: { slots: [], options: migrateCharacters({}).options, characters: [] }, scene: { prompt: 'rain', negative: '' } }
    })
    expect(fromSnapshot(castScene).scene).toEqual({ name: '비', prompt: 'rain', negative: '', size: { width: 1216, height: 832 } })
  })

  it('end to end: a scene image applies back to what was sent (prompt, size), with the same request text', async () => {
    sent.length = 0
    await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
    useSettings.setState({ token: 'pst-test', autoSave: false, background: false, keepAwake: false, vibrate: false, streaming: false, historyLimit: 0, delayMin: 0, delayMax: 0 })
    useSource.setState({ image: null, mask: null, width: 0, height: 0, originId: null })
    useCharacters.setState({ ...migrateCharacters({}), cursors: {} })
    await useHistory.getState().init()
    usePrompt.setState({ base: '1girl', additional: '', detail: '', negative: 'lowres', params: PARAMS, presets: [], activePresetId: null })
    useScenes.setState({
      scenes: [{ id: 70, name: '해변', folderId: null, prompt: 'beach, sunset', negative: 'indoors', size: { width: 1216, height: 832 }, reserve: 1 }]
    })
    await useGeneration.getState().start({ scenes: [70] })
    for (let i = 0; i < 500 && useGeneration.getState().running; i++) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 20))
    const m = useHistory.getState().items[0]
    expect(sent).toHaveLength(1)
    expect(m.snap?.scene).toEqual({ name: '해변', prompt: 'beach, sunset', negative: 'indoors', size: { width: 1216, height: 832 } })
    expect([m.snap?.params.width, m.snap?.params.height]).toEqual([832, 1216])
    const first = sent[0]

    // 화면을 다른 것으로 바꿔 둔 뒤 설정 적용(씬까지) → 같은 시드로 생성하면 같은 요청
    usePrompt.setState({ base: 'other', negative: 'other neg', params: { ...PARAMS, width: 640, height: 640 } })
    const data = fromSnapshot(m.snap!, m.seed, m)
    expect(defaultParts(data, []).has('scene')).toBe(false)
    applyImport(data, defaultParts(data, []).add('seed').add('scene'), null)
    await useGeneration.getState().start()
    for (let i = 0; i < 500 && useGeneration.getState().running; i++) await new Promise((r) => setTimeout(r, 10))
    expect(sent).toHaveLength(2)
    expect(sent[1].input).toBe(first.input)
    expect(sent[1].parameters.negative_prompt).toBe(first.parameters.negative_prompt)
    expect([sent[1].parameters.width, sent[1].parameters.height]).toEqual([1216, 832])
    expect(sent[1].parameters.seed).toBe(first.parameters.seed)
  })
})

// ── 3. 출연 슬롯

const planOf = (slots: CastSlot[], characters: CastCharacter[]): CastPlan => ({
  slots,
  options: migrateCharacters({}).options,
  characters
})

/** 랜덤 슬롯에서 민지(교복)가 뽑힌 그림의 기록 */
function drawnImage(plan?: CastPlan): Importable {
  return fromSnapshot(
    snapOf({
      chars: [{ name: '민지', prompt: 'girl, 민지, school uniform', negative: '', center: { x: 0.3, y: 0.5 } }],
      ...(plan ? { cast: { plan } } : {})
    }),
    5,
    meta({ sent: { prompt: '', negative: '', chars: [], cast: { chars: [{ slotId: 900, charId: 1, variations: [{ group: '복장', label: '교복' }] }] } } })
  )
}

describe('설정 적용 and the cast slots', () => {
  it('leaves 캐릭터 unchecked by default when a random/sequential/chance slot exists', () => {
    const data = drawnImage(planOf([RANDOM_SLOT], [minji, haneul]))
    expect(defaultParts(data, [RANDOM_SLOT]).has('chars')).toBe(false)
    expect(defaultParts(data, [slot({ id: 1, charId: 1 })]).has('chars')).toBe(true)
    expect(defaultParts(data, []).has('chars')).toBe(true)
  })

  it('restores the image’s own slot setup instead of cloning characters', () => {
    useCharacters.setState({ slots: [slot({ id: 5, charId: 2 })] })
    const data = drawnImage(planOf([RANDOM_SLOT], [minji, haneul]))
    expect(defaultCastFrom(data)).toBe('plan')
    applyImport(data, new Set(['chars']), null)
    const s = useCharacters.getState()
    expect(s.slots).toEqual([RANDOM_SLOT])
    expect(s.characters.map((c) => c.id)).toEqual([1, 2])
    expect(s.folders).toEqual([])
  })

  it('brings back characters deleted since (same id), reuses a re-made twin, and turns a deleted folder into its characters', () => {
    const gone = char(3, '별', { folderId: 40 })
    const moon = char(4, '달', { folderId: 40 })
    const twinOld = char(6, '해')
    const twinNew = { ...char(7, '해') }
    useCharacters.setState({ characters: [minji, twinNew], folders: [] })
    const plan = planOf(
      [
        slot({ id: 901, charId: 3 }),
        slot({ id: 902, mode: 'random', candidates: [{ kind: 'folder', id: 40, weight: 2 }] }),
        slot({ id: 903, charId: 6 }),
        slot({ id: 904, charId: 99 })
      ],
      [gone, moon, twinOld]
    )
    applyImport(drawnImage(plan), new Set(['chars']), null)
    const s = useCharacters.getState()
    const ids = s.characters.map((c) => c.id).sort()
    expect(ids).toEqual([1, 3, 4, 7])
    // 지운 캐릭터는 그때 내용 그대로, "가져온 캐릭터" 폴더에 (지운 폴더 40은 없으므로)
    const folder = s.folders.find((f) => f.name === '가져온 캐릭터')!
    expect(s.characters.find((c) => c.id === 3)).toEqual({ ...gone, folderId: folder.id })
    expect(s.slots.map((x) => [x.id, x.mode, x.charId])).toEqual([
      [901, 'fixed', 3],
      [902, 'random', null],
      [903, 'fixed', 7]
    ])
    expect(s.slots[1].candidates).toEqual([
      { kind: 'char', id: 3, weight: 1 },
      { kind: 'char', id: 4, weight: 1 }
    ])
  })

  it('"이 그림의 캐릭터": uses a library character that sends exactly the same, otherwise one clearly named copy (reused next time)', () => {
    // 복장이 고정(수영복)인 민지는 그 캡션을 늘 그대로 보낸다
    useCharacters.setState({ characters: [char(1, '민지', { variations: outfit('fixed') })], slots: [] })
    const swim = fromSnapshot(snapOf({ chars: [{ name: '민지', prompt: 'girl, 민지, swimsuit', negative: '' }] }))
    applyImport(swim, new Set(['chars']), null)
    expect(useCharacters.getState().slots.map((x) => x.charId)).toEqual([1])
    expect(useCharacters.getState().characters).toHaveLength(1)

    // 무작위 복장이라 똑같이 보낼 수 없으면 뽑힌 변형을 붙인 이름으로 하나 만들고, 다음에는 그것을 다시 쓴다
    resetStores()
    const data = drawnImage(planOf([RANDOM_SLOT], [minji, haneul]))
    applyImport(data, new Set(['chars']), null, { castFrom: 'image' })
    let s = useCharacters.getState()
    const made = s.characters.find((c) => c.id === s.slots[0].charId)!
    expect(made.name).toBe('민지 (교복)')
    expect(s.slots[0].center).toEqual({ x: 0.3, y: 0.5 })
    applyImport(data, new Set(['chars']), null, { castFrom: 'image' })
    s = useCharacters.getState()
    expect(s.characters).toHaveLength(3)
    expect(s.slots.map((x) => x.charId)).toEqual([made.id])
  })

  it('되돌리기 brings back the slots and their sequence positions (and can be redone)', () => {
    // 순서 자리는 순차 슬롯만 쓴다 (무작위 슬롯의 자리는 되돌려도 되살리지 않는다 — tests/characters-apply-v014d.test.ts)
    const SEQ_SLOT: CastSlot = { ...RANDOM_SLOT, mode: 'sequential' }
    useCharacters.setState({ slots: [SEQ_SLOT], cursors: { 'slot:900': 4, 'var:1:50': 2 } })
    const data = drawnImage()
    // 프롬프트는 깨끗한 상태 — 슬롯만 바꿔도 되돌릴 수 있어야 한다
    const r = applyImport(data, new Set(['chars']), null)
    expect(r.undoable).toBe(true)
    expect(useCharacters.getState().slots[0].mode).toBe('fixed')
    expect(useCharacters.getState().cursors['slot:900']).toBeUndefined()
    expect(undoChangesCast()).toBe(true)
    // 그사이 변형 자리는 나아갔다
    useCharacters.setState((c) => ({ cursors: { ...c.cursors, 'var:1:50': 3 } }))
    expect(undoPromptReplace()).toBe(true)
    let s = useCharacters.getState()
    expect(s.slots).toEqual([SEQ_SLOT])
    expect(s.cursors).toEqual({ 'slot:900': 4, 'var:1:50': 3 })
    // 되돌리기 취소
    expect(undoPromptReplace()).toBe(true)
    s = useCharacters.getState()
    expect(s.slots[0].mode).toBe('fixed')
  })

  it('되돌리기 does not bring back a character deleted in the meantime', () => {
    applyImport(drawnImage(), new Set(['chars']), null)
    useCharacters.getState().deleteCharacter(2)
    undoPromptReplace()
    expect(useCharacters.getState().slots[0].candidates).toEqual([{ kind: 'char', id: 1, weight: 3 }])
  })

  it('applying into an empty cast can be undone back to no slots; without 캐릭터 the cast and the undo are left alone', () => {
    useCharacters.setState({ slots: [] })
    const r = applyImport(drawnImage(), new Set(['prompt', 'chars']), null)
    expect(r.undoable).toBe(true)
    expect(useCharacters.getState().slots).toHaveLength(1)
    expect(undoPromptReplace()).toBe(true)
    expect(useCharacters.getState().slots).toEqual([])
    // 되돌리기 취소로 다시 넣을 수 있다
    expect(undoPromptReplace()).toBe(true)
    expect(useCharacters.getState().slots).toHaveLength(1)
    // 같은 슬롯이 되면 바꾼 것이 없다
    resetStores()
    useCharacters.setState({ slots: [] })
    expect(applyImport(fromSnapshot(snapOf()), new Set(['chars']), null).undoable).toBe(false)
    resetStores()
    applyImport(drawnImage(), new Set(['prompt']), null)
    expect(useCharacters.getState().slots).toEqual([RANDOM_SLOT])
    expect(usePromptUndo.getState().snap).toBeNull()
  })

  it('"그때 출연 설정" only re-creates deleted characters that a restored slot actually draws, and says which', () => {
    const gone = char(3, '지운 캐릭터')
    const old = char(4, '예전 후보')
    useCharacters.setState({ characters: [minji, haneul], folders: [], slots: [] })
    const plan = planOf(
      [
        // 고정에서 무작위로 바꾼 슬롯 — charId 3은 뽑지 않는 예전 값
        slot({ id: 910, mode: 'random', charId: 3, candidates: [{ kind: 'char', id: 1, weight: 1 }] }),
        // 무작위에서 고정으로 바꾼 슬롯 — 후보 4는 뽑지 않는 예전 값
        slot({ id: 911, charId: 2, candidates: [{ kind: 'char', id: 4, weight: 1 }, { kind: 'folder', id: 77, weight: 1 }] })
      ],
      [minji, haneul, gone, old]
    )
    const data = drawnImage(plan)
    expect(castCreates(data, 'plan')).toEqual([])
    const r = applyImport(data, new Set(['chars']), null)
    expect(r.created).toEqual([])
    const s = useCharacters.getState()
    expect(s.characters.map((c) => c.id)).toEqual([1, 2])
    expect(s.folders).toEqual([])
    expect(s.slots.map((x) => [x.id, x.mode, x.charId, x.candidates])).toEqual([
      [910, 'random', null, [{ kind: 'char', id: 1, weight: 1 }]],
      [911, 'fixed', 2, []]
    ])
    // 실제로 뽑는 지운 캐릭터는 다시 만들고, 미리 보기(아무것도 바꾸지 않는다)와 결과가 그 이름을 알린다
    resetStores()
    useCharacters.setState({ characters: [minji], folders: [], slots: [] })
    const drawsGone = drawnImage(planOf([slot({ id: 912, charId: 3 }), RANDOM_SLOT], [minji, haneul, gone]))
    expect(castCreates(drawsGone, 'plan')).toEqual(['지운 캐릭터', '하늘'])
    expect(useCharacters.getState().characters.map((c) => c.id)).toEqual([1])
    expect(applyImport(drawsGone, new Set(['chars']), null).created).toEqual(['지운 캐릭터', '하늘'])
    expect(useCharacters.getState().characters.map((c) => c.id)).toEqual([1, 3, 2])
    // "이 그림의 캐릭터"도 미리 알린다
    resetStores()
    expect(castCreates(drawnImage(), 'image')).toEqual(['민지 (교복)'])
    expect(useCharacters.getState().characters).toHaveLength(2)
  })
})

// ── 4. 저장하지 않은 내용 경고

describe('what applying would replace', () => {
  const data: Importable = {
    base: 'imported',
    additional: 'smile',
    detail: '',
    negative: 'lowres',
    params: { steps: 40 },
    chars: [],
    scene: { name: '해변', prompt: 'beach', negative: '' }
  }

  it('lists only unsaved parts that the checked items change', () => {
    const s = usePrompt.getState()
    expect(importLoses(data, new Set(['prompt', 'sampling']), s)).toEqual([])
    const edited = { ...s, base: 'artist:aaa, 1girl, EDIT', additional: 'sitting', params: { ...PARAMS, steps: 23 } }
    expect(importLoses(data, new Set(['prompt']), edited)).toEqual(['고정', '가변'])
    // 생성 설정만 고쳤어도 샘플링을 가져오면 바뀐다 (예전 경고는 프롬프트·네거티브만 봤다)
    expect(importLoses(data, new Set(['sampling']), edited)).toEqual(['생성 설정'])
    expect(importLoses(data, new Set(['size']), edited)).toEqual([])
    // 씬 프롬프트는 디테일 끝에 덧붙기만 한다 (고친 디테일은 남는다) — 프롬프트를 가져오면 바뀐다
    expect(importLoses(data, new Set(['scene']), { ...s, detail: 'EDITED detail' })).toEqual([])
    expect(importLoses(data, new Set(['prompt', 'scene']), { ...s, detail: 'EDITED detail' })).toEqual(['디테일'])
    expect(importLoses(data, new Set(['negative']), edited)).toEqual([])
    // 씬 해상도도 생성 설정을 바꾼다
    const sized: Importable = { ...data, scene: { name: '해변', prompt: 'beach', negative: '', size: { width: 1216, height: 832 } } }
    expect(importLoses(sized, new Set(['scene']), edited)).toEqual(['생성 설정'])
    expect(importLoses(sized, new Set(['scene']), { ...edited, params: { ...edited.params, width: 1216, height: 832 } })).toEqual([])
  })
})
