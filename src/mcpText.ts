/** 승인 창 요약에 쓰는 글 비교 */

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
  if (!p && !s) return `${span(before) || '(빈 칸)'} → ${span(after) || '(빈 칸)'}`
  const head = p > CONTEXT ? '…' + cut(before, p - CONTEXT, p) : before.slice(0, p)
  const tail = s > CONTEXT ? cut(before, end(s), end(s) + CONTEXT) + '…' : before.slice(end(s))
  const side = (x: string): string => `${head}「${span(x.slice(p, x.length - s))}」${tail}`
  return `${side(before)} → ${side(after)}`
}
