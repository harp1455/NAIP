/**
 * 고른 글자의 강조·약화 (프롬프트 에디터의 "강조 / 약화" 단추).
 * - 가중치가 없는 글자는 수치 가중치로 감싼다: 강조 `1.1::글자::`, 약화 `0.9::글자::` (V4 이상 — NAIP의 모든 모델이 받는다)
 * - 이미 `N::글자::` 이면 N을 0.1씩 올리고 내린다. 1이 되면 감싼 것을 벗긴다
 * - `N::a, b, c::` 묶음 안의 태그 하나만 고르면 묶음을 나눈다: `N::a::, N±0.1::b::, N::c::` — 묶음 안에 `::`를 또 넣지 않는다
 *   (태그 중간만 골랐으면 그 태그 전체로 넓힌다)
 * - 이미 `{글자}` / `[글자]` 이면 (NAIS3·예전 프롬프트) 그 방식 그대로 한 겹 더하거나 벗긴다 (겹당 ×1.05 / ÷1.05)
 * - 고른 범위가 `N::` / `::` 경계에 걸치거나 묶음을 품고 있으면 바꾸지 않는다 (kind 'mixed')
 * - 조각 참조 `<이름>`·`<*이름>`·`<a|b>` 는 한 덩어리 — 안쪽만 골라도 `<…>` 전체로 넓힌다
 *   (`<*1.1::hair::>` 가 되면 조각을 찾지 못해 그 글자가 그대로 NovelAI로 간다)
 * - 단어 중간에서 시작하거나 끝나면 그 단어 전체로 넓힌다 — `1girl`의 `girl`만 감싸면 `11.1::girl::`(가중치 11.1)이 되고,
 *   `o-ring`의 `ring`만 감싸면 `o-1.1::ring::`(음수 가중치)로 읽힌다
 * - 감싼 글자가 숫자로 끝나면 닫는 `::` 앞에 한 칸 띄운다 — `2024::` 는 닫기가 아니라 새 가중치 `2024::` 로 읽힌다
 * 고른 범위 앞뒤의 공백·쉼표는 빼고 감싼다. 결과의 start·end는 감싼 안쪽 글자 — 다시 누르면 같은 글자가 한 단계 더 바뀐다
 */
import { disabledSpans, tagAt } from './disabled'

export interface EmphasisResult {
  text: string
  /** 바뀐 뒤 고를 범위 (감싼 안쪽 글자) */
  start: number
  end: number
  /** 바뀐 뒤 그 글자의 가중치 (1 = 보통) */
  weight: number
}

/** 숫자 가중치 묶음 `N::…::` 하나 (닫는 `::`가 없으면 글 끝까지) */
export interface NumericGroup {
  value: number
  /** 숫자의 첫 글자 */
  outerStart: number
  /** `N::` 바로 뒤 */
  innerStart: number
  /** 닫는 `::` 자리 (닫지 않았으면 글 끝) */
  innerEnd: number
  /** 닫는 `::` 바로 뒤 (닫지 않았으면 글 끝) */
  outerEnd: number
  closed: boolean
}

/**
 * 고른 글자를 감싼 가중치.
 * numeric: `N::글자::` 통째 · group: `N::…::` 묶음 안의 일부 태그 · brace / bracket: `{}` / `[]` 겹 ·
 * mixed: 묶음 경계에 걸쳐 바꿀 수 없다 · null: 감싼 것이 없다
 */
export interface EmphasisInfo {
  kind: 'numeric' | 'group' | 'brace' | 'bracket' | 'mixed' | null
  /** 수치 가중치 또는 괄호 겹 수 (감싼 것이 없으면 0) */
  value: number
  /** 그 글자의 가중치 (1 = 보통) — 바깥 숫자 묶음이 있으면 곱한 값 */
  weight: number
  /** 감싼 것까지 포함한 범위 (group: 그 묶음 전체) */
  outerStart: number
  outerEnd: number
  /** 안쪽 글자 범위 (group: 태그 단위로 넓힌 고른 범위) */
  innerStart: number
  innerEnd: number
  /** numeric: 그 묶음 · group: 고른 태그를 품은 묶음 · brace: 바깥 숫자 묶음 */
  group?: NumericGroup
  /** numeric·group: 그 묶음을 다시 품은 바깥 묶음 — 있으면 1이 되어도 벗기지 않는다 (벗기면 바깥 가중치가 된다) */
  parent?: NumericGroup
}

