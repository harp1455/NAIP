/**
 * 프로젝트 → 외부 저장소(R2)에 올릴 목록(UploadEntry). 화면·통신과 무관한 순수 함수.
 *
 * - 뽑아 둔 그림 정리: 남김이고 이름·코드가 있는 그림을 경로 템플릿(기본 {character}/{code})으로.
 * - 생성해서 고르기: 주소 규칙(genPathsOf) — {프로젝트}/{캐릭터}/{이미지 코드}, 또는 지금 내보내기 이름 규칙(planExport)의 경로 그대로.
 * 키 = 올릴 폴더(접두어) + 경로 + 확장자. 확장자는 변환 프리셋 형식, 메타데이터 지우기면 png, 아니면 원본 형식.
 * 원격 목록·기록과 비교해 새로·같음·바뀜·원격에 다른 파일을 가른다 (classifyEntries).
 */
import { joinKey, normalizeKey, validateKey } from '../remote/keys'
import type { RemoteObject } from '../remote/s3'
import type { RemoteRecord } from '../storage/remote-repo'
import { FORMAT_EXT, FORMAT_MIME } from './convert'
import { assetVars } from './export'
import { buildExportPlan, exportPreset } from './save'
import { codeEligible, projectPicks, sortCodeSettings } from './sort'
import { renderTemplate, sanitizeName } from './template'
import { DEFAULT_SORT_REMOTE, type NamingSettings, type PlatformPreset, type Project, type SortRemoteSettings } from './types'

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
  /** 채팅용 프로토콜에 쓸 이름들 (캐릭터·주소의 캐릭터 폴더·코드·상황) — 없으면 프로토콜에서 뺀다 */
  info?: EntryInfo
}

