import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { uid } from '../lib/util'
import {
  advanceCursors,
  cleanCursors,
  comboCursorKey,
  comboGroups,
  DEFAULT_CAST_OPTIONS,
  liveCursorKeys,
  referencedCharacterIds,
  type CastCharacter,
  type CastCursors,
  type CastOptions,
  type CastPlan,
  type CastSlot,
  type SlotCandidate,
  type VariationGroup,
  type VariationItem
} from '../nai/cast'

export interface CharFolder {
  id: number
  name: string
}

/** 라이브러리 캐릭터 — 고정 · 변형 그룹 · 가변 · 디테일 + 네거티브 (src/nai/cast.ts) */
export type Character = CastCharacter

/** 저장 형식 버전 — 0: 캐릭터 prompt 한 칸 + cast 목록, 1: 3분할 + 변형 그룹 + 출연 슬롯 */
export const CHARACTERS_VERSION = 1

/**
 * 출연 세트 — 이름을 붙여 저장해 둔 슬롯 설정 (모드·후보·비중·위치·확률·순서 + 뽑기 설정).
 * 캐릭터를 지워도 세트는 그대로 두고, 불러올 때 지워진 캐릭터·폴더를 뺀다.
 * 0.14에 더한 칸이라 예전 저장분·백업에는 없다 (없으면 세트 없음 — 백업을 덮어써도 지금 세트는 그대로)
 */
export interface CastSet {
  id: number
  name: string
  slots: CastSlot[]
  options: CastOptions
  /** 저장한 때 (ms) */
  savedAt: number
}

/**
 * 순서 자리를 처음으로 되돌린 세대 — 열쇠(`slot:…`, `var:…`)마다 마지막으로 되돌린 cursorEpoch,
 * `*`는 모두 되돌린 때(뽑기 설정의 "순서 처음부터", 백업 복원). 그보다 앞서 시작한 배치의 그림은
 * 그 열쇠(`*`면 전부)를 넘기지 않는다 — 한 슬롯만 처음부터로 해도 도는 배치의 다른 순서는 그대로 나아간다.
 * 이 기기의 것이라 백업에 넣지 않는다 (CURSOR_DEVICE_KEYS). 0.14에 더한 칸 — 없던 저장분은 그때까지를 모두 되돌린 것으로 본다
 */
export type CursorResets = Record<string, number>

/** 이 기기에서 도는 배치를 위한 칸 — 백업에 넣지 않고, 들어와도 쓰지 않는다 */
export const CURSOR_DEVICE_KEYS = ['cursorEpoch', 'cursorResets'] as const

/** 슬롯을 내리기 전 — 토스트 "되돌리기"가 그 자리에 되돌린다 */
export interface RemovedSlots {
  /** 내린 슬롯과 원래 자리 (앞에서부터) */
  removed: { slot: CastSlot; index: number }[]
  /** 내린 순차 슬롯의 순서 자리 */
  cursors: CastCursors
  /** 내릴 때의 cursorEpoch — 그사이 그 순서(또는 전부)를 처음부터로 되돌렸으면 자리는 되살리지 않는다 */
  epoch: number
}

/** 지운 폴더 — 토스트 "되돌리기"가 폴더·안의 캐릭터·슬롯을 되돌린다 */
export interface FolderRemoval {
  folder: CharFolder
  /** 폴더 목록에서의 자리 */
  index: number
  /** 함께 지운 캐릭터와 원래 자리 (앞에서부터) */
  removed: { character: Character; index: number }[]
  /** 미분류로 옮긴 캐릭터 */
  moved: number[]
  /** 지우기 전·뒤의 슬롯 — 그사이 슬롯을 바꾸지 않았을 때만 지우기 전으로 */
  slotsBefore: CastSlot[]
  slotsAfter: CastSlot[]
  /** 지운 캐릭터의 변형 그룹 순서 자리 */
  cursors: CastCursors
}

/** 세트를 불러오기 전의 출연 설정 — "되돌리기"가 통째로 되돌린다 */
export interface SlotSetup {
  slots: CastSlot[]
  options: CastOptions
  cursors: CastCursors
  epoch: number
}

interface CharactersData {
  folders: CharFolder[]
  characters: Character[]
  /** 출연 슬롯 (슬롯 순서 = 보내는 순서) */
  slots: CastSlot[]
  options: CastOptions
  /**
   * 순차 슬롯·변형 그룹의 다음 차례 (src/nai/cast.ts CastCursors) — 그림이 나온 장·배치만큼 나아간다 (0.14부터 장마다 뽑는 순차도).
   * 나중에 더한 칸이라 예전 저장분·백업에는 없다 (없으면 처음부터)
   */
  cursors?: CastCursors
  /** 출연 세트 (0.14 — 없으면 세트 없음) */
  castSets?: CastSet[]
}

