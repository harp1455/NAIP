import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { UcPresetIndex } from '../nai/types'
import { generationDefaultsForModel, isV5Model } from '../nai/models'
import type { CastCursors, CastSlot } from '../nai/cast'
import { removeComments } from '../nai/presets'
import { uid } from '../lib/util'
import { cursorEpochOf, dropSlotCursors, restorableSlotCursors, useCharacters } from './characters'

export interface Params {
  model: string
  width: number
  height: number
  steps: number
  cfgScale: number
  cfgRescale: number
  sampler: string
  noiseSchedule: string
  variety: boolean
  qualityToggle: boolean
  ucPreset: UcPresetIndex
  /** V5 배경 투명 (straight_alpha) — 이 칸이 생기기 전에 저장한 설정·프리셋에는 없다 (없으면 끔) */
  transparentBackground?: boolean
}

export interface PromptPreset {
  id: number
  name: string
  base: string
  detail: string
  negative: string
  params: Params
}

/** 프리셋을 옮길 때 저장하지 않은 내용을 어떻게 할지 */
export type PresetSwitchMode = 'ask' | 'saveNew' | 'saveActive'

export const PRESET_SWITCH_MODES: readonly { value: PresetSwitchMode; label: string }[] = [
  { value: 'ask', label: '물어보기' },
  { value: 'saveNew', label: '자동으로 새 프리셋에 저장' },
  { value: 'saveActive', label: '지금 프리셋에 자동 저장' }
]

/** 옮기기 전에 저장하지 않은 내용을 어떻게 할지 — 새 프리셋은 이름을 함께 준다 */
export type PresetSwitchChoice = 'discard' | 'saveActive' | { saveNew: string }

export interface PresetSwitchResult {
  /** 저장한 프리셋 이름 (저장하지 않았으면 null) */
  savedTo: string | null
  savedAsNew: boolean
  /** 옮기면서 화면의 내용이 바뀌었고, 바뀌기 전 것을 되돌릴 수 있다 */
  undoable: boolean
}

interface PromptState {
  /** 고정 / 가변 / 디테일 3분할 — 전송 시 ", "로 병합 */
  base: string
  additional: string
  detail: string
  negative: string
  params: Params
  /** 빈 문자열 = 매 장 무작위 */
  seed: string
  count: number
  presets: PromptPreset[]
  activePresetId: number | null
  /** 프리셋을 옮길 때 저장하지 않은 내용 — 물어보기(기본) / 새 프리셋에 자동 저장 / 지금 프리셋에 자동 저장 */
  presetSwitch: PresetSwitchMode
  set: (p: Partial<Pick<PromptState, 'base' | 'additional' | 'detail' | 'negative' | 'seed' | 'count'>>) => void
  patchParams: (p: Partial<Params>) => void
  setModel: (model: string) => void
  savePreset: (name: string) => void
  overwritePreset: (id: number) => void
  applyPreset: (id: number) => void
  /**
   * 다른 프리셋으로 옮긴다. 저장하지 않은 내용이 있으면 choice대로 먼저 저장하고, 바뀌기 전 내용을
   * 되돌리기용으로 잡아 둔다 (usePromptUndo). 없는 프리셋이면 null
   */
  switchPreset: (id: number, choice: PresetSwitchChoice) => PresetSwitchResult | null
  setPresetSwitch: (mode: PresetSwitchMode) => void
  renamePreset: (id: number, name: string) => void
  duplicatePreset: (id: number) => void
  deletePreset: (id: number) => void
}

