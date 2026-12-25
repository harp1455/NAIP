/**
 * 축 빠른 시작 세트 — 표정·의상처럼 자주 쓰는 값 묶음 (이름 · 파일 이름 · 프롬프트 조각).
 * 넣은 뒤에는 보통 값처럼 고칠 수 있다. 이미 있는 축에 넣을 때는 같은 이름·파일 이름의 값을 건너뛰고
 * 빠진 것만 더한다 — 있던 값을 지우지 않는다 (변형 그룹 세트만 고른 만큼 그 캐릭터 전용 프롬프트를 적는다).
 * 변형 그룹에서 새로 더한 값의 태그는 그 캐릭터 전용으로 적고 공용 태그는 비운다 — 다른 캐릭터 조합에 그 캐릭터의
 * 의상·액세서리 태그가 붙지 않게. 원하면(onlyOwner) 다른 캐릭터 × 새 값은 제외 규칙으로 뺀다 (태그 없는 같은 프롬프트가
 * 값마다 한 벌씩 생성되지 않게). 그룹이 적은 전용 태그는 groupTags에 적어 두어, 다시 가져올 때 사용자가 적은 것과 가른다.
 * 빠른 시작 세트는 그렇게 공용 태그가 빈 그룹 값을 만나면 공용 태그를 채운다. 그렇게 다른 캐릭터도 그 값의 태그를 받게 되면
 * (자기 그룹의 전용 태그, 세트가 채운 공용 태그) "조합만"으로 만든 제외 규칙에서 그 부분을 푼다 (liftOwnerOnly).
 * 앱이 지어낸 파일 이름(AxisValue.slugAuto)은 같은 값을 찾는 데 쓰지 않는다. 넣은 것은 undoAxisTemplate로 되돌린다 (알림의 "되돌리기").
 */
import { comboKey, parseComboKey } from './matrix'
import { addAxis, addValue, keyedAxes, newId, parseValueLines, removeAxis, removeValue } from './model'
import { CHARACTER_AXIS, type Axis, type AxisKind, type AxisValue, type ExclusionRule, type Project } from './types'

export interface AxisTemplateValue {
  label: string
  /** 파일 이름 (없으면 표시 이름 — 변형 그룹에서 가져온 값은 없을 수 있다) */
  slug?: string
  /**
   * 파일 이름을 프롬프트 첫 태그에서 지어냈다 (변형 그룹의 한글 이름 항목 — axis-from-group.groupValues).
   * 이런 파일 이름은 같은 값을 찾는 데 쓰지 않는다 ("미소"가 smile이라는 이유로 "웃음"에 합쳐지지 않게),
   * 축에 같은 파일 이름이 있으면 smile_2처럼 바꿔 더한다. 축에 넣으면 값에도 남는다 (AxisValue.slugAuto)
   */
  slugAuto?: true
  prompt: string
}

export interface AxisTemplate {
  id: string
  kind: AxisKind
  /** 세트 이름 (단추) */
  title: string
  /** 새 축으로 만들 때 축 이름 */
  axisName: string
  values: AxisTemplateValue[]
  /**
   * 캐릭터 변형 그룹에서 만든 세트 (axis-from-group.ts) — 이미 있는 같은 이름의 값이 다른 프롬프트면 그 캐릭터 전용 프롬프트
   * (perCharacter)로 넣는다 (TemplateOptions.perCharacter). strictName이면 같은 종류여도 이름이 같은 축에만 넣는다 (아니면 새 축)
   */
  fromGroup?: { characterId: string; characterName: string; strictName: boolean }
  /** 새 축으로 만들 때 태그를 넣을 곳 (없으면 축 종류의 기본 — 변형 그룹은 늘 캐릭터 프롬프트) */
  target?: Axis['target']
}

export const AXIS_TEMPLATES: readonly AxisTemplate[] = [
  {
    id: 'expression-basic',
    kind: 'expression',
    title: '표정 기본 세트',
    axisName: '표정',
    values: [
      { label: '기본', slug: 'neutral', prompt: 'closed mouth' },
      { label: '웃음', slug: 'smile', prompt: 'smile, open mouth' },
      { label: '울음', slug: 'cry', prompt: 'crying, tears' },
      { label: '화남', slug: 'angry', prompt: 'angry, v-shaped eyebrows, frown' },
      { label: '놀람', slug: 'surprised', prompt: 'surprised, open mouth, wide-eyed' },
      { label: '부끄러움', slug: 'shy', prompt: 'blush, embarrassed, looking away' }
    ]
  },
  {
    id: 'expression-more',
    kind: 'expression',
    title: '표정 추가 세트',
    axisName: '표정',
    values: [
      { label: '슬픔', slug: 'sad', prompt: 'sad, frown, downturned eyes' },
      { label: '당황', slug: 'flustered', prompt: 'flustered, sweatdrop, wavy mouth' },
      { label: '윙크', slug: 'wink', prompt: 'one eye closed, smile' },
      { label: '자신만만', slug: 'smug', prompt: 'smug, half-closed eyes' },
      { label: '졸림', slug: 'sleepy', prompt: 'sleepy, half-closed eyes' },
      { label: '생각', slug: 'thinking', prompt: 'thinking, looking up' }
    ]
  },
  {
    id: 'outfit-basic',
    kind: 'outfit',
    title: '의상 기본 세트',
    axisName: '의상',
    values: [
      { label: '교복', slug: 'uniform', prompt: 'school uniform' },
      { label: '사복', slug: 'casual', prompt: 'casual' },
      { label: '잠옷', slug: 'pajamas', prompt: 'pajamas' },
      { label: '수영복', slug: 'swimsuit', prompt: 'swimsuit' }
    ]
  }
]

export function templatesFor(kind: AxisKind): AxisTemplate[] {
  return AXIS_TEMPLATES.filter((t) => t.kind === kind)
}