interface CharactersState extends CharactersData {
  cursors: CastCursors
  castSets: CastSet[]
  /**
   * 순서 자리를 처음으로 되돌리거나 백업으로 바꿀 때마다 하나씩 는다 (이 기기에만 — 백업에 넣지 않는다).
   * 배치는 시작할 때의 값을 들고 있다가, 그 뒤에 되돌린 열쇠(cursorResets)는 그 배치의 그림으로 넘기지 않는다 —
   * 처음 자리(0)에서 시작한 배치의 남은 장이 되돌린 자리를 다시 1로 넘기지 않게
   */
  cursorEpoch: number
  cursorResets: CursorResets
  addFolder: (name: string) => number
  renameFolder: (id: number, name: string) => void
  /** 폴더를 지운다 (deleteCharacters면 안의 캐릭터도, 아니면 미분류로) — 되돌릴 것을 돌려준다 (없는 폴더면 null) */
  deleteFolder: (id: number, deleteCharacters: boolean) => FolderRemoval | null
  /** deleteFolder 되돌리기 — 그사이 다시 만든 것·옮긴 것은 그대로 둔다 */
  restoreFolder: (r: FolderRemoval) => void
  saveCharacter: (c: Omit<Character, 'id' | 'variations'> & { id?: number; variations?: VariationGroup[] }) => number
  duplicateCharacter: (id: number) => void
  deleteCharacter: (id: number) => void
  moveCharacter: (id: number, folderId: number | null) => void
  /** 라이브러리 순서: 지금 보이는 목록(visible, 폴더·검색으로 거른 것)에서 앞뒤 캐릭터와 자리를 바꾼다 */
  shiftCharacter: (id: number, dir: -1 | 1, visible: readonly number[]) => void
  /** 라이브러리 순서: 고른 캐릭터들(없으면 전부)이 차지한 자리 안에서 이름순으로 — 바꾸기 전 순서를 돌려준다 */
  sortCharactersByName: (ids?: readonly number[]) => number[]
  /** 라이브러리 순서를 id 목록대로 (이름순 되돌리기용 — 목록에 없는 캐릭터는 뒤에 그대로) */
  setCharacterOrder: (ids: readonly number[]) => void
  /**
   * 라이브러리 끌어 놓기: 캐릭터를 folderId 폴더(null = 미분류)의 beforeId 앞(null이면 그 폴더 끝)으로 옮긴다.
   * 바뀌었으면 되돌릴 것을, 그대로거나 없는 캐릭터·폴더면 null
   */
  placeCharacter: (id: number, folderId: number | null, beforeId: number | null) => LibraryPlacement | null
  /** placeCharacter 되돌리기 — 그 사이 지운 폴더였으면 미분류로 */
  restoreLibraryPlacement: (p: LibraryPlacement) => void
  /** 라이브러리 끌어 놓기: 폴더를 beforeId 폴더 앞(null이면 맨 뒤)으로 — 바뀌었으면 바꾸기 전 폴더 순서, 그대로면 null */
  placeFolder: (id: number, beforeId: number | null) => number[] | null
  /** 폴더 순서를 id 목록대로 (목록에 없는 폴더는 뒤에 그대로) */
  setFolderOrder: (ids: readonly number[]) => void
  addSlot: (slot?: Partial<Omit<CastSlot, 'id'>>) => number
  patchSlot: (id: number, p: Partial<Omit<CastSlot, 'id'>>) => void
  removeSlot: (id: number) => void
  /** 슬롯 여러 개를 내리고 되돌릴 것을 돌려준다 (없는 id만이면 null) */
  takeSlots: (ids: readonly number[]) => RemovedSlots | null
  /** takeSlots로 내린 슬롯을 원래 자리에 되돌린다 (이미 있는 슬롯은 건너뛰고, 지워진 캐릭터·폴더는 뺀다) */
  restoreSlots: (r: RemovedSlots) => void
  moveSlot: (id: number, dir: -1 | 1) => void
  duplicateSlot: (id: number) => void
  /**
   * 라이브러리에서 누르기: 켜진 고정 슬롯이 있으면 내리고, 꺼 둔 고정 슬롯만 있으면 켜고(위치 그대로),
   * 없으면 고정 슬롯으로 올린다
   */
  toggleFixed: (charId: number) => void
  clearSlots: () => void
  /** 지금 슬롯·뽑기 설정을 세트로 저장 (id를 주면 그 세트를 덮어쓴다) — 세트 id */
  saveCastSet: (name: string, id?: number) => number
  renameCastSet: (id: number, name: string) => void
  /** 세트를 지우고 되돌릴 것(세트와 자리)을 돌려준다 */
  deleteCastSet: (id: number) => { set: CastSet; index: number } | null
  /** 지웠거나 덮어쓴 세트를 그대로 되돌린다 (같은 id가 있으면 바꾸고, 없으면 원래 자리에) */
  putCastSet: (set: CastSet, index?: number) => void
  /**
   * 세트를 불러온다 — 지금 슬롯·뽑기 설정을 세트 것으로 바꾼다 (슬롯 id는 새로, 순차는 첫 차례부터).
   * 지워진 캐릭터·폴더는 빼고 뺀 수(dropped)를, 그래서 후보가 모두 없어져 뺀 뽑기 슬롯 수(emptied)를 알린다.
   * 되돌릴 것(before)을 돌려준다
   */
  loadCastSet: (id: number) => { before: SlotSetup; dropped: number; emptied: number; name: string } | null
  /** loadCastSet 전으로 되돌린다 */
  restoreSlotSetup: (before: SlotSetup) => void
  setOptions: (p: Partial<CastOptions>) => void
  /**
   * 그림이 나온 장이 쓴 순서 자리를 넘긴다 (resolveCast의 advance — 같은 배치를 다시 넘겨도 한 번만).
   * epoch = 그 배치가 시작할 때의 cursorEpoch. 그사이 처음부터로 되돌린 열쇠(전부 되돌렸거나 백업 복원이면 전부)는
   * 넘기지 않고, 지운 슬롯·캐릭터·변형 그룹과 다른 모드로 바꾼 것(liveCursorKeys 밖)의 자리는 만들지 않는다
   */
  commitCursors: (advance: CastCursors, epoch: number) => void
  /** 순차 슬롯·변형 그룹을 다음 배치에 첫 후보·항목부터 (keys를 주면 그 열쇠만 — 지금 도는 배치가 끝나도 그대로) */
  resetCursors: (keys?: readonly string[]) => void
}

export function newSlot(p: Partial<Omit<CastSlot, 'id'>> = {}): CastSlot {
  return {
    id: uid(),
    enabled: true,
    mode: 'fixed',
    charId: null,
    candidates: [],
    chance: 50,
    wrap: true,
    center: null,
    ...p
  }
}

// ── 이전 형식 → 지금 형식 (저장소·백업·설정 불러오기가 같이 쓴다) ──────────────

/** 깊은 복사 (저장 데이터는 순수 JSON이라 이걸로 충분 — 오래된 웹뷰에는 structuredClone이 없다) */
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const idOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
/** 목록에서 객체인 항목만 (손상·조작된 데이터의 null·숫자·문자열은 읽다가 멈추지 않게 뺀다) */
const objects = (list: unknown[]): Record<string, unknown>[] =>
  list.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x))
const center = (v: unknown): { x: number; y: number } | null => {
  const c = v as { x?: unknown; y?: unknown } | null
  return c && typeof c.x === 'number' && typeof c.y === 'number' ? { x: c.x, y: c.y } : null
}

function normalizeItem(raw: unknown): VariationItem {
  const r = (raw ?? {}) as Record<string, unknown>
  return { id: num(r.id, uid()), label: str(r.label), prompt: str(r.prompt), weight: Math.max(0, num(r.weight, 1)) }
}

function normalizeGroup(raw: unknown): VariationGroup {
  const r = (raw ?? {}) as Record<string, unknown>
  const kinds = ['outfit', 'expression', 'pose', 'action', 'accessory', 'custom']
  const modes = ['fixed', 'random', 'sequential', 'combo', 'off']
  return {
    id: num(r.id, uid()),
    kind: (kinds.includes(r.kind as string) ? r.kind : 'custom') as VariationGroup['kind'],
    name: str(r.name),
    mode: (modes.includes(r.mode as string) ? r.mode : 'random') as VariationGroup['mode'],
    fixedId: idOrNull(r.fixedId),
    ...(r.perBatch ? { perBatch: true } : {}),
    items: Array.isArray(r.items) ? r.items.map(normalizeItem) : []
  }
}

/** 어떤 형식의 캐릭터든 지금 형식으로 — 예전의 prompt 한 칸은 고정(base)으로 그대로 옮긴다 */
export function normalizeCharacter(raw: unknown): Character {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    id: num(r.id, uid()),
    name: str(r.name) || '이름 없음',
    folderId: idOrNull(r.folderId),
    base: typeof r.base === 'string' ? r.base : str(r.prompt),
    additional: str(r.additional),
    detail: str(r.detail),
    negative: str(r.negative),
    variations: Array.isArray(r.variations) ? r.variations.map(normalizeGroup) : []
  }
}