const DEFAULT_PARAMS: Params = {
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

/** 저장된 params에 빠진 칸(예전 버전에서 저장한 것)을 기본값으로 채운다 */
export function withParamDefaults(params: Partial<Params> | null | undefined): Params {
  return { ...DEFAULT_PARAMS, ...(params && typeof params === 'object' ? params : {}) }
}

export const usePrompt = create<PromptState>()(
  persist(
    (set, get) => ({
      base: '',
      additional: '',
      detail: '',
      negative: '',
      params: DEFAULT_PARAMS,
      seed: '',
      count: 1,
      presets: [],
      activePresetId: null,
      presetSwitch: 'ask',
      set: (p) => set(p),
      patchParams: (p) => set((s) => ({ params: { ...s.params, ...p } })),
      setModel: (model) =>
        set((s) => {
          // V4.5 ↔ V5 계열을 넘나들 때만 기본 steps/CFG로 맞춘다
          const crossed = isV5Model(model) !== isV5Model(s.params.model)
          const d = generationDefaultsForModel(model)
          return {
            params: {
              ...s.params,
              model,
              ...(crossed ? { steps: d.steps, cfgScale: d.cfgScale, sampler: d.sampler } : {})
            }
          }
        }),
      savePreset: (name) => {
        const s = get()
        const preset: PromptPreset = {
          id: uid(),
          name: name.trim() || '새 프리셋',
          base: s.base,
          detail: s.detail,
          negative: s.negative,
          params: s.params
        }
        set({ presets: [...s.presets, preset], activePresetId: preset.id })
      },
      overwritePreset: (id) =>
        set((s) => ({
          presets: s.presets.map((p) =>
            p.id === id
              ? { ...p, base: s.base, detail: s.detail, negative: s.negative, params: s.params }
              : p
          )
        })),
      applyPreset: (id) => {
        const p = get().presets.find((x) => x.id === id)
        if (!p) return
        set({
          base: p.base,
          detail: p.detail,
          negative: p.negative,
          params: { ...DEFAULT_PARAMS, ...p.params },
          activePresetId: id
        })
      },
      switchPreset: (id, choice) => {
        if (!get().presets.some((x) => x.id === id)) return null
        const unsaved = hasUnsavedPrompt(get())
        let savedTo: string | null = null
        let savedAsNew = false
        if (unsaved && choice !== 'discard') {
          const active = get().presets.find((x) => x.id === get().activePresetId)
          if (choice === 'saveActive' && active) {
            get().overwritePreset(active.id)
            savedTo = active.name
          } else {
            const name =
              typeof choice === 'object' && choice.saveNew.trim()
                ? choice.saveNew
                : autoPresetName(new Date(), get().presets.map((x) => x.name))
            get().savePreset(name)
            savedTo = get().presets.find((x) => x.id === get().activePresetId)?.name ?? name
            savedAsNew = true
          }
        }
        // 저장한 뒤의 상태를 잡는다 — 되돌리면 방금 저장한 프리셋을 고른 상태로 돌아간다
        const before = snapshotOf(get())
        get().applyPreset(id)
        const undoable = unsaved && !sameSnapshot(before, snapshotOf(get()))
        if (undoable) rememberForUndo(before)
        return { savedTo, savedAsNew, undoable }
      },
      setPresetSwitch: (mode) => set({ presetSwitch: presetSwitchMode(mode) }),
      renamePreset: (id, name) =>
        set((s) => ({
          presets: s.presets.map((p) => (p.id === id ? { ...p, name: name.trim() || p.name } : p))
        })),
      duplicatePreset: (id) =>
        set((s) => {
          const i = s.presets.findIndex((p) => p.id === id)
          if (i < 0) return s
          const copy = { ...s.presets[i], id: uid(), name: `${s.presets[i].name} 복사` }
          return { presets: [...s.presets.slice(0, i + 1), copy, ...s.presets.slice(i + 1)] }
        }),
      deletePreset: (id) =>
        set((s) => ({
          presets: s.presets.filter((p) => p.id !== id),
          activePresetId: s.activePresetId === id ? null : s.activePresetId
        }))
    }),
    {
      name: 'naip-prompt',
      // 예전에 저장한 params에는 새 칸(배경 투명 등)이 없다 — 기본값으로 채워 읽는다
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<PromptState>
        return { ...current, ...p, params: withParamDefaults(p.params) }
      }
    }
  )
)

// ── 저장하지 않은 내용 · 되돌리기 ──────────────────────────────────────

type WorkState = Pick<PromptState, 'base' | 'detail' | 'negative' | 'params' | 'presets' | 'activePresetId'>