const norm = (s: string | undefined): string => (s ?? '').trim().toLowerCase()

/** 같은 값을 찾을 때 보는 이름 — 표시 이름과 (지어낸 것이 아닌) 파일 이름. 세트 값·축의 값 모두 */
function matchNames(v: { label: string; slug?: string; slugAuto?: boolean }): string[] {
  return [norm(v.label), ...(v.slug && !v.slugAuto ? [norm(v.slug)] : [])]
}

/**
 * 축에 아직 없는 세트 값 (같은 표시 이름이나 같은 파일 이름이 있으면 있는 것으로 본다).
 * 앱이 프롬프트에서 지어낸 파일 이름(slugAuto — 세트 쪽이든 축에 넣어 둔 값이든)은 보지 않는다 — 이름이 다른 값과 섞이지 않게
 * ("미소"를 먼저 넣고 표정 기본 세트를 넣어도 "웃음 (smile)"이 "미소"로 합쳐지지 않는다)
 */
export function missingTemplateValues(
  axis: { values: readonly { label: string; slug?: string; slugAuto?: boolean }[] } | undefined,
  t: AxisTemplate
): AxisTemplateValue[] {
  const have = new Set<string>()
  for (const v of axis?.values ?? []) for (const n of matchNames(v)) have.add(n)
  return t.values.filter((v) => !matchNames(v).some((n) => have.has(n)))
}

/** 세트 값과 같은 것으로 보는 축의 값 — missingTemplateValues와 같은 기준 (표시 이름·지어내지 않은 파일 이름 중 하나가 겹치면) */
function sameValue(axis: Axis, v: AxisTemplateValue): AxisValue | undefined {
  const names = matchNames(v)
  return axis.values.find((x) => matchNames(x).some((n) => names.includes(n)))
}

/**
 * 이름이 다른데 같은 값으로 보는 세트 값 (괄호 안 파일 이름이 같아서) — "웃음 → 미소". 화면이 세트 줄에 알린다
 * (더하지 않고 건너뛰거나 그 값의 빈 공용 태그를 채우니)
 */
export function templatePairs(axis: Axis | undefined, t: AxisTemplate): { label: string; to: string }[] {
  if (!axis) return []
  const out: { label: string; to: string }[] = []
  for (const v of t.values) {
    const x = sameValue(axis, v)
    if (x && norm(x.label) !== norm(v.label)) out.push({ label: v.label, to: x.label })
  }
  return out
}

/** 축에 이미 있는 이름·파일 이름과 겹치지 않는 파일 이름 (smile → smile_2 …) */
function uniqueSlug(base: string, used: Set<string>): string {
  let slug = base
  for (let n = 2; used.has(norm(slug)); n++) slug = `${base}_${n}`
  return slug
}

/** 이미 있는 값에서 이 캐릭터의 프롬프트가 바뀌는 것 하나 (변형 그룹 세트를 넣을 때) */
export interface PerCharacterUpdate {
  valueId: string
  label: string
  /**
   * 그룹 항목 이름 — 있던 값의 이름과 다를 때만 (괄호 안 파일 이름이 같아 같은 값으로 본 것).
   * 화면이 "웃음 ← 미소"처럼 함께 보여 준다
   */
  from?: string
  /** 그룹에서 가져온 프롬프트 */
  prompt: string
  /** 지금 이 캐릭터 조합에 들어가는 프롬프트 (전용 프롬프트가 없으면 공용) */
  before: string
  /** 사용자가 적은 이 캐릭터 전용 프롬프트가 있다 — 바꾸면 그 글을 덮어쓴다 */
  replace: boolean
  /**
   * 이 캐릭터 전용 프롬프트가 있지만 전에 변형 그룹 가져오기가 적은 그대로다 (AxisValue.groupTags) — 그룹을 고친 뒤
   * 다시 가져오는 경우라 바꿔도 사용자가 적은 글은 없다 (replace가 아니다)
   */
  group?: true
}

/**
 * 있던 값의 캐릭터 전용 프롬프트를 어디까지 바꿀지 — all: 모두, fill: 전용 프롬프트가 아직 없는 값만
 * (적어 둔 전용 프롬프트는 그대로), none: 있던 값은 건드리지 않고 새 값만 더한다
 */
export type PerCharacterMode = 'all' | 'fill' | 'none'

/**
 * 변형 그룹 세트를 넣을 때 이미 있는 값 중 이 캐릭터의 프롬프트가 바뀌는 것.
 * 지금 이 캐릭터 조합에 들어가는 프롬프트(전용 → 공용)와 같으면 넣지 않는다. 사용자가 적은 전용 프롬프트가 있으면 replace,
 * 전용 프롬프트가 전에 그룹이 적은 그대로면(groupTags) group
 */
export function perCharacterUpdates(axis: Axis | undefined, t: AxisTemplate): PerCharacterUpdate[] {
  const who = t.fromGroup?.characterId
  if (!axis || !who) return []
  const out: PerCharacterUpdate[] = []
  for (const v of t.values) {
    const prompt = v.prompt.trim()
    const x = sameValue(axis, v)
    if (!x || !prompt || out.some((o) => o.valueId === x.id)) continue
    const own = x.perCharacter?.[who]
    const hasOwn = !!own?.trim()
    const fromGroup = hasOwn && own === x.groupTags?.[who]
    const before = hasOwn ? own! : (x.prompt ?? '')
    const from = norm(v.label) !== norm(x.label) ? { from: v.label } : {}
    if (before.trim() !== prompt)
      out.push({ valueId: x.id, label: x.label, ...from, prompt, before, replace: hasOwn && !fromGroup, ...(fromGroup ? { group: true as const } : {}) })
  }
  return out
}