function normalizeSlot(raw: unknown): CastSlot {
  const r = (raw ?? {}) as Record<string, unknown>
  const modes = ['fixed', 'random', 'sequential', 'chance']
  return {
    id: num(r.id, uid()),
    enabled: r.enabled !== false,
    mode: (modes.includes(r.mode as string) ? r.mode : 'fixed') as CastSlot['mode'],
    charId: idOrNull(r.charId),
    candidates: Array.isArray(r.candidates)
      ? objects(r.candidates).map((c) => ({
          kind: c.kind === 'folder' ? ('folder' as const) : ('char' as const),
          id: idOrNull(c.id),
          weight: Math.max(0, num(c.weight, 1))
        }))
      : [],
    chance: Math.max(0, Math.min(100, num(r.chance, 50))),
    wrap: r.wrap !== false,
    center: center(r.center)
  }
}

function normalizeOptions(raw: unknown): CastOptions {
  const o = (raw ?? {}) as Partial<CastOptions>
  return {
    allowDuplicates: typeof o.allowDuplicates === 'boolean' ? o.allowDuplicates : DEFAULT_CAST_OPTIONS.allowDuplicates,
    scope: o.scope === 'batch' ? 'batch' : 'image',
    perScene: o.perScene === true,
    autoCountTags: o.autoCountTags === true
  }
}

/** 출연 세트 목록을 믿을 수 있는 모양으로 (객체가 아닌 항목은 빼고, 슬롯·뽑기 설정은 지금 형식으로) */
export function normalizeCastSets(raw: unknown): CastSet[] {
  if (!Array.isArray(raw)) return []
  return objects(raw).map((r) => ({
    id: num(r.id, uid()),
    name: str(r.name).trim() || '이름 없는 세트',
    slots: Array.isArray(r.slots) ? objects(r.slots).map(normalizeSlot) : [],
    options: normalizeOptions(r.options),
    savedAt: num(r.savedAt, 0)
  }))
}

/**
 * 저장된(또는 백업의) 캐릭터 데이터를 지금 형식으로 바꾼다. 잃는 내용 없음:
 * - 캐릭터의 prompt 한 칸 → 고정(base), 가변·디테일은 빈 칸, 변형 그룹 없음
 * - 예전 출연 목록 cast [{charId, enabled, center}] → 같은 순서의 고정 슬롯 (켜짐·위치 유지)
 */
export function migrateCharacters(raw: unknown): CharactersData {
  const r = (raw ?? {}) as Record<string, unknown>
  const folders = Array.isArray(r.folders)
    ? objects(r.folders).map((f) => ({ id: num(f.id, uid()), name: str(f.name) || '폴더' }))
    : []
  const characters = Array.isArray(r.characters) ? r.characters.map(normalizeCharacter) : []
  let slots: CastSlot[]
  if (Array.isArray(r.slots)) slots = r.slots.map(normalizeSlot)
  else if (Array.isArray(r.cast)) {
    slots = objects(r.cast).map((e) =>
      newSlot({ mode: 'fixed', charId: idOrNull(e.charId), enabled: e.enabled !== false, center: center(e.center) })
    )
  } else slots = []
  const options = normalizeOptions(r.options)
  // 순서 자리는 있을 때만 (없는 예전 데이터를 불러와도 지금 자리를 지우지 않게) — 깨진 값은 버린다
  const hasCursors = !!r.cursors && typeof r.cursors === 'object' && !Array.isArray(r.cursors)
  // 출연 세트도 목록이 있을 때만 (세트가 없던 예전 백업을 덮어써도 지금 세트를 지우지 않게)
  const hasSets = Array.isArray(r.castSets)
  return {
    folders,
    characters,
    slots,
    options,
    ...(hasCursors ? { cursors: cleanCursors(r.cursors) } : {}),
    ...(hasSets ? { castSets: normalizeCastSets(r.castSets) } : {})
  }
}

/** 백업용 — 지금 형식 그대로 (불러올 때는 migrateCharacters를 거친다) */
export function exportCharacters(): CharactersData & { version: number } {
  const s = useCharacters.getState()
  return {
    version: CHARACTERS_VERSION,
    folders: s.folders,
    characters: s.characters,
    slots: s.slots,
    options: s.options,
    cursors: s.cursors,
    castSets: s.castSets
  }
}

/** 백업 불러오기 — 예전 형식(prompt 한 칸·cast)도 받는다 */
export function importCharacters(raw: unknown): void {
  replaceCharacters(migrateCharacters(raw) as unknown as Record<string, unknown>)
}

/** 저장된 cursorEpoch (없거나 깨졌으면 0) */
export function cursorEpochOf(s: { cursorEpoch?: unknown } = useCharacters.getState()): number {
  const v = s.cursorEpoch
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

const sameCursors = (a: CastCursors, b: CastCursors): boolean => {
  const ka = Object.keys(a)
  return ka.length === Object.keys(b).length && ka.every((k) => b[k] === a[k])
}

/**
 * 캐릭터 데이터를 백업 것으로 바꾼다 (이미 다듬은 섹션 — 함수 이름과 겹치는 키는 부르는 쪽이 뺀다).
 * 순서 자리가 바뀌면 cursorEpoch를 올려, 지금 돌거나 이어서 돌릴 배치가 복원한 자리를 넘기지 않게 한다.
 * cursorEpoch는 이 기기의 것이라 들어온 값은 쓰지 않는다
 */
export function replaceCharacters(patch: Record<string, unknown>): void {
  const rest = { ...patch }
  for (const k of CURSOR_DEVICE_KEYS) delete rest[k]
  useCharacters.setState((s) => {
    const moved = 'cursors' in rest && !sameCursors(cleanCursors(s.cursors), cleanCursors(rest.cursors))
    if (!moved) return rest as Partial<CharactersState>
    const epoch = cursorEpochOf(s) + 1
    return { ...rest, cursorEpoch: epoch, cursorResets: { '*': epoch } } as Partial<CharactersState>
  })
}

/** 저장된 되돌린 세대 (깨진 값은 뺀다) */
export function cursorResetsOf(s: { cursorResets?: unknown } = useCharacters.getState()): CursorResets {
  const raw = s.cursorResets
  const out: CursorResets = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
  }
  return out
}

/**
 * epoch에 시작한 배치가 그 열쇠의 자리를 넘기거나(commitCursors), 그때 적어 둔 자리를 되살려도(restoreSlots) 되는가 —
 * 그 뒤에 그 열쇠나 전부를 처음부터로 되돌리지 않았을 때만
 */
export function cursorStillFrom(
  s: { cursorEpoch?: unknown; cursorResets?: unknown },
  key: string,
  epoch: number
): boolean {
  const r = cursorResetsOf(s)
  return epoch <= cursorEpochOf(s) && epoch >= (r['*'] ?? 0) && epoch >= (r[key] ?? 0)
}

