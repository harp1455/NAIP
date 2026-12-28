/**
 * 지금 스토어 ↔ BackupData 어댑터. 스토어 필드를 이름으로 고르지 않고 "함수가 아닌 상태"를
 * 통째로 담으므로, 출연 슬롯·변형처럼 캐릭터 스토어에 필드가 늘어도 그대로 백업·복원된다.
 * 히스토리는 여기서 다루지 않는다 — 히스토리 저장소(SQLite + 파일) 위의 포트는 ports.ts.
 *
 * 그 밖에:
 * - 에셋 프로젝트(useProjects, localStorage naip-projects)를 불투명한 섹션으로 담고 되살린다.
 * - 바이브·레퍼런스·마스크 스토어는 IndexedDB 에서 비동기로 살아나므로 모으기 전에 기다린다(waitHydrated).
 * - 들어오는 데이터는 normalizeBackupData 를 거친다: 캐릭터는 migrateCharacters 로
 *   (예전 prompt 한 칸·cast 목록 → 3분할·고정 슬롯), 설정에서는 실행 중에만 쓰는 값을 뺀다.
 * - 스토어에 넣을 때 그 스토어의 함수(동작) 이름과 겹치는 키는 버린다 (조작된 백업이 앱을 깨지 않게).
 *   지금 스토어에 없는 키와 지금 값과 형식이 다른 값(글자여야 할 칸의 숫자 등)도 넣지 않는다 (typedPatch — 그 칸은 지금 값 그대로).
 *   앱을 열 때(persist merge) 하는 정리도 같이 한다 (프롬프트 params 빈칸, 저장 이름 번호, 바이브 인코딩 칸 등).
 * - 목록(배열)·맵이어야 할 값이 그 모양이 아니거나 섹션의 주 목록이 없으면 섹션째 넣지 않고 알린다
 *   (sectionShapeProblem — 열 때 withoutInvalidSections 로 빼고, applyRestorePlan 도 한 번 더 본다).
 * - 목록 안의 쓸 수 없는 항목(객체여야 할 자리의 null·숫자·문자열 등)은 섹션째 버리지 않고 그 항목만 뺀다
 *   (withoutJunkItems — 열 때 뺀 수를 알리고, applyRestorePlan 도 한 번 더 뺀다).
 *   안쪽 목록(출연 슬롯 후보·예전 cast·폴더, 프로젝트 조합 항목)의 그런 항목은 migrateCharacters·normalizeProject 가
 *   읽으면서 뺀다 — 백업을 열거나 적용하다 멈추지 않게 (따로 세어 알리지는 않는다).
 */
import { emptyItem } from '../project/curation'
import * as projectModel from '../project/model'
import { flushProjectsStorage, useProjects } from '../project/store'
import { normalizeProtocolPresets } from '../project/protocol'
import type { Project } from '../project/types'
import { CURSOR_DEVICE_KEYS, migrateCharacters, replaceCharacters, useCharacters } from '../stores/characters'
import { useFragments } from '../stores/fragments'
import { masksLoadFailed, useMasks } from '../stores/masks'
import { PRESET_SWITCH_MODES, usePrompt, withParamDefaults, type PromptPreset } from '../stores/prompt'
import { refsLoadFailed, useRefs, type CharRef, type Vibe } from '../stores/refs'
import { useScenes } from '../stores/scenes'
import { cleanHistoryZoom, repairResolutionPrefs, useSettings } from '../stores/settings'
import { normalizeHiddenResolutions, normalizeUserResolutions } from '../nai/resolutionList'
import { useTagUsage } from '../stores/tagUsage'
import { cleanNameCounters } from '../lib/saveNames'
import { cleanSaveFormat, cleanWebpQuality } from '../lib/saveFormat'
import { stripCredentials } from './credentials'
import { splitSettings, UNSAVED_SETTINGS } from './format'
import { RESTORE_SCHEMA, type RestorePlan } from './plan'
import { DATA_SECTION_IDS, SECTION_LABELS, type BackupData, type BackupItem, type DataSectionId } from './types'

type Obj = Record<string, unknown>