/** 빠른 시작 세트가 공용 태그를 채울 있던 값 하나 */
export interface SharedFill {
  valueId: string
  label: string
  /** 세트 값 이름 — 있던 값의 이름과 다를 때만 (괄호 안 파일 이름이 같아 같은 값으로 본 것) */
  from?: string
  prompt: string
}

/**
 * 빠른 시작 세트를 넣을 때 공용 태그를 채울 있던 값 — 변형 그룹에서 가져와(groupTags) 공용 태그가 빈 값이 세트의 같은 값이면
 * 세트의 태그를 공용으로 넣는다 (다른 캐릭터 조합도 그 태그로. 그룹 캐릭터는 전용 태그를 그대로 쓴다).
 * 사용자가 비워 둔 공용 태그(그룹에서 오지 않은 값)는 건드리지 않는다
 */
export function sharedFills(axis: Axis | undefined, t: AxisTemplate): SharedFill[] {
  if (!axis || t.fromGroup) return []
  const out: SharedFill[] = []
  for (const v of t.values) {
    const x = sameValue(axis, v)
    if (!x || !v.prompt.trim() || out.some((o) => o.valueId === x.id)) continue
    if ((x.prompt ?? '').trim() || !Object.keys(x.groupTags ?? {}).length) continue
    out.push({ valueId: x.id, label: x.label, ...(norm(v.label) !== norm(x.label) ? { from: v.label } : {}), prompt: v.prompt })
  }
  return out
}

/** 고른 방법으로 실제 바꿀 것 */
export function perCharacterToApply(updates: readonly PerCharacterUpdate[], mode: PerCharacterMode): PerCharacterUpdate[] {
  return mode === 'all' ? [...updates] : mode === 'fill' ? updates.filter((u) => !u.replace) : []
}

/** 여러 줄 붙여넣기 칸에 넣을 글 ("웃음 (smile): smile, open mouth") — model.parseValueLines가 그대로 읽는다 */
export function templateLines(values: readonly AxisTemplateValue[]): string {
  return values.map((v) => `${v.label}${v.slug ? ` (${v.slug})` : ''}: ${v.prompt}`).join('\n')
}

/**
 * "여러 줄 추가" 칸에 세트를 불러온다 — 축에도, 칸에 이미 적은 줄에도 없는 값만 줄로 덧붙인다
 * (세트 칩을 두 번 눌러도 같은 줄이 두 번 들어가 같은 파일 이름의 값이 둘 생기지 않게). 더할 것이 없으면 text 그대로.
 * 덧붙이는 줄의 파일 이름은 축의 값과 칸에 적은 줄의 이름·파일 이름(지어낸 것 포함)과 겹치지 않게 바꾼다 — applyAxisTemplate와
 * 같이 smile_2 (변형 그룹에서 가져온 "미소 (smile)"가 있는 축에 표정 기본 세트를 불러와도 "웃음"이 smile로 내보내지지 않게)
 */
export function appendTemplateLines(
  text: string,
  axis: { values: readonly { label: string; slug?: string; slugAuto?: boolean }[] },
  t: AxisTemplate
): string {
  const written = parseValueLines(text)
  const missing = missingTemplateValues({ values: [...axis.values, ...written] }, t)
  if (!missing.length) return text
  const used = new Set<string>()
  for (const v of [...axis.values, ...written]) {
    used.add(norm(v.label))
    if (v.slug) used.add(norm(v.slug))
  }
  const lines = templateLines(
    missing.map((v) => {
      // 파일 이름이 없으면 표시 이름이 파일 이름이다 — 그것도 겹치면 _2를 붙인 파일 이름을 준다
      const file = v.slug ?? v.label
      const slug = used.has(norm(file)) ? uniqueSlug(file, used) : v.slug
      used.add(norm(v.label))
      if (slug) used.add(norm(slug))
      return slug === v.slug ? v : { ...v, slug }
    })
  )
  return text.trim() ? `${text.replace(/\s+$/, '')}\n${lines}` : lines
}

/**
 * 세트를 넣을 축 — axisId를 주면 그 축, 아니면 같은 종류의 첫 축 (없으면 새 축).
 * 변형 그룹 세트는 같은 종류·같은 이름의 축이 먼저이고, strictName이면 그런 축만 (사용자 정의·동작 그룹이 엉뚱한 축에 섞이지 않게)
 */
export function templateTarget(project: Pick<Project, 'axes'>, t: AxisTemplate, axisId?: string): Axis | undefined {
  if (axisId) return project.axes.find((a) => a.id === axisId)
  if (t.fromGroup) {
    const named = project.axes.find((a) => a.kind === t.kind && norm(a.name) === norm(t.axisName))
    if (named || t.fromGroup.strictName) return named
  }
  return project.axes.find((a) => a.kind === t.kind)
}

/** 지금까지의 그림을 받을 빈 값 ("기본 의상" — 태그 없이 만든 그림이라 프롬프트 조각이 비어 있다) */
export function keepValueFor(t: AxisTemplate): AxisTemplateValue {
  return { label: `기본 ${t.axisName}`, slug: 'default', prompt: '' }
}

/** 앱이 만든 태그 없는 빈 값(keepValueFor 모양 — 파일 이름 default, 공용·전용 태그 모두 빔)인가 */
function isBlankBase(v: AxisValue): boolean {
  return v.slug === 'default' && !(v.prompt ?? '').trim() && !Object.values(v.perCharacter ?? {}).some((x) => x.trim())
}

/** "조합만" 제외 규칙에서 푼 캐릭터 × 값 하나 */
export interface LiftedPair {
  characterId: string
  valueId: string
}

/** 바꾼 제외 규칙 (되돌리기용) — removed: 그 자리(index)에 있던 원래 규칙, added: 대신 넣은 규칙 */
export interface RuleChange {
  removed: { rule: ExclusionRule; index: number }[]
  added: ExclusionRule[]
}

