/**
 * 꺼 둔 프롬프트 — `/* … *\/` 로 감싼 글자는 보내지 않는다 (지우지 않고 잠깐 빼 두기).
 *
 * - NovelAI 문법(1.2::…::, {}, [], |, <조각>, # 줄 주석)과 겹치지 않는 표시라 손으로 쳐도 된다.
 * - 여러 줄에 걸쳐도 된다. 겹쳐 쓰지 않는다: 처음 나온 `*\/`에서 닫힌다 (`/* a /* b *\/ c *\/` → ` c *\/`는 글자로 남음).
 * - 닫히지 않은 `/*`는 그냥 글자로 둔다 (치는 도중 뒤가 통째로 사라지지 않게).
 * - `#` 주석 줄을 먼저 뺀 뒤에 찾는다 — 주석 줄 안의 `/*`·`*\/`는 표시로 보지 않는다.
 * - 뺀 자리의 쉼표·빈칸은 정리한다: "a, /*b*\/, c" → "a, c", "a, /*b*\/" → "a", "/*a*\/, b" → "b".
 */

export interface Span {
  start: number
  end: number
}

const OPEN = '/*'
const CLOSE = '*/'

const isHashLine = (line: string): boolean => line.trimStart().startsWith('#')

/** 꺼 둔 구간들 (원문 위치, 표시 `/*`·`*\/` 포함). # 주석 줄은 건너뛰고 찾는다 */
export function disabledSpans(text: string): Span[] {
  if (!text.includes(OPEN)) return []
  // # 줄을 뺀 글과, 그 글의 위치 → 원문 위치
  let kept = ''
  const map: number[] = []
  let offset = 0
  for (const line of text.split('\n')) {
    if (!isHashLine(line)) {
      for (let i = 0; i <= line.length; i++) map.push(offset + i)
      kept += line + '\n'
    }
    offset += line.length + 1
  }
  const spans: Span[] = []
  let from = 0
  for (;;) {
    const s = kept.indexOf(OPEN, from)
    if (s < 0) break
    const e = kept.indexOf(CLOSE, s + OPEN.length)
    if (e < 0) break
    spans.push({ start: map[s], end: map[e + CLOSE.length - 1] + 1 })
    from = e + CLOSE.length
  }
  return spans
}