const STEP = 0.1
const BRACE_STEP = 1.05
/** 강조였던 글자는 약화해도 이 아래로 내리지 않는다 (0은 글자를 없애는 것과 같다) */
const MIN_WEIGHT = 0.1
const MAX_WEIGHT = 5
/** `N::` — 바로 앞이 글자·숫자·점이면 다른 단어의 일부로 본다 (ab1.2:: 는 가중치가 아니다) */
const OPEN_AT = /^(-?\d+(?:\.\d+)?)::/
const PAIRS = { brace: ['{', '}'], bracket: ['[', ']'] } as const
type BraceKind = keyof typeof PAIRS
const OPENERS = '{[(<'
const CLOSERS = '}])>'

/** 앞뒤 공백·쉼표를 뺀 범위 (없으면 null) */
export function trimSelection(text: string, start: number, end: number): { start: number; end: number } | null {
  let s = Math.max(0, Math.min(start, end))
  let e = Math.min(text.length, Math.max(start, end))
  while (s < e && /[\s,]/.test(text[s])) s++
  while (e > s && /[\s,]/.test(text[e - 1])) e--
  return s < e ? { start: s, end: e } : null
}

/** 고른 범위의 양 끝이 조각 참조 `<…>` 안에 있으면 그 참조 전체로 넓힌다 (조각 치환기 processWildcards와 같은 규칙 — 안에 `<`·`>`가 없는 것) */
export function widenToReferences(text: string, start: number, end: number): { start: number; end: number } {
  const reference = /<[^<>]+>/g
  let s = start
  let e = end
  for (let m = reference.exec(text); m; m = reference.exec(text)) {
    const a = m.index
    const b = a + m[0].length
    if (a < s && s < b) s = a
    if (a < e && e < b) e = b
  }
  return { start: s, end: e }
}

