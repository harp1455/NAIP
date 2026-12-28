/** 승인 창 요약에 쓰는 글 비교 */
import { removeComments } from './nai/presets'

/** 두 쪽이 다 이 길이 이하면 그대로 보인다 */
const FULL = 120
/** 바뀐 곳 앞뒤로 함께 보일 같은 글 */
const CONTEXT = 40
/** 바뀐 곳을 태그 경계까지 넓힐 때 더 보는 글자 수 */
const SNAP = 40
/** 바뀐 곳 한쪽이 이보다 길면 앞뒤만 보이고 줄인 글자 수를 적는다 */
const SPAN_MAX = 4000

const isSep = (c: string | undefined): boolean => c === undefined || /[\s,|]/.test(c)
const isHigh = (x: string, i: number): boolean => i >= 0 && i < x.length && (x.charCodeAt(i) & 0xfc00) === 0xd800
const isLow = (x: string, i: number): boolean => i >= 0 && i < x.length && (x.charCodeAt(i) & 0xfc00) === 0xdc00

/** x.slice(from, to) — 서로게이트 쌍을 반으로 자르지 않게 안쪽으로 맞춘다 */
function cut(x: string, from: number, to = x.length): string {
  if (isLow(x, from)) from++
  if (isHigh(x, to - 1)) to--
  return x.slice(from, Math.max(from, to))
}

function span(x: string): string {
  if (!x) return ''
  if (x.length <= SPAN_MAX) return x
  const half = SPAN_MAX / 2
  return `${cut(x, 0, half)}…(${x.length - SPAN_MAX}자 생략)…${cut(x, x.length - half)}`
}

/**
 * "이전 → 이후" 한 줄. 짧으면 두 쪽 그대로, 길면 같은 앞뒤를 줄이고 바뀐 곳을 「」로 둘러 그 둘레와 함께 보인다
 * (긴 프롬프트 끝에 붙인 태그도 보이게). 바뀐 곳은 태그·단어 경계까지 넓힌다
 */
export function textChange(before: string, after: string): string {
  if (before.length <= FULL && after.length <= FULL) return `${before || '(빈 칸)'} → ${after || '(빈 칸)'}`
  const min = Math.min(before.length, after.length)
  let p = 0
  while (p < min && before[p] === after[p]) p++
  let s = 0
  while (s < min && before[before.length - 1 - s] === after[after.length - 1 - s]) s++
  // 넣기·지우기만이면 앞과 뒤가 겹친다 — 더 긴 같은 쪽을 살린다 (앞 태그를 지운 것이 「tag000, 」 → 「」로 보이게)
  if (p + s > min) {
    if (s > p) p = min - s
    else s = min - p
  }
  // 단어 가운데서 갈리면 그 단어 처음부터, 그 단어 끝까지 (smi「le」 대신 「smile」)
  if (!isSep(before[p - 1]) && (!isSep(before[p]) || !isSep(after[p]))) {
    let q = p
    while (q > 0 && p - q < SNAP && !isSep(before[q - 1])) q--
    if (isSep(before[q - 1])) p = q
  }
  const end = (n: number): number => before.length - n
  if (!isSep(before[end(s)]) && (!isSep(before[end(s) - 1]) || !isSep(after[after.length - s - 1]))) {
    let t = s
    while (t > 0 && s - t < SNAP && !isSep(before[end(t)])) t--
    if (isSep(before[end(t)])) s = t
  }
  if (isHigh(before, p - 1)) p--
  if (isLow(before, end(s))) s--
  // 바뀐 곳이 길어 가운데를 줄이면 그 가운데에서 바뀐 태그가 안 보인다 — 보내는 문장으로 견줘 더한·뺀 태그를 따로 적는다
  const elided = before.length - s - p > SPAN_MAX || after.length - s - p > SPAN_MAX
  const hidden = elided ? tagChange(before, after) : ''
  if (!p && !s) return `${span(before) || '(빈 칸)'} → ${span(after) || '(빈 칸)'}${hidden}`
  const head = p > CONTEXT ? '…' + cut(before, p - CONTEXT, p) : before.slice(0, p)
  const tail = s > CONTEXT ? cut(before, end(s), end(s) + CONTEXT) + '…' : before.slice(end(s))
  const side = (x: string): string => `${head}「${span(x.slice(p, x.length - s))}」${tail}`
  return `${side(before)} → ${side(after)}${hidden}`
}

/** 한 목록에 적는 태그 수 */
const TAG_LIST = 40
/** 태그 하나를 보이는 길이 (넘으면 …) */
const TAG_SHOWN = 200
/** 짝이 되는 태그와 이만큼 앞이 같으면 다른 곳부터 보인다 (긴 문장 태그의 뒤를 고친 것이 보이게) */
const TAG_SHARED = 60

/** 태그 둘의 같은 앞 길이 */
function sharedStart(a: string, b: string): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

/** 목록에 보일 태그 — 반대쪽에 앞이 긴 짝이 있으면 다른 곳 조금 앞부터, 길면 줄이고 …를 붙인다 */
function shownTag(t: string, others: readonly string[]): string {
  // 펼쳐 넘기지 않는다 — 앱에서 쓴 긴 프롬프트는 태그가 수십만 개일 수 있다
  let shared = 0
  for (const o of others) {
    shared = Math.max(shared, sharedStart(t, o))
    if (shared === t.length) break
  }
  const from = shared > TAG_SHARED ? shared - 20 : 0
  const body = cut(t, from, from + TAG_SHOWN)
  return `${from ? '…' : ''}${body}${from + TAG_SHOWN < t.length ? '…' : ''}`
}

/**
 * 두 쪽에서 실제로 보내는 태그(주석 줄·끈 부분을 뺀 것, removeComments)를 견준 한 줄 — " · 더한 태그: … · 뺀 태그: …".
 * 같은 태그가 몇 번인지도 센다. 강조 묶음({}·[]·::)은 처음·끝 태그에 괄호가 붙어 보인다
 */
function tagChange(before: string, after: string): string {
  const a = removeComments(before)
  const b = removeComments(after)
  if (a === b) return ' · 보내는 태그는 그대로입니다 (주석·끈 부분만 바뀜)'
  const tags = (x: string): string[] => x.split(/[,\n|]/).map((t) => t.trim()).filter(Boolean)
  const ta = tags(a)
  const tb = tags(b)
  if (ta.length === tb.length && ta.every((t, i) => t === tb[i])) return ' · 태그는 그대로이고 구분 기호·띄어쓰기만 바뀌었습니다'
  const left = new Map<string, number>()
  for (const t of ta) left.set(t, (left.get(t) ?? 0) + 1)
  const added: string[] = []
  for (const t of tb) {
    const n = left.get(t) ?? 0
    if (n) left.set(t, n - 1)
    else added.push(t)
  }
  const removed = [...left].flatMap(([t, n]) => Array<string>(n).fill(t))
  if (!added.length && !removed.length) return ' · 태그 순서만 바뀌었습니다'
  const list = (xs: string[], others: string[]): string =>
    xs
      .slice(0, TAG_LIST)
      .map((t) => shownTag(t, others))
      .join(', ') + (xs.length > TAG_LIST ? ` 외 ${xs.length - TAG_LIST}개` : '')
  const parts = [added.length ? `더한 태그: ${list(added, removed)}` : '', removed.length ? `뺀 태그: ${list(removed, added)}` : '']
  return ` · ${parts.filter(Boolean).join(' · ')}`
}