/** 꺼 둔 구간 하나를 빼고 양쪽 쉼표·빈칸을 정리해 잇는다 */
function joinAround(left: string, right: string): string {
  const lt = left.replace(/[ \t]+$/, '')
  const rt = right.replace(/^[ \t]+/, '')
  if (lt === '') return right.replace(/^\s*,?\s*/, '')
  if (rt === '') return left.replace(/[\s,]+$/, '')
  // 줄 끝의 마지막 태그를 껐을 때: "a, /*b*/\nc" → "a\nc"
  if (rt.startsWith('\n')) return left.replace(/[ \t,]+$/, '') + rt
  const leftSep = lt.endsWith(',') || lt.endsWith('\n')
  // 묶음 문법 안쪽 끝: "1.2::a, /*b*/::" → "1.2::a::", "{/*a*/, b}" → "{b}"
  if (lt.endsWith(',') && /^(::|[}\]|])/.test(rt)) return lt.slice(0, -1).replace(/[ \t]+$/, '') + rt
  if (rt.startsWith(',') && /(::|[{[|])$/.test(lt)) return lt + rt.slice(1).replace(/^[ \t]+/, '')
  if (rt.startsWith(',')) {
    // 뒤 쉼표 다음이 끝·줄바꿈이면 쉼표째 뺀다: "a, /*b*/," → "a", "a, /*b*/,\nc" → "a\nc"
    const rest = rt.slice(1).replace(/^[ \t]+/, '')
    if (rest === '' || rest.startsWith('\n')) return (lt.endsWith('\n') ? lt : left.replace(/[ \t,]+$/, '')) + rest
    // "a, /*b*/, c" → "a, c" / "a /*b*/, c" → "a, c"
    return leftSep ? (lt.endsWith('\n') ? lt : left) + rt.slice(1).replace(/^[ \t]+/, '') : lt + rt
  }
  if (lt.endsWith('\n')) return lt + rt
  // "red /*big*/ hat" → "red hat"
  if (left !== lt && right !== rt) return left + rt
  return left + right
}

/** 꺼 둔 구간을 뺀 글 (# 줄은 그대로 — removeComments가 먼저 뺀다) */
export function stripDisabled(text: string): string {
  let out = text
  // 빼고 나서 새로 맞붙은 표시("//* x */* y */")까지 — 바뀌지 않을 때까지
  for (let guard = 0; guard < 50; guard++) {
    const spans = disabledSpans(out)
    if (!spans.length) break
    out = rejoin(out, spans)
  }
  return out
}

/**
 * 줄 단위로 읽는 여러 줄 붙여넣기(항목·값)용 — 줄 전체를 끈 것(또는 줄을 넘는 꺼 둔 구간)만 빼고,
 * 한 줄 안의 꺼 둔 태그는 표시째 남긴다 (보낼 때 removeComments가 뺀다)
 */
export function dropDisabledLines(text: string): string {
  const spans = disabledSpans(text).filter((s) => {
    if (text.slice(s.start, s.end).includes('\n')) return true
    const lineStart = text.lastIndexOf('\n', s.start - 1) + 1
    const nl = text.indexOf('\n', s.end)
    const after = text.slice(s.end, nl < 0 ? text.length : nl)
    return !text.slice(lineStart, s.start).trim() && !after.replace(/[\s,]/g, '')
  })
  return spans.length ? rejoin(text, spans) : text
}

/** spans를 빼며 joinAround로 잇는다 */
function rejoin(text: string, spans: Span[]): string {
  // 뒤에서부터 빼면 앞쪽 위치가 그대로다
  let out = text
  for (let i = spans.length - 1; i >= 0; i--) {
    out = joinAround(out.slice(0, spans[i].start), out.slice(spans[i].end))
  }
  return out
}

export interface ToggleResult {
  text: string
  start: number
  end: number
  /** true면 껐다, false면 켰다 */
  disabled: boolean
}

/** 커서가 있는 쉼표 칸(태그 하나) — 앞뒤 빈칸 뺀 위치. 없으면 null */
function tagAt(text: string, caret: number): Span | null {
  const lineStart = text.lastIndexOf('\n', caret - 1) + 1
  const nl = text.indexOf('\n', caret)
  const lineEnd = nl < 0 ? text.length : nl
  if (isHashLine(text.slice(lineStart, lineEnd))) return null
  let start = text.lastIndexOf(',', caret - 1) + 1
  if (start < lineStart) start = lineStart
  let end = text.indexOf(',', caret)
  if (end < 0 || end > lineEnd) end = lineEnd
  while (start < end && /\s/.test(text[start])) start++
  while (end > start && /\s/.test(text[end - 1])) end--
  return end > start ? { start, end } : null
}

/**
 * 끄기·켜기 한 번 — 고른 범위나 커서가 꺼 둔 구간에 닿아 있으면 그 표시를 걷어 켜고,
 * 아니면 고른 글자(없으면 커서 아래 태그)를 `/*…*\/`로 감싸 끈다. 할 것이 없으면 null
 */
export function toggleDisabled(text: string, selStart: number, selEnd: number): ToggleResult | null {
  const a = Math.min(selStart, selEnd)
  const b = Math.max(selStart, selEnd)
  const hit = disabledSpans(text).filter((s) => (a === b ? s.start <= a && a <= s.end : s.start < b && a < s.end))
  if (hit.length) {
    let out = text
    for (let i = hit.length - 1; i >= 0; i--) {
      const s = hit[i]
      out = out.slice(0, s.start) + out.slice(s.start + OPEN.length, s.end - CLOSE.length) + out.slice(s.end)
    }
    const first = hit[0]
    const lastHit = hit[hit.length - 1]
    const removedBefore = (pos: number): number =>
      hit.reduce((n, s) => n + (s.end <= pos ? OPEN.length + CLOSE.length : s.start < pos ? OPEN.length : 0), 0)
    return {
      text: out,
      start: first.start,
      end: lastHit.end - removedBefore(lastHit.end),
      disabled: false
    }
  }
  const range = a === b ? tagAt(text, a) : { start: a, end: b }
  if (!range) return null
  const inner = text.slice(range.start, range.end)
  if (!inner.trim() || inner.includes(CLOSE)) return null
  return {
    text: text.slice(0, range.start) + OPEN + inner + CLOSE + text.slice(range.end),
    start: range.start,
    end: range.end + OPEN.length + CLOSE.length,
    disabled: true
  }
}

/** 꺼 둔 것을 모두 켠다 (표시만 걷는다) */
export function enableAll(text: string): string {
  const spans = disabledSpans(text)
  let out = text
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i]
    out = out.slice(0, s.start) + out.slice(s.start + OPEN.length, s.end - CLOSE.length) + out.slice(s.end)
  }
  return out
}
