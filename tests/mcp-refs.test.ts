/**
 * MCP 레퍼런스·원본 도구 — 모델마다 보내는지·강도·비용 보기, 값 확인(없는 id·범위·칸), 앱 승인(승인·거절),
 * 승인하는 동안 바뀌면 덮어쓰지 않기, 정보 추출값을 인코딩 열쇠와 맞추기, only, 원본 강도·마스크·빼기
 */
import 'fake-indexeddb/auto'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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

import { refHandlers } from '../src/mcpRefs'
import { BUSY, RequestError, type McpCtx } from '../src/mcpCore'
import { useGeneration } from '../src/stores/generation'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useRefs, vibeKey, type CharRef, type Vibe } from '../src/stores/refs'
import { useSettings } from '../src/stores/settings'
import { useSource } from '../src/stores/source'
import { useToast } from '../src/stores/toast'
import type { SubscriptionInfo } from '../src/nai/types'

const V45 = 'nai-diffusion-4-5-full'
const V5 = 'nai-diffusion-5-full'
const V5C = 'nai-diffusion-5-curated'
const V5M = 'nai-diffusion-5-full-medium'

type Data = Record<string, unknown> & { notes: string[] }
type Item = Record<string, unknown>

function ctx(impl: (summary: string, action?: string) => Promise<void> = async () => {}) {
  const ask = vi.fn(impl)
  const c: McpCtx = { ask, approver: { live: () => true, ready: () => true, ask: async () => 'approved' } }
  return { ask, c }
}

async function call(key: string, a: Record<string, unknown>, c: McpCtx = ctx().c): Promise<Data> {
  const reply = await refHandlers[key](a, c)
  return (reply as { data: Data }).data
}

function vibe(id: number, patch: Partial<Vibe> = {}): Vibe {
  return { id, name: `바이브 ${id}`, image: 'IMGBODY', thumb: 'data:THUMB', strength: 0.6, infoExtracted: 1, enabled: true, encodings: {}, ...patch }
}

function ref(id: number, patch: Partial<CharRef> = {}): CharRef {
  return {
    id,
    name: `레퍼런스 ${id}`,
    image: 'IMGBODY',
    thumb: 'data:THUMB',
    type: 'character&style',
    strength: 1,
    fidelity: 1,
    enabled: true,
    ...patch
  }
}

const byId = (list: unknown, id: number): Item => (list as Item[]).find((x) => x.id === id)!
const charRef = (id: number): CharRef => useRefs.getState().charRefs.find((r) => r.id === id)!
const vibeOf = (id: number): Vibe => useRefs.getState().vibes.find((v) => v.id === id)!

const opus = { tier: 'opus', anlasFixed: 0, anlasPurchased: 0 } as SubscriptionInfo
const noSource = {
  image: null,
  width: 0,
  height: 0,
  mask: null,
  strength: 0.7,
  noise: 0,
  other: { strength: 1, noise: 0 },
  originId: null,
  maskBaseId: null,
  sizeRestore: null
}

function model(m: string, size = { width: 832, height: 1216 }): void {
  usePrompt.setState({ params: withParamDefaults({ model: m, steps: 28, ...size }), count: 1 })
}

function inpaint(): void {
  useSource.setState({ image: 'SRC', width: 832, height: 1216, mask: 'data:MASK', strength: 1, noise: 0, other: { strength: 0.7, noise: 0.1 } })
}

beforeAll(async () => {
  await useRefs.persist.rehydrate()
})

beforeEach(() => {
  useRefs.setState({ vibes: [], charRefs: [], hydrated: true })
  useSource.setState(noSource)
  useSettings.setState({ subscription: null })
  useGeneration.setState({ running: false, preparing: false, queue: [] })
  useToast.setState({ text: null, action: null })
  model(V45)
})