/**
 * 앱이 "그 캐릭터 조합만"으로 만든 제외 규칙(ExclusionRule.ownerOnly)에서 chars × values 조합을 푼다 — 그 캐릭터들도 이제
 * 이 값의 태그를 받을 때 (자기 그룹이 전용 태그를 적었거나 — chars, 빠른 시작 세트가 공용 태그를 채웠을 때 — chars 없이 규칙의
 * 모든 캐릭터). 규칙을 만든 이유(태그 없는 같은 프롬프트가 값마다 한 벌씩)가 사라졌으니.
 * 규칙은 캐릭터 × 값의 곱이라 일부만 풀면 "남은 캐릭터 × 모든 값"과 "푼 캐릭터 × 남은 값" 둘로 나눈다 (같은 메모·표시).
 * 사용자가 만들거나 고친 규칙(표시 없음)은 건드리지 않는다. lifted는 그래도 다른 규칙이 통째로 빼는 쌍은 뺀다
 */
export function liftOwnerOnly(
  exclusions: readonly ExclusionRule[],
  axisId: string,
  values: readonly string[],
  chars?: readonly string[]
): { exclusions: ExclusionRule[]; lifted: LiftedPair[]; change: RuleChange } {
  const out: ExclusionRule[] = []
  const pairs: LiftedPair[] = []
  const change: RuleChange = { removed: [], added: [] }
  exclusions.forEach((r, index) => {
    const cs = r.when[CHARACTER_AXIS]
    const vs = r.when[axisId]
    const liftC = cs && chars ? cs.filter((c) => chars.includes(c)) : (cs ?? [])
    const liftV = vs ? vs.filter((v) => values.includes(v)) : []
    if (!r.ownerOnly || Object.keys(r.when).length !== 2 || !cs || !vs || !liftC.length || !liftV.length) {
      out.push(r)
      return
    }
    const restC = cs.filter((c) => !liftC.includes(c))
    const restV = vs.filter((v) => !liftV.includes(v))
    const piece = (c: string[], v: string[]): ExclusionRule => ({ ...r, id: newId(), when: { [CHARACTER_AXIS]: c, [axisId]: v } })
    const pieces = [...(restC.length ? [piece(restC, vs)] : []), ...(restV.length ? [piece(liftC, restV)] : [])]
    change.removed.push({ rule: r, index })
    change.added.push(...pieces)
    out.push(...pieces)
    for (const characterId of liftC) for (const valueId of liftV) pairs.push({ characterId, valueId })
  })
  if (!change.removed.length) return { exclusions: [...exclusions], lifted: [], change }
  // 다른 규칙(사용자 규칙 등)이 그 캐릭터 × 값을 통째로 빼고 있으면 풀렸다고 하지 않는다
  const lifted = pairs.filter((x) => !pairExcluded({ exclusions: out }, axisId, x.characterId, x.valueId))
  return { exclusions: out, lifted, change }
}

/**
 * 이 캐릭터 × 값 조합이 제외 규칙 하나로 통째로 빠져 있다 (캐릭터 축 · 이 축 두 칸만 보는 규칙 — 다른 축 값과 상관없이).
 * ownerOnly면 앱이 "조합만"으로 만든 규칙만 (그 캐릭터가 이 값의 태그를 받으면 liftOwnerOnly가 푼다)
 */
export function pairExcluded(
  p: Pick<Project, 'exclusions'>,
  axisId: string,
  characterId: string,
  valueId: string,
  ownerOnly = false
): boolean {
  return p.exclusions.some(
    (r) =>
      (!ownerOnly || !!r.ownerOnly) &&
      Object.keys(r.when).length === 2 &&
      !!r.when[CHARACTER_AXIS]?.includes(characterId) &&
      !!r.when[axisId]?.includes(valueId)
  )
}

/** 제외 규칙이 같은가 (축·값 순서와 상관없이) — 되돌리기가 그 사이 고친 규칙을 덮지 않게 */
function sameRule(a: ExclusionRule, b: ExclusionRule): boolean {
  const shape = (r: ExclusionRule): string =>
    JSON.stringify([
      r.id,
      Object.keys(r.when)
        .sort()
        .map((k) => [k, [...r.when[k]].sort()]),
      r.note ?? '',
      r.ownerOnly ?? ''
    ])
  return shape(a) === shape(b)
}

export interface TemplateOptions {
  axisId?: string
  newAxis?: boolean
  /** 변형 그룹 세트: 있던 값의 이 캐릭터 프롬프트를 어디까지 바꿀지 (기본 fill — 적어 둔 전용 프롬프트는 덮어쓰지 않는다) */
  perCharacter?: PerCharacterMode
  /**
   * 세트를 넣으면 지금까지의 그림이 첫 값의 조합으로 옮겨질 때(templateCarry) 세트 값보다 먼저 빈 값(keepValueFor)을
   * 만들어 그 그림을 거기에 둔다 — 교복 태그 없이 만든 그림이 "교복"으로 내보내지지 않게
   */
  keepExisting?: boolean
  /**
   * 변형 그룹: 태그가 있는 새 값은 그 캐릭터 조합만 만든다 — 다른 캐릭터 × 그 값들을 제외 규칙 하나로 뺀다
   * (태그가 그 캐릭터 전용이라 다른 캐릭터 조합은 태그 없는 같은 프롬프트로 값마다 한 벌씩 생성된다).
   * 지금까지의 그림이 옮겨 간 값은 빼지 않는다 (그 그림이 "행렬에서 빠진 조합"으로 밀려나지 않게).
   * 그래서 다른 캐릭터가 쓸 값이 축에 하나도 없으면(새 축) 태그 없는 빈 값(keepValueFor)을 더한다 — 통째로 빠지지 않게
   */
  onlyOwner?: boolean
}