function isObj(v: unknown): v is Obj {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 함수와 빼라는 키를 뺀 상태 */
function dataOf(state: object, omit: readonly string[] = []): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(state)) {
    if (typeof v === 'function' || omit.includes(k)) continue
    out[k] = v
  }
  return out
}

/** 스토어의 동작(함수) 이름과 겹치는 키를 뺀다 — setState 로 함수를 덮어쓰면 앱이 깨진다 */
function safePatch(state: object, patch: Obj): Obj {
  const out: Obj = {}
  for (const [k, v] of Object.entries(patch)) {
    if (typeof (state as Obj)[k] === 'function') continue
    out[k] = v
  }
  return out
}

/**
 * 스토어에 넣을 칸 — 지금 스토어에 있는 키만, 지금 값과 같은 형식(글자·숫자·참거짓·목록·객체)인 값만 (앱을 열 때처럼 모르는 키를
 * 들이지 않는다). 손으로 고친 백업의 형식이 틀린 값은 넣지 않는다 — 그 칸은 지금 값 그대로. 지금 값이 null이면 형식을 몰라 그대로 넣고,
 * null을 넣어도 되는 칸(지금 값이 null이 아닐 때)은 스토어마다 따로 본다. 동작(함수) 이름과 겹치는 키도 버린다 (safePatch).
 * 형식을 이렇게 확인한 값만 스토어 상태의 일부로 돌려준다
 */
function typedPatch<S extends object>(state: S, patch: Obj, check: (k: string, v: unknown, cur: unknown) => boolean = sameType): Partial<S> {
  const now = state as Obj
  const out: Obj = {}
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in now) || typeof now[k] === 'function') continue
    if (check(k, v, now[k])) out[k] = v
  }
  return out as Partial<S>
}

function sameType(_k: string, v: unknown, cur: unknown): boolean {
  if (cur === null || cur === undefined) return true
  return v !== null && typeof v === typeof cur && Array.isArray(v) === Array.isArray(cur)
}

/**
 * 프롬프트 섹션을 스토어에 넣을 모양으로 — 앱을 열 때(persist merge)처럼 params 빈칸을 기본값으로 채우고,
 * 지금 스토어에 없는 키와 형식이 틀린 값(손으로 고친 백업의 숫자 seed 등)은 넣지 않는다 (그 칸은 지금 값 그대로).
 * 숫자 seed는 글자로 바꿔 넣는다 (생성이 seed.trim()을 부른다)
 */
function promptPatch(r: Obj): Partial<ReturnType<typeof usePrompt.getState>> {
  const out = typedPatch(usePrompt.getState(), r, (k, v, cur) => {
    if (k === 'params') return isObj(v)
    if (k === 'seed') return typeof v === 'string' || (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0)
    if (k === 'count') return typeof v === 'number' && Number.isInteger(v) && v >= 1
    if (k === 'activePresetId') return v === null || (typeof v === 'number' && Number.isFinite(v))
    if (k === 'presetSwitch') return PRESET_SWITCH_MODES.some((m) => m.value === v)
    return sameType(k, v, cur)
  })
  if (out.params) out.params = withParamDefaults(out.params)
  if (out.seed !== undefined) out.seed = String(out.seed)
  return out
}

/**
 * 설정·저장 폴더 섹션 — 토큰·비밀값, 실행 중 상태(구독 정보 등), 업데이트 받을 저장소는 넣지 않는다 (남이 만든 백업이 다른 APK를
 * 설치하게 권하지 못하게). 앱을 열 때처럼 저장 이름 번호(nameCounters)를 정리하고, 지난 저장 이름(saveBase)은 글이 아니면 없음으로
 */
function settingsPatch(r: Obj): Partial<ReturnType<typeof useSettings.getState>> {
  const value = withCleanResolutions(withoutTransient(stripCredentials(r).value))
  const out = typedPatch(useSettings.getState(), value, (k, v, cur) => k === 'saveBase' || sameType(k, v, cur))
  if ('nameCounters' in out) out.nameCounters = cleanNameCounters(out.nameCounters)
  // 저장 형식·WebP 품질은 고를 수 있는 값으로 (모르는 형식은 PNG)
  if ('saveFormat' in out) out.saveFormat = cleanSaveFormat(out.saveFormat)
  if ('webpQuality' in out) out.webpQuality = cleanWebpQuality(out.webpQuality)
  if ('historyZoom' in out) out.historyZoom = cleanHistoryZoom(out.historyZoom)
  if ('saveBase' in out && typeof out.saveBase !== 'string') out.saveBase = null
  return out
}

