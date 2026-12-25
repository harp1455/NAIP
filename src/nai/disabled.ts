/**
 * 꺼 둔 프롬프트 — `/* … *\/` 로 감싼 글자는 보내지 않는다 (지우지 않고 잠깐 빼 두기).
 *
 * - NovelAI 문법(1.2::…::, {}, [], |, <조각>, # 줄 주석)과 겹치지 않는 표시라 손으로 쳐도 된다.
 * - 여러 줄에 걸쳐도 된다. 겹쳐 쓰지 않는다: 처음 나온 `*\/`에서 닫힌다 (`/* a /* b *\/ c *\/` → ` c *\/`는 글자로 남음).
 * - 닫히지 않은 `/*`는 그냥 글자로 둔다 (치는 도중 뒤가 통째로 사라지지 않게).
 * - `#` 주석 줄을 먼저 뺀 뒤에 찾는다 — 주석 줄 안의 `/*`·`*\/`는 표시로 보지 않는다.
 * - 뺀 자리의 쉼표·빈칸은 정리한다: "a, /*b*\/, c" → "a, c", "a, /*b*\/" → "a", "/*a*\/, b" → "b".
 *   줄 끝 쉼표는 남긴다: "a, /*b*\/,\nc" → "a,\nc". 비게 된 묶음 문법도 함께 뺀다: "a, {/*b*\/}, c" → "a, c".
 * - 편집기는 이 정리로 함께 빠지는 쉼표·빈칸까지 꺼진 것으로 칠한다 (offRanges) — 남은 것처럼 보이지 않게.
 */

export interface Span {
  start: number
  end: number
}

const OPEN = '/*'
const CLOSE = '*/'

const isHashLine = (line: string): boolean => line.trimStart().startsWith('#')

/** pos가 # 주석 줄 안인지 */
function onHashLine(text: string, pos: number): boolean {
  const start = text.lastIndexOf('\n', pos - 1) + 1
  const nl = text.indexOf('\n', pos)
  return isHashLine(text.slice(start, nl < 0 ? text.length : nl))
}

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

/** 바로 붙은 빈 묶음 — 왼쪽 끝의 여는 문법과 오른쪽 처음의 닫는 문법 (`{`+`}`, `[`+`]`, `(`+`)`, `N::`+`::`) */
function emptyPair(lt: string, rt: string): [number, number] | null {
  const open = lt[lt.length - 1]
  const close = { '{': '}', '[': ']', '(': ')' }[open as '{' | '[' | '(']
  if (close && rt.startsWith(close)) return [1, 1]
  const weight = /(?:^|[^\w.])(-?\d+(?:\.\d+)?::)$/.exec(lt)
  if (weight && rt.startsWith('::')) return [weight[1].length, 2]
  return null
}

/**
 * 꺼 둔 구간 하나를 빼고 양쪽 쉼표·빈칸을 정리해 잇는다 — [left의 앞부분, right의 뒷부분].
 * 글자를 지우기만 하고 넣지 않는다 (편집기가 지워지는 글자를 그대로 칠할 수 있게)
 */