/**
 * 세트·변형 그룹을 넣은 것을 되돌릴 기록 (알림의 "되돌리기" — 기억만, 저장하지 않는다).
 * undoAxisTemplate가 그 사이 바뀐 것과 부딪히지 않을 때만 되돌린다
 */
export interface TemplateUndo {
  axisId: string
  /** 이번에 새로 만든 축 (되돌리면 지운다) */
  newAxis: boolean
  /** 넣기 전에 이 축에 있던 값 id */
  kept: string[]
  /** 이번에 더한 값 id (따로 만든 빈 값 포함) */
  added: string[]
  /**
   * 이번에 적은 캐릭터 전용 프롬프트 — 되돌릴 때 아직 wrote 그대로면 prev로 (prev가 없으면 지운다).
   * 그룹이 적었다는 표시(groupTags)도 prevGroup으로
   */
  per: { valueId: string; characterId: string; prev?: string; wrote: string; prevGroup?: string }[]
  /** 빠른 시작 세트가 채운 빈 공용 태그 — 되돌릴 때 아직 wrote 그대로면 prev로 */
  shared?: { valueId: string; prev: string; wrote: string }[]
  /** "조합만" 제외 규칙에서 푼 것 (liftOwnerOnly) — 되돌릴 때 넣은 규칙이 그대로일 때만 원래 규칙으로 */
  rules?: RuleChange
  /** 첫 값의 조합으로 옮긴 지금까지의 그림 (새 키 → 옛 키) */
  moved: Record<string, string>
}

/**
 * 세트를 넣는다 — 대상 축(templateTarget)이 있으면 빠진 값만 그 축 끝에, 없으면 새 축을 만들어 전부.
 * 값을 더하는 것은 model.addValue와 같아서(첫 값이면 지금까지의 그림을 그 값의 조합으로 옮김) 키 변화도 같다.
 * 있던 값의 이름은 바꾸지 않고, 공용 프롬프트는 그룹에서 가져와 비어 있는 것만 빠른 시작 세트가 채운다(sharedFills).
 * 변형 그룹은 opts.perCharacter만큼 그 캐릭터 전용 프롬프트를 적는다.
 * 변형 그룹의 새 값은 공용 프롬프트를 비우고 태그를 그 캐릭터 전용으로 적는다 — 다른 캐릭터 조합은 이 값의 태그 없이
 * 만들어지거나(그 캐릭터의 태그를 받지 않는다. 필요하면 값 편집에서 캐릭터별로 적는다), opts.onlyOwner면 제외 규칙으로 빠진다
 */
