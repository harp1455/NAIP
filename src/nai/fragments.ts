/** Fragment references are case-insensitive and permit whitespace around path separators. */
export function normalizeFragmentPath(path: string): string {
  return path
    .trim()
    .toLowerCase()
    .replace(/\s*\/\s*/g, '/')
}
/**
 * 조각 프롬프트/와일드카드 처리기 — NAIS2 fragment-processor.ts 이식.
 *
 * 지원 문법 (NAIS2와 동일):
 * 1. <이름> / <폴더/이름> — 조각에서 랜덤 줄 선택 (선택된 줄은 재귀 치환)
 * 2. <*이름> — 순차 선택 (배치 생성용, 경로별 카운터)
 * 3. <a|b|c> — 인라인 랜덤
 * 4. (a, b/c, d) — 괄호 와일드카드 (옵션에 쉼표 포함 가능)
 * 5. a/b/c — 쉼표 구분 태그 안의 단순 슬래시 (공백·URL 제외)
 *
 * NAIS2와 다른 점: 재귀 깊이 가드(10) 추가 — 자기 참조 조각의 무한 루프 방지.
 * - `<a|>`·`<|a>`의 빈 선택지는 "없음" — 뽑히면 그 칸을 쉼표째 뺀다
 * - 자동완성 표에 있는 슬래시 태그(male/male·fate/zero·cu chulainn (fate/stay night) 등, SLASH_TAGS)는 나누지 않는다.
 *   `\/`는 나누지 않는 슬래시 (보낼 때는 `/`)
 * - 괄호 와일드카드는 괄호 앞이 쉼표·줄 처음·가중치 문법일 때만 — `이름 (작품/부제)` 같은 태그 수식어는 그대로
 * - 가중치·괄호 문법을 감싼 채 나누지 않는다: `1.1::red/blue::` → `1.1::red::` | `1.1::blue::`.
 *   나누면 짝이 깨지는데 감싼 문법을 떼어도 안 되면(`1.1::red/::blue`) 나누지 않고 그대로 둔다
 */
import { SLASH_TAGS } from './slash-tags'


export interface FragmentSource {
  /** path("폴더/이름" 또는 "이름")로 조각 줄 목록 조회. 없으면 null */
  getLines: (path: string) => string[] | null
}

const MAX_DEPTH = 10
const sequentialCounters = new Map<string, number>()

export function resetSequentialCounters(): void {
  sequentialCounters.clear()
}

/** 이어서 생성용 — 지금 순차 카운터 (조각 경로 → 다음 줄 번호) */
export function sequentialCounterEntries(): [string, number][] {
  return [...sequentialCounters]
}

/** 이어서 생성용 — 저장해 둔 순차 카운터로 되돌린다 */
export function restoreSequentialCounters(entries: readonly (readonly [string, number])[]): void {
  sequentialCounters.clear()
  for (const [path, index] of entries) if (typeof path === 'string' && Number.isFinite(index)) sequentialCounters.set(path, index)
}

function processFileWildcards(
  prompt: string,
  source: FragmentSource,
  rng: () => number,
  depth: number,
  peek: boolean
): string {
  if (depth > MAX_DEPTH) return prompt
  const filePattern = /<([^<>]+)>/g

  return prompt.replace(filePattern, (match, content: string) => {
    const trimmed = content.trim()

    // 인라인 와일드카드: <a|b|c> — 빈 선택지는 "없음" (<모자|>는 반쯤만 모자)
    if (trimmed.includes('|')) {
      const options = trimmed.split('|').map((o) => o.trim())
      if (options.every((o) => !o)) return match
      return options[Math.floor(rng() * options.length)] || EMPTY_PICK
    }

    // 순차 모드: <*이름>
    const isSequential = trimmed.startsWith('*')
    const path = normalizeFragmentPath(isSequential ? trimmed.slice(1) : trimmed)
    if (!path) return match

    const lines = source.getLines(path)
    if (!lines || lines.length === 0) return match // 조각 없으면 원본 유지 (NAIS2 동일)

    let line: string
    if (isSequential) {
      const index = sequentialCounters.get(path) ?? 0
      line = lines[index % lines.length]
      // peek(토큰 카운트 등 미리보기)일 땐 순차 카운터를 소모하지 않는다
      if (!peek) sequentialCounters.set(path, index + 1)
    } else {
      line = lines[Math.floor(rng() * lines.length)]
    }

    // 선택된 줄 안의 중첩 조각 재귀 치환
    return processFileWildcards(line, source, rng, depth + 1, peek)
  })
}