/** 단어를 이루는 글자 — 이 글자 바로 뒤에 `N::`를 붙이면 숫자·소수·음수 부호와 이어 읽힌다 (`1`+`1.1::` → `11.1::`, `-`+`1.1::` → `-1.1::`) */
const WORD_CHAR = /[\p{L}\p{N}_.'-]/u

/**
 * 고른 범위가 단어 중간에서 시작하거나 끝나면 그 단어 전체로 넓힌다.
 * 앞쪽은 바로 앞 글자가 단어 글자면(고른 첫 글자가 괄호여도 — `2(b)`) 넓힌다. 뒤쪽은 마지막 글자와 바로 뒤 글자가 모두 단어 글자일 때만
 */
export function widenToWords(text: string, start: number, end: number): { start: number; end: number } {
  let s = start
  let e = end
  while (s > 0 && WORD_CHAR.test(text[s - 1])) s--
  if (e > s && WORD_CHAR.test(text[e - 1])) while (e < text.length && WORD_CHAR.test(text[e])) e++
  return { start: s, end: e }
}

/** 감싼 글자 뒤에 붙일 닫는 `::` — 숫자로 끝나면 한 칸 띄운다 (`1.1::year 2024 ::`) */
function closerAfter(content: string): string {
  return /\d$/.test(content) ? ' ::' : '::'
}

/** 괄호가 짝이 맞는지 ({a} {b} 같은 것을 한 겹으로 잘못 벗기지 않게, 묶음을 괄호 한가운데서 나누지 않게) */
function balanced(text: string): boolean {
  const depth = [0, 0, 0, 0]
  for (const ch of text) {
    const o = OPENERS.indexOf(ch)
    if (o >= 0) depth[o]++
    const c = CLOSERS.indexOf(ch)
    if (c >= 0 && --depth[c] < 0) return false
  }
  return depth.every((d) => d === 0)
}

/** 1.1 / 0.95 / 2 — 소수 둘째 자리까지, 뒤의 0은 뺀다 */
export function formatWeight(w: number): string {
  return String(Math.round(w * 100) / 100)
}

/** 글 안의 숫자 가중치 묶음 (여는 순서). 가중치 하이라이트(parseWeights)와 같이 `::`는 가장 안쪽 묶음을 닫는다 */
export function numericGroups(text: string): NumericGroup[] {
  const out: NumericGroup[] = []
  const open: NumericGroup[] = []
  let i = 0
  while (i < text.length) {
    if (open.length && text.startsWith('::', i)) {
      const g = open.pop()!
      g.innerEnd = i
      g.outerEnd = i + 2
      g.closed = true
      i += 2
      continue
    }
    const m = /[\w.]/.test(text[i - 1] ?? '') ? null : OPEN_AT.exec(text.slice(i, i + 24))
    if (m) {
      const g: NumericGroup = {
        value: Number(m[1]),
        outerStart: i,
        innerStart: i + m[0].length,
        innerEnd: text.length,
        outerEnd: text.length,
        closed: false
      }
      out.push(g)
      open.push(g)
      i += m[0].length
      continue
    }
    i++
  }
  return out
}

/** 묶음 안의 글자 범위 (앞뒤 공백·쉼표 제외) */
function contentOf(text: string, g: NumericGroup): { start: number; end: number } | null {
  return trimSelection(text, g.innerStart, g.innerEnd)
}

/** 닫지 않은 묶음은 글 끝의 공백·쉼표까지 고르지 않아도 통째로 본다 */
function groupEnd(text: string, g: NumericGroup): number {
  return g.closed ? g.outerEnd : (contentOf(text, g)?.end ?? g.innerStart)
}

/** 고른 범위와 묶음의 관계 */
function relation(text: string, g: NumericGroup, s: number, e: number): 'apart' | 'inside' | 'contains' | 'cross' {
  if (e <= g.outerStart || s >= g.outerEnd) return 'apart'
  if (g.innerStart <= s && e <= g.innerEnd) return 'inside'
  if (s <= g.outerStart && groupEnd(text, g) <= e) return 'contains'
  return 'cross'
}

/** 고른 범위를 품은 가장 안쪽 묶음 (except는 빼고) */
function enclosingOf(text: string, groups: readonly NumericGroup[], s: number, e: number, except?: NumericGroup): NumericGroup | undefined {
  let best: NumericGroup | undefined
  for (const g of groups) {
    if (g === except || relation(text, g, s, e) !== 'inside') continue
    if (!best || g.outerStart > best.outerStart) best = g
  }
  return best
}

/** 다른 묶음의 경계에 걸치거나 묶음을 통째로 품는다 */
function touchesGroups(text: string, groups: readonly NumericGroup[], s: number, e: number): boolean {
  return groups.some((g) => {
    const r = relation(text, g, s, e)
    return r === 'cross' || r === 'contains'
  })
}

/** 묶음 안에서 고른 범위를 쉼표·줄바꿈으로 나뉜 태그 단위로 넓힌다 (괄호 안의 쉼표는 태그 경계가 아니다) */
function snapToTags(text: string, from: number, to: number, s: number, e: number): { start: number; end: number } {
  // 묶음 첫 글자부터 깊이를 센다 — 깊이 0인 쉼표·줄바꿈만 경계
  const cut: number[] = []
  let depth = 0
  for (let i = from; i < to; i++) {
    const ch = text[i]
    if (OPENERS.includes(ch)) depth++
    else if (CLOSERS.includes(ch)) depth = Math.max(0, depth - 1)
    else if (depth === 0 && (ch === ',' || ch === '\n')) cut.push(i)
  }
  let a = from
  for (const c of cut) if (c < s) a = c + 1
  let b = to
  for (const c of cut)
    if (c >= e) {
      b = c
      break
    }
  while (a < s && /\s/.test(text[a])) a++
  while (b > e && /\s/.test(text[b - 1])) b--
  return { start: a, end: b }
}

function mixed(s: number, e: number): EmphasisInfo {
  return { kind: 'mixed', value: 0, weight: 1, outerStart: s, outerEnd: e, innerStart: s, innerEnd: e }
}

/** 고른 범위(앞뒤 공백·쉼표 제외)가 지금 어떤 가중치로 감싸여 있는지. 고른 글자가 없으면 null */
export function detectEmphasis(text: string, start: number, end: number): EmphasisInfo | null {
  const picked = trimSelection(text, start, end)
  if (!picked) return null
  const ref = widenToReferences(text, picked.start, picked.end)
  const { start: s, end: e } = widenToWords(text, ref.start, ref.end)
  const groups = numericGroups(text)

  // 1) 고른 것이 `N::글자::` 통째이거나 그 안쪽 글자 전부 (통째로 고른 묶음을 먼저 — 1.2::1.5::a:::: 에서 1.5::a:: 를 고르면 1.5)
  const exact =
    groups.find((g) => s === g.outerStart && e === groupEnd(text, g) && contentOf(text, g)) ??
    groups.find((g) => {
      const c = contentOf(text, g)
      return c && s === c.start && e === c.end
    })
  const c = exact && contentOf(text, exact)
  if (exact && c) {
    const parent = enclosingOf(text, groups, exact.outerStart, exact.outerEnd, exact)
    return {
      kind: 'numeric',
      value: exact.value,
      weight: exact.value,
      outerStart: exact.outerStart,
      outerEnd: exact.outerEnd,
      innerStart: c.start,
      innerEnd: c.end,
      group: exact,
      ...(parent ? { parent } : {})
    }
  }
  // 2) 묶음의 `N::`·`::`에 걸치거나 묶음을 품은 채 더 골랐다 — 감싸면 `::`가 겹친다
  if (touchesGroups(text, groups, s, e)) return mixed(s, e)
  const enclosing = enclosingOf(text, groups, s, e)

  // 3) 괄호 겹 — 고른 것 안쪽의 겹과 바로 바깥의 겹을 함께 센다 (한 종류만)
  let kind: BraceKind | null = text[s] === '{' ? 'brace' : text[s] === '[' ? 'bracket' : null
  let innerStart = s
  let innerEnd = e
  let layers = 0
  if (kind) {
    const [open, close] = PAIRS[kind]
    while (
      innerEnd - innerStart >= 2 &&
      text[innerStart] === open &&
      text[innerEnd - 1] === close &&
      balanced(text.slice(innerStart + 1, innerEnd - 1))
    ) {
      innerStart++
      innerEnd--
      layers++
    }
    if (!layers) kind = null
  }
  if (!text.slice(innerStart, innerEnd).trim()) return null
  kind ??= text[s - 1] === '{' ? 'brace' : text[s - 1] === '[' ? 'bracket' : null
  let outerStart = s
  let outerEnd = e
  if (kind) {
    const [open, close] = PAIRS[kind]
    while (text[outerStart - 1] === open && text[outerEnd] === close) {
      outerStart--
      outerEnd++
      layers++
    }
  }
  if (kind && layers) {
    return {
      kind,
      value: layers,
      weight: Math.pow(BRACE_STEP, kind === 'brace' ? layers : -layers) * (enclosing?.value ?? 1),
      outerStart,
      outerEnd,
      innerStart,
      innerEnd,
      ...(enclosing ? { group: enclosing } : {})
    }
  }

  // 4) `N::a, b, c::` 안의 일부 — 태그 단위로 넓혀 그 태그만 묶음에서 떼어 낸다
  if (enclosing) {
    const whole = contentOf(text, enclosing)!
    const snap = snapToTags(text, whole.start, whole.end, s, e)
    if (touchesGroups(text, groups, snap.start, snap.end)) return mixed(s, e)
    const parent = enclosingOf(text, groups, enclosing.outerStart, enclosing.outerEnd, enclosing)
    const base = {
      value: enclosing.value,
      weight: enclosing.value,
      outerStart: enclosing.outerStart,
      outerEnd: enclosing.outerEnd,
      innerStart: snap.start,
      innerEnd: snap.end,
      group: enclosing,
      ...(parent ? { parent } : {})
    }
    // 태그로 넓혔더니 묶음 전부 — 묶음 자체를 한 단계
    if (snap.start === whole.start && snap.end === whole.end) return { kind: 'numeric', ...base }
    const before = text.slice(enclosing.innerStart, snap.start)
    const after = text.slice(snap.end, enclosing.innerEnd)
    if (!balanced(before) || !balanced(after) || !balanced(text.slice(snap.start, snap.end))) return mixed(s, e)
    return { kind: 'group', ...base }
  }
  return { kind: null, value: 0, weight: 1, outerStart: s, outerEnd: e, innerStart: s, innerEnd: e }
}

/** 수치 가중치 한 단계 (같으면 더 바꿀 수 없다) */
function stepWeight(current: number, dir: 1 | -1): number {
  let next = Math.round((current + dir * STEP) * 100) / 100
  if (current > 0) next = Math.max(MIN_WEIGHT, next)
  return Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, next))
}

