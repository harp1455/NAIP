import { removeComments } from '../nai/presets'
import {
  comboCount,
  comboCursorKey,
  comboGroups,
  comboIndices,
  liveCursorKeys,
  orderedCandidates,
  slotCarriesOver,
  variationGroupLabel,
  VARIATION_MODES,
  weightedCandidates,
  type CastCharacter,
  type CastOptions,
  type CastResolution,
  type CastSlot,
  type CountCheck,
  type VariationGroup,
  type VariationItem
} from '../nai/cast'

/**
 * 캐릭터 화면의 접은 구역 머리에 보일 한 줄 요약과 경고 (순수 함수 — 화면과 따로 시험한다).
 * 경고는 펼쳤을 때 안에서 보이는 것과 같은 내용 — 접어 두어도 놓치지 않게 머리에 칩으로 띄운다.
 */

export const EMPTY_TEXT = '비어 있음'

/** 프롬프트 칸의 앞부분 (주석 줄·꺼 둔 부분은 빼고 한 줄로) */
export function textExcerpt(text: string, max = 80): string {
  const one = removeComments(text)
    .split('\n')
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!one) return EMPTY_TEXT
  return one.length > max ? `${one.slice(0, max)}…` : one
}

/** "뽑기 설정" — 장마다 · 중복 안 됨 · 씬마다 · 인원 자동 */
export function castOptionsSummary(o: CastOptions): string {
  return [
    o.scope === 'batch' ? '배치에 한 번' : '장마다',
    o.allowDuplicates ? '중복 허용' : '중복 안 됨',
    o.perScene ? '씬마다 따로' : '',
    o.autoCountTags ? '인원 자동' : ''
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * 켜진 슬롯이 아무도 내보내지 못하는 설정인가 — 펼친 목록·슬롯 편집에서 빨갛게, 접으면 칩으로.
 * 확률 0%·순서가 끝난 순차처럼 고른 결과인 것은 경고하지 않는다.
 */
export function slotProblem(slot: CastSlot, characters: readonly CastCharacter[]): string | null {
  if (!slot.enabled) return null
  if (slot.mode === 'fixed') {
    return slot.charId !== null && characters.some((c) => c.id === slot.charId) ? null : '캐릭터 없음'
  }
  if (slot.mode === 'sequential') {
    if (orderedCandidates(slot, characters).length) return null
    return slot.candidates.length ? '뽑을 캐릭터 없음' : '후보 없음'
  }
  const pool = weightedCandidates(slot, characters)
  if (!pool.length) return slot.candidates.length ? '뽑을 캐릭터 없음' : '후보 없음'
  return pool.some((p) => p.weight > 0) ? null : '비중이 모두 0'
}

/** 무작위·확률 슬롯에서 실제로 뽑힐 수 있는 캐릭터 수 (비중 0은 세지 않는다) */
export function drawableCount(slot: CastSlot, characters: readonly CastCharacter[]): number {
  return weightedCandidates(slot, characters).filter((p) => p.weight > 0).length
}

/** 접은 "출연 슬롯" — 켜진 슬롯마다 짧게: 민지, 무작위 3명, 순차 2명, 확률 40% */
export function castSlotsSummary(slots: readonly CastSlot[], characters: readonly CastCharacter[]): string {
  if (!slots.length) return '없음'
  const on = slots.filter((s) => s.enabled)
  if (!on.length) return '모두 꺼짐'
  return on
    .map((s) => {
      switch (s.mode) {
        case 'fixed':
          return characters.find((c) => c.id === s.charId)?.name ?? '빈 고정'
        case 'random':
          return `무작위 ${drawableCount(s, characters)}명`
        case 'sequential':
          return `순차 ${orderedCandidates(s, characters).length}명`
        case 'chance':
          return `확률 ${s.chance}%`
      }
    })
    .join(', ')
}

/** 접은 "출연 슬롯"의 경고 — 모델 한도를 넘은 인원, 아무도 못 내보내는 슬롯 */
export function castSlotsWarning(
  slots: readonly CastSlot[],
  characters: readonly CastCharacter[],
  max: number
): string | null {
  const out: string[] = []
  const on = slots.filter((s) => s.enabled).length
  if (on > max) out.push(`한도 ${max}명 넘음`)
  const problems = slots.map((s) => slotProblem(s, characters)).filter((p): p is string => !!p)
  if (problems.length === 1) out.push(problems[0])
  else if (problems.length > 1) out.push(`확인할 슬롯 ${problems.length}개`)
  return out.length ? out.join(' · ') : null
}

/** 접은 "이번 장 예시"의 경고 — 펼치면 빨갛게 보이는 것과 같다 (모델 한도로 빠진 캐릭터, 고치지 않는 인원 태그 충돌) */
export function castPreviewWarning(res: CastResolution, check: CountCheck | null, fixed: boolean): string | null {
  const out: string[] = []
  if (res.dropped.length) out.push(`${res.dropped.length}명 빠짐`)
  if (check?.conflict && !fixed) out.push('인원 태그 충돌')
  return out.length ? out.join(' · ') : null
}

/** 변형 그룹이 아무것도 넣지 못하는 설정인가 (미사용은 고른 것이라 경고하지 않는다) */
export function variationProblem(g: VariationGroup): string | null {
  if (g.mode === 'off') return null
  if (!g.items.length) return '항목 없음'
  if (g.mode === 'random' && !g.items.some((x) => x.weight > 0)) return '비중이 모두 0'
  return null
}

/** 그룹 카드 머리: 무작위 · 4개 */
export function variationGroupSummary(g: VariationGroup): string {
  return `${VARIATION_MODES.find((m) => m.value === g.mode)?.label ?? ''} · ${g.items.length}개`
}

/** 접은 "변형 그룹" — 복장 · 표정 · 자세 */
export function variationsSummary(groups: readonly VariationGroup[]): string {
  if (!groups.length) return '없음'
  return groups.map((g) => (g.mode === 'off' ? `${variationGroupLabel(g)}(미사용)` : variationGroupLabel(g))).join(' · ')
}

export function variationsWarning(groups: readonly VariationGroup[]): string | null {
  const bad = groups.map((g) => [g, variationProblem(g)] as const).filter(([, p]) => p)
  if (!bad.length) return null
  if (bad.length === 1) return `${variationGroupLabel(bad[0][0])} ${bad[0][1]}`
  return `확인할 그룹 ${bad.length}개`
}

/** 접은 "라이브러리" — 12명 · 폴더 3개 */
export function librarySummary(characters: readonly unknown[], folderCount: number): string {
  return folderCount ? `${characters.length}명 · 폴더 ${folderCount}개` : `${characters.length}명`
}

/**
 * 순차 슬롯의 다음 차례 (저장된 순서 자리 기준 — 다음 생성이 쓸 것).
 * at = 지나간 차례 수(0이면 아직 처음), next = 다음에 나올 이름 (끝난 "한 바퀴만"이면 null).
 * 이어 가지 않는 슬롯(장마다 + 한 바퀴만, slotCarriesOver)은 배치마다 처음부터라 늘 첫 후보
 */
export function slotSequenceNext(
  slot: CastSlot,
  characters: readonly CastCharacter[],
  cursors: Readonly<Record<string, number>>,
  options: Pick<CastOptions, 'scope'>
): { at: number; next: string | null } | null {
  if (slot.mode !== 'sequential') return null
  const list = orderedCandidates(slot, characters)
  if (!list.length) return null
  const saved = slotCarriesOver(slot, options) ? cursors[`slot:${slot.id}`] : 0
  const at = Math.max(0, Math.floor(typeof saved === 'number' && Number.isFinite(saved) ? saved : 0))
  return { at, next: !slot.wrap && at >= list.length ? null : list[at % list.length].name }
}

/**
 * 지금 이어 가는 순차 슬롯·변형 그룹 중 첫 차례를 지난 것이 있는가 — 뽑기 설정의 "순서 이어 가는 중"과 "순서 처음부터".
 * 쓰이지 않는 옛 자리(지운 슬롯·그룹, 다른 모드로 바꾼 것)는 세지 않는다
 */
export function sequenceMoved(
  cursors: Readonly<Record<string, number>> | undefined,
  slots: readonly CastSlot[],
  characters: readonly CastCharacter[],
  options: Pick<CastOptions, 'scope'>
): boolean {
  const live = liveCursorKeys(slots, characters, options)
  return Object.entries(cursors ?? {}).some(([k, v]) => v > 0 && live.has(k))
}

/** 순차 변형 그룹의 다음 항목 (그 캐릭터의 저장된 순서 자리 기준) */
export function groupSequenceNext(
  g: VariationGroup,
  charId: number,
  cursors: Readonly<Record<string, number>>
): { at: number; next: string } | null {
  if (g.mode !== 'sequential' || !g.items.length) return null
  const at = Math.max(0, Math.floor(cursors[`var:${charId}:${g.id}`] ?? 0))
  const item = g.items[at % g.items.length]
  return { at, next: item.label.trim() || item.prompt.trim() || '(빈 항목)' }
}

const itemName = (item: VariationItem): string => item.label.trim() || item.prompt.trim() || '(빈 항목)'

/**
 * 조합 그룹의 다음 조합 (그 캐릭터의 저장된 순서 자리 기준) — at = 지나간 장 수(0이면 아직 처음), total = 조합 수,
 * next = 그룹마다 다음에 쓸 항목 ("정장 + 미소"). 조합 그룹이 없으면 null
 */
export function comboSequenceNext(
  c: Pick<CastCharacter, 'id' | 'variations'>,
  cursors: Readonly<Record<string, number>>
): { at: number; total: number; next: string } | null {
  const groups = comboGroups(c)
  if (!groups.length) return null
  const saved = cursors[comboCursorKey(c.id)]
  const at = Math.max(0, Math.floor(typeof saved === 'number' && Number.isFinite(saved) ? saved : 0))
  const idx = comboIndices(
    groups.map((g) => g.items.length),
    at
  )
  return { at, total: comboCount(c), next: groups.map((g, i) => itemName(g.items[idx[i]])).join(' + ') }
}

/** 캐릭터 패널의 변형 그룹 단추 — 복장: 정장(고정), 표정: 순차 4개, 자세: 미사용 */
export function variationChipText(g: VariationGroup): string {
  const label = variationGroupLabel(g)
  if (g.mode === 'off') return `${label}: 미사용`
  if (!g.items.length) return `${label}: 항목 없음`
  if (g.mode === 'fixed') return `${label}: ${itemName(g.items.find((x) => x.id === g.fixedId) ?? g.items[0])}`
  return `${label}: ${VARIATION_MODES.find((m) => m.value === g.mode)?.label ?? ''} ${g.items.length}개`
}