/**
 * 열쇠들의 순서 자리를 처음으로 — 자리를 빼고, 지금 도는 배치가 다시 넘기지 않게 되돌린 세대를 적는다.
 * 없어진 슬롯·그룹의 기록과 전부 되돌린 때보다 앞선 기록은 이참에 버린다 (기록이 늘기만 하지 않게)
 */
function resetKeys(
  s: Pick<CharactersState, 'cursors' | 'cursorEpoch' | 'cursorResets' | 'slots' | 'characters'>,
  keys: Iterable<string>
): Pick<CharactersState, 'cursors' | 'cursorEpoch' | 'cursorResets'> {
  const drop = new Set(keys)
  const epoch = cursorEpochOf(s) + 1
  const old = cursorResetsOf(s)
  const wipe = old['*'] ?? 0
  const resets: CursorResets = old['*'] !== undefined ? { '*': wipe } : {}
  for (const [k, v] of Object.entries(old)) {
    if (k === '*' || v <= wipe) continue
    if (cursorTargetExists(k, s)) resets[k] = v
    // 빠진 슬롯의 기록을 버리면, 그 기록이 막던 그 슬롯의 기억해 둔 예전 자리(parked)도 함께 버린다 —
    // 아니면 처음부터로 되돌린 뒤의 다른 처음부터가 그 예전 자리를 되살려 되돌리기가 옛 차례에서 이어 갔다
    else forgetParkedBefore(k, v)
  }
  for (const k of drop) resets[k] = epoch
  return { cursors: pruneCursors(s.cursors, (k) => !drop.has(k)), cursorEpoch: epoch, cursorResets: resets }
}

/**
 * 슬롯·뽑기 설정·변형 그룹을 바꾼 뒤 — 더는 쓰이지 않게 된 순서 자리(순차가 아니게 됐거나, 장마다 + 한 바퀴만이 된 슬롯,
 * 지웠거나 순차가 아니게 된 그룹)를 처음으로 되돌린다. 나중에 다시 순차로 바꾸면 첫 차례부터
 * (예전 자리에서 말없이 이어 가지 않게), 그사이 도는 배치도 그 자리를 다시 만들지 않는다. 바뀐 것이 없으면 빈 객체
 */
function pruneDead(
  prev: Pick<CharactersState, 'slots' | 'characters' | 'options'>,
  next: Pick<CharactersState, 'cursors' | 'cursorEpoch' | 'cursorResets' | 'slots' | 'characters' | 'options'>
): Partial<CharactersState> {
  const live = liveCursorKeys(next.slots, next.characters, next.options)
  const dead = new Set<string>()
  for (const k of liveCursorKeys(prev.slots, prev.characters, prev.options)) if (!live.has(k)) dead.add(k)
  for (const k of Object.keys(next.cursors ?? {})) if (!live.has(k) && cursorTargetExists(k, next)) dead.add(k)
  return dead.size ? resetKeys(next, dead) : {}
}

/** 순서 자리의 열쇠가 가리키는 슬롯·변형 그룹이 아직 있는지 (열쇠는 resolveCast가 만드는 것과 같은 모양) */
function cursorTargetExists(key: string, s: Pick<CharactersData, 'slots' | 'characters'>): boolean {
  if (key.startsWith('slot:')) return s.slots.some((x) => `slot:${x.id}` === key)
  return s.characters.some(
    (c) =>
      key.startsWith(`var:${c.id}:`) &&
      (key === comboCursorKey(c.id) ? comboGroups(c).length > 0 : c.variations.some((g) => `var:${c.id}:${g.id}` === key))
  )
}

/** 지운 슬롯·캐릭터의 순서 자리를 뺀다 (바뀐 것이 없으면 그대로) */
function pruneCursors(cursors: CastCursors | undefined, keep: (key: string) => boolean): CastCursors {
  const cur = cursors && typeof cursors === 'object' ? cursors : {}
  const gone = Object.keys(cur).filter((k) => !keep(k))
  if (!gone.length) return cur
  const next = { ...cur }
  for (const k of gone) delete next[k]
  return next
}
const varOf = (key: string): number => Number(/^var:(-?\d+):/.exec(key)?.[1] ?? NaN)

/**
 * 슬롯에서 지금 없는 캐릭터·폴더를 뺀다 (세트 불러오기·되돌리기용) — 고정 슬롯은 캐릭터가 없으면 슬롯째,
 * 후보는 그 후보만 뺀다. 미분류 폴더(null)는 늘 있다.
 * dropped = 뺀 캐릭터·폴더 수 (한 캐릭터가 여러 슬롯에 있어도 하나로 센다).
 * dropEmptied면 후보가 모두 지워져 아무도 뽑지 않게 된 뽑기 슬롯도 슬롯째 빼고 emptied로 센다 (세트 불러오기 —
 * "슬롯 추가"처럼 빈 슬롯을 들이지 않게). 확률 슬롯은 후보가 없으면 고정 캐릭터를 뽑으므로 그 캐릭터가 있으면 둔다
 */
export function dropMissing(
  slots: readonly CastSlot[],
  characters: readonly Pick<CastCharacter, 'id'>[],
  folders: readonly Pick<CharFolder, 'id'>[],
  opts: { dropEmptied?: boolean } = {}
): { slots: CastSlot[]; dropped: number; emptied: number } {
  const chars = new Set(characters.map((c) => c.id))
  const dirs = new Set(folders.map((f) => f.id))
  const goneChars = new Set<number>()
  const goneDirs = new Set<number>()
  let emptied = 0
  const out = slots.flatMap((s) => {
    if (s.mode === 'fixed' && s.charId !== null && !chars.has(s.charId)) {
      goneChars.add(s.charId)
      return []
    }
    const candidates = s.candidates.filter((c) => {
      const ok = c.kind === 'char' ? c.id !== null && chars.has(c.id) : c.id === null || dirs.has(c.id)
      if (!ok && c.id !== null) (c.kind === 'char' ? goneChars : goneDirs).add(c.id)
      return ok
    })
    const charId = s.charId !== null && !chars.has(s.charId) ? null : s.charId
    // 후보가 없는 확률 슬롯은 고정 캐릭터를 뽑는다 (weightedCandidates) — 그 캐릭터가 지워졌으면 뺀 것으로 센다
    if (s.mode === 'chance' && !candidates.length && s.charId !== null && charId === null) goneChars.add(s.charId)
    // 뽑을 사람이 있던 뽑기 슬롯이 지운 것 때문에 아무도 뽑지 않게 됐는가
    const chance = s.mode === 'chance'
    const hadSomeone = s.candidates.length > 0 || (chance && s.charId !== null)
    const drawsNobody = s.mode !== 'fixed' && hadSomeone && !candidates.length && (!chance || charId === null)
    if (drawsNobody && opts.dropEmptied) {
      emptied++
      return []
    }
    return [candidates.length === s.candidates.length && charId === s.charId ? s : { ...s, candidates, charId }]
  })
  return { slots: out, dropped: goneChars.size + goneDirs.size, emptied }
}

