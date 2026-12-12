/**
 * 채팅용 이미지 프로토콜 — 올린(올릴) 그림의 주소·코드를 캐릭터 채팅 프롬프트에 넣을 글로 만든다.
 *
 * 예 (마크다운, 캐릭터별):
 *   # 이미지
 *   -형식: ![](https://img.example.com/cast/{폴더}/{code}.webp)
 *   -상황에 맞는 코드를 골라 대사 끝에 한 장만 붙인다.
 *
 *   # 이미지 코드
 *   ## 도윤 (폴더 GM)
 *   01=평상시
 *
 * 주소가 모두 한 형식(공개 주소 + 폴더 + 코드)으로 묶이면 형식 줄 하나와 코드 목록만 쓰고, 묶이지 않으면 그림마다 주소를 적는다.
 * 글자 수는 UTF-16 기준(자바스크립트 문자열 길이 — 한글 1자 = 1, 이모지 대부분 = 2).
 */
import type { UploadEntry } from './remote-plan'
import { encodeKeyPath, publicUrl } from '../remote/keys'

export type ProtocolFormat = 'md' | 'url' | 'html' | 'json' | 'csv' | 'custom'

export const PROTOCOL_FORMATS: { value: ProtocolFormat; label: string }[] = [
  { value: 'md', label: '마크다운' },
  { value: 'url', label: 'URL 목록' },
  { value: 'html', label: 'HTML' },
  { value: 'json', label: 'JSON' },
  { value: 'csv', label: 'CSV' },
  { value: 'custom', label: '사용자 정의' }
]

export interface ProtocolSettings {
  format: ProtocolFormat
  /** 캐릭터별로 나누기 */
  grouped: boolean
  /** 공백·빈 줄 줄이기 */
  compact: boolean
  /** 원격에 올라가 있는 그림만 */
  onlyUploaded: boolean
  /** 넣을 캐릭터 (null = 전부) */
  characters: string[] | null
  /** 뺄 그림 (키) */
  excluded: string[]
  /** 글자 수 한도 (UTF-16, 0 = 없음) */
  limit: number
  /** 마크다운: 맨 위 제목 */
  title: string
  /** 마크다운: 지침 (비우면 안 씀) */
  instruction: string
  /** 마크다운: 코드 목록 제목 */
  codesTitle: string
  /** 마크다운·사용자 정의: 그림 한 줄 — {code} {situation} {character} {folder} {url} {key} */
  line: string
  /** 사용자 정의: 맨 앞 글 ({pattern} = 형식 주소) */
  before: string
  /** 사용자 정의: 캐릭터 머리 ({character} {folder}, 비우면 안 씀) */
  header: string
}

export const DEFAULT_PROTOCOL: ProtocolSettings = {
  format: 'md',
  grouped: true,
  compact: false,
  onlyUploaded: false,
  characters: null,
  excluded: [],
  limit: 0,
  title: '# 이미지',
  instruction: '상황에 맞는 코드를 골라 대사 끝에 한 장만 붙인다.',
  codesTitle: '# 이미지 코드',
  line: '{code}={situation}',
  before: '',
  header: '## {character}'
}

/** 프리셋에 담는 것 (고른 캐릭터·뺀 그림은 프로젝트마다라 빼고) */
export type ProtocolPresetBody = Omit<ProtocolSettings, 'characters' | 'excluded'>

export interface ProtocolPreset {
  id: string
  name: string
  settings: ProtocolPresetBody
}

const body = (p: Partial<ProtocolPresetBody>): ProtocolPresetBody => {
  const { characters: _c, excluded: _e, ...rest } = { ...DEFAULT_PROTOCOL, ...p }
  return rest
}

