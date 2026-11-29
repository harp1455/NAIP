/**
 * 갤러리에 저장할 때의 파일 이름 정하기 (저장 시트·바로 저장이 함께 쓴다).
 * - 자동: 이름을 적으면 `이름_번호` (같은 폴더·이름의 지난 번호에 이어서), 비우면 날짜·시드로 된 기본 이름
 * - 하나씩 지정: 적은 이름 그대로 (비우면 기본 이름)
 * 이름은 저장을 시작할 때 고른 순서대로 정하고(NamePlan), 일부가 실패해 다시 저장할 때는 정해 둔 이름을 그대로 쓴다.
 */
import { cleanFileName, fileNameFor } from './native'

export type NameMode = 'auto' | 'manual'

export interface NameOptions {
  folder: string
  mode: NameMode
  /** 자동 모드의 이름 (cleanFileName을 거친 것). 비면 기본 이름 */
  base: string
  /** 하나씩 지정한 이름 (id → 이름) */
  names?: Record<number, string>
}

/** 이름을 정하는 데 필요한 그림 정보 */
export interface NameSource {
  id: number
  seed: number
  mime: string
}

export interface NamePlan {
  /** 자동 번호의 첫 번호와 자릿수 */
  startAt: number
  width: number
  /** 지금까지 번호를 매긴 장수 */
  assigned: number
  /** 이미 쓴 이름 (소문자) — 같은 이름이 겹치면 뒤에 _2…를 붙인다 */
  used: Set<string>
  /** 정해 둔 이름 (id → 확장자 뺀 이름) */
  names: Map<number, string>
  /** 저장하면 이어 매기기에 남길 번호 (id → 열쇠·번호) */
  counters: Map<number, { key: string; n: number }>
}

export function stem(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '')
}

/** 이름을 비웠을 때 붙는 기본 이름 (NAIP_날짜_시각_시드) */
export function defaultName(m: NameSource): string {
  return stem(fileNameFor(m.id, m.seed, m.mime))
}

const DEFAULT_NAME = /^naip_\d{8}_\d{9}_\d+$/i

/** 기본 이름인지 — 끝이 `_시드`라 `이름_번호`처럼 보여도 번호 이어 매기기에 넣지 않는다 */
export function isDefaultName(name: string): boolean {
  return DEFAULT_NAME.test(name)
}

/** 번호 이어 매기기의 열쇠 (`폴더/이름`, 이름은 소문자) */
export function counterKey(folder: string, base: string): string {
  return `${folder}/${base.toLowerCase()}`
}

/**
 * 0.13.1까지 이름을 비워 저장하면 기본 이름(…_시드)을 `이름_번호`로 잘못 읽어 장마다 열쇠가 하나씩 쌓였다
 * (`폴더/naip_20261128_185636042` 같은 것). 그런 열쇠와 쓸 수 없는 값을 걸러 낸다. 사용자가 적은 이름의 번호는 그대로 둔다
 */
const AUTO_KEY = /(^|\/)naip_\d{8}_\d{9}(_\d+)?$/
export function cleanNameCounters(counters: unknown): Record<string, number> {
  if (!counters || typeof counters !== 'object' || Array.isArray(counters)) return {}
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(counters as Record<string, unknown>)) {
    if (AUTO_KEY.test(key)) continue
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) out[key] = Math.floor(n)
  }
  return out
}

/** 저장을 시작할 때: count장에 매길 번호의 시작과 자릿수를 정한다 */
export function startPlan(opts: NameOptions, counters: Record<string, number>, count: number): NamePlan {
  const base = opts.mode === 'auto' ? opts.base : ''
  const startAt = base ? (counters[counterKey(opts.folder, base)] ?? 0) + 1 : 1
  return {
    startAt,
    width: Math.max(2, String(startAt + Math.max(1, count) - 1).length),
    assigned: 0,
    used: new Set(),
    names: new Map(),
    counters: new Map()
  }
}

/** 정해 둔 계획을 그대로 두고 미리 보기만 하려고 복사한다 */
export function clonePlan(plan: NamePlan): NamePlan {
  return { ...plan, used: new Set(plan.used), names: new Map(plan.names), counters: new Map(plan.counters) }
}

/**
 * 그림 하나의 이름을 정한다 (정해 둔 것이 있으면 그것). 고른 순서대로 불러야 번호가 차례로 매겨진다.
 * 이어 매기기 번호는 사용자가 정한 `이름_번호`일 때만 남긴다 — 기본 이름이나 겹쳐서 _2를 붙인 이름은 남기지 않는다
 */
export function assignName(m: NameSource, opts: NameOptions, plan: NamePlan): string {
  const known = plan.names.get(m.id)
  if (known !== undefined) return known
  const fallback = defaultName(m)
  let wanted: string
  let counter: { key: string; n: number } | null = null
  if (opts.mode === 'manual') {
    wanted = cleanFileName(opts.names?.[m.id] ?? '') || fallback
    const numbered = /^(.*)_(\d+)$/.exec(wanted)
    if (numbered && numbered[1] && !isDefaultName(wanted)) counter = { key: counterKey(opts.folder, numbered[1]), n: Number(numbered[2]) }
  } else if (opts.base) {
    const n = plan.startAt + plan.assigned++
    wanted = `${opts.base}_${String(n).padStart(plan.width, '0')}`
    counter = { key: counterKey(opts.folder, opts.base), n }
  } else wanted = fallback
  let name = wanted
  for (let k = 2; plan.used.has(name.toLowerCase()); k++) name = `${wanted}_${k}`
  plan.used.add(name.toLowerCase())
  plan.names.set(m.id, name)
  if (counter && name === wanted) plan.counters.set(m.id, counter)
  return name
}

/** 저장한 뒤 이어 매기기 번호를 올린다 (더 큰 번호일 때만). 바뀐 것이 없으면 null */
export function bumpCounters(
  counters: Record<string, number>,
  note: { key: string; n: number } | undefined
): Record<string, number> | null {
  if (!note || note.n <= (counters[note.key] ?? 0)) return null
  return { ...counters, [note.key]: note.n }
}