/**
 * 세트를 불러올 때 뺄 것 (목록에 "지워진 캐릭터 n개" 표시용) — 지워진 캐릭터·폴더 수와,
 * 그래서 후보가 모두 없어져 뺄 뽑기 슬롯 수 (loadCastSet과 같게 센다)
 */
export function missingInSet(
  cs: Pick<CastSet, 'slots'>,
  characters: readonly Pick<CastCharacter, 'id'>[],
  folders: readonly Pick<CharFolder, 'id'>[]
): { missing: number; emptied: number } {
  const r = dropMissing(cs.slots, characters, folders, { dropEmptied: true })
  return { missing: r.dropped, emptied: r.emptied }
}

/** 지금 슬롯·뽑기 설정의 깊은 복사 (세트 저장용 — 슬롯 id도 그대로) */
function setupOf(s: Pick<CharactersData, 'slots' | 'options'>): { slots: CastSlot[]; options: CastOptions } {
  return clone({ slots: s.slots, options: s.options })
}

/** 슬롯 열쇠(slot:<id>)의 순서 자리만 */
function slotCursors(cursors: CastCursors, ids: Iterable<number>): CastCursors {
  const out: CastCursors = {}
  for (const id of ids) {
    const v = cursors[`slot:${id}`]
    if (v !== undefined) out[`slot:${id}`] = v
  }
  return out
}

type CursorState = { cursors?: unknown; cursorEpoch?: unknown; cursorResets?: unknown }

/**
 * 출연 설정에서 빠진 순차 슬롯의 마지막 자리 (열쇠 → 자리와 그 자리가 맞던 세대) — 이 기기 메모리에만 (저장·백업하지 않는다).
 * 세트 불러오기·설정 적용·슬롯 내리기로 슬롯이 빠져도, 그 전에 대기열에 넣은 배치는 그 슬롯으로 돌고 되돌리기는 그 슬롯을
 * 되살린다. 빠진 슬롯의 자리를 버리면 그 배치들이 넘긴 자리도 버려져, 대기열 배치는 첫 후보부터 다시 뽑고(같은 캐릭터를
 * 또 그린다) 되돌린 슬롯도 그사이 나아간 자리를 잃었다. 그 슬롯을 쓰는 배치가 시작할 때(sequenceStart)와
 * 되돌릴 때(restorableSlotCursors) 앞으로만 더한다. 그 뒤 그 순서(또는 전부)를 처음부터로 되돌렸으면 쓰지 않는다
 */
const parked = new Map<string, { at: number; epoch: number }>()
/** 기억해 둘 빠진 슬롯 수 (오래된 것부터 잊는다) */
const PARKED_MAX = 100

/** 빠진 슬롯의 자리를 기억한다 — 이미 더 앞선 자리를 기억하고 있으면 그대로 */
function park(s: CursorState, cursors: CastCursors, epoch: number): void {
  for (const [k, at] of Object.entries(cursors)) {
    if (!k.startsWith('slot:') || !(at > 0)) continue
    const prev = parked.get(k)
    parked.delete(k)
    parked.set(k, prev && prev.at >= at && cursorStillFrom(s, k, prev.epoch) ? prev : { at, epoch })
  }
  for (const k of parked.keys()) {
    if (parked.size <= PARKED_MAX) break
    parked.delete(k)
  }
}

/** 그 열쇠의 기억해 둔 자리가 epoch 전에 맞던 것이면 잊는다 (그 뒤 처음부터로 되돌린 기록을 버릴 때) */
function forgetParkedBefore(key: string, epoch: number): void {
  const p = parked.get(key)
  if (p && p.epoch < epoch) parked.delete(key)
}

/** 빠진 슬롯의 기억해 둔 자리 (없거나 그 뒤 처음부터로 되돌렸으면 0) */
function parkedAt(s: CursorState, key: string): number {
  const p = parked.get(key)
  return p && cursorStillFrom(s, key, p.epoch) ? p.at : 0
}

/** 테스트용 — 앱을 다시 연 것처럼 빠진 슬롯의 자리를 잊는다 */
export function forgetParkedCursorsForTests(): void {
  parked.clear()
}

/**
 * 지금 순서 자리에서 슬롯 열쇠를 뺀다 (keep에 있는 열쇠는 둔다) — 출연 설정을 통째로 바꿀 때 (세트 불러오기·되돌리기·설정 적용).
 * 뺀 자리는 빠진 슬롯의 자리로 기억한다 (그 슬롯으로 도는 대기열 배치·되돌리기가 이어 가게)
 */
export function dropSlotCursors(s: CursorState, keep: ReadonlySet<string> = new Set()): CastCursors {
  const cur = s.cursors && typeof s.cursors === 'object' ? (s.cursors as CastCursors) : {}
  const out: CastCursors = {}
  const gone: CastCursors = {}
  for (const [k, v] of Object.entries(cur)) {
    if (k.startsWith('slot:') && !keep.has(k)) gone[k] = v
    else out[k] = v
  }
  park(s, cleanCursors(gone), cursorEpochOf(s))
  return out
}

/**
 * 배치가 시작할 때의 순서 자리 — 저장된 자리에, 그 배치의 출연 설정에는 있는데 지금 설정에서는 빠진 순차 슬롯의 자리를 더한다.
 * 세트를 바꾸기 전에 대기열에 넣은 배치가 그 슬롯을 첫 후보부터 다시 뽑지 않고, 앞 배치가 넘긴 자리에서 이어 간다
 */
export function sequenceStart(plan?: { slots: readonly Pick<CastSlot, 'id'>[] } | null): CastCursors {
  const s = useCharacters.getState()
  const out = cleanCursors(s.cursors)
  for (const slot of plan?.slots ?? []) {
    const k = `slot:${slot.id}`
    if (s.slots.some((x) => x.id === slot.id)) continue
    const at = parkedAt(s, k)
    if (at > (out[k] ?? 0)) out[k] = at
  }
  return out
}

/** 적어 둔 자리 중 그 뒤에 처음부터로 되돌리지 않은 것만 (되돌리기용) */
function keepCursors(
  s: { cursorEpoch?: unknown; cursorResets?: unknown },
  saved: CastCursors,
  epoch: number
): CastCursors {
  const out: CastCursors = {}
  for (const [k, v] of Object.entries(saved)) if (cursorStillFrom(s, k, epoch)) out[k] = v
  return out
}

/**
 * 되돌리기로 되살리는 슬롯의 순서 자리 — 그 슬롯 중 이어 가는 순차 슬롯(liveCursorKeys)의 것만, 그리고 적어 둔 때(epoch)
 * 뒤에 그 순서(또는 전부)를 처음부터로 되돌리지 않았을 때만. 슬롯 내리기·출연 세트·설정 불러오기의 되돌리기가 같이 쓴다.
 * 적어 둔 뒤 나아간 자리는 뒤로 돌리지 않는다 — 지금도 있는 슬롯(설정 적용이 같은 id로 남긴 슬롯)은 지금 자리,
 * 빠져 있던 슬롯은 그사이 그 슬롯으로 돈 배치가 넘긴 자리(parked)가 더 앞이면 그것. 예전에는 적어 둔 자리로 덮어써
 * 그사이 생성한 만큼 같은 캐릭터를 다시 그렸다
 */