/** 고른 글자를 한 단계 강조(dir 1)하거나 약화(dir -1)한다. 고른 글자가 없거나 더 바꿀 수 없으면 null */
export function adjustEmphasis(text: string, start: number, end: number, dir: 1 | -1): EmphasisResult | null {
  const info = detectEmphasis(text, start, end)
  if (!info || info.kind === 'mixed') return null
  const content = text.slice(info.innerStart, info.innerEnd)
  const head = text.slice(0, info.outerStart)
  const tail = text.slice(info.outerEnd)
  const build = (open: string, close: string, weight: number): EmphasisResult => ({
    text: head + open + content + close + tail,
    start: head.length + open.length,
    end: head.length + open.length + content.length,
    weight
  })

  if (info.kind === 'brace' || info.kind === 'bracket') {
    // {} 는 강조할수록 한 겹 더, [] 는 강조하면 한 겹 벗긴다 (약화는 반대). 다 벗기면 그냥 글자
    const sign = info.kind === 'brace' ? 1 : -1
    const layers = info.value + sign * dir
    const [open, close] = PAIRS[info.kind]
    return build(open.repeat(layers), close.repeat(layers), Math.pow(BRACE_STEP, sign * layers) * (info.group?.value ?? 1))
  }

  const current = info.kind ? info.value : 1
  const next = stepWeight(current, dir)
  if (next === current) return null
  // 바깥 묶음 안에서 1로 벗기면 바깥 가중치가 된다 — 그때는 1::글자:: 로 둔다
  const unwrap = next === 1 && !info.parent

  if (info.kind === 'group') {
    // `N::앞::, 새::고른 것::, N::뒤::` — 앞뒤에 남은 태그는 원래 묶음의 가중치 그대로
    const g = info.group!
    const opener = text.slice(g.outerStart, g.innerStart)
    const closer = text.slice(g.innerEnd, g.outerEnd)
    const beforeRaw = text.slice(g.innerStart, info.innerStart)
    const sepBefore = /[\s,]*$/.exec(beforeRaw)![0]
    const before = beforeRaw.slice(0, beforeRaw.length - sepBefore.length)
    const afterRaw = text.slice(info.innerEnd, g.innerEnd)
    const sepAfter = /^[\s,]*/.exec(afterRaw)![0]
    const after = afterRaw.slice(sepAfter.length)
    const lead = text.slice(0, g.outerStart) + (before.trim() ? `${opener}${before}${closerAfter(before)}${sepBefore}` : '')
    const open = unwrap ? '' : `${formatWeight(next)}::`
    const close = unwrap ? '' : closerAfter(content)
    const rest = (after.trim() ? `${sepAfter}${opener}${after}${closer}` : '') + text.slice(g.outerEnd)
    return {
      text: lead + open + content + close + rest,
      start: lead.length + open.length,
      end: lead.length + open.length + content.length,
      weight: next
    }
  }

  if (unwrap) return build('', '', 1)
  if (info.kind === 'numeric') {
    // 감싼 안쪽의 공백(`1.2:: 글자 ::`)과 닫는 `::`(닫지 않았으면 없음)는 그대로 둔다
    const g = info.group!
    return build(`${formatWeight(next)}::${text.slice(g.innerStart, info.innerStart)}`, text.slice(info.innerEnd, g.outerEnd), next)
  }
  return build(`${formatWeight(next)}::`, closerAfter(content), next)
}

