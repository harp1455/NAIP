import { useSyncExternalStore } from 'react'

/**
 * 마지막으로 백업 파일을 만든 때 — localStorage 'naip-last-backup' = { at, mode, snoozeUntil }.
 * 이 기기에서 만든 백업만 센다 (0.14부터). 기기 기록이라 백업에 넣지 않고, 복원해도 바뀌지 않는다.
 * 설정 화면이 "마지막 백업: 11월 20일 (8일 전)"과, 오래됐을 때 한 번 알려 주는 카드(나중에 → 14일 뒤 다시)에 쓴다.
 */
export const LAST_BACKUP_KEY = 'naip-last-backup'
/** 이보다 오래되면 알린다 (날) */
export const BACKUP_REMIND_DAYS = 14
/** 히스토리가 이보다 많거나 프로젝트가 하나라도 있으면 알린다 */
export const BACKUP_REMIND_HISTORY = 50

export type LastBackupMode = 'light' | 'full' | 'custom'

export interface LastBackup {
  /** 마지막으로 백업 파일을 다 쓴 때 (ISO) */
  at?: string
  mode?: LastBackupMode
  /** "나중에"를 누르면 이때까지 알림 카드를 숨긴다 (ISO) */
  snoozeUntil?: string
}

export const MODE_TEXT: Record<LastBackupMode, string> = { light: '가벼운 백업', full: '전체 백업', custom: '직접 고른 백업' }

const DAY = 24 * 60 * 60 * 1000

const validDate = (v: unknown): string | undefined =>
  typeof v === 'string' && !Number.isNaN(new Date(v).getTime()) ? new Date(v).toISOString() : undefined

/** 저장된 값 읽기 — 없거나 깨졌으면 빈 기록 (그런 칸만 버린다) */
export function parseLastBackup(raw: string | null | undefined): LastBackup {
  try {
    const v: unknown = JSON.parse(raw ?? 'null')
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const o = v as Record<string, unknown>
    const out: LastBackup = {}
    const at = validDate(o.at)
    if (at) out.at = at
    if (o.mode === 'light' || o.mode === 'full' || o.mode === 'custom') out.mode = o.mode
    const snooze = validDate(o.snoozeUntil)
    if (snooze) out.snoozeUntil = snooze
    return out
  } catch {
    return {}
  }
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

const listeners = new Set<() => void>()
/** 처음 읽은 뒤로는 이것이 기준 — 저장이 안 돼도 이번 실행 동안은 맞게 보인다 */
let cache: LastBackup | null = null

export function readLastBackup(): LastBackup {
  if (cache) return cache
  let raw: string | null = null
  try {
    raw = storage()?.getItem(LAST_BACKUP_KEY) ?? null
  } catch {
    raw = null
  }
  cache = parseLastBackup(raw)
  return cache
}

function write(next: LastBackup): void {
  cache = next
  try {
    storage()?.setItem(LAST_BACKUP_KEY, JSON.stringify(next))
  } catch {
    // 저장이 막혀도 이번 실행 동안은 cache 로 보인다
  }
  for (const l of listeners) l()
}

/** 백업 파일을 다 썼을 때 — 알림 카드의 "나중에"도 함께 지운다 */
export function recordBackup(at: Date | string, mode?: LastBackupMode): void {
  const iso = validDate(typeof at === 'string' ? at : at.toISOString()) ?? new Date().toISOString()
  write({ at: iso, ...(mode ? { mode } : {}) })
}

/** 알림 카드의 "나중에" — 14일 동안 숨긴다 */
export function snoozeBackupReminder(now: Date = new Date()): void {
  write({ ...readLastBackup(), snoozeUntil: new Date(now.getTime() + BACKUP_REMIND_DAYS * DAY).toISOString() })
}

/** 테스트용: 읽어 둔 값을 버린다 */
export function resetLastBackupCache(): void {
  cache = null
}

/** 날짜로 센 지난 날 수 (이 기기 시간대, 오늘 = 0). 미래(시계가 틀림)는 0 */
export function daysSince(iso: string, now: Date = new Date()): number {
  const d = new Date(iso)
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  return Math.max(0, Math.round((b - a) / DAY))
}

/** "11월 20일" (올해가 아니면 "2025년 11월 20일") */
export function dayText(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  const md = `${d.getMonth() + 1}월 ${d.getDate()}일`
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}년 ${md}`
}

/** "마지막 백업: 11월 20일 (8일 전)" / "아직 백업하지 않았습니다" */
export function lastBackupText(rec: LastBackup, now: Date = new Date()): string {
  if (!rec.at) return '아직 백업하지 않았습니다'
  const n = daysSince(rec.at, now)
  const ago = n === 0 ? '오늘' : n === 1 ? '어제' : `${n}일 전`
  return `마지막 백업: ${dayText(rec.at, now)} (${ago})`
}

/**
 * 설정 화면에 알림 카드를 띄울까 — 백업한 지 14일이 넘었거나 한 번도 안 했고,
 * 잃으면 아까운 것(히스토리 50장 넘게, 또는 프로젝트)이 있고, "나중에"로 미루지 않았을 때
 */
export function needsBackupReminder(
  rec: LastBackup,
  data: { historyCount: number; projectCount: number },
  now: Date = new Date()
): boolean {
  if (data.historyCount <= BACKUP_REMIND_HISTORY && data.projectCount <= 0) return false
  if (rec.snoozeUntil && new Date(rec.snoozeUntil).getTime() > now.getTime()) return false
  return !rec.at || daysSince(rec.at, now) > BACKUP_REMIND_DAYS
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** 화면에서 — 백업을 마치면 설정 화면도 바로 바뀐다 */
export function useLastBackup(): LastBackup {
  return useSyncExternalStore(subscribe, readLastBackup, readLastBackup)
}