describe('list_references', () => {
  it('V4.5: vibes are sent, refs follow V4.5 rules, no image bodies leave the app', async () => {
    useRefs.setState({
      vibes: [
        vibe(1, { encodings: { [vibeKey(V45, 1)]: 'ENCBODY' } }),
        vibe(2, { infoExtracted: 0.5 }),
        vibe(3, { image: '', encodings: { [vibeKey(V45, 0.7)]: 'ENCBODY' } }),
        vibe(4, { enabled: false })
      ],
      charRefs: [ref(10, { strength: 2.5 }), ref(11, { type: 'costume' }), ref(12, { enabled: false })]
    })
    const d = await call('list_references', {})
    expect(d).toMatchObject({ model: V45, sentModel: V45, inpaint: false, blockReason: null, hydrated: true, source: null })
    expect(d.caps).toEqual({ vibes: true, characterReferences: true, referenceStrengthMax: 1, referenceFidelity: true, outfitReference: false })
    expect(byId(d.vibes, 1)).toMatchObject({ encodedForModel: true, encodedValues: [1], sent: true, willFail: false })
    expect(byId(d.vibes, 2)).toMatchObject({ encodedForModel: false, sent: true, willFail: false, hasOriginal: true })
    expect(byId(d.vibes, 3)).toMatchObject({ encodedValues: [0.7], sent: true, willFail: true, hasOriginal: false })
    expect(byId(d.vibes, 4)).toMatchObject({ sent: false, willFail: false })
    expect(byId(d.charRefs, 10)).toMatchObject({ sent: true, strength: 2.5, effectiveStrength: 1, sameOutfit: true })
    expect(byId(d.charRefs, 11)).toMatchObject({ sent: false, sameOutfit: null })
    expect(byId(d.charRefs, 11).unsentReason).toMatch(/의상/)
    expect(byId(d.charRefs, 12)).toMatchObject({ sent: false })
    expect(byId(d.charRefs, 12).unsentReason).toBeUndefined()
    // 보내는 레퍼런스 1개 × 5, 바이브 3개(4개 이하라 덧붙지 않음), 인코딩할 수 있는 것 1개 × 2
    expect(d.anlasPerImage).toBe(5)
    expect(d.vibeEncodingAnlas).toBe(2)
    const notes = d.notes.join('\n')
    expect(notes).toMatch(/「바이브 3」 바이브는 원본이 없고/)
    expect(notes).toMatch(/의상\(costume\) 레퍼런스 1개/)
    expect(notes).toMatch(/강도가 1를 넘는 레퍼런스 1개는 1로/)
    expect(notes).toMatch(/Opus 무료 생성에도 부과/)
    const json = JSON.stringify(d)
    for (const body of ['IMGBODY', 'THUMB', 'ENCBODY', 'encodings', 'image"', 'thumb']) expect(json).not.toContain(body)
  })

  it('V5 Full: vibes are not sent, costume and strength up to 5 are, fidelity is unused', async () => {
    model(V5)
    useRefs.setState({ vibes: [vibe(1)], charRefs: [ref(10, { strength: 2.5 }), ref(11, { type: 'costume' })] })
    const d = await call('list_references', {})
    expect(d.caps).toMatchObject({ vibes: false, characterReferences: true, referenceStrengthMax: 5, referenceFidelity: false, outfitReference: true })
    expect(byId(d.vibes, 1)).toMatchObject({ sent: false, willFail: false })
    expect(byId(d.charRefs, 10)).toMatchObject({ sent: true, effectiveStrength: 2.5 })
    expect(byId(d.charRefs, 11)).toMatchObject({ sent: true })
    expect(d.anlasPerImage).toBe(10)
    expect(d.vibeEncodingAnlas).toBe(0)
    expect(d.notes.join('\n')).toMatch(/바이브 1개는 V5 모델에서 보내지 않습니다/)
    expect(d.notes.join('\n')).toMatch(/충실도/)
  })

  it('V5 Full inpaint and V5 Medium block references; V5 Curated inpaint uses V4.5 rules', async () => {
    useRefs.setState({ charRefs: [ref(10, { strength: 3 }), ref(11, { type: 'costume' })] })
    model(V5)
    inpaint()
    let d = await call('list_references', {})
    expect(d).toMatchObject({ sentModel: 'nai-diffusion-5-full-inpainting', inpaint: true, anlasPerImage: 0 })
    expect(d.blockReason).toMatch(/V5 Full 인페인트/)
    expect((d.caps as Item).characterReferences).toBe(false)
    expect(byId(d.charRefs, 10)).toMatchObject({ sent: false })
    expect(byId(d.charRefs, 10).unsentReason).toMatch(/V5 Full 인페인트/)
    expect(d.source).toMatchObject({ kind: 'inpaint', width: 832, height: 1216, strength: 1, noise: 0, otherMode: { kind: 'i2i', strength: 0.7, noise: 0.1 } })

    model(V5C)
    d = await call('list_references', {})
    expect(d.sentModel).toBe('nai-diffusion-4-5-curated-inpainting')
    expect(d.blockReason).toBeNull()
    expect(byId(d.charRefs, 10)).toMatchObject({ sent: true, effectiveStrength: 1 })
    expect(byId(d.charRefs, 11)).toMatchObject({ sent: false })
    expect(d.notes.join('\n')).toMatch(/V4\.5 규칙/)

    useSource.setState(noSource)
    model(V5M)
    d = await call('list_references', {})
    expect(d.blockReason).toMatch(/V5 Medium/)
    expect(d.anlasPerImage).toBe(0)
  })

  it('says so while the list is still loading', async () => {
    useRefs.setState({ hydrated: false })
    const d = await call('list_references', {})
    expect(d.hydrated).toBe(false)
    expect(d.notes.join('\n')).toMatch(/불러오는 중/)
  })
})

