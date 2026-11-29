import { useSyncExternalStore } from 'react'

/**
 * 마지막으로 백업 파일을 만든 때 — localStorage 'naip-last-backup' = { at, mode, historyAt, projectsAt, since, snoozeUntil }.
 * 이 기기에서 만든 백업만 센다 (0.14부터). 기기 기록이라 백업에 넣지 않고, 복원해도 바뀌지 않는다.
 * 설정 화면이 "마지막 백업: 11월 20일 (8일 전)"과, 오래됐을 때 한 번 알려 주는 카드(나중에 → 14일 뒤 다시)에 쓴다.
 * 가벼운 백업은 히스토리를 빼므로, 히스토리·프로젝트를 담은 마지막 백업은 따로 적어 알림 카드가 그것을 본다.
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
  /** 히스토리 원본 그림까지 담은 마지막 백업 (ISO) — 가벼운 백업에는 없다 */
  historyAt?: string
  /** 에셋 프로젝트를 담은 마지막 백업 (ISO) */
  projectsAt?: string
  /** 이 기기에서 이 기록을 처음 쓴 때 (ISO) — 한 번도 백업하지 않았으면 여기서부터 14일을 센다 */
  since?: string
  /** "나중에"를 누르면 이때까지 알림 카드를 숨긴다 (ISO) */
  snoozeUntil?: string
}

/** 백업 파일의 섹션 중 알림 카드가 보는 것 (src/backup/types.ts 의 SectionId) */
const HISTORY_SECTION = 'historyOriginals'
const PROJECTS_SECTION = 'projects'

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
    for (const k of ['historyAt', 'projectsAt', 'since', 'snoozeUntil'] as const) {
      const v = validDate(o[k])
      if (v) out[k] = v
    }
    // 담은 날을 따로 적기 전의 기록: 전체 백업이면 둘 다 담겼다
    if (out.at && out.mode === 'full' && !('historyAt' in o) && !('projectsAt' in o)) {
      out.historyAt = out.at
      out.projectsAt = out.at
    }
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

/** 빈 칸은 빼고 쓴다 (저장한 JSON 이 짧고 읽기 쉽게) */
function compact(rec: LastBackup): LastBackup {
  const out: LastBackup = {}
  for (const [k, v] of Object.entries(rec) as [keyof LastBackup, string | undefined][]) if (v !== undefined) (out as Record<string, string>)[k] = v
  return out
}

/**
 * 백업 파일을 다 썼을 때 — sections: 실제로 담긴 섹션 (manifest.sections). 히스토리 원본·프로젝트를 담았으면
 * 그것을 담은 날도 새로 적고, 안 담았으면 예전 날을 둔다. 알림 카드의 "나중에"는 지운다
 */
export function recordBackup(at: Date | string, mode?: LastBackupMode, sections?: readonly string[]): void {
  const iso = validDate(typeof at === 'string' ? at : at.toISOString()) ?? new Date().toISOString()
  const prev = readLastBackup()
  // 섹션을 모르면 종류로 어림한다 (가벼운 = 히스토리 뺀 전부, 전체 = 전부, 직접 고름 = 모름)
  const has = (id: string): boolean =>
    sections ? sections.includes(id) : mode === 'full' || (mode === 'light' && id !== HISTORY_SECTION)
  write(
    compact({
      at: iso,
      mode,
      historyAt: has(HISTORY_SECTION) ? iso : prev.historyAt,
      projectsAt: has(PROJECTS_SECTION) ? iso : prev.projectsAt,
      since: prev.since
    })
  )
}

/**
 * 앱을 열 때 — 처음이면 지금을 적는다. 한 번도 백업하지 않은 사람에게 알림 카드를 첫날부터 띄우지 않고
 * 14일 뒤부터 띄우려고 (0.14 전에 만든 백업은 기록이 없으니 그런 사람도 첫날 "안 했다"는 말을 보지 않는다)
 */