/** 프리셋에 들어가는 칸 중 지금 프리셋과 다른 것 */
export type UnsavedPart = 'base' | 'detail' | 'negative' | 'params'

export const UNSAVED_PART_LABEL: Record<UnsavedPart, string> = {
  base: '고정',
  detail: '디테일',
  negative: '네거티브',
  params: '생성 설정'
}

/** 비교용 — 줄바꿈 형식과 앞뒤 공백만 다른 것은 같은 내용으로 본다 */
function normText(v: unknown): string {
  return typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : ''
}

/** 없음·꺼짐·빈 값은 같은 것으로 본다 (나중에 생긴 설정 칸이 예전 프리셋에 없어도 바뀐 것으로 치지 않게) */
function blank(v: unknown): boolean {
  return v === undefined || v === null || v === false || v === ''
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a === b || (blank(a) && blank(b))) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) if (!sameValue(x[k], y[k])) return false
  return true
}

function withDefaults(p: Partial<Params> | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...DEFAULT_PARAMS }
  for (const [k, v] of Object.entries(p ?? {})) if (v !== undefined) out[k] = v
  return out
}

/** 생성 설정이 같은지 (프리셋을 불러올 때처럼 빠진 칸은 기본값으로 채워 비교) */
export function sameParams(a: Partial<Params> | undefined, b: Partial<Params> | undefined): boolean {
  return sameValue(withDefaults(a), withDefaults(b))
}

/**
 * 프리셋에 저장되지 않은 칸. 고른 프리셋이 있으면 그 프리셋과 다른 칸(고정·디테일·네거티브·생성 설정),
 * 없으면 내용이 있는 프롬프트 칸. 가변은 프리셋에 들어가지 않으므로 보지 않는다
 */
export function unsavedParts(s: WorkState): UnsavedPart[] {
  const presets = Array.isArray(s.presets) ? s.presets : []
  const active = presets.find((p) => p.id === s.activePresetId)
  const texts = ['base', 'detail', 'negative'] as const
  if (!active) return texts.filter((k) => normText(s[k]) !== '')
  const out: UnsavedPart[] = texts.filter((k) => normText(s[k]) !== normText(active[k]))
  if (!sameParams(s.params, active.params)) out.push('params')
  return out
}

export function hasUnsavedPrompt(s: WorkState): boolean {
  return unsavedParts(s).length > 0
}

export function presetSwitchMode(v: unknown): PresetSwitchMode {
  return v === 'saveNew' || v === 'saveActive' ? v : 'ask'
}

/** 자동으로 저장하는 새 프리셋 이름 ("자동 저장 11-28 14:05", 겹치면 뒤에 번호) */
export function autoPresetName(now: Date, taken: readonly string[] = []): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  const name = `자동 저장 ${two(now.getMonth() + 1)}-${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())}`
  if (!taken.includes(name)) return name
  for (let i = 2; ; i++) if (!taken.includes(`${name} (${i})`)) return `${name} (${i})`
}

/**
 * 설정대로 묻지 않고 고를 것 (물어보기면 null). 지금 프리셋이 없으면 새 프리셋에 저장한다.
 * target이 지금 프리셋이면(고친 프리셋을 다시 누름) 저장할지 다시 불러올지 알 수 없으므로 늘 묻는다 (null) —
 * 자동으로 덮어쓰면 저장해 둔 내용이 되돌릴 수 없이 사라진다
 */
export function autoSwitchChoice(
  s: WorkState & { presetSwitch?: unknown },
  now: Date = new Date(),
  target?: number
): PresetSwitchChoice | null {
  const mode = presetSwitchMode(s.presetSwitch)
  if (mode === 'ask') return null
  if (target !== undefined && target === s.activePresetId && s.presets.some((p) => p.id === target)) return null
  if (mode === 'saveActive' && s.presets.some((p) => p.id === s.activePresetId)) return 'saveActive'
  return { saveNew: autoPresetName(now, s.presets.map((p) => p.name)) }
}