/** 바이브·레퍼런스 목록 — 불러올 때(refs.ts refsCodec)처럼 그림·인코딩 칸이 늘 있게 (없으면 생성이 인코딩을 읽다 멈춘다) */
function vibesOf(list: unknown): Vibe[] {
  return (Array.isArray(list) ? list.filter(isObj) : []).map((v) => ({
    ...(v as unknown as Vibe),
    image: typeof v.image === 'string' ? v.image : '',
    encodings: isObj(v.encodings) ? (v.encodings as Vibe['encodings']) : {}
  }))
}

function charRefsOf(list: unknown): CharRef[] {
  return (Array.isArray(list) ? list.filter(isObj) : []).map((c) => ({ ...(c as unknown as CharRef), image: typeof c.image === 'string' ? c.image : '' }))
}

export interface HydrationStatus {
  /** 기다려도 아직 불러오는 중인 섹션 */
  pending: DataSectionId[]
  /**
   * 이번 실행에서 불러오지 못한 섹션 (IndexedDB 열기 실패·손상된 값) — 스토어가 빈 채라 그 내용을
   * 지금 데이터로 볼 수 없다. 기다려도 바뀌지 않는다 (앱을 다시 시작하면 다시 불러 본다)
   */
  failed: DataSectionId[]
}

/** 바이브·레퍼런스·마스크(IndexedDB)가 살아나거나 불러오기에 실패할 때까지 기다린다 (최대 timeoutMs) */
export async function waitHydrated(timeoutMs = 5000): Promise<HydrationStatus> {
  const masksDone = (): boolean => (useMasks.persist?.hasHydrated?.() ?? true) || masksLoadFailed()
  const wait = (ready: () => boolean, subscribe: (fn: () => void) => () => void): Promise<void> =>
    ready()
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          const timer = setTimeout(done, timeoutMs)
          // zustand 는 불러오기 실패를 알려 주지 않는다 (onFinishHydration 은 성공 때만) — 실패는 짧게 들여다본다
          const poll = setInterval(() => ready() && done(), 100)
          const off = subscribe(() => ready() && done())
          function done(): void {
            clearTimeout(timer)
            clearInterval(poll)
            off()
            resolve()
          }
        })
  await Promise.all([
    wait(
      () => useRefs.getState().hydrated,
      (fn) => useRefs.subscribe(fn)
    ),
    wait(masksDone, (fn) => useMasks.persist?.onFinishHydration?.(fn) ?? (() => {}))
  ])
  const status: HydrationStatus = { pending: [], failed: [] }
  if (!useRefs.getState().hydrated) status.pending.push('vibes', 'charRefs')
  else if (refsLoadFailed()) status.failed.push('vibes', 'charRefs')
  if (!masksDone()) status.pending.push('masks')
  else if (masksLoadFailed()) status.failed.push('masks')
  return status
}

export function collectStoreData(): BackupData {
  const { presets, ...prompt } = dataOf(usePrompt.getState())
  // 토큰은 백업 쓰기에서도 지우지만, 여기서부터 아예 넣지 않는다
  const { settings, saveFolders } = splitSettings(stripCredentials(dataOf(useSettings.getState())).value)
  const refs = useRefs.getState()
  return {
    settings,
    saveFolders,
    prompt,
    presets: { presets: (presets as BackupItem[]) ?? [] },
    // 되돌리기 세대(cursorEpoch·cursorResets)는 이 기기에서 도는 배치를 위한 것이라 백업에 넣지 않는다
    characters: dataOf(useCharacters.getState(), CURSOR_DEVICE_KEYS),
    scenes: dataOf(useScenes.getState()),
    fragments: dataOf(useFragments.getState()),
    vibes: { vibes: refs.vibes as unknown as BackupItem[] },
    charRefs: { charRefs: refs.charRefs as unknown as BackupItem[] },
    tagUsage: dataOf(useTagUsage.getState()) as BackupData['tagUsage'],
    masks: dataOf(useMasks.getState()) as BackupData['masks'],
    // 에셋 프로젝트 (불투명 — projects·activeId·presets 와 앞으로 늘어날 필드)
    projects: dataOf(useProjects.getState()) as BackupData['projects']
  }
}