export const BUILTIN_PROTOCOL_PRESETS: readonly ProtocolPreset[] = [
  { id: 'builtin:md', name: '마크다운 (기본)', settings: body({}) },
  { id: 'builtin:short', name: '짧게 (글자 수 줄이기)', settings: body({ compact: true }) },
  { id: 'builtin:url', name: 'URL 목록', settings: body({ format: 'url' }) },
  { id: 'builtin:json', name: 'JSON (한 줄)', settings: body({ format: 'json', compact: true }) }
]

export interface ProtocolItem {
  character: string
  folder: string
  code: string
  situation: string
  key: string
  url: string
}

/** 올릴 목록 → 프로토콜 항목 (코드·이름이 없는 것은 뺀다) */
export function protocolItems(entries: readonly UploadEntry[], publicBase: string): ProtocolItem[] {
  return entries
    .filter((e): e is UploadEntry & { info: NonNullable<UploadEntry['info']> } => !!e.info?.code)
    .map((e) => ({
      character: e.info.character,
      folder: e.info.folder,
      code: e.info.code,
      situation: e.info.situation,
      key: e.key,
      url: publicBase ? publicUrl(publicBase, e.key) : ''
    }))
}

/** 고른 캐릭터·뺀 그림·올린 것만 */
export function selectItems(items: readonly ProtocolItem[], s: Pick<ProtocolSettings, 'characters' | 'excluded' | 'onlyUploaded'>, uploaded: ReadonlySet<string> | null): ProtocolItem[] {
  const chars = s.characters ? new Set(s.characters) : null
  const excluded = new Set(s.excluded)
  return items.filter((x) => (!chars || chars.has(x.character)) && !excluded.has(x.key) && (!s.onlyUploaded || !uploaded || uploaded.has(x.key)))
}

const FOLDER = '\u0001'
const CODE = '\u0002'

/** 한 그림의 키에서 폴더·코드 자리를 표시로 바꾼 모양 (못 찾으면 null) */
function shapeOf(x: ProtocolItem, useFolder: boolean): string | null {
  const ci = x.key.lastIndexOf(x.code)
  if (ci < 0 || !x.code) return null
  let head = x.key.slice(0, ci)
  const tail = x.key.slice(ci + x.code.length)
  if (useFolder) {
    const fi = x.folder ? head.lastIndexOf(x.folder) : -1
    if (fi < 0) return null
    head = head.slice(0, fi) + FOLDER + head.slice(fi + x.folder.length)
  }
  return head + CODE + tail
}

export interface UrlPattern {
  /** https://img.example.com/cast/{폴더}/{code}.webp */
  text: string
  usesFolder: boolean
}

/** 모든 주소를 하나로 묶는 형식 (공개 주소 + 고정 글 + {폴더} + {code}). 묶이지 않으면 null */
export function urlPattern(items: readonly ProtocolItem[], publicBase: string): UrlPattern | null {
  if (!items.length || !publicBase) return null
  // 캐릭터(폴더)가 하나면 폴더를 글 그대로 둔 형식이 더 짧다
  const oneFolder = new Set(items.map((x) => x.folder)).size === 1
  for (const useFolder of oneFolder ? [false, true] : [true, false]) {
    const shapes = new Set(items.map((x) => shapeOf(x, useFolder)))
    if (shapes.size !== 1 || shapes.has(null)) continue
    const shape = [...shapes][0]!
    // 고정 글은 주소처럼 인코딩하고 자리 표시만 그대로 둔다
    const text = shape
      .split(/(\u0001|\u0002)/)
      .map((part) => (part === FOLDER ? '{폴더}' : part === CODE ? '{code}' : encodeKeyPath(part)))
      .join('')
    // 폴더 없이도 묶이는데 캐릭터가 여럿이면 코드가 겹칠 수 있다 — 겹치면 묶지 않는다
    if (!useFolder && new Set(items.map((x) => x.code)).size !== items.length) return null
    return { text: `${publicBase.replace(/\/+$/, '')}/${text}`, usesFolder: useFolder }
  }
  return null
}