/** 강조·약화 단추가 다룰 글자와 지금 가중치 (start·end는 adjustEmphasis에 그대로 넘긴다) */
export interface WeighTarget {
  start: number
  end: number
  info: EmphasisInfo
}

/** 다룰 글자는 있는데 강조·약화할 수 없는 까닭 — 단추 대신 짧게 보인다 */
export const WEIGH_REASON = {
  mixed: '가중치 묶음(::) 경계에 걸쳐 있음',
  comment: '주석 줄은 강조 안 됨',
  off: '꺼 둔 곳은 강조 안 됨'
} as const

/** pos가 있는 줄 */
const lineAt = (text: string, pos: number): string => {
  const start = text.lastIndexOf('\n', pos - 1) + 1
  const nl = text.indexOf('\n', pos)
  return text.slice(start, nl < 0 ? text.length : nl)
}
const onHashLine = (text: string, pos: number): boolean => lineAt(text, pos).trimStart().startsWith('#')

/** 커서가 쉼표 뒤 빈자리(`smile, |`)에 있으면 그 쉼표 앞 태그 — 태그를 치거나 자동완성으로 고른 직후 */
function tagBeforeGap(text: string, caret: number): { start: number; end: number } | null {
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1
  const gap = /,[ \t]*$/.exec(text.slice(lineStart, caret))
  return gap ? tagAt(text, lineStart + gap.index) : null
}

