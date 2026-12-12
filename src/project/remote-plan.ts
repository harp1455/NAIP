/**
 * 프로젝트 → 외부 저장소(R2)에 올릴 목록(UploadEntry). 화면·통신과 무관한 순수 함수.
 *
 * - 뽑아 둔 그림 정리: 남김이고 이름·코드가 있는 그림을 경로 템플릿(기본 {character}/{code})으로.
 * - 생성해서 고르기: 지금 내보내기 이름 규칙(planExport)의 경로를 그대로 키로.
 * 키 = 올릴 폴더(접두어) + 경로 + 확장자. 확장자는 변환 프리셋 형식, 메타데이터 지우기면 png, 아니면 원본 형식.
 * 원격 목록·기록과 비교해 새로·같음·바뀜·원격에 다른 파일을 가른다 (classifyEntries).
 */
import { joinKey, normalizeKey, validateKey } from '../remote/keys'
import type { RemoteObject } from '../remote/s3'
import type { RemoteRecord } from '../storage/remote-repo'
import { FORMAT_EXT, FORMAT_MIME } from './convert'
import { buildExportPlan, exportPreset } from './save'
import { codeEligible, projectPicks, sortCodeSettings } from './sort'
import { renderTemplate } from './template'
import { DEFAULT_SORT_REMOTE, type PlatformPreset, type Project, type SortRemoteSettings } from './types'

export interface UploadEntry {
  key: string
  /** 히스토리 그림 id (원본) */
  imageId: number
  /** 원본 형식 */
  sourceMime: string
  /** 올릴 형식 (Content-Type) */
  mime: string
  /** 변환 프리셋 (없으면 변환하지 않음) */
  convert: PlatformPreset | null
  /** 변환 없이 NAI 메타데이터만 지운 PNG로 */
  strip: boolean
  /** 화면에 보일 이름 (예: 도윤 01 평상시) */
  label: string
  projectId: string | null
  /** pick:<id> | slot:<조합 키>#<칸> | file:<id> */
  ref: string
}

export interface RemotePlan {
  entries: UploadEntry[]
  /** 막는 문제 (같은 주소 두 장, 코드 없음 …) */
  errors: string[]
  /** 알릴 것 (한글·공백이 주소에서 %로 바뀜 …) */
  warnings: string[]
}

export function sortRemoteSettings(p: Pick<Project, 'sortRemote'>): SortRemoteSettings {
  return {
    pathTemplate: p.sortRemote?.pathTemplate?.trim() || DEFAULT_SORT_REMOTE.pathTemplate,
    folders: { ...(p.sortRemote?.folders ?? {}) }
  }
}

/** 캐릭터 이름 → 주소용 폴더 이름 (표에 없으면 이름 그대로) */
export function characterFolder(settings: SortRemoteSettings, name: string): string {
  const t = name.trim()
  const hit = Object.entries(settings.folders).find(([k]) => k.trim().toLowerCase() === t.toLowerCase())
  return hit?.[1]?.trim() || t
}

function outputOf(preset: PlatformPreset | null, strip: boolean, sourceMime: string): { mime: string; ext: string } {
  if (preset) return { mime: FORMAT_MIME[preset.format], ext: FORMAT_EXT[preset.format] }
  if (strip) return { mime: 'image/png', ext: 'png' }
  if (sourceMime === 'image/webp') return { mime: sourceMime, ext: 'webp' }
  if (sourceMime === 'image/jpeg') return { mime: sourceMime, ext: 'jpg' }
  return { mime: 'image/png', ext: 'png' }
}

const UNSAFE_URL = /[^A-Za-z0-9\-._~/]/

/** 같은 주소·잘못된 주소를 찾고, 주소에서 바뀌는 글자를 알린다 */
function finish(entries: UploadEntry[], errors: string[]): RemotePlan {
  const warnings: string[] = []
  const seen = new Map<string, string>()
  for (const e of entries) {
    const problem = validateKey(e.key)
    if (problem) errors.push(`${e.label}: ${problem}`)
    const k = e.key.toLowerCase()
    if (seen.has(k)) errors.push(`같은 주소에 두 장이 갑니다: ${e.key} (${seen.get(k)}, ${e.label})`)
    else seen.set(k, e.label)
  }
  const odd = entries.filter((e) => UNSAFE_URL.test(e.key))
  if (odd.length) {
    warnings.push(
      `${odd.length}장의 주소에 한글·공백 같은 글자가 있어 %로 바뀝니다 (예: ${odd[0].key}). 채팅 플랫폼에 따라 깨질 수 있어 폴더 이름을 영문·숫자로 정하면 안전합니다.`
    )
  }
  return { entries, errors, warnings }
}