/** 되돌리기용으로 잡아 둔 작업 중 프롬프트 */
export interface PromptSnapshot {
  base: string
  detail: string
  negative: string
  params: Params
  activePresetId: number | null
  /** 가변·시드는 그것까지 바꾸는 작업(설정 불러오기)에서만 잡는다 */
  additional?: string
  seed?: string
  /** 출연 슬롯과 그 순서 자리 — 설정 불러오기가 슬롯을 바꿨을 때만 (슬롯은 프리셋에 저장되지 않는다) */
  cast?: PromptUndoCast
}

export interface PromptUndoCast {
  slots: CastSlot[]
  cursors: CastCursors
  /**
   * 잡아 둘 때의 cursorEpoch — 그사이 그 순서(또는 전부)를 처음부터로 되돌렸으면 자리는 되살리지 않는다
   * (슬롯 내리기·출연 세트의 되돌리기와 같게). 메모리에만 있는 것이라 예전 형식은 없다
   */
  epoch: number
}

/** 지금 출연 슬롯 (순서 자리는 슬롯 것만 — 변형 그룹의 자리는 되돌리지 않는다) */
export function castNow(): PromptUndoCast {
  const s = useCharacters.getState()
  const cursors: CastCursors = {}
  for (const [k, v] of Object.entries(s.cursors ?? {})) if (k.startsWith('slot:')) cursors[k] = v
  return { slots: JSON.parse(JSON.stringify(s.slots)) as CastSlot[], cursors, epoch: cursorEpochOf(s) }
}

function sameCast(a: PromptUndoCast, b: PromptUndoCast): boolean {
  return JSON.stringify(a.slots) === JSON.stringify(b.slots)
}

/** 잡아 둔 것을 되돌리면 출연 슬롯도 바뀌는지 (알림·프리셋 목록 문구용) */
export function undoChangesCast(snap: PromptSnapshot | null = usePromptUndo.getState().snap): boolean {
  return !!snap?.cast && !sameCast(snap.cast, castNow())
}

export function snapshotOf(
  s: Pick<PromptState, 'base' | 'additional' | 'detail' | 'negative' | 'params' | 'activePresetId' | 'seed'>,
  withExtra = false
): PromptSnapshot {
  return {
    base: s.base,
    detail: s.detail,
    negative: s.negative,
    params: s.params,
    activePresetId: s.activePresetId,
    ...(withExtra ? { additional: s.additional, seed: s.seed } : {})
  }
}

function sameSnapshot(a: PromptSnapshot, b: PromptSnapshot): boolean {
  return (
    a.base === b.base &&
    a.detail === b.detail &&
    a.negative === b.negative &&
    a.activePresetId === b.activePresetId &&
    (a.additional ?? '') === (b.additional ?? '') &&
    (a.seed ?? '') === (b.seed ?? '') &&
    sameParams(a.params, b.params)
  )
}

/**
 * 바뀌기 전 프롬프트 한 단계 (메모리에만 — 저장하지 않고 백업에도 넣지 않는다).
 * 프리셋 이동·설정 불러오기가 저장하지 않은 내용을 바꿨을 때 채운다
 */
export const usePromptUndo = create<{ snap: PromptSnapshot | null }>()(() => ({ snap: null }))

export function rememberForUndo(snap: PromptSnapshot): void {
  usePromptUndo.setState({ snap })
}

/**
 * 잡아 둔 프롬프트로 되돌린다 (없으면 false). 프리셋은 고치지 않는다.
 * 되돌리면서 바뀌는 지금 내용도 저장하지 않은 것이면 대신 잡아 두어 다시 되돌릴 수 있다 — 아무것도 잃지 않게
 */