describe('set_references validation (never asks)', () => {
  beforeEach(() => {
    useRefs.setState({ vibes: [vibe(1)], charRefs: [ref(10), ref(11, { type: 'style' })] })
  })

  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['nothing given', {}, /charRefs나 vibes/],
    ['unknown ref id', { charRefs: [{ id: 99, enabled: false }] }, /없는 정밀 레퍼런스 id: 99/],
    ['unknown vibe id', { vibes: [{ id: 98, enabled: false }] }, /없는 바이브 id: 98/],
    ['same id twice', { charRefs: [{ id: 10 }, { id: 10 }] }, /두 번/],
    ['not an array', { charRefs: { id: 10 } }, /배열/],
    ['image field', { charRefs: [{ id: 10, image: 'AAAA' }] }, /쓸 수 없는 칸: image/],
    ['encodings field', { vibes: [{ id: 1, encodings: {} }] }, /쓸 수 없는 칸: encodings/],
    ['bad type', { charRefs: [{ id: 10, type: 'outfit' }] }, /type은/],
    ['strength over 5', { charRefs: [{ id: 10, strength: 6 }] }, /strength는 0~5/],
    ['fidelity over 1', { charRefs: [{ id: 10, fidelity: 1.5 }] }, /fidelity는 0~1/],
    ['sameOutfit on style', { charRefs: [{ id: 11, sameOutfit: true }] }, /character·character&style/],
    ['sameOutfit not boolean', { charRefs: [{ id: 10, sameOutfit: 'yes' }] }, /sameOutfit은 true·false 또는 null/],
    ['blank name', { charRefs: [{ id: 10, name: '   ' }] }, /name은/],
    ['vibe strength', { vibes: [{ id: 1, strength: 1.2 }] }, /strength는 0~1/],
    ['infoExtracted 0', { vibes: [{ id: 1, infoExtracted: 0 }] }, /infoExtracted는 0.01~1/],
    ['only without enabled', { only: true, charRefs: [{ id: 10, strength: 0.5 }] }, /only=true면 charRefs/],
    ['only not boolean', { only: 'yes', charRefs: [] }, /only는/]
  ]
  for (const [label, args, message] of cases) {
    it(label, async () => {
      const { ask, c } = ctx()
      await expect(refHandlers.set_references(args, c)).rejects.toThrow(message)
      expect(ask).not.toHaveBeenCalled()
    })
  }

  it('refuses before the list is loaded and while generating', async () => {
    const { ask, c } = ctx()
    useRefs.setState({ hydrated: false })
    await expect(refHandlers.set_references({ charRefs: [{ id: 10, enabled: false }] }, c)).rejects.toThrow(/불러오는 중/)
    useRefs.setState({ hydrated: true })
    useGeneration.setState({ running: true })
    await expect(refHandlers.set_references({ charRefs: [{ id: 10, enabled: false }] }, c)).rejects.toThrow(BUSY)
    expect(ask).not.toHaveBeenCalled()
  })

  it('a call that changes nothing returns the view without asking', async () => {
    const { ask, c } = ctx()
    const before = useRefs.getState()
    const d = await call('set_references', { charRefs: [{ id: 10, enabled: true, strength: 1, type: 'character&style', sameOutfit: true }] }, c)
    expect(d.changed).toBe(0)
    expect(d.notes[0]).toMatch(/바꾸지 않았습니다/)
    expect(ask).not.toHaveBeenCalled()
    expect(useRefs.getState()).toBe(before)
  })

  it('errors are RequestError so the AI sees the reason', async () => {
    await expect(refHandlers.set_references({ charRefs: [{ id: 99 }] }, ctx().c)).rejects.toBeInstanceOf(RequestError)
  })
})