export function noteFirstUse(now: Date = new Date()): void {
  const rec = readLastBackup()
  if (rec.since) return
  write(compact({ ...rec, since: now.toISOString() }))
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

const agoText = (iso: string, now: Date): string => {
  const n = daysSince(iso, now)
  return n === 0 ? '오늘' : n === 1 ? '어제' : `${n}일 전`
}

/** "마지막 백업: 11월 20일 (8일 전)" / "아직 백업하지 않았습니다" */
export function lastBackupText(rec: LastBackup, now: Date = new Date()): string {
  if (!rec.at) return '아직 백업하지 않았습니다'
  return `마지막 백업: ${dayText(rec.at, now)} (${agoText(rec.at, now)})`
}

/**
 * 설정·백업 화면의 줄 — ["마지막 백업: 11월 20일 (8일 전) · 가벼운 백업", "히스토리를 담은 백업: 11월 2일 (26일 전)"].
 * 둘째 줄은 마지막 백업에 히스토리 원본이 빠졌을 때만 (가벼운 백업 등). historyCount 가 0 이면(담을 히스토리가 없다)
 * 둘째 줄을 빼 "없음"으로 걱정시키지 않는다 — 모르면(undefined) 그대로 보인다
 */
export function lastBackupLines(rec: LastBackup, now: Date = new Date(), historyCount?: number): string[] {
  if (!rec.at) return [lastBackupText(rec, now)]
  const first = `${lastBackupText(rec, now)}${rec.mode ? ` · ${MODE_TEXT[rec.mode]}` : ''}`
  if (rec.historyAt === rec.at || historyCount === 0) return [first]
  return [first, rec.historyAt ? `히스토리를 담은 백업: ${dayText(rec.historyAt, now)} (${agoText(rec.historyAt, now)})` : '히스토리를 담은 백업: 없음']
}

export interface BackupReminder {
  title: string
  body: string
  /** 히스토리가 빠져 알리는 것 — "백업하기"가 전체 백업을 골라 둔다 */
  history: boolean
}

const countsText = (data: { historyCount: number; projectCount: number }): string =>
  [data.historyCount > 0 ? `히스토리 ${data.historyCount.toLocaleString()}장` : '', data.projectCount > 0 ? `프로젝트 ${data.projectCount}개` : '']
    .filter(Boolean)
    .join(' · ')

/**
 * 설정 화면의 알림 카드 — 잃으면 아까운 것(히스토리 50장 넘게, 또는 프로젝트)이 있는데, 그것을 담은 백업이
 * 14일 넘게 없을 때 (한 번도 안 했으면 이 기기에서 처음 연 날부터 센다), "나중에"로 미루지 않았으면.
 * 가벼운 백업은 히스토리를 빼므로 히스토리 때문에 띄운 카드를 거두지 않는다. 띄울 것이 없으면 null
 */
export function backupReminder(
  rec: LastBackup,
  data: { historyCount: number; projectCount: number },
  now: Date = new Date()
): BackupReminder | null {
  const needHistory = data.historyCount > BACKUP_REMIND_HISTORY
  const needProjects = data.projectCount > 0
  if (!needHistory && !needProjects) return null
  if (rec.snoozeUntil && new Date(rec.snoozeUntil).getTime() > now.getTime()) return null
  // 그 종류를 담은 백업이 없으면 지켜보기 시작한 날(처음 연 날, 없으면 마지막 백업)부터 센다
  const start = rec.since ?? rec.at
  const gaps = (
    [
      needHistory ? { history: true, at: rec.historyAt } : null,
      needProjects ? { history: false, at: rec.projectsAt } : null
    ].filter(Boolean) as { history: boolean; at?: string }[]
  )
    .map((g) => {
      const ref = g.at ?? start
      return { ...g, days: ref ? daysSince(ref, now) : Infinity }
    })
    .filter((g) => g.days > BACKUP_REMIND_DAYS)
    .sort((a, b) => b.days - a.days)
  const gap = gaps[0]
  if (!gap) return null
  const what = countsText(data)
  const lose = '휴대폰을 바꾸거나 앱을 지우면 함께 사라집니다.'
  const history = gaps.some((g) => g.history)
  if (!rec.at) return { title: '아직 백업하지 않았습니다', body: `이 기기에만 있습니다: ${what}. ${lose}`, history }
  if (!gap.at) {
    return gap.history
      ? {
          title: '히스토리는 아직 백업하지 않았습니다',
          body: `히스토리 ${data.historyCount.toLocaleString()}장은 이 기기에만 있습니다 — 가벼운 백업에는 들어가지 않고, 전체 백업에 원본 그림까지 담깁니다. ${lose}`,
          history
        }
      : { title: '프로젝트는 아직 백업하지 않았습니다', body: `프로젝트 ${data.projectCount}개는 이 기기에만 있습니다. ${lose}`, history }
  }
  const title =
    gap.at === rec.at
      ? `마지막 백업이 ${gap.days}일 전입니다`
      : `${gap.history ? '히스토리' : '프로젝트'} 백업이 ${gap.days}일 전입니다`
  // 알리는 것만 센다 (가벼운 백업으로 프로젝트는 어제 담았으면 프로젝트는 빼고)
  const late = countsText({ historyCount: history ? data.historyCount : 0, projectCount: gaps.some((g) => !g.history) ? data.projectCount : 0 })
  return { title, body: `그 뒤에 만들거나 바꾼 것은 이 기기에만 있습니다 (지금 ${late}). ${lose}`, history }
}

/** 알림 카드를 띄울까 (backupReminder 가 있으면) */
export function needsBackupReminder(
  rec: LastBackup,
  data: { historyCount: number; projectCount: number },
  now: Date = new Date()
): boolean {
  return backupReminder(rec, data, now) !== null
}

function subscribe(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

/** 화면에서 — 백업을 마치면 설정 화면도 바로 바뀐다 */
export function useLastBackup(): LastBackup {
  return useSyncExternalStore(subscribe, readLastBackup, readLastBackup)
}