function fill(template: string, x: ProtocolItem): string {
  return template.replace(/\{(code|situation|character|folder|url|key)\}/g, (_m, k: keyof ProtocolItem) => x[k])
}

function groups(items: readonly ProtocolItem[]): { character: string; folder: string; items: ProtocolItem[] }[] {
  const m = new Map<string, { character: string; folder: string; items: ProtocolItem[] }>()
  for (const x of items) {
    const g = m.get(x.character) ?? { character: x.character, folder: x.folder, items: [] }
    g.items.push(x)
    m.set(x.character, g)
  }
  return [...m.values()]
}

function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

export interface ProtocolResult {
  text: string
  /** UTF-16 글자 수 */
  count: number
  /** 한도를 넘은 글자 수 (넘지 않았거나 한도 없음이면 0) */
  over: number
  pattern: UrlPattern | null
  items: number
  warnings: string[]
}

/** 같은 문자열 길이 = UTF-16 코드 단위 수 */
export function utf16Length(text: string): number {
  return text.length
}

export function buildProtocol(items: readonly ProtocolItem[], s: ProtocolSettings, publicBase: string): ProtocolResult {
  const warnings: string[] = []
  if (!publicBase) warnings.push('연결에 공개 주소가 없어 주소를 만들 수 없습니다 — 연결 설정에서 공개 주소를 적어 주세요')
  const pattern = urlPattern(items, publicBase)
  const gs = groups(items)
  const gap = s.compact ? '\n' : '\n\n'
  const header = (g: (typeof gs)[number]): string => {
    const named = pattern?.usesFolder && g.folder !== g.character
    if (s.compact) return `${g.character}${named ? `(${g.folder})` : ''}:`
    return `## ${g.character}${named ? ` (폴더 ${g.folder})` : ''}`
  }
  let text = ''

  switch (s.format) {
    case 'md': {
      const head = [s.title.trim(), pattern ? `-형식: ![](${pattern.text})` : '', s.instruction.trim() ? `-${s.instruction.trim().replace(/^-/, '')}` : '']
        .filter(Boolean)
        .join('\n')
      // 형식 줄로 묶이지 않으면 줄마다 주소를 붙인다
      const lineOf = (x: ProtocolItem): string => (pattern ? fill(s.line, x) : `${fill(s.line, x)} ![](${x.url})`)
      let codes: string
      if (s.grouped) {
        codes = gs
          .map((g) => (s.compact ? `${header(g)}${g.items.map(lineOf).join(',')}` : `${header(g)}\n${g.items.map(lineOf).join('\n')}`))
          .join(gap)
      } else {
        const prefixOf = (x: ProtocolItem): string => (pattern?.usesFolder ? `${x.folder} ` : gs.length > 1 && !pattern ? `${x.character} ` : '')
        codes = items.map((x) => prefixOf(x) + lineOf(x)).join(s.compact ? ',' : '\n')
      }
      text = [head, [s.codesTitle.trim(), codes].filter(Boolean).join('\n')].filter(Boolean).join(gap)
      break
    }
    case 'url': {
      const line = (x: ProtocolItem, withName: boolean): string => `${withName ? `${x.character} ` : ''}${x.code} ${x.situation}: ${x.url}`
      text = s.grouped
        ? gs.map((g) => `${s.compact ? `${g.character}:` : `## ${g.character}`}\n${g.items.map((x) => line(x, false)).join('\n')}`).join(gap)
        : items.map((x) => line(x, true)).join('\n')
      break
    }
    case 'html': {
      const line = (x: ProtocolItem): string => `<img src="${x.url}" alt="${`${x.character} ${x.situation}`.replace(/"/g, '&quot;')}">`
      text = s.grouped ? gs.map((g) => g.items.map(line).join('\n')).join(gap) : items.map(line).join('\n')
      break
    }
    case 'json': {
      let obj: unknown
      if (pattern) {
        const images: Record<string, Record<string, string>> = {}
        for (const g of gs) images[pattern.usesFolder ? g.folder : g.character] = Object.fromEntries(g.items.map((x) => [x.code, x.situation]))
        obj = { format: pattern.text, images: s.grouped || pattern.usesFolder ? images : Object.assign({}, ...Object.values(images)) }
      } else {
        obj = s.grouped
          ? Object.fromEntries(gs.map((g) => [g.character, g.items.map((x) => ({ code: x.code, situation: x.situation, url: x.url }))]))
          : items.map((x) => ({ character: x.character, code: x.code, situation: x.situation, url: x.url }))
      }
      text = s.compact ? JSON.stringify(obj) : JSON.stringify(obj, null, 2)
      break
    }
    case 'csv': {
      text = [
        'character,folder,code,situation,url',
        ...items.map((x) => [x.character, x.folder, x.code, x.situation, x.url].map(csvCell).join(','))
      ].join('\n')
      break
    }
    case 'custom': {
      const before = s.before.replace(/\{pattern\}/g, pattern?.text ?? '')
      const body = s.grouped
        ? gs
            .map((g) => {
              const h = s.header.trim() ? s.header.replace(/\{character\}/g, g.character).replace(/\{folder\}/g, g.folder) : ''
              return [h, ...g.items.map((x) => fill(s.line, x))].filter(Boolean).join(s.compact ? ',' : '\n')
            })
            .join(gap)
        : items.map((x) => fill(s.line, x)).join(s.compact ? ',' : '\n')
      text = [before.trim(), body].filter(Boolean).join(gap)
      break
    }
  }

  if (!items.length) warnings.push('넣을 그림이 없습니다')
  else if (!pattern && publicBase && (s.format === 'md' || s.format === 'json')) {
    warnings.push('주소가 한 가지 형식(폴더/코드)으로 묶이지 않아 그림마다 주소를 적었습니다 — 글자 수가 늘어납니다')
  }
  const count = utf16Length(text)
  return { text, count, over: s.limit > 0 ? Math.max(0, count - s.limit) : 0, pattern, items: items.length, warnings }
}

const FORMAT_SET = new Set<string>(PROTOCOL_FORMATS.map((f) => f.value))

/** 저장된 값 → 설정 (모양이 틀린 칸은 기본값) */
export function normalizeProtocol(raw: unknown): ProtocolSettings | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const str = (k: keyof ProtocolSettings): string => (typeof r[k] === 'string' ? (r[k] as string) : (DEFAULT_PROTOCOL[k] as string))
  const bool = (k: keyof ProtocolSettings): boolean => (typeof r[k] === 'boolean' ? (r[k] as boolean) : (DEFAULT_PROTOCOL[k] as boolean))
  const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  return {
    format: FORMAT_SET.has(String(r.format)) ? (r.format as ProtocolFormat) : DEFAULT_PROTOCOL.format,
    grouped: bool('grouped'),
    compact: bool('compact'),
    onlyUploaded: bool('onlyUploaded'),
    characters: r.characters === null || r.characters === undefined ? null : strings(r.characters),
    excluded: strings(r.excluded),
    limit: typeof r.limit === 'number' && Number.isFinite(r.limit) && r.limit > 0 ? Math.round(r.limit) : 0,
    title: str('title'),
    instruction: str('instruction'),
    codesTitle: str('codesTitle'),
    line: str('line') || DEFAULT_PROTOCOL.line,
    before: str('before'),
    header: str('header')
  }
}

export function normalizeProtocolPresets(raw: unknown): ProtocolPreset[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((x) => {
    if (!x || typeof x !== 'object') return []
    const r = x as Record<string, unknown>
    const settings = normalizeProtocol(r.settings)
    if (typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !settings) return []
    const { characters: _c, excluded: _e, ...rest } = settings
    return [{ id: r.id, name: r.name, settings: rest }]
  })
}