// ── 들어오는 데이터 다듬기 ──────────────────────────────────────────────

const CHARACTER_KEYS = ['folders', 'characters', 'slots', 'options', 'cursors', 'castSets']

/**
 * 캐릭터 섹션을 지금 형식(3분할·출연 슬롯)으로 — migrateCharacters 를 거친다(잃는 내용 없음):
 * 예전 prompt 한 칸 → 고정(base), 예전 출연 목록 cast → 같은 순서의 고정 슬롯.
 * 캐릭터와 섹션에 있던 모르는 필드(더 새로운 앱이 더한 것)는 그대로 둔다. version·cast 는 뺀다.
 * 순차의 순서 자리(cursors)는 백업에 있을 때만 넣는다 — 없는 예전 백업은 지금 자리를 건드리지 않는다.
 * 되돌리기 세대(cursorEpoch·cursorResets)는 이 기기의 것이라 들어와도 뺀다.
 * 출연 세트(castSets, 0.14)도 백업에 있을 때만 — 없는 예전 백업은 지금 세트를 건드리지 않는다
 */
export function normalizeCharactersSection(raw: unknown): Obj {
  const r = isObj(raw) ? raw : {}
  const m = migrateCharacters(r)
  const rawById = new Map<unknown, Obj>()
  if (Array.isArray(r.characters)) for (const c of r.characters) if (isObj(c)) rawById.set(c.id, c)
  const characters = m.characters.map((c) => {
    const src = rawById.get(c.id)
    if (!src) return c
    const extra: Obj = {}
    for (const [k, v] of Object.entries(src)) if (!(k in c) && k !== 'prompt' && v !== undefined) extra[k] = v
    return { ...extra, ...c }
  })
  const rest: Obj = {}
  for (const [k, v] of Object.entries(r)) if (![...CHARACTER_KEYS, 'cast', 'version', ...CURSOR_DEVICE_KEYS].includes(k)) rest[k] = v
  return {
    ...rest,
    folders: m.folders,
    characters,
    slots: m.slots,
    options: m.options,
    ...(m.cursors ? { cursors: m.cursors } : {}),
    ...(m.castSets ? { castSets: m.castSets } : {})
  }
}

/** 프로젝트 섹션 — 문자열 id 가 있는 객체만 남긴다 (나머지 모양은 스토어의 normalizeProject 가 채운다) */
function normalizeProjectsSection(raw: unknown): Obj {
  const r = isObj(raw) ? raw : {}
  const keep = (list: unknown): Obj[] =>
    Array.isArray(list) ? list.filter((p): p is Obj => isObj(p) && typeof p.id === 'string' && p.id !== '') : []
  return {
    ...r,
    projects: keep(r.projects),
    ...(Array.isArray(r.presets) ? { presets: keep(r.presets) } : {}),
    activeId: typeof r.activeId === 'string' ? r.activeId : null
  }
}

/** 실행 중 상태(구독 정보 등)와 이 기기에서만 정하는 설정(업데이트 받을 저장소)을 뺀다 */
function withoutTransient(v: unknown): Obj {
  const out: Obj = { ...(isObj(v) ? v : {}) }
  for (const k of UNSAVED_SETTINGS) delete out[k]
  return out
}

/**
 * 해상도 목록(있을 때만) — 쓸 수 없는 항목을 뺀다. 없는 예전 백업은 그대로 둔다(지금 목록을 건드리지 않는다).
 * 목록이 비지 않게 하는 일은 스토어에 넣은 뒤 repairResolutionPrefs 가 한다 (다른 필드는 지금 값일 수 있어서)
 */
function withCleanResolutions(v: Obj): Obj {
  const out: Obj = { ...v }
  if ('resolutions' in out) out.resolutions = normalizeUserResolutions(out.resolutions)
  if ('hiddenResolutions' in out) out.hiddenResolutions = normalizeHiddenResolutions(out.hiddenResolutions)
  return out
}