function joinParts(left: string, right: string): [string, string] {
  const lt = left.replace(/[ \t]+$/, '')
  const rt = right.replace(/^[ \t]+/, '')
  // 감싼 것이 통째로 꺼져 빈 묶음이 남으면 묶음째 뺀다: "a, {/*b*/}, c" → "a, c", "1.2::/*b*/::" → ""
  const pair = emptyPair(lt, rt)
  if (pair) return joinParts(lt.slice(0, lt.length - pair[0]), rt.slice(pair[1]))
  if (lt === '') return ['', right.replace(/^\s*,?\s*/, '')]
  if (rt === '') return [left.replace(/[\s,]+$/, ''), '']
  // 줄 끝의 마지막 태그를 껐을 때: "a, /*b*/\nc" → "a\nc"
  if (rt.startsWith('\n')) return [left.replace(/[ \t,]+$/, ''), rt]
  const leftSep = lt.endsWith(',') || lt.endsWith('\n')
  // 묶음 문법 안쪽 끝: "1.2::a, /*b*/::" → "1.2::a::", "{/*a*/, b}" → "{b}", "(/*a*/, b/c)" → "(b/c)"
  if (lt.endsWith(',') && /^(::|[}\])|])/.test(rt)) return [lt.slice(0, -1).replace(/[ \t]+$/, ''), rt]
  if (rt.startsWith(',') && /(::|[{[(|])$/.test(lt)) return [lt, rt.slice(1).replace(/^[ \t]+/, '')]
  if (rt.startsWith(',')) {
    const rest = rt.slice(1).replace(/^[ \t]+/, '')
    // 뒤 쉼표 다음이 끝이면 쉼표째 뺀다: "a, /*b*/," → "a"
    if (rest === '') return [lt.endsWith('\n') ? lt : left.replace(/[ \t,]+$/, ''), '']
    // 줄 끝이면 줄 끝 쉼표는 남긴다 (다음 줄과 나누는 쉼표): "a, /*b*/,\nc" → "a,\nc", "a,\n/*b*/,\nc" → "a,\n\nc"
    if (rest.startsWith('\n')) return lt.endsWith('\n') ? [lt, rest] : [lt.endsWith(',') ? left.replace(/[ \t,]+$/, '') : lt, rt]
    // "a, /*b*/, c" → "a, c" / "a /*b*/, c" → "a, c"
    return leftSep ? [lt.endsWith('\n') ? lt : left, rt.slice(1).replace(/^[ \t]+/, '')] : [lt, rt]
  }
  if (lt.endsWith('\n')) return [lt, rt]
  // "red /*big*/ hat" → "red hat"
  if (left !== lt && right !== rt) return [left, rt]
  return [left, right]
}

/** 꺼 둔 구간을 뺀 글 (# 줄은 그대로 — removeComments가 먼저 뺀다) */
export function stripDisabled(text: string, keep?: number[]): string {
  let out = text
  // 빼고 나서 새로 맞붙은 표시("//* x */* y */")까지 — 바뀌지 않을 때까지
  for (let guard = 0; guard < 50; guard++) {
    const spans = disabledSpans(out)
    if (!spans.length) break
    out = rejoin(out, spans, keep)
  }
  return out
}

/**
 * 보낼 때 빠지는 곳 (원문 위치) — 꺼 둔 구간과, 그것을 빼며 함께 정리되는 쉼표·빈칸·빈 묶음까지.
 * removeComments와 같게 # 줄을 먼저 빼고 계산한다 (# 줄 자체는 넣지 않는다 — 주석으로 따로 칠한다)
 */
export function offRanges(text: string): Span[] {
  if (!text.includes(OPEN)) return []
  // # 줄을 뺀 글과 그 글자들의 원문 위치 (줄 사이 줄바꿈은 앞 줄 끝의 줄바꿈)
  let src = ''
  const map: number[] = []
  let offset = 0
  let prevEnd = -1
  for (const line of text.split('\n')) {
    if (!isHashLine(line)) {
      if (prevEnd >= 0) {
        src += '\n'
        map.push(prevEnd)
      }
      src += line
      for (let i = 0; i < line.length; i++) map.push(offset + i)
      prevEnd = offset + line.length
    }
    offset += line.length + 1
  }
  const keep = map.slice()
  stripDisabled(src, keep)
  const kept = new Uint8Array(text.length)
  for (const i of keep) kept[i] = 1
  const out: Span[] = []
  for (const i of map) {
    if (kept[i]) continue
    const last = out[out.length - 1]
    if (last && last.end === i) last.end = i + 1
    else out.push({ start: i, end: i + 1 })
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

/** spans를 빼며 joinParts로 잇는다. keep(글자마다 원문 위치)을 주면 남은 글자의 것만 남긴다 */
function rejoin(text: string, spans: Span[], keep?: number[]): string {
  // 뒤에서부터 빼면 앞쪽 위치가 그대로다
  let out = text
  for (let i = spans.length - 1; i >= 0; i--) {
    const [l, r] = joinParts(out.slice(0, spans[i].start), out.slice(spans[i].end))
    keep?.splice(l.length, out.length - l.length - r.length)
    out = l + r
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

interface Mark {
  at: number
  len: number
  /** 여는 것과 닫는 것의 짝 — '{' '[' '(' 'n'(N::) */
  type: string
}
const CLOSERS: Record<string, string> = { '}': '{', ']': '[', ')': '(' }

/**
 * [start, end) 안에서 짝이 없는 묶음 문법 — 여는 것(`N::` `{` `[` `(`)과 닫는 것(`::` `}` `]` `)`).
 * 가중치 하이라이트·강조와 같이 `::`는 가장 안쪽 숫자 묶음을 닫는다
 */
function unpaired(text: string, start: number, end: number): { open: Mark[]; close: Mark[] } {
  const stack: Mark[] = []
  const close: Mark[] = []
  let i = start
  while (i < end) {
    const ch = text[i]
    const weight = /[\w.]/.test(text[i - 1] ?? '') ? null : /^-?\d+(?:\.\d+)?::/.exec(text.slice(i, Math.min(end, i + 24)))
    if (weight) {
      stack.push({ at: i, len: weight[0].length, type: 'n' })
      i += weight[0].length
    } else if (text.startsWith('::', i) && i + 2 <= end) {
      const n = stack.map((m) => m.type).lastIndexOf('n')
      if (n >= 0) stack.splice(n)
      else close.push({ at: i, len: 2, type: 'n' })
      i += 2
    } else if (ch === '{' || ch === '[' || ch === '(') {
      stack.push({ at: i, len: 1, type: ch })
      i++
    } else if (CLOSERS[ch]) {
      const n = stack.map((m) => m.type).lastIndexOf(CLOSERS[ch])
      if (n >= 0) stack.splice(n)
      else close.push({ at: i, len: 1, type: CLOSERS[ch] })
      i++
    } else i++
  }
  return { open: stack, close }
}

/**
 * 범위 앞뒤의 짝 없는 묶음 문법(앞의 `N::` `{` `[` `(`, 뒤의 `::` `}` `]` `)`)을 뺀다 —
 * 감싸 끄면 묶음이 닫히지 않거나("1.2::a, /*b::*\/" → 뒤가 모두 1.2배) 엉뚱하게 닫힌다. 남는 것이 없으면 null
 */
export function withoutUnpairedSyntax(text: string, start: number, end: number): Span | null {
  const { open, close } = unpaired(text, start, end)
  let s = start
  let e = end
  for (;;) {
    let t = s
    while (t < e && /\s/.test(text[t])) t++
    const m = open.find((x) => x.at === t)
    if (!m) break
    s = t + m.len
  }
  for (;;) {
    let t = e
    while (t > s && /\s/.test(text[t - 1])) t--
    const m = close.find((x) => x.at + x.len === t)
    if (!m) break
    e = t - m.len
  }
  if (s !== start) while (s < e && /\s/.test(text[s])) s++
  if (e !== end) while (e > s && /\s/.test(text[e - 1])) e--
  return s < e ? { start: s, end: e } : null
}

/**
 * 커서가 있는 쉼표 칸(태그 하나) — 앞뒤 빈칸과 짝 없는 묶음 문법을 뺀 위치. # 줄이거나 빈 칸이면 null.
 * 쉼표 바로 뒤의 커서는 뒤 태그, 쉼표 바로 앞의 커서는 앞 태그
 */
export function tagAt(text: string, caret: number): Span | null {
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
  return end > start ? withoutUnpairedSyntax(text, start, end) : null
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
  // 고른 범위도 앞뒤의 짝 없는 묶음 문법은 빼고 감싼다 ("1.2::a, b::"의 "b::"를 골라도 "b"만)
  const range = a === b ? tagAt(text, a) : withoutUnpairedSyntax(text, a, b)
  if (!range) return null
  // 표시가 # 줄에 들어가면 표시로 읽지 않아 다시 켤 수 없다 (# 줄은 이미 보내지 않는다)
  if (onHashLine(text, range.start) || onHashLine(text, range.end)) return null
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