describe('set_references approval and effects', () => {
  it('applies every change after one approval and keeps the UI invariants', async () => {
    useRefs.setState({
      vibes: [vibe(1)],
      charRefs: [ref(10, { type: 'character', sameOutfit: true }), ref(11, { strength: 0.5 }), ref(12, { enabled: false })]
    })
    const { ask, c } = ctx()
    const d = await call(
      'set_references',
      {
        charRefs: [
          { id: 10, type: 'character&style', name: '  앨리스  ' },
          { id: 11, strength: 1.234, fidelity: 0.456 },
          { id: 12, enabled: true }
        ],
        vibes: [{ id: 1, strength: 0.42 }]
      },
      c
    )
    expect(ask).toHaveBeenCalledTimes(1)
    const summary = ask.mock.calls[0][0]
    expect(summary).toMatch(/^레퍼런스·바이브 변경 · 4개 항목/)
    expect(summary).toContain('정밀 레퍼런스 「레퍼런스 10」')
    expect(summary).toContain('· 종류: 캐릭터 → 캐릭터+스타일')
    expect(summary).toContain('· 이름: 레퍼런스 10 → 앨리스')
    expect(summary).toContain('· 강도: 0.5 → 1.23')
    expect(summary).toContain('· 사용: 꺼짐 → 켜짐')
    expect(summary).toContain('바이브 「바이브 1」')
    expect(summary).toContain('이미지 1장마다 레퍼런스·바이브 비용: 10 → 15 Anlas')
    // 종류를 바꾸면 같은 의상 선호는 그 종류의 기본값으로
    expect(charRef(10)).toMatchObject({ type: 'character&style', name: '앨리스', sameOutfit: undefined })
    expect(charRef(11)).toMatchObject({ strength: 1.23, fidelity: 0.46 })
    expect(charRef(12).enabled).toBe(true)
    expect(charRef(10).image).toBe('IMGBODY')
    expect(vibeOf(1).strength).toBe(0.42)
    expect(d).toMatchObject({ changed: 4, anlasPerImage: 15 })
    expect(typeof d.estimatedAnlas).toBe('number')
    expect(typeof d.mcpEstimatedAnlas).toBe('number')
  })

  it('stores V5 strength above 1 and says V4.5 sends 1; fidelity on V5 is stored but unused', async () => {
    useRefs.setState({ charRefs: [ref(10)] })
    let d = await call('set_references', { charRefs: [{ id: 10, strength: 3 }] })
    expect(charRef(10).strength).toBe(3)
    expect(byId(d.charRefs, 10)).toMatchObject({ strength: 3, effectiveStrength: 1 })
    expect(d.notes.join('\n')).toMatch(/1까지만 보냅니다/)
    model(V5)
    d = await call('set_references', { charRefs: [{ id: 10, fidelity: 0.3 }] })
    expect(charRef(10).fidelity).toBe(0.3)
    expect(d.notes.join('\n')).toMatch(/충실도\(fidelity\)를 쓰지 않습니다 — 저장만/)
  })

  it('sameOutfit null goes back to the type default', async () => {
    model(V5)
    useRefs.setState({ charRefs: [ref(10, { type: 'character', sameOutfit: true })] })
    const d = await call('set_references', { charRefs: [{ id: 10, sameOutfit: null }] })
    expect(charRef(10).sameOutfit).toBeUndefined()
    expect(byId(d.charRefs, 10).sameOutfit).toBe(false)
  })

  it('infoExtracted reuses the exact cached value so no paid re-encode happens', async () => {
    useRefs.setState({
      vibes: [
        vibe(1, { encodings: { [vibeKey(V45, 1)]: 'E', [vibeKey(V45, 0.15)]: 'E' } }),
        vibe(2, { encodings: { [vibeKey(V45, 0.333)]: 'E' } }),
        vibe(3)
      ]
    })
    const { ask, c } = ctx()
    const d = await call('set_references', { vibes: [{ id: 1, infoExtracted: 0.1 + 0.05 }, { id: 2, infoExtracted: 0.33 }, { id: 3, infoExtracted: 0.456 }] }, c)
    expect(Object.is(vibeOf(1).infoExtracted, 0.15)).toBe(true)
    expect(vibeOf(2).infoExtracted).toBe(0.333)
    expect(vibeOf(3).infoExtracted).toBe(0.46)
    expect(byId(d.vibes, 1)).toMatchObject({ encodedForModel: true })
    expect(byId(d.vibes, 2)).toMatchObject({ encodedForModel: true })
    expect(byId(d.vibes, 3)).toMatchObject({ encodedForModel: false })
    expect(d.vibeEncodingAnlas).toBe(2)
    expect(ask.mock.calls[0][0]).toContain('다음 생성의 바이브 인코딩: 4 → 2 Anlas')
  })

  it('a vibe without its original only takes encoded values', async () => {
    useRefs.setState({ vibes: [vibe(1, { image: '', infoExtracted: 1, encodings: { [vibeKey(V45, 1)]: 'E', [vibeKey(V45, 0.5)]: 'E' } })] })
    const { ask, c } = ctx()
    await expect(refHandlers.set_references({ vibes: [{ id: 1, infoExtracted: 0.7 }] }, c)).rejects.toThrow(/원본 그림이 없어.*0\.5, 1/)
    expect(ask).not.toHaveBeenCalled()
    await call('set_references', { vibes: [{ id: 1, infoExtracted: 0.5 }] }, c)
    expect(vibeOf(1).infoExtracted).toBe(0.5)
  })

  it('vibe value changes also warn that asset projects use them (and may re-encode)', async () => {
    useRefs.setState({ vibes: [vibe(1), vibe(2, { enabled: false })] })
    const { ask, c } = ctx()
    let d = await call('set_references', { vibes: [{ id: 1, strength: 0.3 }] }, c)
    expect(ask.mock.calls[0][0]).toMatch(/에셋 프로젝트가 이 레퍼런스·바이브를 골라 두었으면/)
    expect(d.notes.join('\n')).toMatch(/에셋 프로젝트/)
    expect(ask.mock.calls[0][0]).not.toMatch(/프로젝트 생성 때 인코딩/)
    d = await call('set_references', { vibes: [{ id: 2, infoExtracted: 0.42 }] }, c)
    expect(ask.mock.calls[1][0]).toMatch(/에셋 프로젝트/)
    expect(ask.mock.calls[1][0]).toMatch(/프로젝트 생성 때 인코딩합니다 \(바이브마다 2 Anlas\)/)
    // 켜기만 바꾸면 프로젝트(꺼 둔 것도 골라 씀)에는 미치지 않는다
    await call('set_references', { vibes: [{ id: 2, enabled: true }] }, c)
    expect(ask.mock.calls[2][0]).not.toMatch(/에셋 프로젝트/)
  })

  it('V5 screen: a vibe without its original takes any V4·V4.5 encoded value, shows them per model, and names the models it works on', async () => {
    model(V5)
    const V4 = 'nai-diffusion-4-full'
    useRefs.setState({
      vibes: [vibe(1, { image: '', infoExtracted: 0.7, encodings: { [vibeKey(V4, 0.5)]: 'E', [vibeKey(V45, 0.7)]: 'E', [vibeKey(V45, 0.2)]: 'E' } })]
    })
    const list = await call('list_references', {})
    expect(byId(list.vibes, 1)).toMatchObject({ encodedValues: [], encodedByModel: { [V4]: [0.5], [V45]: [0.2, 0.7] } })
    const { ask, c } = ctx()
    await expect(refHandlers.set_references({ vibes: [{ id: 1, infoExtracted: 0.9 }] }, c)).rejects.toThrow(/원본 그림이 없어/)
    const d = await call('set_references', { vibes: [{ id: 1, infoExtracted: 0.5 }] }, c)
    expect(vibeOf(1).infoExtracted).toBe(0.5)
    const summary = ask.mock.calls[0][0]
    expect(summary).toMatch(/「바이브 1」 바이브는 원본이 없어 정보 추출 0\.5로는 V4 Full에서만 생성할 수 있습니다/)
    expect(d.notes.join('\n')).toMatch(/V4 Full에서만/)
  })

  it('V4.5 screen does not add per-model values', async () => {
    useRefs.setState({ vibes: [vibe(1, { encodings: { [vibeKey(V45, 1)]: 'E' } })] })
    const d = await call('list_references', {})
    expect(byId(d.vibes, 1).encodedByModel).toBeUndefined()
  })

  it('V4.5 screen: a vibe without its original names the models that hold the new value too', async () => {
    const V4 = 'nai-diffusion-4-full'
    useRefs.setState({
      vibes: [vibe(1, { image: '', infoExtracted: 1, encodings: { [vibeKey(V45, 1)]: 'E', [vibeKey(V45, 0.5)]: 'E', [vibeKey(V4, 1)]: 'E' } })]
    })
    const { ask, c } = ctx()
    const d = await call('set_references', { vibes: [{ id: 1, infoExtracted: 0.5 }] }, c)
    expect(vibeOf(1).infoExtracted).toBe(0.5)
    // V4 Full에는 0.5 인코딩이 없다 — 에셋 프로젝트·다른 모델로는 생성이 멈춘다
    expect(ask.mock.calls[0][0]).toMatch(/정보 추출 0\.5로는 V4\.5 Full에서만 생성할 수 있습니다/)
    expect(d.notes.join('\n')).toMatch(/V4\.5 Full에서만/)
  })

  it('a vibe without its original gets no note when every V4·V4.5 model holds the new value', async () => {
    const all = ['nai-diffusion-4-5-full', 'nai-diffusion-4-5-curated', 'nai-diffusion-4-full', 'nai-diffusion-4-curated-preview']
    const encodings = Object.fromEntries(all.flatMap((m) => [[vibeKey(m, 1), 'E'], [vibeKey(m, 0.5), 'E']]))
    useRefs.setState({ vibes: [vibe(1, { image: '', infoExtracted: 1, encodings })] })
    const { ask, c } = ctx()
    const d = await call('set_references', { vibes: [{ id: 1, infoExtracted: 0.5 }] }, c)
    expect(ask.mock.calls[0][0]).not.toMatch(/에서만 생성할 수 있습니다/)
    expect(d.notes.join('\n')).not.toMatch(/생성이 멈춤/)
  })

  it('only=true keeps just the listed ones on, per given list', async () => {
    useRefs.setState({
      vibes: [vibe(1), vibe(2)],
      charRefs: [ref(10), ref(11), ref(12, { enabled: false })]
    })
    let d = await call('set_references', { only: true, charRefs: [{ id: 12, enabled: true }] })
    expect(useRefs.getState().charRefs.map((r) => r.enabled)).toEqual([false, false, true])
    // 주지 않은 바이브는 그대로
    expect(useRefs.getState().vibes.map((v) => v.enabled)).toEqual([true, true])
    expect(d.changed).toBe(3)
    // 빈 목록 = 그 종류 모두 끄기
    d = await call('set_references', { only: true, vibes: [] })
    expect(useRefs.getState().vibes.map((v) => v.enabled)).toEqual([false, false])
    expect(d.changed).toBe(2)
  })

  it('a refused approval changes nothing', async () => {
    useRefs.setState({ charRefs: [ref(10)] })
    const before = useRefs.getState().charRefs
    const { c } = ctx(async () => {
      throw new RequestError('승인되지 않았거나 만료되었습니다.')
    })
    await expect(refHandlers.set_references({ charRefs: [{ id: 10, enabled: false }] }, c)).rejects.toThrow(/승인되지 않았/)
    expect(useRefs.getState().charRefs).toBe(before)
  })

  it('does not overwrite what the user changed during the approval', async () => {
    useRefs.setState({ charRefs: [ref(10), ref(11)] })
    const { c } = ctx(async () => {
      useRefs.getState().patchCharRef(11, { strength: 0.2 })
    })
    await expect(refHandlers.set_references({ charRefs: [{ id: 10, enabled: false }] }, c)).rejects.toThrow(/승인하는 동안/)
    expect(charRef(10).enabled).toBe(true)
    expect(charRef(11).strength).toBe(0.2)

    // 모델을 바꿔도 (보내는 규칙이 달라진다)
    const { c: c2 } = ctx(async () => {
      usePrompt.getState().patchParams({ model: V5 })
    })
    await expect(refHandlers.set_references({ charRefs: [{ id: 10, enabled: false }] }, c2)).rejects.toThrow(/승인하는 동안/)
    expect(charRef(10).enabled).toBe(true)
  })

  it('refuses if a generation started during the approval', async () => {
    useRefs.setState({ charRefs: [ref(10)] })
    const { c } = ctx(async () => {
      useGeneration.setState({ running: true })
    })
    await expect(refHandlers.set_references({ charRefs: [{ id: 10, enabled: false }] }, c)).rejects.toThrow(BUSY)
    expect(charRef(10).enabled).toBe(true)
  })
})