/**
 * 백업·.nais·예전 JSON 에서 읽은 데이터를 복원 계획 전에 다듬는다 (어느 형식에서 왔든 같은 길).
 * 계획(planRestore)이 출연 슬롯의 캐릭터 id 를 고치려면 캐릭터가 먼저 지금 형식이어야 한다.
 */
export function normalizeBackupData(data: BackupData): BackupData {
  const out: BackupData = { ...data }
  if (data.characters != null) out.characters = normalizeCharactersSection(data.characters) as BackupData['characters']
  if (data.projects != null) out.projects = normalizeProjectsSection(data.projects) as BackupData['projects']
  if (data.settings != null) out.settings = withCleanResolutions(withoutTransient(stripCredentials(data.settings).value))
  if (data.saveFolders != null) out.saveFolders = stripCredentials(data.saveFolders).value
  return out
}

// ── 섹션 모양 ──────────────────────────────────────────────────────────

/**
 * 같은 스토어에 들어가는 다른 섹션 — 그 섹션의 목록·맵 키가 섞여 들어와도 모양을 본다
 * (설정은 저장 폴더와 같은 useSettings, 작업 중인 프롬프트는 프리셋과 같은 usePrompt 에 들어간다)
 */
const SHARES_STORE_WITH: Partial<Record<DataSectionId, DataSectionId>> = { settings: 'saveFolders', prompt: 'presets' }

/**
 * 섹션이 스토어에 넣을 수 있는 모양인지. 아니면 그 이유(사용자에게 보일 문장), 맞으면 null.
 * - 섹션은 객체여야 한다.
 * - RESTORE_SCHEMA 의 목록(collections·addMissing·lists)은 배열, 맵은 객체여야 한다 (있을 때).
 * - 섹션 이름과 같은 주 목록(presets.presets, vibes.vibes, characters.characters …)은 빠져도 안 된다 —
 *   덮어쓰기가 그 값을 undefined 로 넣거나 "없음"을 "비움"으로 다루지 않게. 이 앱·예전 JSON·NAIS3 변환은 늘 넣는다.
 */
export function sectionShapeProblem(id: DataSectionId, value: unknown): string | null {
  const label = SECTION_LABELS[id]
  const why = (text: string): string => `${label}: ${text} — 이 항목은 복원하지 않습니다`
  if (!isObj(value)) return why('형식이 잘못됐습니다')
  const shared = SHARES_STORE_WITH[id]
  for (const schema of [RESTORE_SCHEMA.sections[id], ...(shared ? [RESTORE_SCHEMA.sections[shared]] : [])]) {
    const lists = [...(schema.collections ?? []), ...(schema.addMissing ?? [])].map((c) => c.key).concat(schema.lists ?? [])
    for (const key of lists) {
      const v = value[key]
      if (v === undefined) {
        if (key === id) return why(`${key} 목록이 없습니다`)
      } else if (!Array.isArray(v)) {
        return why(`${key} 이(가) 목록이 아닙니다`)
      }
    }
    for (const { key } of schema.maps ?? []) {
      if (value[key] !== undefined && !isObj(value[key])) return why(`${key} 모양이 잘못됐습니다`)
    }
  }
  return null
}

/**
 * 섹션 목록에서 쓸 수 없는 항목을 뺀다 — 컬렉션(프리셋·캐릭터·폴더·바이브·마스크·프로젝트 …)의 객체가 아닌 항목,
 * 문자열 목록(저장 폴더)의 문자열이 아닌 항목. 같은 스토어에 들어가는 다른 섹션의 목록도 본다. 뺀 항목 수도 돌려준다
 */
function junkFree(id: DataSectionId, value: Obj): { value: Obj; dropped: number } {
  let out = value
  let dropped = 0
  const keep = (key: string, ok: (x: unknown) => boolean): void => {
    const list = out[key]
    if (!Array.isArray(list)) return
    const kept = list.filter(ok)
    if (kept.length === list.length) return
    dropped += list.length - kept.length
    out = { ...out, [key]: kept }
  }
  const shared = SHARES_STORE_WITH[id]
  for (const schema of [RESTORE_SCHEMA.sections[id], ...(shared ? [RESTORE_SCHEMA.sections[shared]] : [])]) {
    for (const { key } of [...(schema.collections ?? []), ...(schema.addMissing ?? [])]) keep(key, isObj)
    for (const key of schema.lists ?? []) keep(key, (x) => typeof x === 'string')
  }
  return { value: out, dropped }
}