export function restorableSlotCursors(
  s: CursorState,
  slots: readonly Pick<CastSlot, 'id' | 'mode' | 'wrap'>[],
  options: Pick<CastOptions, 'scope'>,
  saved: CastCursors,
  epoch: number
): CastCursors {
  const live = liveCursorKeys(slots, [], options)
  const ids = slots.filter((x) => live.has(`slot:${x.id}`)).map((x) => x.id)
  const kept = keepCursors(s, slotCursors(saved ?? {}, ids), epoch)
  const now = cleanCursors(s.cursors)
  const out: CastCursors = {}
  for (const id of ids) {
    const k = `slot:${id}`
    const at = Math.max(kept[k] ?? 0, now[k] ?? 0, parkedAt(s, k))
    if (at > 0) out[k] = at
  }
  return out
}

/** 끌어 놓기 전의 라이브러리 순서와 옮긴 캐릭터의 원래 폴더 */
export interface LibraryPlacement {
  order: number[]
  id: number
  folderId: number | null
}

/** 라이브러리 이름순 (한글 가나다, 숫자는 크기대로) */
export function compareNames(a: string, b: string): number {
  return a.localeCompare(b, 'ko', { numeric: true, sensitivity: 'base' })
}

/** 후보·고정 캐릭터에서 지워진 캐릭터·폴더를 걷어 낸다 (고정 슬롯이 비면 슬롯째 내린다) */
function pruneSlots(slots: CastSlot[], goneChars: Set<number>, goneFolder?: number): CastSlot[] {
  return slots.flatMap((s) => {
    if (s.mode === 'fixed' && s.charId !== null && goneChars.has(s.charId)) return []
    const candidates = s.candidates.filter((c) =>
      c.kind === 'char' ? c.id === null || !goneChars.has(c.id) : goneFolder === undefined || c.id !== goneFolder
    )
    const charId = s.charId !== null && goneChars.has(s.charId) ? null : s.charId
    return candidates.length === s.candidates.length && charId === s.charId ? [s] : [{ ...s, candidates, charId }]
  })
}

