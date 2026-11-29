/**
 * 제외 규칙 · 조합별 덮어쓰기 편집 시트의 초안 — 시트의 칸(초안)에서 저장할 규칙을 만들고,
 * 처음 연 것과 달라졌는지(닫을 때 "저장하지 않은 내용" 물을지) 본다. 순수 함수 (화면·저장소와 무관).
 */
import type { ComboOverride, ExclusionRule } from './types'

export interface ExclusionDraft {
  when: Record<string, string[]>
  note: string
}

/**
 * 초안 → 저장할 규칙. prev(고치던 규칙)가 변형 그룹 "조합만"이 만든 규칙(ownerOnly)이면 고른 값을 바꾸지 않았을 때만
 * 그 표시를 둔다 (뒤에 그 캐릭터가 태그를 받으면 앱이 풀 수 있게). 값을 바꿔 저장하면 사용자 규칙이 된다
 */
export function exclusionFromDraft(id: string, d: ExclusionDraft, prev?: ExclusionRule | null): ExclusionRule {
  const when = Object.fromEntries(Object.entries(d.when).filter(([, v]) => v.length))
  const rule: ExclusionRule = { id, when, ...(d.note.trim() ? { note: d.note.trim() } : {}) }
  return prev?.ownerOnly && exclusionShape({ when }) === exclusionShape({ when: prev.when }) ? { ...rule, ownerOnly: prev.ownerOnly } : rule
}

/** 축마다 값 순서와 상관없이 같은지 보려고 정렬한 모양 */
function exclusionShape(r: Pick<ExclusionRule, 'when' | 'note'>): string {
  const when = Object.keys(r.when)
    .filter((a) => r.when[a].length)
    .sort()
    .map((a) => [a, [...r.when[a]].sort()])
  return JSON.stringify([when, r.note?.trim() ?? ''])
}

/** 처음 연 규칙(새 규칙이면 null)에서 바뀐 것이 있나 */
export function exclusionDirty(initial: ExclusionRule | null, d: ExclusionDraft): boolean {
  return exclusionShape(exclusionFromDraft('', d)) !== exclusionShape(initial ?? { when: {} })
}

export interface OverrideDraft {
  match: Record<string, string>
  prompt: string
  negative: string
  characterPrompt: string
  /** "832x1216" 또는 '' (기본 해상도) */
  size: string
  /** 숫자 칸 글 ('' = 기본) */
  count: string
  target: string
}

export function overrideDraftOf(o: ComboOverride | null): OverrideDraft {
  return {
    match: o?.match ?? {},
    prompt: o?.prompt ?? '',
    negative: o?.negative ?? '',
    characterPrompt: o?.characterPrompt ?? '',
    size: o?.width && o?.height ? `${o.width}x${o.height}` : '',
    count: o?.count !== undefined ? String(o.count) : '',
    target: o?.target !== undefined ? String(o.target) : ''
  }
}

export function overrideFromDraft(id: string, d: OverrideDraft): ComboOverride {
  const [w, h] = d.size ? d.size.split('x').map(Number) : []
  return {
    id,
    match: Object.fromEntries(Object.entries(d.match).filter(([, v]) => v)),
    ...(d.prompt.trim() ? { prompt: d.prompt.trim() } : {}),
    ...(d.negative.trim() ? { negative: d.negative.trim() } : {}),
    ...(d.characterPrompt.trim() ? { characterPrompt: d.characterPrompt.trim() } : {}),
    ...(w && h ? { width: w, height: h } : {}),
    ...(d.count && Number(d.count) >= 0 ? { count: Math.floor(Number(d.count)) } : {}),
    ...(d.target && Number(d.target) >= 1 ? { target: Math.floor(Number(d.target)) } : {})
  }
}

function overrideShape(o: ComboOverride): string {
  const { id: _id, match, ...rest } = o
  void _id
  const m = Object.keys(match)
    .filter((a) => match[a])
    .sort()
    .map((a) => [a, match[a]])
  const r = Object.keys(rest)
    .sort()
    .map((k) => [k, rest[k as keyof typeof rest]])
  return JSON.stringify([m, r])
}

/** 처음 연 덮어쓰기(새 것이면 null)에서 바뀐 것이 있나 — 저장할 모양으로 비교 (빈 칸·공백만 바꾼 것은 그대로로 본다) */
export function overrideDirty(initial: ComboOverride | null, d: OverrideDraft): boolean {
  return overrideShape(overrideFromDraft('', d)) !== overrideShape(initial ? overrideFromDraft('', overrideDraftOf(initial)) : { id: '', match: {} })
}