/** 빈 선택지가 뽑힌 자리 — 조각 처리가 끝나면 그 쉼표 칸째 뺀다 (dropEmptyPicks) */
const EMPTY_PICK = '\u0000'

/** `\/`가 아닌 슬래시에서 나눈다 */
function splitSlashes(text: string): string[] {
  return text.split(/(?<!\\)\//)
}

/** `\/` → `/` (나누지 않는 슬래시) */
function unescapeSlashes(text: string): string {
  return text.replace(/\\\//g, '/')
}

/** 태그를 감싼 가중치·괄호 문법 — 앞: `1.2::`·`{`·`[`, 뒤: `}`·`]`·`::` (가운데 core만 나눈다) */
function liftSyntax(text: string): { open: string; core: string; close: string } {
  const m = /^(-?\d+(?:\.\d+)?::)?([{[]*)(.*?)([}\]]*)(::)?$/s.exec(text)
  if (!m) return { open: '', core: text, close: '' }
  return { open: (m[1] ?? '') + m[2], core: m[3], close: m[4] + (m[5] ?? '') }
}

/** 가중치 `N::…::`와 괄호가 그 안에서 짝이 맞는가 — `1.1::red`·`blue::`·`{red`·`x(red`는 아니다 (emphasis의 numericGroups와 같이 읽는다) */
function balancedSyntax(text: string): boolean {
  let weights = 0
  const depth = { '{': 0, '[': 0, '(': 0 }
  const closer: Record<string, keyof typeof depth> = { '}': '{', ']': '[', ')': '(' }
  for (let i = 0; i < text.length; ) {
    if (text.startsWith('::', i)) {
      if (--weights < 0) return false
      i += 2
      continue
    }
    const open = /[\w.]/.test(text[i - 1] ?? '') ? null : /^-?\d+(?:\.\d+)?::/.exec(text.slice(i, i + 24))
    if (open) {
      weights++
      i += open[0].length
      continue
    }
    const ch = text[i]
    if (ch in depth) depth[ch as keyof typeof depth]++
    else if (ch in closer && --depth[closer[ch]] < 0) return false
    i++
  }
  return weights === 0 && Object.values(depth).every((d) => d === 0)
}

/** 자동완성 표에 있는 슬래시 태그인가 (밑줄·대소문자·`artist:`·감싼 가중치 문법은 보지 않는다) */
function isKnownSlashTag(text: string): boolean {
  for (const t of [text, liftSyntax(text).core]) {
    const name = t.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ')
    if (SLASH_TAGS.has(name) || SLASH_TAGS.has(name.replace(/^artist:\s*/, ''))) return true
  }
  return false
}

/**
 * 슬래시로 나눈 선택지 중 하나. 나눈 조각마다 문법 짝이 맞으면 그대로, 아니면 감싼 문법을 떼어 가운데만 나눈 뒤 다시 감싼다.
 * 그래도 짝이 맞지 않으면 null (나누지 않는다)
 */
function pickSlashOption(text: string, rng: () => number): string | null {
  const options = splitSlashes(text)
    .map((o) => o.trim())
    .filter((o) => o.length > 0)
  if (options.every(balancedSyntax)) return options[Math.floor(rng() * options.length)]
  const { open, core, close } = liftSyntax(text)
  const inner = splitSlashes(core)
    .map((o) => o.trim())
    .filter((o) => o.length > 0)
  if (inner.length <= 1 || !balancedSyntax(core) || !inner.every(balancedSyntax)) return null
  return open + inner[Math.floor(rng() * inner.length)] + close
}

/** (a, b/c, d) — 괄호 안에 슬래시가 있으면 옵션 세트 중 하나 선택 */
function processParenthesisWildcards(prompt: string, rng: () => number): string {
  const parenPattern = /\(([^()]+\/[^()]+)\)/g
  return prompt.replace(parenPattern, (match, content: string, offset: number) => {
    // 괄호 앞이 낱말이면 태그 수식어 — cu chulainn (fate/stay night), shampoo (ranma 1/2)
    const before = prompt.slice(0, offset).replace(/[ \t]+$/, '')
    if (before && !/[,\n{[(:|>]$/.test(before)) return match
    const parts = splitSlashes(content)
    // `\/`만 있거나 실제 태그((fate/zero))면 와일드카드가 아니다
    if (parts.length <= 1 || isKnownSlashTag(content)) return match
    if (parts.filter((o) => o.trim()).length <= 1) return content
    return pickSlashOption(content.trim(), rng) ?? match
  })
}

/**
 * 쉼표 구분 태그 안의 a/b/c (공백 없음, URL 아님). 줄 단위로 처리해 개행을 보존한다.
 * 줄 가운데의 빈 태그(", ,")는 뺀다 — 줄 맨 앞·맨 끝의 쉼표는 줄을 나누는 것일 수 있어 그대로 둔다
 */
function processSimpleWildcards(prompt: string, rng: () => number): string {
  // ⚠️ 전체를 split(',')→join(', ')하면 trim이 개행을 삼켜 프롬프트가 한 줄로 붕괴한다
  //    (주석(#) 범위가 전체로 번져 빈 프롬프트가 전송되던 버그의 원인)
  return prompt
    .split('\n')
    .map((line) =>
      line
        .split(',')
        .filter((tag, i, all) => i === 0 || i === all.length - 1 || tag.trim() !== '')
        .map((tag) => {
          const trimmed = tag.trim()
          if (!trimmed.includes('/') || trimmed.startsWith('http') || trimmed.includes('://')) return trimmed
          // male/male·fate/zero 같은 실제 태그는 적힌 그대로
          if (isKnownSlashTag(trimmed)) return trimmed
          if (!trimmed.includes(' ')) {
            const options = splitSlashes(trimmed)
              .map((o) => o.trim())
              .filter((o) => o.length > 0)
            // 선택지가 모두 같으면(furry/furry) 와일드카드가 아니다
            if (options.length > 1 && new Set(options.map((o) => o.toLowerCase())).size > 1) {
              const picked = pickSlashOption(trimmed, rng)
              if (picked !== null) return unescapeSlashes(picked)
            }
          }
          return unescapeSlashes(trimmed)
        })
        .join(', ')
    )
    .join('\n')
}

/** 빈 선택지가 뽑힌 쉼표 칸은 쉼표째 빼고, 태그 안에 뽑혔으면 그 자리만 지운다 (processSimpleWildcards가 칸을 ', '로 이어 둔 뒤) */
function dropEmptyPicks(prompt: string): string {
  if (!prompt.includes(EMPTY_PICK)) return prompt
  return prompt
    .split('\n')
    .map((line) => {
      if (!line.includes(EMPTY_PICK)) return line
      return line
        .split(',')
        .map((part) => part.trim())
        .filter((part) => !part.includes(EMPTY_PICK) || part.replaceAll(EMPTY_PICK, '').trim() !== '')
        .map((part) => part.replace(/ ?\u0000+ ?/g, (m) => (m.length > 2 && m.startsWith(' ') && m.endsWith(' ') ? ' ' : '')))
        .join(', ')
    })
    .join('\n')
}

/**
 * 보낼 문장에 남은 조각 참조의 이름 — 치환한 뒤에도 `<…>`가 남았으면 그 조각이 없거나 비어서 글자 그대로 보내진다
 */
export function unresolvedFragments(texts: readonly string[]): string[] {
  const names = new Set<string>()
  for (const text of texts)
    for (const m of text.matchAll(/<([^<>]+)>/g)) {
      const name = m[1].trim().replace(/^\*\s*/, '')
      if (name) names.add(name)
    }
  return [...names]
}

export function processWildcards(
  prompt: string,
  source: FragmentSource,
  rng: () => number = Math.random,
  /** true면 순차 카운터를 소모하지 않는 미리보기 치환 (토큰 카운트용) */
  peek = false
): string {
  if (!prompt) return prompt
  let result = processFileWildcards(prompt, source, rng, 0, peek)
  result = processParenthesisWildcards(result, rng)
  result = processSimpleWildcards(result, rng)
  return dropEmptyPicks(result)
}
