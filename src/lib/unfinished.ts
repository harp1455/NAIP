/**
 * 앱이 죽어 끝나지 못한 파일 쓰기·복원 — localStorage 'naip-unfinished' (이 기기 기록, 백업에 넣지 않는다).
 * - 파일 쓰기(백업·ZIP·.nais — backup/files.ts createFile): 고른 폴더에 문서를 만들 때 적고, 다 쓰거나 지우면 뺀다.
 *   프로세스가 죽으면(메모리 부족 등) 쓰다 만 문서가 정상 이름으로 남는데 네이티브는 그것을 지울 기회가 없다
 *   (다음 실행에는 그 문서에 쓸 권한도 없다) — 다음 실행에 알려 지우게 한다.
 * - 복원(backup/app.ts applyRestore): 스토어를 바꾸기 시작할 때 적고 끝나면(실패 포함) 뺀다. 남아 있으면 일부만 들어간 것이다.
 * 실행마다 다른 run 값으로 이번 실행에서 적은 것과 지난 실행에서 남은 것을 가른다.
 */
const KEY = 'naip-unfinished'
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export interface UnfinishedFile {
  id: string
  name: string
  /** 시작한 때 (ISO) */
  at: string
  run: string
}

export interface UnfinishedRestore {
  /** 복원한 파일 이름 */
  file: string
  at: string
  run: string
  /** 그 복원 전에 만든 자동 백업 (만들었으면 그때 시각, ISO) */
  safetyAt?: string
  /** 앱을 열 때 이미 한 번 알렸다 (백업 화면의 안내는 닫을 때까지 남는다) */
  notified?: boolean
}

interface Record_ {
  files: UnfinishedFile[]
  restore?: UnfinishedRestore
}

function read(): Record_ {
  try {
    const v = JSON.parse((typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)) ?? 'null') as Partial<Record_> | null
    const files = Array.isArray(v?.files)
      ? v.files.filter((f): f is UnfinishedFile => !!f && typeof f.id === 'string' && typeof f.name === 'string' && typeof f.run === 'string')
      : []
    const r = v?.restore
    const restore = r && typeof r.file === 'string' && typeof r.run === 'string' ? r : undefined
    return { files, ...(restore ? { restore } : {}) }
  } catch {
    return { files: [] }
  }
}

function write(rec: Record_): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (!rec.files.length && !rec.restore) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, JSON.stringify(rec))
  } catch {
    /* 적지 못하면 다음 실행에 알리지 못할 뿐이다 */
  }
}

let seq = 0

/** 파일을 쓰기 시작한다 — 돌려받은 id 로 끝낸다 */
export function noteWriting(name: string, now = new Date()): string {
  const id = `${RUN}:${++seq}`
  const rec = read()
  rec.files.push({ id, name, at: now.toISOString(), run: RUN })
  write(rec)
  return id
}

/** 다 썼거나 지웠다 */
export function doneWriting(id: string): void {
  const rec = read()
  const files = rec.files.filter((f) => f.id !== id)
  if (files.length !== rec.files.length) write({ ...rec, files })
}

/** 복원이 스토어를 바꾸기 시작한다 */
export function noteRestoring(file: string, safetyAt?: string, now = new Date()): void {
  write({ ...read(), restore: { file, at: now.toISOString(), run: RUN, ...(safetyAt ? { safetyAt } : {}) } })
}

/** 복원이 끝났다 (실패해도 — 이번 실행이 결과를 알렸다) */
export function doneRestoring(): void {
  const rec = read()
  if (rec.restore?.run === RUN) write({ files: rec.files })
}

/** 지난 실행에서 끝나지 않은 복원 (백업 화면의 안내) */
export function leftoverRestore(): UnfinishedRestore | null {
  const r = read().restore
  return r && r.run !== RUN ? r : null
}

/** 백업 화면에서 안내를 닫는다 */
export function dismissLeftoverRestore(): void {
  const rec = read()
  if (rec.restore && rec.restore.run !== RUN) write({ files: rec.files })
}

/**
 * 앱을 열 때 한 번 — 지난 실행에서 끝나지 않은 것을 알릴 말 (없으면 null). 알린 파일은 지운다 (다시 알리지 않는다).
 * 복원은 백업 화면에서 닫을 때까지 남기되 앱을 열 때 알리는 것은 한 번만
 */
export function takeLeftoverNotice(): string | null {
  const rec = read()
  const files = rec.files.filter((f) => f.run !== RUN)
  const restore = rec.restore && rec.restore.run !== RUN && !rec.restore.notified ? rec.restore : null
  if (!files.length && !restore) return null
  const lines: string[] = []
  if (files.length) {
    const names = files.map((f) => `"${f.name}"`)
    lines.push(
      `앱이 닫혀 ${names.slice(0, 2).join(', ')}${names.length > 2 ? ` 외 ${names.length - 2}개` : ''} 파일을 끝까지 쓰지 못했습니다 — 고른 폴더에 남은 그 파일은 열 수 없으니 지우고 다시 만드세요.`
    )
  }
  if (restore) lines.push(`앱이 닫혀 지난 복원(${restore.file})이 끝나지 않았습니다 — 설정 → 백업·복원에서 되돌리거나 다시 복원하세요.`)
  write({ files: rec.files.filter((f) => f.run === RUN), ...(rec.restore ? { restore: restore ? { ...restore, notified: true } : rec.restore } : {}) })
  return lines.join(' ')
}