export function applyAxisTemplate(
  project: Project,
  t: AxisTemplate,
  opts: TemplateOptions = {}
): {
  project: Project
  axisId: string
  added: AxisValue['id'][]
  perCharacter: number
  /** 채운 빈 공용 태그 수 (sharedFills) */
  shared: number
  /** onlyOwner로 더한 제외 규칙 (다른 캐릭터 × 새 값) */
  excluded?: ExclusionRule
  /** onlyOwner로 다른 캐릭터가 쓸 값이 없어 더한 빈 값 id (keepValueFor — undo.added에도 들어간다) */
  othersBase?: string
  /** 그 캐릭터도 이제 태그를 받아 "조합만" 제외 규칙에서 푼 캐릭터 × 값 (liftOwnerOnly) */
  lifted: LiftedPair[]
  /** 그 캐릭터 × 태그 없는 빈 값("기본 의상")을 뺀 제외 규칙 — 그 캐릭터는 이제 자기 태그 값이 있다 */
  baseExcluded?: ExclusionRule
  undo: TemplateUndo
} {
  let p = project
  let target = opts.newAxis ? undefined : templateTarget(p, t, opts.axisId)
  const newAxis = !target
  if (!target) {
    const r = addAxis(p, t.kind, t.axisName)
    p = t.target ? { ...r.project, axes: r.project.axes.map((a) => (a.id === r.id ? { ...a, target: t.target! } : a)) } : r.project
    target = p.axes.find((a) => a.id === r.id)!
  }
  const axisId = target.id
  const kept = target.values.map((v) => v.id)
  const added: string[] = []
  const missing = missingTemplateValues(target, t)
  // 켠 값이 없는 축에 처음 넣는 값이 지금까지의 그림을 받는다 — 원하면 그 자리에 빈 값을 먼저
  if (opts.keepExisting && missing.length && !keyedAxes(p).has(axisId)) {
    const r = addValue(p, axisId, keepValueFor(t))
    p = r.project
    added.push(r.id)
  }
  // 변형 그룹: 이미 있는 같은 값이 이 캐릭터에게는 다른 프롬프트면 그 캐릭터 전용으로 (공용 프롬프트는 그대로).
  // 기본은 전용 프롬프트가 아직 없는 값만 — 적어 둔 전용 프롬프트는 all일 때만 바꾼다 (화면은 먼저 묻는다)
  const per = perCharacterToApply(perCharacterUpdates(target, t), opts.perCharacter ?? 'fill')
  const who = t.fromGroup?.characterId
  const perUndo: TemplateUndo['per'] = []
  // 빠른 시작 세트: 그룹에서 가져와 공용 태그가 빈 같은 값은 세트 태그로 채운다
  const fills = sharedFills(target, t)
  const sharedUndo: NonNullable<TemplateUndo['shared']> = []
  if ((per.length && who) || fills.length) {
    p = {
      ...p,
      axes: p.axes.map((a) =>
        a.id !== axisId
          ? a
          : {
              ...a,
              values: a.values.map((x) => {
                const fill = fills.find((o) => o.valueId === x.id)
                if (fill) {
                  sharedUndo.push({ valueId: x.id, prev: x.prompt ?? '', wrote: fill.prompt })
                  return { ...x, prompt: fill.prompt }
                }
                const u = who ? per.find((o) => o.valueId === x.id) : undefined
                if (!u || !who) return x
                const prev = x.perCharacter?.[who]
                const prevGroup = x.groupTags?.[who]
                perUndo.push({
                  valueId: x.id,
                  characterId: who,
                  ...(prev !== undefined ? { prev } : {}),
                  wrote: u.prompt,
                  ...(prevGroup !== undefined ? { prevGroup } : {})
                })
                return { ...x, perCharacter: { ...(x.perCharacter ?? {}), [who]: u.prompt }, groupTags: { ...(x.groupTags ?? {}), [who]: u.prompt } }
              })
            }
      )
    }
  }
  // 그 캐릭터가 이제 태그를 받는 있던 값은 "조합만" 제외 규칙에서 푼다 — 그룹이 적은 전용 태그는 그 캐릭터만,
  // 세트가 채운 공용 태그는 규칙의 모든 캐릭터 (규칙을 만든 이유인 "태그 없는 같은 프롬프트"가 사라졌다)
  const liftIds = who ? perUndo.map((o) => o.valueId) : sharedUndo.map((o) => o.valueId)
  const lift = liftIds.length ? liftOwnerOnly(p.exclusions, axisId, liftIds, who ? [who] : undefined) : undefined
  if (lift?.change.removed.length) p = { ...p, exclusions: lift.exclusions }
  // 새 값의 파일 이름은 축에 이미 있는 이름·파일 이름(지어낸 것 포함)과 겹치지 않게 (내보낼 파일 이름이 같아지지 않게).
  // 같은 값으로 보는 이름은 이미 missing에서 빠졌으니, 여기서 겹치는 것은 지어낸 파일 이름이나 그것과 겹친 괄호 안 이름뿐이다
  const used = new Set<string>()
  for (const v of p.axes.find((a) => a.id === axisId)!.values) {
    used.add(norm(v.label))
    if (v.slug) used.add(norm(v.slug))
  }
  const tagged: string[] = []
  for (const v of missing) {
    // 파일 이름이 없으면 표시 이름이 파일 이름이다 — 그것도 겹치면 _2를 붙인 파일 이름을 준다
    const file = v.slug ?? v.label
    const slug = used.has(norm(file)) ? uniqueSlug(file, used) : v.slug
    used.add(norm(v.label))
    if (slug) used.add(norm(slug))
    // 변형 그룹의 새 값: 태그는 그 캐릭터 전용(그룹이 적었다는 표시와 함께), 공용 태그는 비운다
    const own = who && v.prompt.trim()
    const tags = own ? { prompt: '', perCharacter: { [who]: v.prompt }, groupTags: { [who]: v.prompt } } : { prompt: v.prompt }
    const r = addValue(p, axisId, { label: v.label, ...(slug ? { slug, ...(v.slugAuto ? { slugAuto: true as const } : {}) } : {}), ...tags })
    p = r.project
    added.push(r.id)
    if (own) tagged.push(r.id)
  }
  // 첫 값의 조합으로 옮겨진 그림 (model.carryItemKeys) — 되돌릴 때 옛 키로
  const moved: Record<string, string> = {}
  for (const key of Object.keys(p.items)) {
    if (key in project.items) continue
    const coords = parseComboKey(key)
    if (!(axisId in coords)) continue
    delete coords[axisId]
    const from = comboKey(coords)
    if (from in project.items && !(from in p.items)) moved[key] = from
  }
  // 다른 캐릭터 × 태그 있는 새 값은 만들지 않는다 (onlyOwner) — 지금까지의 그림이 옮겨 간 값은 빼지 않는다
  let excluded: ExclusionRule | undefined
  let othersBase: string | undefined
  if (opts.onlyOwner && who && tagged.length) {
    const others = p.characters.filter((c) => c.id !== who)
    const carried = new Set<string>()
    for (const key of Object.keys(p.items)) {
      const coords = parseComboKey(key)
      const ch = coords[CHARACTER_AXIS]
      if (ch !== undefined && ch !== who && coords[axisId] !== undefined) carried.add(coords[axisId])
    }
    const values = tagged.filter((id) => !carried.has(id))
    if (others.length && values.length) {
      excluded = {
        id: newId(),
        when: { [CHARACTER_AXIS]: others.map((c) => c.id), [axisId]: values },
        note: `${t.title}: 태그가 ${t.fromGroup!.characterName} 전용이라 다른 캐릭터 조합은 뺌`,
        ownerOnly: who
      }
      p = { ...p, exclusions: [...p.exclusions, excluded] }
      // 이 축에 다른 캐릭터가 쓸 값이 하나도 남지 않으면(새 축) 그 캐릭터들은 행렬에서 통째로 빠진다 —
      // 태그 없는 빈 값("기본 액세서리")을 더해 거기서 한 벌만 만든다
      const axisNow = p.axes.find((a) => a.id === axisId)!
      if (!axisNow.values.some((v) => v.enabled !== false && !values.includes(v.id))) {
        const r = addValue(p, axisId, keepValueFor(t))
        p = r.project
        added.push(r.id)
        othersBase = r.id
      }
    }
  }
  // 그 캐릭터는 이제 이 축에 자기 태그 값이 있다(새 값이나 있던 값의 전용 태그) — 태그 없는 빈 값("기본 의상", 다른 캐릭터 몫이나
  // 지금까지의 그림 자리로 앱이 만든 것)의 그 캐릭터 조합은 만들지 않는다 (고정 프롬프트만으로 그린 같은 그림이 덤으로 생기지 않게).
  // 그 조합에 그림·대기가 있으면 둔다
  let baseExcluded: ExclusionRule | undefined
  if (who && (tagged.length || perUndo.length)) {
    const busy = new Set<string>()
    for (const it of Object.values(p.items)) {
      const coords = parseComboKey(it.key)
      if (coords[CHARACTER_AXIS] === who && coords[axisId] !== undefined && (it.images.length || it.queued || it.generating)) busy.add(coords[axisId])
    }
    const values = p.axes.find((a) => a.id === axisId)!.values.filter((v) => v.enabled !== false)
    const bases = values.filter((v) => isBlankBase(v) && !busy.has(v.id) && !pairExcluded(p, axisId, who, v.id))
    // 빈 값을 빼도 그 캐릭터에게 태그 있는 값이 남을 때만 (다른 규칙이 그 값들을 빼고 있으면 캐릭터가 행렬에서 통째로 빠진다)
    const ownLeft = values.some(
      (v) => !bases.includes(v) && !pairExcluded(p, axisId, who, v.id) && !!((v.perCharacter?.[who] ?? v.prompt) || '').trim()
    )
    if (bases.length && ownLeft) {
      baseExcluded = {
        id: newId(),
        when: { [CHARACTER_AXIS]: [who], [axisId]: bases.map((v) => v.id) },
        note: `${t.title}: ${t.fromGroup!.characterName} 조합에서 태그 없는 ${bases.map((v) => `"${v.label}"`).join('·')} 뺌 (자기 값이 있음)`,
        ownerOnly: who
      }
      p = { ...p, exclusions: [...p.exclusions, baseExcluded] }
    }
  }
  // 되돌릴 규칙 — 푼 "조합만" 규칙과 빈 값 규칙 (빈 값 규칙은 되돌리면 지운다)
  const liftChange = lift?.change.removed.length ? lift.change : undefined
  const rules: RuleChange | undefined =
    liftChange || baseExcluded
      ? { removed: liftChange?.removed ?? [], added: [...(liftChange?.added ?? []), ...(baseExcluded ? [baseExcluded] : [])] }
      : undefined
  return {
    project: p,
    axisId,
    added,
    perCharacter: per.length,
    shared: fills.length,
    excluded,
    ...(othersBase ? { othersBase } : {}),
    lifted: lift?.lifted ?? [],
    ...(baseExcluded ? { baseExcluded } : {}),
    undo: {
      axisId,
      newAxis,
      kept,
      added: [...added],
      per: perUndo,
      ...(sharedUndo.length ? { shared: sharedUndo } : {}),
      ...(rules ? { rules } : {}),
      moved
    }
  }
}

