/**
 * NAI 가중치 문법 파서 — 프롬프트 에디터의 배경 하이라이트용 (NAIS3 prompt-weights.ts 이식).
 * - {...}  : 중첩당 ×1.05
 * - [...]  : 중첩당 ÷1.05
 * - N::...:: : 수치 가중치 (음수 가능). 내부의 괄호는 곱으로 누적
 */
import { offRanges } from './disabled'
import { normalizeFragmentPath } from './fragments'

export interface WeightSegment {
  start: number
  end: number
  weight: number
}

const STEP = 1.05
const NUMERIC_OPEN = /^(-?\d+(?:\.\d+)?)::/

export function parseWeights(text: string): WeightSegment[] {
  const segments: WeightSegment[] = []
  let braces = 0
  let brackets = 0
  const numeric: number[] = []
  const effective = (): number => {
    const base = numeric.length > 0 ? numeric[numeric.length - 1] : 1
    return base * Math.pow(STEP, braces) * Math.pow(STEP, -brackets)
  }
  let segStart = 0
  let segWeight = effective()
  const boundary = (pos: number): void => {
    const w = effective()
    if (w === segWeight) return
    if (pos > segStart) segments.push({ start: segStart, end: pos, weight: segWeight })
    segStart = pos
    segWeight = w
  }
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '{') {
      braces++
      boundary(i)
      i++
    } else if (ch === '}') {
      if (braces > 0) braces--
      boundary(i + 1)
      i++
    } else if (ch === '[') {
      brackets++
      boundary(i)
      i++
    } else if (ch === ']') {
      if (brackets > 0) brackets--
      boundary(i + 1)
      i++
    } else if (text.startsWith('::', i) && numeric.length > 0) {
      numeric.pop()
      boundary(i + 2)
      i += 2
    } else {
      const m = NUMERIC_OPEN.exec(text.slice(i, i + 16))
      if (m) {
        numeric.push(Number(m[1]))
        boundary(i)
        i += m[0].length
      } else {
        i++
      }
    }
  }
  if (text.length > segStart) segments.push({ start: segStart, end: text.length, weight: segWeight })
  return segments
}

export type MarkKind = 'up' | 'down' | 'negative' | 'fragment' | 'missing' | 'comment' | 'off'

export interface HighlightRange {
  start: number
  end: number
  kind: MarkKind | null
  /** 0~1 — 가중치가 1에서 멀수록 진하게 */
  alpha: number
}

function weightMark(weight: number): { kind: MarkKind | null; alpha: number } {
  if (weight === 1) return { kind: null, alpha: 0 }
  // 음수 가중치는 약화(파랑)와 구분되는 별도 색
  if (weight < 0) return { kind: 'negative', alpha: Math.min(0.3 + Math.abs(weight) * 0.06, 0.55) }
  if (weight === 0) return { kind: 'down', alpha: 0.5 }
  const steps = Math.abs(Math.log(weight) / Math.log(STEP))
  return { kind: weight > 1 ? 'up' : 'down', alpha: Math.min(0.12 + steps * 0.045, 0.5) }
}

/**
 * 조각 참조 `<…>`가 실제로 바뀌는지 — 인라인 `<a|b>`는 늘 바뀌고, `<이름>`·`<*이름>`은 그 조각이 있을 때만 (없으면 글자 그대로 보낸다).
 * known은 정규화한 경로(normalizeFragmentPath)를 받는다
 */
function fragmentFound(ref: string, known: (path: string) => boolean): boolean {
  const inner = ref.slice(1, -1).trim()
  if (inner.includes('|')) return inner.split('|').some((o) => o.trim())
  const path = normalizeFragmentPath(inner.startsWith('*') ? inner.slice(1) : inner)
  return !!path && known(path)
}

/** start 순으로 정렬된, 겹치지 않는 구간들에서 pos를 품은 것을 앞으로만 훑어 찾는다 */
function sweeper<T extends { start: number; end: number }>(list: readonly T[]): (pos: number) => T | undefined {
  let i = 0
  return (pos) => {
    while (i < list.length && list[i].end <= pos) i++
    const x = list[i]
    return x && x.start <= pos ? x : undefined
  }
}

/**
 * 가중치 + 조각(<...>) + 주석(# 줄) + 꺼 둔 곳(/* … *\/ 과 함께 빠지는 쉼표)을 합친 하이라이트 구간.
 * 주석 > 꺼 둠 > 조각 > 가중치 순으로 우선. 가중치는 주석·꺼 둔 곳을 빈칸으로 가린 글로 센다 — 보내지 않는 `1.5::`가
 * 뒤 글자를 강조된 것처럼 칠하지 않게. known을 주면 없는 조각 이름은 'missing'으로 칠한다
 */
export function highlightRanges(text: string, known?: (path: string) => boolean): HighlightRange[] {
  const fragments = [...text.matchAll(/<[^<>\n]+>/g)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    missing: !!known && !fragmentFound(m[0], known)
  }))
  const comments: { start: number; end: number }[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('#')) comments.push({ start: offset, end: offset + line.length })
    offset += line.length + 1
  }
  const off = offRanges(text)
  // 보내지 않는 곳을 같은 길이의 빈칸으로 가린다 (위치는 그대로)
  let active = text
  if (comments.length || off.length) {
    const chars = text.split('')
    for (const r of [...comments, ...off]) for (let i = r.start; i < r.end; i++) if (chars[i] !== '\n') chars[i] = ' '
    active = chars.join('')
  }
  const weights = parseWeights(active)
  const bounds = new Set<number>([0, text.length])
  for (const s of [...weights, ...fragments, ...comments, ...off]) {
    bounds.add(s.start)
    bounds.add(s.end)
  }
  const sorted = [...bounds].sort((a, b) => a - b)
  const inComment = sweeper(comments)
  const inOff = sweeper(off)
  const inFragment = sweeper(fragments)
  const inWeight = sweeper(weights)
  const ranges: HighlightRange[] = []
  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i]
    const end = sorted[i + 1]
    const fragment = inFragment(start)
    const mark = inComment(start)
      ? { kind: 'comment' as const, alpha: 0.3 }
      : inOff(start)
        ? { kind: 'off' as const, alpha: 0.3 }
        : fragment
          ? { kind: fragment.missing ? ('missing' as const) : ('fragment' as const), alpha: 0.3 }
          : weightMark(inWeight(start)?.weight ?? 1)
    const prev = ranges[ranges.length - 1]
    if (prev && prev.kind === mark.kind && prev.alpha === mark.alpha) prev.end = end
    else ranges.push({ start, end, ...mark })
  }
  return ranges
}