/**
 * 목록 안의 쓸 수 없는 항목(손상·조작된 백업의 null·숫자·문자열)을 뺀 데이터와, 섹션마다 뺀 수·알릴 문장.
 * 섹션째 버리지 않는다 — 나머지 항목은 그대로 복원한다 (모양이 잘못된 섹션은 withoutInvalidSections 가 먼저 뺀다)
 */
export function withoutJunkItems(data: BackupData): { data: BackupData; dropped: { section: DataSectionId; count: number; detail: string }[] } {
  const out: BackupData = { ...data }
  const dropped: { section: DataSectionId; count: number; detail: string }[] = []
  for (const id of DATA_SECTION_IDS) {
    const value = out[id]
    if (!isObj(value)) continue
    const r = junkFree(id, value)
    if (!r.dropped) continue
    ;(out as Record<DataSectionId, unknown>)[id] = r.value
    dropped.push({ section: id, count: r.dropped, detail: `${SECTION_LABELS[id]}: 형식이 잘못된 항목 ${r.dropped}개는 빼고 복원합니다` })
  }
  return { data: out, dropped }
}

/** 모양이 잘못된 섹션을 뺀 데이터와 뺀 섹션·이유 (백업을 열 때 — 미리보기·계획에 나오지 않게) */
export function withoutInvalidSections(data: BackupData): { data: BackupData; invalid: { section: DataSectionId; detail: string }[] } {
  const out: BackupData = { ...data }
  const invalid: { section: DataSectionId; detail: string }[] = []
  for (const id of DATA_SECTION_IDS) {
    if (out[id] == null) continue
    const detail = sectionShapeProblem(id, out[id])
    if (!detail) continue
    delete out[id]
    invalid.push({ section: id, detail })
  }
  return { data: out, invalid }
}

// ── 스토어에 넣기 ──────────────────────────────────────────────────────

/**
 * 대기·생성 중 장수는 이 기기의 대기열 것이다 (백업하지 않는다) — 같은 id 프로젝트는 지금 스토어의 값을 조합마다 옮겨 담는다.
 * 0으로 두면 저장된 대기열(이어서 할지 아직 고르지 않은 배치)이나 지금 도는 배치의 장을 "부족분만"이 또 넣어 두 번 생성(과금)한다.
 * 복원한 프로젝트에 그 조합 항목이 없으면 빈 항목을 만들어 담는다
 */
function keepRuntime(p: Project, now: Project | undefined): Project {
  if (!now) return p
  let items: Project['items'] | null = null
  for (const [key, cur] of Object.entries(now.items)) {
    if (!cur.queued && !cur.generating) continue
    items ??= { ...p.items }
    items[key] = { ...(items[key] ?? emptyItem(key)), queued: cur.queued, generating: cur.generating }
  }
  return items ? { ...p, items } : p
}

function applyProjects(r: Obj): void {
  const state = useProjects.getState()
  const now = new Map(state.projects.map((p) => [p.id, p]))
  const projects = (Array.isArray(r.projects) ? r.projects : [])
    .filter((p): p is Obj => isObj(p) && typeof p.id === 'string')
    // 스토어가 앱을 열 때 하는 것과 같게: 빠진 칸 채우기 + 대기·생성 중 장수 0 (대기열은 백업하지 않는다) — 같은 id 는 지금 값을 옮긴다
    .map((p) =>
      keepRuntime(
        projectModel.resetRuntime(projectModel.normalizeProject({ ...(p as unknown as Project), name: typeof p.name === 'string' ? p.name : '프로젝트' })),
        now.get(p.id as string)
      )
    )
  const activeId = typeof r.activeId === 'string' && projects.some((p) => p.id === r.activeId) ? r.activeId : null
  // 프로토콜 프리셋도 모양이 맞는 것만 (예전 백업에는 없어 지금 것을 그대로 둔다)
  const extra = 'protocolPresets' in r ? { protocolPresets: normalizeProtocolPresets(r.protocolPresets) } : {}
  useProjects.setState(typedPatch(state, { ...r, projects, activeId, ...extra }, (k, v, cur) => k === 'activeId' || sameType(k, v, cur)))
}