/**
 * 세트·변형 그룹 넣기 되돌리기 — 적은 캐릭터 전용 프롬프트·채운 공용 태그를 이전 글로(그 사이 고친 것은 그대로), 더한 값을
 * 지우고(그 값만 가리키던 제외 규칙도 model.removeValue가 함께 지운다),
 * 새로 만든 축이면 축도 지우고, 첫 값의 조합으로 옮긴 그림은 옛 키로 돌린다.
 * 되돌리면 그림이 "행렬에서 빠진 조합"으로 밀려나거나 생성 대기와 어긋나는 경우는 아무것도 바꾸지 않고 null:
 * 그 사이 이 축의 값을 더하거나 지웠을 때, 더한 값의 조합에 새 그림이 생겼거나 생성 대기·생성 중일 때
 */
export function undoAxisTemplate(project: Project, u: TemplateUndo): Project | null {
  const axis = project.axes.find((a) => a.id === u.axisId)
  if (!axis) return null
  const ids = axis.values.map((v) => v.id)
  const added = new Set(u.added)
  if (!u.added.every((id) => ids.includes(id))) return null
  const rest = ids.filter((id) => !added.has(id))
  if (rest.length !== u.kept.length || !rest.every((id) => u.kept.includes(id))) return null
  for (const it of Object.values(project.items)) {
    const v = parseComboKey(it.key)[u.axisId]
    if (v === undefined || !added.has(v)) continue
    if (it.queued > 0 || it.generating > 0) return null
    if (!(it.key in u.moved) && it.images.length) return null
  }
  // 푼 "조합만" 규칙: 대신 넣은 규칙을 그 사이 고치거나 지웠으면 되돌리지 않는다 (사용자가 고친 것을 덮지 않게)
  const rules = u.rules
  if (rules && !rules.added.every((a) => project.exclusions.some((r) => r.id === a.id && sameRule(r, a)))) return null
  let exclusions = project.exclusions
  if (rules) {
    const drop = new Set(rules.added.map((r) => r.id))
    const next = exclusions.filter((r) => !drop.has(r.id))
    for (const { rule, index } of [...rules.removed].sort((a, b) => a.index - b.index))
      if (!next.some((r) => r.id === rule.id)) next.splice(Math.min(index, next.length), 0, rule)
    exclusions = next
  }
  let p: Project = {
    ...project,
    exclusions,
    axes: project.axes.map((a) =>
      a.id !== u.axisId
        ? a
        : {
            ...a,
            values: a.values.map((x) => {
              let next: AxisValue = x
              const fill = u.shared?.find((o) => o.valueId === x.id && x.prompt === o.wrote)
              if (fill) next = { ...next, prompt: fill.prev }
              const mine = u.per.filter((o) => o.valueId === x.id && x.perCharacter?.[o.characterId] === o.wrote)
              if (!mine.length) return next
              const perCharacter = { ...x.perCharacter }
              const groupTags = { ...x.groupTags }
              for (const o of mine) {
                if (o.prev === undefined) delete perCharacter[o.characterId]
                else perCharacter[o.characterId] = o.prev
                if (o.prevGroup === undefined) delete groupTags[o.characterId]
                else groupTags[o.characterId] = o.prevGroup
              }
              next = { ...next, perCharacter, groupTags }
              if (!Object.keys(perCharacter).length) delete next.perCharacter
              if (!Object.keys(groupTags).length) delete next.groupTags
              return next
            })
          }
    )
  }
  for (const id of u.added) p = removeValue(p, u.axisId, id)
  if (u.newAxis && !p.axes.find((a) => a.id === u.axisId)?.values.length) p = removeAxis(p, u.axisId)
  const moves = Object.entries(u.moved)
  if (moves.length) {
    // 축이 아직 조합 키에 들어가면 옛 키는 행렬 밖이다 — 옮겨 놓으면 그림이 빠진 조합으로 간다
    if (keyedAxes(p).has(u.axisId)) return null
    const items = { ...p.items }
    const counters = { ...p.exportCounters }
    for (const [to, from] of moves) {
      const it = items[to]
      if (!it || items[from]) continue
      delete items[to]
      items[from] = { ...it, key: from }
      const a = `combination:${to}`
      const b = `combination:${from}`
      if (counters[a] !== undefined && counters[b] === undefined) {
        counters[b] = counters[a]
        delete counters[a]
      }
    }
    p = { ...p, items, exportCounters: counters }
  }
  return p
}