export interface EntryInfo {
  character: string
  /** 주소에 들어간 캐릭터 이름 (정리 방식은 폴더 이름 표를 거친 것) */
  folder: string
  code: string
  situation: string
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

/**
 * 주소에 실제로 들어가는 캐릭터 폴더 — 캐릭터 이름은 한 단계로 정리하고(keySegment, 이름 안의 /는 _),
 * 폴더 이름 표에 적은 것은 /로 나눈 단계마다 정리한다 (일부러 적은 하위 폴더는 둔다)
 */
export function characterKeyFolder(settings: SortRemoteSettings, name: string): string {
  const mapped = characterFolder(settings, name)
  return mapped === name.trim() ? keySegment(mapped) : mapped.split('/').map(keySegment).filter(Boolean).join('/')
}

function outputOf(preset: PlatformPreset | null, strip: boolean, sourceMime: string): { mime: string; ext: string } {
  if (preset) return { mime: FORMAT_MIME[preset.format], ext: FORMAT_EXT[preset.format] }
  if (strip) return { mime: 'image/png', ext: 'png' }
  if (sourceMime === 'image/webp') return { mime: sourceMime, ext: 'webp' }
  if (sourceMime === 'image/jpeg') return { mime: sourceMime, ext: 'jpg' }
  return { mime: 'image/png', ext: 'png' }
}

const UNSAFE_URL = /[^A-Za-z0-9\-._~/]/
const UNSAFE_URL_ALL = /[^A-Za-z0-9\-._~/]/gu

/**
 * 주소 한 단계에 넣을 이름 (캐릭터·상황·폴더 이름 …) — 파일 이름처럼 정리하고(/ → _ 등, 이름 안의 /가 폴더를 만들지 않게)
 * 주소에서 뜻이 있는 ?#%&도 _로
 */
export function keySegment(v: string): string {
  return sanitizeName(v).replace(/[?#%&]/g, '_')
}

/**
 * 코드 주소의 한 단계 (프로젝트·캐릭터 파일 이름) — 공백은 내보내기 이름 규칙처럼 구분자로. 주소에 %20이 생기지 않게
 * 공백 바꾸기를 끈 프로젝트도 바꾸고, 구분자가 주소에 그대로 못 들어가는 글자(공백 등)면 _로
 */
function codeSegment(v: string, naming: Pick<NamingSettings, 'separator' | 'replaceSpaces'>): string {
  const sep = naming.replaceSpaces && /^[A-Za-z0-9\-._~]+$/.test(naming.separator) ? naming.separator : '_'
  return keySegment(v.trim().replace(/\s+/g, sep))
}

/**
 * 생성해서 고르기의 주소 규칙 — 정한 것(remote.genPaths), 정하지 않았으면 export. 정하지 않은 것은 0.18.0까지 만든 프로젝트라
 * 그때 올린 주소가 export 규칙이다 (새 프로젝트는 createProject가 code로 정하고, 예전 프로젝트는 R2 화면이 legacyGenPaths로 정한다)
 */
export function genPathsOf(p: Pick<Project, 'remote'>): 'code' | 'export' {
  return p.remote?.genPaths ?? 'export'
}

/**
 * 주소 규칙을 정하지 않은 예전 생성 프로젝트에 붙일 규칙 — 올린 흔적(이 프로젝트의 R2 기록·올리기 작업, 바꾼 R2 설정·채팅용 글 설정)이
 * 있으면 export(올린 주소가 바뀌지 않게), 없을 때만 code
 */
export function legacyGenPaths(p: Pick<Project, 'remote' | 'protocol'>, uploaded: boolean): 'code' | 'export' {
  return uploaded || p.remote !== undefined || p.protocol !== undefined ? 'export' : 'code'
}

/** %로 바뀌는 글자 종류 — "한글·공백·'(' 같은 글자" */
function unsafeKinds(keys: readonly string[]): string {
  const kinds = new Set<string>()
  const other = new Set<string>()
  for (const k of keys)
    for (const ch of k.match(UNSAFE_URL_ALL) ?? []) {
      if (/[\p{Script=Hangul}]/u.test(ch)) kinds.add('한글')
      else if (/\s/.test(ch)) kinds.add('공백')
      else if (/\p{Extended_Pictographic}/u.test(ch)) kinds.add('이모지')
      else if (other.size < 4) other.add(`'${ch}'`)
    }
  return [...kinds, ...other].join('·')
}

/** 주소에서 %로 바뀌는 글자(한글·공백 …)가 있는 키 */
export function urlUnsafeKey(key: string): boolean {
  return UNSAFE_URL.test(key)
}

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
  const odd = entries.filter((e) => urlUnsafeKey(e.key))
  if (odd.length) {
    warnings.push(
      `${odd.length}장의 주소에 ${unsafeKinds(odd.map((e) => e.key))} 같은 글자가 있어 %로 바뀝니다 (예: ${odd[0].key}). 채팅 플랫폼에 따라 깨질 수 있어 폴더 이름을 영문·숫자로 정하면 안전합니다.`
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
    // 이름 안의 /·?#%& 는 _로 — 상황 "웃음/기쁨"이 폴더를 한 단계 더 만들지 않게 (코드는 그대로: 프로토콜이 주소에서 코드를 찾는다)
    const folder = characterKeyFolder(settings, character)
    const path = renderTemplate(
      settings.pathTemplate,
      { project: keySegment(projectName), character: folder, situation: keySegment(situation), code: x.code.trim(), index: n, filename: keySegment(fileBase) },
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
      ref: `pick:${x.id}`,
      info: { character, folder, code: x.code.trim(), situation }
    })
  }
  return finish(entries, errors)
}

/**
 * 생성해서 고르기 → 올릴 목록 (채택 전부). 주소는 기본이 {프로젝트 파일 이름}/{캐릭터 파일 이름}/{이미지 코드} — 코드는 채택 칸마다
 * 한 번 매기면 바뀌지 않아, 한 장을 탈락시키거나 바꿔도 다른 그림의 주소가 밀리지 않고(이름 규칙의 {index}는 지금 채택 순서로 다시
 * 매겨진다) 채팅용 글이 형식 줄 하나로 묶인다. 코드는 프로젝트마다 A001부터라 프로젝트 폴더로 나눈다 (같은 캐릭터를 쓴 다른 프로젝트의
 * 파일을 덮지 않게). 주소 규칙(genPathsOf)이 export면 예전처럼 내보내기 이름 규칙의 경로 그대로
 */
export function generateRemoteEntries(p: Project, presets: readonly PlatformPreset[], prefix: string): RemotePlan & { newCodes: { key: string; slot: number; code: string }[] } {
  const preset = exportPreset(p, presets)
  const strip = !preset && !!p.exportStripMeta
  const byCode = genPathsOf(p) === 'code'
  const root = codeSegment(p.slug?.trim() || p.name, p.naming)
  const plan = buildExportPlan(p, presets, { target: 'r2', onlyNotExported: false, renameExported: false }, [])
  const errors: string[] = []
  const entries: UploadEntry[] = []
  for (const e of plan.entries) {
    const coded = byCode && !!e.code
    // 코드 주소는 이름 규칙의 겹침(건너뛰기·오류)과 상관없다 — 같은 주소는 finish가 막는다
    if (!coded && e.path.status === 'error') {
      errors.push(`${e.path.path}: 이름 규칙 오류`)
      continue
    }
    if (!coded && e.path.status === 'skip') continue
    const sourceMime = e.candidate.image.mime ?? 'image/png'
    const out = outputOf(preset, strip, sourceMime)
    // 코드 목록(projectCodeList)과 같은 설명 — 그림 설명이 있으면 그것, 없으면 목록 파일의 설명 템플릿
    const labels = assetVars(p, e.candidate, e.code, 'label')
    const situation =
      e.candidate.image.description?.trim() || renderTemplate(p.manifest.descriptionTemplate, labels, { collapse: true, separators: ' ' }).text
    const character = e.candidate.character?.name?.trim() ?? ''
    const folder = coded ? codeSegment(String(e.vars.character ?? ''), p.naming) : String(e.vars.character ?? character)
    const path = coded ? [root, folder, `${e.code}.${out.ext}`].filter(Boolean).join('/') : e.path.path
    entries.push({
      key: normalizeKey(joinKey(prefix, path)),
      imageId: e.candidate.image.id,
      sourceMime,
      mime: out.mime,
      convert: preset,
      strip,
      label: [e.code, coded ? situation : e.path.fileName].filter(Boolean).join(' '),
      projectId: p.id,
      ref: `slot:${e.candidate.key}#${e.candidate.slot}`,
      ...(e.code ? { info: { character, folder, code: e.code, situation } } : {})
    })
  }
  return { ...finish(entries, errors), newCodes: plan.newCodes }
}

/** 원본 서명 — 같은 그림을 같은 설정으로 바꾸면 같은 결과로 본다 (형식·크기·품질·메타데이터 지우기) */
export function sourceSig(e: Pick<UploadEntry, 'imageId' | 'convert' | 'strip'>): string {
  const c = e.convert
  // 해상도 줄이기는 켰을 때만 덧붙인다 — 예전에 올린 기록의 서명이 바뀌어 모두 "로컬 변경"으로 다시 올라가지 않게
  const conv = c
    ? [c.format, c.maxWidth ?? '', c.maxHeight ?? '', c.maxBytes ?? '', c.quality ?? '', c.minQuality ?? '', c.background ?? ''].join(',') +
      (c.maxBytes && c.allowDownscale ? ',down' : '')
    : e.strip
      ? 'strip'
      : 'raw'
  return `${e.imageId}|${conv}`
}

/** 동기화 상태 — failed는 비교가 아니라 마지막 올리기 결과로 붙인다 (withFailures) */
export type RemoteStatus = 'new' | 'same' | 'local-changed' | 'remote-changed' | 'conflict' | 'other-project' | 'remote-deleted' | 'failed'

export const REMOTE_STATUSES: readonly RemoteStatus[] = ['new', 'local-changed', 'remote-deleted', 'remote-changed', 'conflict', 'other-project', 'failed', 'same']

export const REMOTE_STATUS_LABEL: Record<RemoteStatus, string> = {
  new: '미업로드',
  same: '동기화 완료',
  'local-changed': '로컬 변경',
  'remote-changed': '원격 변경',
  conflict: '충돌',
  'other-project': '다른 프로젝트',
  'remote-deleted': '원격 삭제',
  failed: '업로드 실패'
}

/** 상태 설명 (미리보기에서 누르면 보이는 말) */
export const REMOTE_STATUS_HINT: Record<RemoteStatus, string> = {
  new: '아직 올리지 않았습니다',
  same: '올린 그대로입니다 — 다시 올리지 않습니다',
  'local-changed': '원본이나 변환 설정이 바뀌었습니다 — 새로 올립니다',
  'remote-changed': '이 앱이 올린 뒤 다른 곳에서 원격 파일이 바뀌었습니다 — "건너뛰기"면 그대로 둡니다',
  conflict: '이 기기 기록에 없는 파일이 원격에 있거나, 양쪽이 다 바뀌었습니다 — "건너뛰기"면 그대로 둡니다',
  'other-project': '다른 프로젝트가 올린 주소입니다 — "건너뛰기"면 그대로 둡니다. 올릴 폴더나 경로를 프로젝트마다 다르게 정해 주세요',
  'remote-deleted': '올렸던 파일이 원격에서 지워졌습니다 — 다시 올립니다',
  failed: '지난 올리기에서 실패했습니다'
}

/** 다른 프로젝트가 올린 기록인가 (둘 다 프로젝트를 알 때만) — 같은 주소를 서로 덮어쓰지 않게 */
export function otherProjectRecord(e: Pick<UploadEntry, 'projectId'>, record: Pick<RemoteRecord, 'projectId'> | undefined): boolean {
  return !!(record?.projectId && e.projectId && record.projectId !== e.projectId)
}

/**
 * - same: 이 앱이 같은 원본·설정으로 올린 기록이 있고 원격에도 그대로 있다 (원격 목록을 모르면 기록만 본다)
 * - local-changed: 이 앱이 올린 자리인데 원본이나 변환 설정이 바뀌었다
 * - remote-changed: 기록의 ETag와 원격 ETag가 다르다 (다른 도구·기기에서 바꿈)
 * - conflict: 로컬·원격이 다 바뀌었거나, 기록 없이 원격에 파일이 있다
 * - other-project: 다른 프로젝트가 같은 주소에 다른 그림을 올렸다 (이름이 같은 캐릭터 …)
 * - remote-deleted: 기록은 있는데 원격 목록에 없다
 * - new: 기록도 원격 파일도 없다
 */
export function classifyEntry(e: UploadEntry, record: RemoteRecord | undefined, remote: RemoteObject | undefined, listed: boolean): RemoteStatus {
  if (record) {
    if (listed && !remote) return 'remote-deleted'
    const localChanged = record.sourceSig !== sourceSig(e)
    const remoteChanged = !!(remote && record.etag && remote.etag && remote.etag !== record.etag)
    if (localChanged && remoteChanged) return 'conflict'
    if (remoteChanged) return 'remote-changed'
    if (localChanged && otherProjectRecord(e, record)) return 'other-project'
    return localChanged ? 'local-changed' : 'same'
  }
  return remote ? 'conflict' : 'new'
}

/** 마지막 올리기에서 실패한 키는 "업로드 실패"로 (비교 결과 위에 덮는다) */
export function withFailures(status: ReadonlyMap<string, RemoteStatus>, failedKeys: Iterable<string>): Map<string, RemoteStatus> {
  const out = new Map(status)
  for (const k of failedKeys) if (out.has(k)) out.set(k, 'failed')
  return out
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