export interface ApplyRestoreResult {
  /** 스토어에 넣은 섹션 */
  applied: DataSectionId[]
  /** 모양이 잘못돼 넣지 않은 섹션과 이유 — 그 스토어는 그대로 둔다 */
  invalid: { section: DataSectionId; detail: string }[]
  /**
   * 넣다가 저장하지 못한 섹션과 이유 (저장 공간 부족 등) — 그 스토어는 복원 전 값으로 되돌렸다 (기기에 저장된 것과 같게).
   * 한 섹션이 실패해도 나머지 섹션과 히스토리는 그대로 넣는다
   */
  failed: { section: DataSectionId; detail: string }[]
}

type AnyStore = {
  getState: () => object
  setState: (state: object, replace: true) => void
  persist?: { getOptions: () => { name?: string; version?: number; partialize?: (s: object) => unknown } }
}

/** 섹션이 바꾸는 스토어 */
function storesOf(id: DataSectionId): AnyStore[] {
  const map: Partial<Record<DataSectionId, unknown>> = {
    settings: useSettings,
    saveFolders: useSettings,
    prompt: usePrompt,
    presets: usePrompt,
    characters: useCharacters,
    scenes: useScenes,
    fragments: useFragments,
    vibes: useRefs,
    charRefs: useRefs,
    tagUsage: useTagUsage,
    masks: useMasks,
    projects: useProjects
  }
  return map[id] ? [map[id] as AnyStore] : []
}

/** localStorage 에 저장하는 스토어 (바이브·레퍼런스·마스크는 IndexedDB 에 나중에 써서 여기서 확인하지 못한다) */
const LOCAL_STORES = new Set(['naip-settings', 'naip-prompt', 'naip-characters', 'naip-scenes', 'naip-fragments', 'naip-tag-usage', 'naip-projects'])

function savedRaw(store: AnyStore): { name: string; raw: string | null } | null {
  const name = store.persist?.getOptions().name
  if (!name || !LOCAL_STORES.has(name)) return null
  try {
    return typeof localStorage === 'undefined' ? null : { name, raw: localStorage.getItem(name) }
  } catch {
    return null
  }
}

/**
 * 넣은 상태가 기기에 저장되지 않았는지 — 저장된 값이 넣기 전 그대로인데 지금 상태를 저장하면 다른 값이 될 때.
 * 프로젝트 스토어는 저장 실패를 삼키고(알림만) 다른 스토어는 setState 가 예외를 던진다 — 어느 쪽이든 여기서 가린다
 */
function notSaved(store: AnyStore, before: { name: string; raw: string | null }): boolean {
  let now: string | null
  try {
    now = localStorage.getItem(before.name)
  } catch {
    return false
  }
  if (now !== before.raw) return false
  const o = store.persist!.getOptions()
  const state = o.partialize ? o.partialize({ ...store.getState() }) : store.getState()
  return JSON.stringify({ state, version: o.version ?? 0 }) !== before.raw
}

/**
 * 쓰기를 모아서 하는 스토어(프로젝트 기록 — deferredJsonStorage)는 지금 쓴다. 저장됐는지 localStorage 로 확인하기 전과 뒤에 —
 * 모아 두기만 하고 아직 쓰지 않은 것을 저장 실패로 보고 되돌리지 않게
 */
function flushDeferred(id: DataSectionId): void {
  if (id === 'projects') flushProjectsStorage()
}

function isQuota(e: unknown): boolean {
  const name = (e as { name?: unknown })?.name
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || /quota/i.test(String((e as Error)?.message ?? ''))
}