/** 세트를 넣으면 첫 값의 조합으로 옮겨질 지금까지의 그림 (장수 · 그중 채택 · 받을 값 이름). 옮겨질 그림이 없으면 null */
export function templateCarry(
  project: Project,
  t: AxisTemplate,
  opts: Omit<TemplateOptions, 'keepExisting'> = {}
): { images: number; adopted: number; label: string } | null {
  const r = applyAxisTemplate(project, t, opts)
  if (!r.added.length) return null
  let images = 0
  let adopted = 0
  for (const [key, item] of Object.entries(r.project.items)) {
    if (key in project.items) continue
    images += item.images.length
    adopted += item.images.filter((i) => i.mark === 'adopted').length
  }
  if (!images) return null
  const axis = r.project.axes.find((a) => a.id === r.axisId)
  const label = axis?.values.find((v) => v.id === r.added[0])?.label ?? ''
  return { images, adopted, label }
}

/** 세트를 넣은 결과 (알림 글) */
export interface TemplateResult {
  /** 넣은 축 이름 */
  axisName: string
  /** 새 축을 만들었다 */
  newAxis: boolean
  title: string
  /** 더한 세트 값 수 (따로 만든 빈 값은 빼고) */
  added: number
  /** 바꾼 캐릭터 전용 프롬프트 수 */
  perApplied: number
  /** 태그가 달랐지만 그대로 둔 있던 값 수 */
  perKept: number
  characterName?: string
  /** 지금까지의 그림을 둔 빈 값 이름 (keepExisting) */
  keepLabel?: string
  /** 변형 그룹의 새 값 태그를 그 캐릭터 전용으로 넣었고 다른 캐릭터가 있다 ("태그는 민지 조합에만") */
  ownTags?: boolean
  /** onlyOwner로 조합을 뺀 다른 캐릭터 이름 ("하늘", "하늘·유령") — 있으면 "민지 조합만 만듭니다" */
  othersOut?: string
  /** 그 캐릭터들이 쓸 값이 없어 더한 빈 값 이름 ("기본 액세서리") */
  othersBase?: string
  /** 지금까지의 그림이 옮겨 가 다른 캐릭터에게도 남긴 새 값 이름 ("안경") */
  othersKept?: string
  /** 빠른 시작 세트가 채운 빈 공용 태그 수 (sharedFills) */
  sharedFilled?: number
  /** 그 캐릭터도 태그를 받게 되어 "조합만" 제외 규칙에서 푼 것 ("하늘 × 미소·윙크") */
  lifted?: string
  /** 그 캐릭터 조합에서 뺀 태그 없는 빈 값 이름 ("기본 복장" — othersBase는 빼고) */
  baseOut?: string
}

/**
 * 세트를 넣은 뒤 알림 — 더한 값 · 바꾼 전용 프롬프트 · 그대로 둔 값 ("0개를 더했습니다"라고 하지 않는다).
 * 알림에 "되돌리기" 단추가 붙으니 "눌러서 고칠 수 있습니다"는 쓰지 않는다 (축 편집은 바로 열린다)
 */
export function templateResultText(r: TemplateResult): string {
  const keep = r.keepLabel ? `지금까지의 그림은 "${r.keepLabel}"에` : ''
  const who = r.characterName ?? '캐릭터'
  const out = r.othersOut
    ? `${who} 조합만 만듭니다 (${r.othersOut} 조합은 ${r.othersBase ? `태그 없는 "${r.othersBase}"만` : '제외 규칙으로 뺌'}${
        r.othersKept ? ` · 지금까지의 그림이 있는 ${r.othersKept}만 둠` : ''
      })`
    : ''
  const own = r.ownTags && r.added ? out || `태그는 ${who} 조합에만` : ''
  const fill = r.sharedFilled ? `공용 태그가 빈 ${r.sharedFilled}개는 세트 태그로 채웠습니다` : ''
  const base = r.baseOut ? `${who} 조합에서 태그 없는 "${r.baseOut}" 뺌` : ''
  if (r.newAxis) return [`${r.title} ${r.added}개를 넣었습니다`, own, base, keep].filter(Boolean).join(' · ')
  const parts: string[] = []
  if (r.added)
    parts.push(`"${r.axisName}" 축에 ${r.added}개를 더했습니다${!r.perApplied && !r.perKept && !own && !fill ? ' (있던 값은 그대로)' : ''}`)
  if (own) parts.push(own)
  if (fill) parts.push(r.added ? fill : `"${r.axisName}" 축의 ${fill}`)
  if (r.perApplied) parts.push(`${r.added ? '' : `"${r.axisName}" 축에 `}${who} 전용 태그 ${r.perApplied}개를 넣었습니다`)
  if (r.lifted) parts.push(`제외됐던 ${r.lifted} 조합도 만듭니다`)
  if (base) parts.push(base)
  if (r.perKept) parts.push(`있던 값 ${r.perKept}개는 그대로`)
  if (keep) parts.push(keep)
  return parts.length ? parts.join(' · ') : `"${r.axisName}" 축은 그대로입니다`
}