/**
 * 강조·약화 단추가 다룰 글자 — 고른 범위, 고른 것이 없으면 커서가 있는 태그 (끄기와 같은 태그: 쉼표 칸에서 칸 밖과 짝을 이루는 묶음 문법을 뺀 것 — `;)`의 `)`는 태그 글자).
 * 커서가 쉼표 뒤 빈자리면 그 앞 태그 (`smile, |` → smile — 치는 동안 단추가 깜박이지 않게).
 * 할 수 없으면 { reason }, 다룰 것이 없으면(빈 칸, 꺼 둔 태그 위) null.
 * 고른 범위가 한 묶음의 `N::`·`::`에만 걸쳤으면(`smile::`, `1.1`) 그 묶음 전체로 본다
 */
export function weighTarget(text: string, selStart: number, selEnd: number): WeighTarget | { reason: string } | null {
  const a = Math.min(selStart, selEnd)
  const b = Math.max(selStart, selEnd)
  const off = disabledSpans(text)
  let range: { start: number; end: number } | null
  if (a === b) {
    // 주석 줄에 둔 커서 (글자가 있는 줄만 — 막 친 "#" 하나에는 알리지 않는다)
    if (onHashLine(text, a)) return lineAt(text, a).trim().length > 1 ? { reason: WEIGH_REASON.comment } : null
    range = tagAt(text, a) ?? tagBeforeGap(text, a)
    // 꺼 둔 태그 위의 커서는 "켜기"와 "꺼짐 N"이 이미 알려 준다
    if (!range || off.some((s) => s.start < range!.end && range!.start < s.end)) return null
  } else {
    range = trimSelection(text, a, b)
    if (!range) return null
    if (onHashLine(text, range.start) || onHashLine(text, range.end)) return { reason: WEIGH_REASON.comment }
    if (off.some((s) => s.start < range!.end && range!.start < s.end)) return { reason: WEIGH_REASON.off }
  }
  let info = detectEmphasis(text, range.start, range.end)
  if (!info) return null
  if (info.kind === 'mixed') {
    const { start: s, end: e } = range
    const g = numericGroups(text)
      .filter((x) => x.outerStart <= s && e <= x.outerEnd && (s < x.innerStart || e > x.innerEnd))
      .sort((x, y) => y.outerStart - x.outerStart)[0]
    const whole = g && detectEmphasis(text, g.outerStart, g.outerEnd)
    if (!g || !whole || whole.kind === 'mixed') return { reason: WEIGH_REASON.mixed }
    range = { start: g.outerStart, end: g.outerEnd }
    info = whole
  }
  return { start: range.start, end: range.end, info }
}
