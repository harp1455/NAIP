/**
 * 고른 글자의 강조·약화 (프롬프트 에디터의 "강조 / 약화" 단추).
 * - 가중치가 없는 글자는 수치 가중치로 감싼다: 강조 `1.1::글자::`, 약화 `0.9::글자::` (V4 이상 — NAIP의 모든 모델이 받는다)
 * - 이미 `N::글자::` 이면 N을 0.1씩 올리고 내린다. 1이 되면 감싼 것을 벗긴다
 * - 이미 `{글자}` / `[글자]` 이면 (NAIS3·예전 프롬프트) 그 방식 그대로 한 겹 더하거나 벗긴다 (겹당 ×1.05 / ÷1.05)
 * 고른 범위 앞뒤의 공백·쉼표는 빼고 감싼다. 결과의 start·end는 감싼 안쪽 글자 — 다시 누르면 같은 글자가 한 단계 더 바뀐다
 */

export interface EmphasisResult {
  text: string
  /** 바뀐 뒤 고를 범위 (감싼 안쪽 글자) */
  start: number
  end: number
  /** 바뀐 뒤 그 글자의 가중치 (1 = 보통) */
  weight: number
}

/** 고른 글자를 감싼 가중치 — 수치(numeric) 또는 괄호 겹(brace: {}, bracket: []), 없으면 null */
export interface EmphasisInfo {
  kind: 'numeric' | 'brace' | 'bracket' | null
  /** 수치 가중치 또는 괄호 겹 수 (감싼 것이 없으면 0) */
  value: number
  /** 그 글자의 가중치 (1 = 보통) */
  weight: number
  /** 감싼 것까지 포함한 범위 */
  outerStart: number
  outerEnd: number
  /** 안쪽 글자 범위 */
  innerStart: number
  innerEnd: number
}

const STEP = 0.1
const BRACE_STEP = 1.05
/** 강조였던 글자는 약화해도 이 아래로 내리지 않는다 (0은 글자를 없애는 것과 같다) */
const MIN_WEIGHT = 0.1
const MAX_WEIGHT = 5
const NUMBER = '-?\\d+(?:\\.\\d+)?'
/** 바로 앞이 `N::` (그 앞이 글자·숫자·점이면 다른 단어의 일부로 본다) */
const OPEN_BEFORE = new RegExp(`(?<![\\w.])(${NUMBER})::(\\s*)$`)
const WRAPPED = new RegExp(`^(${NUMBER})::([\\s\\S]*?)(\\s*)::$`)
const PAIRS = { brace: ['{', '}'], bracket: ['[', ']'] } as const
type BraceKind = keyof typeof PAIRS

/** 앞뒤 공백·쉼표를 뺀 범위 (없으면 null) */
export function trimSelection(text: string, start: number, end: number): { start: number; end: number } | null {
  let s = Math.max(0, Math.min(start, end))
  let e = Math.min(text.length, Math.max(start, end))
  while (s < e && /[\s,]/.test(text[s])) s++
  while (e > s && /[\s,]/.test(text[e - 1])) e--
  return s < e ? { start: s, end: e } : null
}

/** 괄호가 짝이 맞는지 ({a} {b} 같은 것을 한 겹으로 잘못 벗기지 않게) */
function balanced(text: string): boolean {
  let brace = 0
  let bracket = 0
  for (const ch of text) {
    if (ch === '{') brace++
    else if (ch === '}' && --brace < 0) return false
    else if (ch === '[') bracket++
    else if (ch === ']' && --bracket < 0) return false
  }
  return brace === 0 && bracket === 0
}

/** 1.1 / 0.95 / 2 — 소수 둘째 자리까지, 뒤의 0은 뺀다 */
export function formatWeight(w: number): string {
  return String(Math.round(w * 100) / 100)
}

/** 고른 범위(앞뒤 공백·쉼표 제외)가 지금 어떤 가중치로 감싸여 있는지. 고른 글자가 없으면 null */
export function detectEmphasis(text: string, start: number, end: number): EmphasisInfo | null {
  const sel = trimSelection(text, start, end)
  if (!sel) return null
  const { start: s, end: e } = sel
  const chosen = text.slice(s, e)

  // 1) 고른 것이 `N::글자::` 통째
  const whole = WRAPPED.exec(chosen)
  if (whole && !whole[2].includes('::') && whole[2].trim()) {
    const value = Number(whole[1])
    const innerStart = s + whole[1].length + 2
    return { kind: 'numeric', value, weight: value, outerStart: s, outerEnd: e, innerStart, innerEnd: innerStart + whole[2].length }
  }
  // 2) 고른 글자 바로 앞뒤가 `N::` … `::`
  const before = OPEN_BEFORE.exec(text.slice(0, s))
  const after = /^\s*::/.exec(text.slice(e))
  if (before && after && !chosen.includes('::')) {
    const value = Number(before[1])
    return { kind: 'numeric', value, weight: value, outerStart: s - before[0].length, outerEnd: e + after[0].length, innerStart: s, innerEnd: e }
  }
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
  if (!kind || !layers) return { kind: null, value: 0, weight: 1, outerStart: s, outerEnd: e, innerStart: s, innerEnd: e }
  return {
    kind,
    value: layers,
    weight: Math.pow(BRACE_STEP, kind === 'brace' ? layers : -layers),
    outerStart,
    outerEnd,
    innerStart,
    innerEnd
  }
}

/** 고른 글자를 한 단계 강조(dir 1)하거나 약화(dir -1)한다. 고른 글자가 없거나 더 바꿀 수 없으면 null */
export function adjustEmphasis(text: string, start: number, end: number, dir: 1 | -1): EmphasisResult | null {
  const info = detectEmphasis(text, start, end)
  if (!info) return null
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
    return build(open.repeat(layers), close.repeat(layers), Math.pow(BRACE_STEP, sign * layers))
  }

  const current = info.kind === 'numeric' ? info.value : 1
  let next = Math.round((current + dir * STEP) * 100) / 100
  if (current > 0) next = Math.max(MIN_WEIGHT, next)
  next = Math.max(-MAX_WEIGHT, Math.min(MAX_WEIGHT, next))
  if (next === current) return null
  if (next === 1) return build('', '', 1)
  // 감싼 안쪽의 공백(`1.2:: 글자 ::`)은 그대로 둔다
  const wrapper = info.kind === 'numeric'
  const openSpace = wrapper ? (/::(\s*)$/.exec(text.slice(info.outerStart, info.innerStart))?.[1] ?? '') : ''
  const close = wrapper ? (/\s*::$/.exec(text.slice(info.innerEnd, info.outerEnd))?.[0] ?? '::') : '::'
  return build(`${formatWeight(next)}::${openSpace}`, close, next)
}