/** 뽑아 둔 그림 정리 → 올릴 목록. 코드는 미리 매겨 둔다 (store.assignPickCodes) — 코드가 없으면 오류 */
export function sortRemoteEntries(p: Project, presets: readonly PlatformPreset[], prefix: string): RemotePlan {
  const settings = sortRemoteSettings(p)
  const preset = exportPreset(p, presets)
  const strip = !preset && !!p.exportStripMeta
  const errors: string[] = []
  const entries: UploadEntry[] = []
  const index = new Map<string, number>()
  const projectName = (p.slug?.trim() || p.name).trim()
  const pattern = sortCodeSettings(p).pattern
  for (const x of projectPicks(p)) {
    if (!codeEligible(x)) continue
    const character = x.character!.trim()
    const situation = x.situation!.trim()
    const label = `${character} ${x.code ?? '?'} ${situation}`
    if (!x.code?.trim()) {
      errors.push(`${character} ${situation}: 이미지 코드가 없습니다 (코드 규칙 ${pattern})`)
      continue
    }
    const g = character.toLowerCase()
    const n = (index.get(g) ?? 0) + 1
    index.set(g, n)
    const sourceMime = x.mime ?? 'image/png'
    const out = outputOf(preset, strip, sourceMime)
    const fileBase = (x.fileName ?? `${character}_${situation}`).replace(/\.[^.]+$/, '')
    const path = renderTemplate(
      settings.pathTemplate,
      { project: projectName, character: characterFolder(settings, character), situation, code: x.code.trim(), index: n, filename: fileBase },
      { collapse: true, separators: '_- .' }
    ).text
    entries.push({
      key: normalizeKey(joinKey(prefix, `${path}.${out.ext}`)),
      imageId: x.id,
      sourceMime,
      mime: out.mime,
      convert: preset,
      strip,
      label,
      projectId: p.id,
      ref: `pick:${x.id}`
    })
  }
  return finish(entries, errors)
}

/** 생성해서 고르기 → 올릴 목록 (지금 이름 규칙의 경로, 채택 전부) */
export function generateRemoteEntries(p: Project, presets: readonly PlatformPreset[], prefix: string): RemotePlan & { newCodes: { key: string; slot: number; code: string }[] } {
  const preset = exportPreset(p, presets)
  const strip = !preset && !!p.exportStripMeta
  const plan = buildExportPlan(p, presets, { target: 'r2', onlyNotExported: false, renameExported: false }, [])
  const errors: string[] = []
  const entries: UploadEntry[] = []
  for (const e of plan.entries) {
    if (e.path.status === 'error') {
      errors.push(`${e.path.path}: 이름 규칙 오류`)
      continue
    }
    if (e.path.status === 'skip') continue
    const sourceMime = e.candidate.image.mime ?? 'image/png'
    const out = outputOf(preset, strip, sourceMime)
    entries.push({
      key: normalizeKey(joinKey(prefix, e.path.path)),
      imageId: e.candidate.image.id,
      sourceMime,
      mime: out.mime,
      convert: preset,
      strip,
      label: [e.code, e.path.fileName].filter(Boolean).join(' '),
      projectId: p.id,
      ref: `slot:${e.candidate.key}#${e.candidate.slot}`
    })
  }
  return { ...finish(entries, errors), newCodes: plan.newCodes }
}

/** 원본 서명 — 같은 그림을 같은 설정으로 바꾸면 같은 결과로 본다 (형식·크기·품질·메타데이터 지우기) */
export function sourceSig(e: Pick<UploadEntry, 'imageId' | 'convert' | 'strip'>): string {
  const c = e.convert
  const conv = c
    ? [c.format, c.maxWidth ?? '', c.maxHeight ?? '', c.maxBytes ?? '', c.quality ?? '', c.minQuality ?? '', c.background ?? ''].join(',')
    : e.strip
      ? 'strip'
      : 'raw'
  return `${e.imageId}|${conv}`
}

export type RemoteStatus = 'new' | 'same' | 'changed' | 'conflict'

export const REMOTE_STATUS_LABEL: Record<RemoteStatus, string> = {
  new: '새로',
  same: '같음 · 건너뜀',
  changed: '바뀜 · 교체',
  conflict: '원격에 다른 파일'
}

/**
 * - same: 이 앱이 같은 원본·설정으로 올린 기록이 있고 원격에도 그대로 있다 (원격 목록을 모르면 기록만 본다)
 * - changed: 이 앱이 올린 자리인데 원본이나 변환 설정이 바뀌었거나, 기록은 있는데 원격에서 지워졌다
 * - conflict: 기록이 없는데(또는 원격 ETag가 기록과 다른데) 원격에 파일이 있다 — 다른 도구로 올렸거나 다른 기기에서 바꿈
 * - new: 기록도 원격 파일도 없다
 */
export function classifyEntry(e: UploadEntry, record: RemoteRecord | undefined, remote: RemoteObject | undefined, listed: boolean): RemoteStatus {
  if (record) {
    if (listed && !remote) return 'changed'
    if (remote && record.etag && remote.etag && remote.etag !== record.etag) return 'conflict'
    return record.sourceSig === sourceSig(e) ? 'same' : 'changed'
  }
  if (remote) return 'conflict'
  return 'new'
}

export function classifyEntries(
  entries: readonly UploadEntry[],
  records: ReadonlyMap<string, RemoteRecord>,
  listing: ReadonlyMap<string, RemoteObject> | null
): { entry: UploadEntry; status: RemoteStatus }[] {
  return entries.map((entry) => ({
    entry,
    status: classifyEntry(entry, records.get(entry.key), listing?.get(entry.key), listing !== null)
  }))
}

/** 목록에서 같은 접두어 — 원격 목록은 이 접두어 아래만 한 번 나열한다 */
export function commonPrefix(keys: readonly string[]): string {
  if (!keys.length) return ''
  let p = keys[0].slice(0, keys[0].lastIndexOf('/') + 1)
  for (const k of keys) while (p && !k.startsWith(p)) p = p.slice(0, p.slice(0, -1).lastIndexOf('/') + 1)
  return p
}