describe('set_source', () => {
  const cases: [string, Record<string, unknown>, RegExp][] = [
    ['nothing given', {}, /바꿀 항목/],
    ['clear with others', { clear: true, strength: 0.5 }, /clear는 다른 항목과/],
    ['strength 0', { strength: 0 }, /strength는 0.01~1/],
    ['noise 1', { noise: 1 }, /noise는 0~0.99/],
    ['removeMask not boolean', { removeMask: 1 }, /removeMask는/]
  ]
  for (const [label, args, message] of cases) {
    it(label, async () => {
      inpaint()
      const { ask, c } = ctx()
      await expect(refHandlers.set_source(args, c)).rejects.toThrow(message)
      expect(ask).not.toHaveBeenCalled()
    })
  }

  it('needs a source, and a mask for removeMask', async () => {
    const { ask, c } = ctx()
    await expect(refHandlers.set_source({ strength: 0.5 }, c)).rejects.toThrow(/원본이 없습니다/)
    useSource.setState({ image: 'SRC', width: 832, height: 1216 })
    await expect(refHandlers.set_source({ removeMask: true }, c)).rejects.toThrow(/마스크가 없습니다/)
    expect(ask).not.toHaveBeenCalled()
  })

  it('removeMask comes first, so strength and noise land in the i2i values', async () => {
    inpaint()
    const { ask, c } = ctx()
    const d = await call('set_source', { removeMask: true, strength: 0.456, noise: 0.2 }, c)
    const summary = ask.mock.calls[0][0]
    expect(summary).toContain('마스크: 있음 → 없음')
    expect(summary).toContain('i2i 강도: 0.7 → 0.46')
    expect(summary).toContain('i2i 노이즈: 0.1 → 0.2')
    expect(useSource.getState()).toMatchObject({ mask: null, strength: 0.46, noise: 0.2, other: { strength: 1, noise: 0 } })
    expect(d).toMatchObject({ changed: true, source: { kind: 'i2i', strength: 0.46, noise: 0.2 } })
  })

  it('strength alone changes the current (inpaint) values', async () => {
    inpaint()
    await call('set_source', { strength: 0.8 })
    expect(useSource.getState()).toMatchObject({ mask: 'data:MASK', strength: 0.8, noise: 0, other: { strength: 0.7, noise: 0.1 } })
  })

  it('a call that changes nothing does not ask', async () => {
    inpaint()
    const { ask, c } = ctx()
    const d = await call('set_source', { strength: 1, noise: 0 }, c)
    expect(d.changed).toBe(false)
    expect(ask).not.toHaveBeenCalled()
  })

  it('clear restores the earlier size like the app button (with its toast)', async () => {
    model(V45, { width: 1024, height: 1024 })
    useSource.setState({
      image: 'SRC',
      width: 1024,
      height: 1024,
      sizeRestore: { before: { width: 832, height: 1216 }, set: { width: 1024, height: 1024 } }
    })
    const { ask, c } = ctx()
    const d = await call('set_source', { clear: true }, c)
    expect(ask.mock.calls[0][1]).toBe('빼기')
    expect(ask.mock.calls[0][0]).toContain('해상도: 1024×1024 → 832×1216')
    expect(useSource.getState().image).toBeNull()
    expect(usePrompt.getState().params).toMatchObject({ width: 832, height: 1216 })
    expect(useToast.getState().text).toMatch(/되돌렸습니다/)
    expect(d).toMatchObject({ changed: true, source: null, generationSize: { width: 832, height: 1216 } })
    expect(d.notes.join('\n')).toMatch(/832×1216/)
  })

  it('does not apply when the source changed during the approval', async () => {
    inpaint()
    const { c } = ctx(async () => {
      useSource.getState().patch({ noise: 0.3 })
    })
    await expect(refHandlers.set_source({ clear: true }, c)).rejects.toThrow(/승인하는 동안/)
    expect(useSource.getState().image).toBe('SRC')
  })

  it('a refused approval leaves the source as it was', async () => {
    inpaint()
    const { c } = ctx(async () => {
      throw new RequestError('승인되지 않았거나 만료되었습니다.')
    })
    await expect(refHandlers.set_source({ removeMask: true }, c)).rejects.toThrow(/승인되지 않았/)
    expect(useSource.getState().mask).toBe('data:MASK')
  })

  it('under MCP an i2i batch is never Opus-free', async () => {
    useSettings.setState({ subscription: opus })
    model(V45, { width: 1024, height: 1024 })
    useSource.setState({ image: 'SRC', width: 1024, height: 1024, strength: 0.7 })
    const d = await call('set_source', { strength: 0.5 })
    expect(d.estimatedAnlas).toBe(0)
    expect(d.mcpEstimatedAnlas).toBeGreaterThan(0)
    expect(d.notes.join('\n')).toMatch(/Opus 무료로 치지 않고/)
  })

  it('removing the mask on V5 Full sends the refs again (note)', async () => {
    model(V5)
    inpaint()
    useRefs.setState({ charRefs: [ref(10)] })
    const { ask, c } = ctx()
    await call('set_source', { removeMask: true }, c)
    expect(ask.mock.calls[0][0]).toMatch(/정밀 레퍼런스를 다시 보냅니다/)
  })
})