/** 섹션 하나를 스토어에 넣는다. 넣을 곳이 없는 섹션이면 false */
function putSection(id: DataSectionId, r: Obj): boolean {
  switch (id) {
    case 'settings':
    case 'saveFolders':
      // 토큰·비밀값은 백업에서 오지 않는다 (읽을 때 이미 지웠지만 한 번 더 — settingsPatch)
      useSettings.setState(settingsPatch(r))
      // 해상도 목록이 비지 않게 (백업의 숨김과 지금 목록이 섞여도)
      repairResolutionPrefs()
      return true
    case 'prompt':
      usePrompt.setState(promptPatch(r))
      return true
    case 'presets':
      // 목록이고 항목이 객체인 것은 모양 확인(sectionShapeProblem·junkFree)이 봤다 — 앱을 열 때도 프리셋은 그대로 읽는다
      usePrompt.setState({ presets: r.presets as PromptPreset[] })
      return true
    case 'characters':
      // 계획의 결과도 한 번 더 지금 형식으로 (모르는 키·깨진 항목이 스토어에 들어가지 않게)
      // 순서 자리가 바뀌면 지금 도는 배치가 그 자리를 넘기지 않는다 (replaceCharacters)
      replaceCharacters(safePatch(useCharacters.getState(), normalizeCharactersSection(r)))
      return true
    case 'scenes':
      useScenes.setState(typedPatch(useScenes.getState(), r))
      return true
    case 'fragments':
      useFragments.setState(typedPatch(useFragments.getState(), r))
      return true
    case 'vibes':
      useRefs.setState({ vibes: vibesOf(r.vibes) })
      return true
    case 'charRefs':
      useRefs.setState({ charRefs: charRefsOf(r.charRefs) })
      return true
    case 'tagUsage':
      useTagUsage.setState(typedPatch(useTagUsage.getState(), r))
      return true
    case 'masks':
      useMasks.setState(typedPatch(useMasks.getState(), r))
      return true
    case 'projects':
      applyProjects(r)
      return true
    default:
      // collections·exportTemplates: 아직 스토어가 없다
      return false
  }
}

/**
 * 복원 계획의 섹션 결과를 스토어에 넣는다 (부분 setState — 결과에 없는 키는 그대로).
 * 섹션마다 따로: 저장(localStorage)이 실패하면 그 스토어를 넣기 전 상태로 되돌리고 failed 에 남긴 뒤 다음 섹션으로 간다 —
 * 예전에는 앞 섹션에서 예외로 멈춰 뒤 섹션·히스토리가 돌지 않았고, 실패를 삼키는 프로젝트는 "넣음"으로 나온 뒤 다시 켜면 사라졌다
 */
export function applyRestorePlan(plan: RestorePlan): ApplyRestoreResult {
  const applied: DataSectionId[] = []
  const invalid: ApplyRestoreResult['invalid'] = []
  const failed: ApplyRestoreResult['failed'] = []
  for (const [id, section] of Object.entries(plan.sections) as [DataSectionId, NonNullable<RestorePlan['sections'][DataSectionId]>][]) {
    // 목록이 없거나 목록이 아닌 섹션은 넣지 않는다 — 스토어를 비우거나 undefined 를 넣지 않게
    const detail = sectionShapeProblem(id, section.result)
    if (detail) {
      invalid.push({ section: id, detail })
      continue
    }
    // 목록 안의 쓸 수 없는 항목은 빼고 넣는다 (열 때 이미 빼고 알렸다 — 여기서는 한 번 더)
    const r = junkFree(id, section.result).value
    const stores = storesOf(id)
    flushDeferred(id)
    const before = stores.map((store) => ({ store, state: store.getState(), saved: savedRaw(store) }))
    try {
      if (!putSection(id, r)) continue
      flushDeferred(id)
      if (before.some((b) => b.saved && notSaved(b.store, b.saved))) throw Object.assign(new Error('저장 공간 부족'), { name: 'QuotaExceededError' })
      applied.push(id)
    } catch (e) {
      // 기기에 저장된 것(넣기 전)과 화면이 같게 되돌린다 — 되돌리는 저장이 또 실패해도 메모리는 되돌린다
      for (const b of before) {
        try {
          b.store.setState(b.state, true)
        } catch {
          /* 저장된 값은 넣기 전 그대로다 */
        }
      }
      try {
        flushDeferred(id)
      } catch {
        /* 저장된 값은 넣기 전 그대로다 */
      }
      failed.push({ section: id, detail: isQuota(e) ? '저장 공간 부족' : `저장하지 못함: ${(e as Error)?.message ?? String(e)}` })
    }
  }
  return { applied, invalid, failed }
}