export function undoPromptReplace(): boolean {
  const snap = usePromptUndo.getState().snap
  if (!snap) return false
  const s = usePrompt.getState()
  const extra = snap.additional !== undefined || snap.seed !== undefined
  const current = snapshotOf(s, extra)
  const castBefore = snap.cast ? castNow() : null
  const activePresetId =
    snap.activePresetId !== null && s.presets.some((p) => p.id === snap.activePresetId) ? snap.activePresetId : null
  usePrompt.setState({
    base: snap.base,
    detail: snap.detail,
    negative: snap.negative,
    params: snap.params,
    activePresetId,
    ...(snap.additional !== undefined ? { additional: snap.additional } : {}),
    ...(snap.seed !== undefined ? { seed: snap.seed } : {})
  })
  if (snap.cast) {
    const cast = snap.cast
    // 슬롯의 순서 자리만 그때 것으로 (변형 그룹의 자리는 그사이 나아간 그대로) — 그사이 그 순서(또는 전부)를
    // 처음부터로 되돌렸으면 그 자리는 되살리지 않는다 (슬롯 내리기·출연 세트의 되돌리기와 같게).
    // 그사이 지운 캐릭터는 되살리지 않는다 — 그 캐릭터의 고정 슬롯·후보는 뺀다 (지울 때와 같게)
    useCharacters.setState((c) => {
      const ids = new Set(c.characters.map((x) => x.id))
      const slots = cast.slots.flatMap((sl) =>
        sl.mode === 'fixed' && sl.charId !== null && !ids.has(sl.charId)
          ? []
          : [{ ...sl, candidates: sl.candidates.filter((x) => x.kind !== 'char' || x.id === null || ids.has(x.id)) }]
      )
      // 지금 슬롯의 자리는 빠진 슬롯의 자리로 기억해 둔다 (그 슬롯으로 도는 대기열 배치·다시 되돌리기가 이어 가게).
      // 같은 id로 남는 슬롯은 그사이 나아간 자리를 뒤로 돌리지 않는다 (restorableSlotCursors)
      return { slots, cursors: { ...dropSlotCursors(c), ...restorableSlotCursors(c, slots, c.options, cast.cursors, cast.epoch) } }
    })
  }
  const castKeep = !!castBefore && !!snap.cast && !sameCast(castBefore, snap.cast)
  const keep =
    hasUnsavedPrompt({ ...current, presets: s.presets }) ||
    (current.additional !== undefined && normText(current.additional) !== '' && current.additional !== snap.additional) ||
    castKeep
  usePromptUndo.setState({ snap: keep ? { ...current, ...(castKeep && castBefore ? { cast: castBefore } : {}) } : null })
  return true
}

/**
 * 고정·가변·디테일을 ", "로 잇는다 — 칸마다 주석(#) 줄을 먼저 뺀다. 칸의 마지막 줄이 주석이면 뒤 칸이
 * 그 줄 끝에 붙어 주석과 함께 지워지기 때문이다. 칸 앞뒤의 쉼표·빈칸도 뺀다 — 자동완성은 끝에 ", "를 붙여서
 * 그대로 이으면 "…, , smile"이 된다. 보낼 문장·토큰 수·미리보기가 모두 이것을 쓰고,
 * 원문(주석 포함)은 칸 그대로 기록(snap)에 남는다
 */
export function mergePromptParts(parts: { base: string; additional: string; detail: string }): string {
  return [parts.base, parts.additional, parts.detail]
    .map((p) => removeComments(p ?? '').replace(/^[\s,]+|[\s,]+$/g, ''))
    .filter((p) => p.trim())
    .join(', ')
}

/**
 * 칸 끝에 태그를 덧붙인다 (조각 삽입). 끝 줄들이 주석(#)이면 그 앞의 마지막 내용 줄 끝에 ", 태그"로 넣는다 —
 * 주석 줄에 붙이면 함께 지워지고, 주석 뒤 새 줄에 두면 주석을 뺀 뒤 쉼표 없이 앞 태그와 이어져 한 덩어리로 읽힌다.
 * 내용 줄이 없으면(주석뿐) 새 줄에
 */
export function appendTagToField(text: string, tag: string): string {
  const cur = text.trim().replace(/,\s*$/, '')
  if (!cur) return tag
  const lines = cur.split('\n')
  const isNote = (line: string): boolean => !line.trim() || line.trimStart().startsWith('#')
  let last = lines.length - 1
  while (last >= 0 && isNote(lines[last])) last--
  if (last === lines.length - 1) return `${cur}, ${tag}`
  if (last < 0) return `${cur}\n${tag}`
  lines[last] = `${lines[last].replace(/[\s,]+$/, '')}, ${tag}`
  return lines.join('\n')
}