export const useCharacters = create<CharactersState>()(
  persist(
    (set, get) => ({
      folders: [],
      characters: [],
      slots: [],
      options: DEFAULT_CAST_OPTIONS,
      cursors: {},
      castSets: [],
      cursorEpoch: 0,
      cursorResets: {},
      addFolder: (name) => {
        const id = uid()
        set((s) => ({ folders: [...s.folders, { id, name: name.trim() || '새 폴더' }] }))
        return id
      },
      renameFolder: (id, name) =>
        set((s) => ({
          folders: s.folders.map((f) => (f.id === id ? { ...f, name: name.trim() || f.name } : f))
        })),
      deleteFolder: (id, deleteCharacters) => {
        const s = get()
        const index = s.folders.findIndex((f) => f.id === id)
        if (index < 0) return null
        const gone = new Set(
          deleteCharacters ? s.characters.filter((c) => c.folderId === id).map((c) => c.id) : []
        )
        // 폴더 후보는 폴더가 없어지면 뜻이 바뀌므로(미분류로 옮겨진 캐릭터) 후보에서 뺀다
        const slots = pruneSlots(s.slots, gone, id)
        const record: FolderRemoval = {
          folder: s.folders[index],
          index,
          removed: s.characters.flatMap((character, i) => (gone.has(character.id) ? [{ character, index: i }] : [])),
          moved: s.characters.filter((c) => c.folderId === id && !gone.has(c.id)).map((c) => c.id),
          slotsBefore: s.slots,
          slotsAfter: slots,
          cursors: Object.fromEntries(Object.entries(cleanCursors(s.cursors)).filter(([k]) => gone.has(varOf(k))))
        }
        set({
          folders: s.folders.filter((f) => f.id !== id),
          characters: s.characters
            .filter((c) => !gone.has(c.id))
            .map((c) => (c.folderId === id ? { ...c, folderId: null } : c)),
          slots,
          cursors: pruneCursors(s.cursors, (k) => !gone.has(varOf(k)))
        })
        return record
      },
      restoreFolder: (r) =>
        set((s) => {
          const folders = [...s.folders]
          if (!folders.some((f) => f.id === r.folder.id)) folders.splice(Math.min(r.index, folders.length), 0, r.folder)
          const moved = new Set(r.moved)
          const characters = s.characters.map((c) => (moved.has(c.id) && c.folderId === null ? { ...c, folderId: r.folder.id } : c))
          for (const { character, index } of r.removed) {
            if (!characters.some((c) => c.id === character.id)) characters.splice(Math.min(index, characters.length), 0, character)
          }
          const cur = cleanCursors(s.cursors)
          const back = Object.entries(r.cursors).filter(([k]) => !(k in cur))
          return {
            folders,
            characters,
            ...(s.slots === r.slotsAfter ? { slots: r.slotsBefore } : {}),
            ...(back.length ? { cursors: { ...s.cursors, ...Object.fromEntries(back) } } : {})
          }
        }),
      saveCharacter: (c) => {
        const id = c.id ?? uid()
        set((s) => {
          const prev = s.characters.find((x) => x.id === id)
          const next: Character = {
            ...c,
            id,
            name: c.name.trim() || '이름 없음',
            variations: c.variations ?? prev?.variations ?? []
          }
          const characters = prev ? s.characters.map((x) => (x.id === id ? next : x)) : [...s.characters, next]
          // 지웠거나 순차가 아니게 된 그룹의 순서 자리는 처음으로
          return { characters, ...pruneDead(s, { ...s, characters }) }
        })
        return id
      },
      duplicateCharacter: (id) =>
        set((s) => {
          const i = s.characters.findIndex((c) => c.id === id)
          if (i < 0) return s
          const copy: Character = {
            ...clone(s.characters[i]),
            id: uid(),
            name: `${s.characters[i].name} 복사`
          }
          return { characters: [...s.characters.slice(0, i + 1), copy, ...s.characters.slice(i + 1)] }
        }),
      deleteCharacter: (id) =>
        set((s) => ({
          characters: s.characters.filter((c) => c.id !== id),
          slots: pruneSlots(s.slots, new Set([id])),
          cursors: pruneCursors(s.cursors, (k) => varOf(k) !== id)
        })),
      moveCharacter: (id, folderId) =>
        set((s) => ({
          characters: s.characters.map((c) => (c.id === id ? { ...c, folderId } : c))
        })),
      shiftCharacter: (id, dir, visible) =>
        set((s) => {
          const i = visible.indexOf(id)
          const other = visible[i + dir]
          if (i < 0 || other === undefined) return s
          const a = s.characters.findIndex((c) => c.id === id)
          const b = s.characters.findIndex((c) => c.id === other)
          if (a < 0 || b < 0) return s
          const characters = [...s.characters]
          ;[characters[a], characters[b]] = [characters[b], characters[a]]
          return { characters }
        }),
      sortCharactersByName: (ids) => {
        const before = get().characters.map((c) => c.id)
        set((s) => {
          const pick = ids ? new Set(ids) : null
          const places: number[] = []
          s.characters.forEach((c, i) => {
            if (!pick || pick.has(c.id)) places.push(i)
          })
          const sorted = places.map((i) => s.characters[i]).sort((a, b) => compareNames(a.name, b.name))
          if (sorted.every((c, k) => c === s.characters[places[k]])) return s
          const characters = [...s.characters]
          places.forEach((i, k) => (characters[i] = sorted[k]))
          return { characters }
        })
        return before
      },
      setCharacterOrder: (ids) =>
        set((s) => {
          const rank = new Map(ids.map((id, i) => [id, i]))
          const known = s.characters.filter((c) => rank.has(c.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
          const rest = s.characters.filter((c) => !rank.has(c.id))
          return { characters: [...known, ...rest] }
        }),
      placeCharacter: (id, folderId, beforeId) => {
        const s = get()
        const moving = s.characters.find((c) => c.id === id)
        if (!moving || beforeId === id) return null
        if (folderId !== null && !s.folders.some((f) => f.id === folderId)) return null
        const rest = s.characters.filter((c) => c.id !== id)
        let at: number
        if (beforeId !== null) {
          at = rest.findIndex((c) => c.id === beforeId)
          if (at < 0) return null
          // 앞에 둘 캐릭터의 폴더로 (화면에서 그 줄 앞에 놓았으니)
          folderId = rest[at].folderId
        } else {
          // 그 폴더의 마지막 캐릭터 뒤 (폴더가 비었으면 맨 끝)
          let last = -1
          rest.forEach((c, i) => {
            if (c.folderId === folderId) last = i
          })
          at = last < 0 ? rest.length : last + 1
        }
        const characters = [...rest.slice(0, at), moving.folderId === folderId ? moving : { ...moving, folderId }, ...rest.slice(at)]
        if (characters.every((c, i) => c === s.characters[i])) return null
        const undo: LibraryPlacement = { order: s.characters.map((c) => c.id), id, folderId: moving.folderId }
        set({ characters })
        return undo
      },
      restoreLibraryPlacement: (p) => {
        set((s) => {
          const folderId = p.folderId === null || s.folders.some((f) => f.id === p.folderId) ? p.folderId : null
          return { characters: s.characters.map((c) => (c.id === p.id && c.folderId !== folderId ? { ...c, folderId } : c)) }
        })
        get().setCharacterOrder(p.order)
      },
      placeFolder: (id, beforeId) => {
        const s = get()
        const moving = s.folders.find((f) => f.id === id)
        if (!moving || beforeId === id) return null
        const rest = s.folders.filter((f) => f.id !== id)
        const at = beforeId === null ? rest.length : rest.findIndex((f) => f.id === beforeId)
        if (at < 0) return null
        const folders = [...rest.slice(0, at), moving, ...rest.slice(at)]
        if (folders.every((f, i) => f === s.folders[i])) return null
        set({ folders })
        return s.folders.map((f) => f.id)
      },
      setFolderOrder: (ids) =>
        set((s) => {
          const rank = new Map(ids.map((id, i) => [id, i]))
          const known = s.folders.filter((f) => rank.has(f.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
          return { folders: [...known, ...s.folders.filter((f) => !rank.has(f.id))] }
        }),
      addSlot: (p) => {
        const slot = newSlot(p)
        set((s) => ({ slots: [...s.slots, slot] }))
        return slot.id
      },
      patchSlot: (id, p) =>
        set((s) => {
          const slots = s.slots.map((x) => (x.id === id ? { ...x, ...p } : x))
          // 순차가 아니게 됐거나 이어 가지 않게 된 슬롯의 순서 자리는 처음으로
          return { slots, ...pruneDead(s, { ...s, slots }) }
        }),
      removeSlot: (id) => void get().takeSlots([id]),
      takeSlots: (ids) => {
        const s = get()
        const gone = new Set(ids)
        const removed = s.slots.flatMap((slot, index) => (gone.has(slot.id) ? [{ slot, index }] : []))
        if (!removed.length) return null
        const keys = new Set(removed.map((r) => `slot:${r.slot.id}`))
        const record: RemovedSlots = {
          removed: clone(removed),
          cursors: slotCursors(cleanCursors(s.cursors), removed.map((r) => r.slot.id)),
          epoch: cursorEpochOf(s)
        }
        // 내린 슬롯의 자리는 기억해 둔다 — 그 슬롯으로 도는 대기열 배치와 되돌리기가 이어 간다
        park(s, record.cursors, record.epoch)
        set((st) => ({ slots: st.slots.filter((x) => !gone.has(x.id)), cursors: pruneCursors(st.cursors, (k) => !keys.has(k)) }))
        return record
      },
      restoreSlots: (r) =>
        set((s) => {
          const have = new Set(s.slots.map((x) => x.id))
          const back = dropMissing(
            r.removed.filter((x) => !have.has(x.slot.id)).map((x) => x.slot),
            s.characters,
            s.folders
          ).slots
          if (!back.length) return s
          const slots = [...s.slots]
          for (const { slot, index } of [...r.removed].sort((a, b) => a.index - b.index)) {
            const keep = back.find((x) => x.id === slot.id)
            if (keep) slots.splice(Math.min(index, slots.length), 0, keep)
          }
          // 그사이 그 순서(또는 전부)를 처음부터로 되돌리지 않았으면 내린 순차 슬롯의 자리도 되살린다
          const restore = restorableSlotCursors(s, back, s.options, r.cursors, r.epoch)
          return { slots, ...(Object.keys(restore).length ? { cursors: { ...s.cursors, ...restore } } : {}) }
        }),
      moveSlot: (id, dir) =>
        set((s) => {
          const i = s.slots.findIndex((x) => x.id === id)
          const j = i + dir
          if (i < 0 || j < 0 || j >= s.slots.length) return s
          const slots = [...s.slots]
          ;[slots[i], slots[j]] = [slots[j], slots[i]]
          return { slots }
        }),
      duplicateSlot: (id) =>
        set((s) => {
          const i = s.slots.findIndex((x) => x.id === id)
          if (i < 0) return s
          const copy = { ...clone(s.slots[i]), id: uid() }
          return { slots: [...s.slots.slice(0, i + 1), copy, ...s.slots.slice(i + 1)] }
        }),
      toggleFixed: (charId) =>
        set((s) => {
          const mine = s.slots.filter((x) => x.mode === 'fixed' && x.charId === charId)
          if (mine.some((x) => x.enabled)) return { slots: s.slots.filter((x) => !mine.includes(x)) }
          // 꺼 둔 고정 슬롯만 있으면 내리지 않고 다시 켠다 (위치 등 그 슬롯 설정 그대로)
          if (mine.length) return { slots: s.slots.map((x) => (x === mine[0] ? { ...x, enabled: true } : x)) }
          return { slots: [...s.slots, newSlot({ mode: 'fixed', charId })] }
        }),
      clearSlots: () => void get().takeSlots(get().slots.map((x) => x.id)),
      saveCastSet: (name, id) => {
        const setId = id ?? uid()
        set((s) => {
          const prev = id === undefined ? undefined : s.castSets.find((x) => x.id === id)
          const next: CastSet = {
            id: setId,
            name: name.trim() || prev?.name || '이름 없는 세트',
            ...setupOf(s),
            savedAt: Date.now()
          }
          return { castSets: prev ? s.castSets.map((x) => (x.id === setId ? next : x)) : [...s.castSets, next] }
        })
        return setId
      },
      renameCastSet: (id, name) =>
        set((s) => ({ castSets: s.castSets.map((x) => (x.id === id ? { ...x, name: name.trim() || x.name } : x)) })),
      deleteCastSet: (id) => {
        const s = get()
        const index = s.castSets.findIndex((x) => x.id === id)
        if (index < 0) return null
        const removed = s.castSets[index]
        set((st) => ({ castSets: st.castSets.filter((x) => x.id !== id) }))
        return { set: removed, index }
      },
      putCastSet: (cs, index) =>
        set((s) => {
          if (s.castSets.some((x) => x.id === cs.id)) return { castSets: s.castSets.map((x) => (x.id === cs.id ? cs : x)) }
          const castSets = [...s.castSets]
          castSets.splice(Math.min(index ?? castSets.length, castSets.length), 0, cs)
          return { castSets }
        }),
      loadCastSet: (id) => {
        const s = get()
        const cs = s.castSets.find((x) => x.id === id)
        if (!cs) return null
        const before: SlotSetup = {
          ...setupOf(s),
          cursors: slotCursors(cleanCursors(s.cursors), s.slots.map((x) => x.id)),
          epoch: cursorEpochOf(s)
        }
        // 후보가 모두 지워진 뽑기 슬롯은 들이지 않는다 (생성할 때마다 "후보가 없어 비웠습니다"가 뜨지 않게)
        const { slots, dropped, emptied } = dropMissing(clone(cs.slots), s.characters, s.folders, { dropEmptied: true })
        // 슬롯 id는 새로 — 세트를 다시 불러와도 예전 슬롯의 순서 자리를 물려받지 않고 첫 차례부터
        const fresh = slots.map((x) => ({ ...x, id: uid() }))
        set((st) => ({
          slots: fresh,
          options: clone(cs.options),
          cursors: dropSlotCursors(st)
        }))
        return { before, dropped, emptied, name: cs.name }
      },
      restoreSlotSetup: (before) =>
        set((s) => {
          const { slots } = dropMissing(clone(before.slots), s.characters, s.folders)
          const options = clone(before.options)
          return {
            slots,
            options,
            cursors: {
              ...dropSlotCursors(s),
              ...restorableSlotCursors(s, slots, options, before.cursors, before.epoch)
            }
          }
        }),
      setOptions: (p) =>
        set((s) => {
          const options = { ...s.options, ...p }
          // 배치에 한 번 → 장마다로 바꾸면 "한 바퀴만" 순차 슬롯은 배치마다 처음부터 — 그 자리는 처음으로
          return { options, ...pruneDead(s, { ...s, options }) }
        }),
      commitCursors: (advance, epoch) =>
        set((s) => {
          const live = liveCursorKeys(s.slots, s.characters, s.options)
          const ok: CastCursors = {}
          const gone: CastCursors = {}
          for (const [k, v] of Object.entries(advance)) {
            if (!cursorStillFrom(s, k, epoch)) continue
            if (live.has(k)) ok[k] = v
            // 출연 설정에서 빠진 슬롯(세트를 바꾸기 전에 넣은 배치) — 버리지 않고 기억해 둔다. 아직 있는 슬롯을 다른 모드로
            // 바꾼 것은 처음부터로 되돌렸다 (pruneDead)
            else if (k.startsWith('slot:') && !cursorTargetExists(k, s)) gone[k] = v
          }
          park(s, cleanCursors(gone), epoch)
          const cursors = advanceCursors(s.cursors, ok)
          return cursors ? { cursors } : s
        }),
      resetCursors: (keys) =>
        set((s) => {
          if (!keys) {
            const epoch = cursorEpochOf(s) + 1
            return { cursors: {}, cursorEpoch: epoch, cursorResets: { '*': epoch } }
          }
          return resetKeys(s, keys)
        })
    }),
    {
      name: 'naip-characters',
      version: CHARACTERS_VERSION,
      // 예전 저장분(prompt 한 칸 + cast)을 3분할 + 슬롯으로 — 내용은 그대로 옮긴다
      migrate: (persisted) => migrateCharacters(persisted) as unknown as CharactersState,
      // 기본 합치기와 같다 — 출연 세트만 깨진 값이 들어오지 않게 다듬는다 (세트가 없던 저장분은 빈 목록).
      // 되돌린 세대가 없던 저장분(0.14 전)은 그때까지의 되돌리기를 모두 되돌린 것으로 — 앱이 죽기 전에 돌던 배치가
      // 예전처럼 되돌린 뒤의 자리를 넘기지 않게
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<CharactersState>
        return {
          ...current,
          ...p,
          castSets: 'castSets' in p ? normalizeCastSets(p.castSets) : current.castSets,
          cursorResets: 'cursorResets' in p ? cursorResetsOf(p) : { '*': cursorEpochOf(p) }
        }
      }
    }
  )
)

/**
 * 지금 출연 설정의 스냅샷 — 대기열 배치가 나중에 라이브러리를 고쳐도 누른 순간의 내용대로 돌도록
 * 슬롯이 가리키는 캐릭터(폴더 후보는 그 안의 캐릭터 전부)를 깊은 복사로 담는다.
 */
export function snapshotCastPlan(override?: { slots: CastSlot[] }): CastPlan {
  const s = useCharacters.getState()
  const slots = override?.slots ?? s.slots
  const ids = referencedCharacterIds(slots, s.characters)
  return clone({
    slots,
    options: s.options,
    characters: s.characters.filter((c) => ids.has(c.id))
  })
}

/** 후보 한 줄의 이름 (캐릭터 이름 / 폴더 이름) */
export function candidateName(
  cand: SlotCandidate,
  characters: readonly Character[],
  folders: readonly CharFolder[]
): string {
  if (cand.kind === 'char') return characters.find((c) => c.id === cand.id)?.name ?? '(지워진 캐릭터)'
  if (cand.id === null) return '미분류'
  return folders.find((f) => f.id === cand.id)?.name ?? '(지워진 폴더)'
}
