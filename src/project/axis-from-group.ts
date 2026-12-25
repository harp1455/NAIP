/**
 * 캐릭터 변형 그룹에서 축 가져오기 — 라이브러리 캐릭터에 만들어 둔 의상·표정 … 변형 그룹의 항목을 축의 값
 * (이름 · 파일 이름 · 프롬프트 조각)으로. 빠른 시작 세트(axis-templates)와 같은 길로 넣는다: 같은 종류·이름의 축이
 * 있으면 빠진 값만 더하고, 이미 있는 같은 값이 이 캐릭터에게 다른 프롬프트면 그 캐릭터 전용 프롬프트로 적는다.
 * 새로 더한 값의 태그도 그 캐릭터 전용이다 (공용 태그는 비워 다른 캐릭터 조합에 붙지 않게 — applyAxisTemplate).
 * 순수 함수 (저장소·화면과 무관).
 */
import { variationGroupLabel, type CastCharacter, type VariationGroup, type VariationKind } from '../nai/cast'
import { missingTemplateValues, pairExcluded, perCharacterUpdates, templateTarget, type AxisTemplate, type AxisTemplateValue } from './axis-templates'
import { splitLabelSlug } from './model'
import type { AxisKind, AxisValue, Project } from './types'

/**
 * 변형 그룹 종류 → 축 종류 (자세·행동은 동작, 액세서리·사용자 정의는 사용자 정의).
 * 종류와 상관없이 새 축의 태그는 캐릭터 프롬프트에 넣는다 (groupTemplate의 target — 라이브러리에서도 캐릭터 프롬프트에 붙는 항목이라)
 */
export const GROUP_AXIS_KIND: Record<VariationKind, AxisKind> = {
  outfit: 'outfit',
  expression: 'expression',
  pose: 'action',
  action: 'action',
  accessory: 'custom',
  custom: 'custom'
}

export interface GroupSource {
  /** 프로젝트 캐릭터 id (전용 프롬프트를 적을 자리) */
  characterId: string
  characterName: string
  libraryId: number
  group: VariationGroup
}

/** 프로젝트 캐릭터들의 라이브러리 변형 그룹 (항목이 하나라도 있는 것, 캐릭터 순서대로) */
export function groupSources(project: Pick<Project, 'characters'>, library: readonly CastCharacter[]): GroupSource[] {
  const out: GroupSource[] = []
  for (const c of project.characters) {
    if (c.libraryId === null) continue
    const lib = library.find((x) => x.id === c.libraryId)
    if (!lib) continue
    for (const g of lib.variations) {
      if (!g.items.some((i) => i.label.trim() || i.prompt.trim())) continue
      out.push({ characterId: c.id, characterName: c.name, libraryId: lib.id, group: g })
    }
  }
  return out
}

/**
 * 프롬프트 첫 태그로 파일 이름 만들기 — "smile, open mouth" → smile, "1.2::v-shaped eyebrows::" → v_shaped_eyebrows.
 * 영문·숫자만 남기고 나머지는 _ (만들 수 없으면 undefined)
 */
export function slugFromPrompt(prompt: string): string | undefined {
  const first = prompt.split(',')[0] ?? ''
  const tag = first
    .replace(/^\s*-?\d+(\.\d+)?::/, '')
    .replace(/::\s*$/, '')
    .replace(/[{}[\]()]/g, '')
    .trim()
    .toLowerCase()
  const slug = tag
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32)
    .replace(/_+$/, '')
  return slug || undefined
}

/** 파일 이름으로 그대로 써도 되는 이름인가 (영문·숫자·_- 와 띄어쓰기만) */
const plainName = (s: string): boolean => /^[A-Za-z0-9 _-]+$/.test(s)

/**
 * 그룹 항목 → 축 값. 이름은 항목 이름(괄호 안은 여러 줄 붙여넣기처럼 파일 이름), 없으면 프롬프트 첫 조각.
 * 파일 이름은 괄호 안 → (이름이 한글 등이면) 프롬프트 첫 태그. 같은 이름·파일 이름이 겹치면 뒤에 _2 / " 2"를 붙인다 —
 * 사용자가 정한 파일 이름(괄호 안, 영문 이름 그대로)이 먼저이고, 프롬프트에서 지어낸 것이 비켜 간다
 * ("미소: smile, …"가 앞에 있어도 뒤의 "웃음2 (smile)"은 smile 그대로 — 축의 smile 값과 같은 값으로 보인다).
 * 프롬프트에서 지어낸 파일 이름은 slugAuto — 축의 있던 값과 같은지 볼 때 쓰지 않는다 ("미소"·"웃음"이 둘 다 smile이어도
 * 다른 값). 이름도 프롬프트도 빈 항목("없음" 선택지)은 뺀다
 */
export function groupValues(group: VariationGroup): AxisTemplateValue[] {
  const labels = new Set<string>()
  const files = new Set<string>()
  const unique = (base: string, used: Set<string>, sep: string): string => {
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}${sep}${n}`
    used.add(name.toLowerCase())
    return name
  }
  const rows: { label: string; prompt: string; given?: string; auto: boolean }[] = []
  for (const item of group.items) {
    const prompt = item.prompt.trim()
    const split = splitLabelSlug(item.label)
    const rawLabel = split.label || prompt.split(',')[0].trim().slice(0, 30)
    if (!rawLabel && !prompt) continue
    const label = unique(rawLabel || '이름 없음', labels, ' ')
    rows.push({ label, prompt, given: split.slug, auto: !split.slug && !plainName(label) })
  }
  const slugs = new Map<number, string>()
  // 1) 괄호 안 파일 이름 2) 파일 이름 없는 영문 이름(그대로 파일 이름 — 겹치면 _2를 붙인 파일 이름을 준다) 3) 지어낸 파일 이름
  rows.forEach((r, i) => r.given && slugs.set(i, unique(r.given, files, '_')))
  rows.forEach((r, i) => {
    if (r.given || r.auto) return
    if (files.has(r.label.toLowerCase())) slugs.set(i, unique(r.label, files, '_'))
    else files.add(r.label.toLowerCase())
  })
  rows.forEach((r, i) => {
    const made = r.auto ? slugFromPrompt(r.prompt) : undefined
    if (made) slugs.set(i, unique(made, files, '_'))
  })
  return rows.map((r, i) => {
    const slug = slugs.get(i)
    return { label: r.label, ...(slug ? { slug, ...(r.auto ? { slugAuto: true as const } : {}) } : {}), prompt: r.prompt }
  })
}

/** 그룹 하나를 넣을 세트 (applyAxisTemplate · templateCarry · CarryChoice가 그대로 쓴다) */
export function groupTemplate(src: GroupSource): AxisTemplate {
  const kind = GROUP_AXIS_KIND[src.group.kind]
  const name = variationGroupLabel(src.group)
  return {
    id: `group:${src.libraryId}:${src.group.id}:${src.characterId}`,
    kind,
    title: `${src.characterName} · ${name}`,
    axisName: name,
    values: groupValues(src.group),
    // 변형 그룹 항목은 라이브러리에서도 캐릭터 프롬프트에 붙는다 (사용자 정의 축의 기본 "메인 프롬프트"로 옮기지 않게)
    target: 'character',
    // 의상·표정은 이름이 달라도 같은 종류의 축에 (빠른 시작 세트와 같이), 그 밖에는 같은 이름의 축에만
    fromGroup: { characterId: src.characterId, characterName: src.characterName, strictName: kind !== 'outfit' && kind !== 'expression' }
  }
}

/** 전에 가져온 변형 그룹에 그 뒤 생긴 항목 (행렬 위 알림 "도윤 · 복장에 새 값 1개 — 넣기") */
export interface GroupNews {
  /** 알린 항목만 담은 그룹 세트 (넣기가 이것만 넣는다 — 이름만 바뀐 항목 등이 덤으로 들어가지 않게) */
  template: AxisTemplate
  axisName: string
  /** 이 캐릭터에게 새 항목 이름 */
  labels: string[]
}

/** 태그 비교용 (띄어쓰기·대소문자 무시) */
const normTags = (s: string | undefined): string => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase()

/** 이 캐릭터 조합에 들어가는 태그 (전용이 있으면 전용, 없으면 공용) */
const tagsFor = (v: AxisValue, who: string): string => (v.perCharacter?.[who]?.trim() ? v.perCharacter[who] : (v.prompt ?? ''))

/**
 * 가져온 축 값은 그룹을 복사한 것이라 라이브러리 그룹에 항목을 더해도 행렬에는 들어가지 않는다 — 그 축에 그 캐릭터 그룹이 적은
 * 태그(groupTags)가 있는 값이 하나라도 있으면 가져온 그룹으로 보고, 이 캐릭터에게 새 항목을 알린다 (넣기는 축 추가와 같은 길):
 * 축에 없는 항목, 그리고 같은 이름의 값은 있지만 이 캐릭터의 태그가 없는 항목 (정장·잠옷처럼 다른 캐릭터의 그룹에서 온 값 —
 * 공용 태그가 비었거나 "그 캐릭터 조합만"으로 이 캐릭터 조합이 빠져 있다. 사용자가 적은 전용 태그·제외 규칙이 있으면 알리지 않는다).
 * 이 캐릭터에게 같은 태그를 주는 값이 이미 있으면 새 항목이 아니다 — 그룹이나 축에서 이름만 바꾼 것 (넣으면 같은 그림을 두 번 만든다)
 */
export function groupNews(project: Pick<Project, 'characters' | 'axes' | 'exclusions'>, library: readonly CastCharacter[]): GroupNews[] {
  const out: GroupNews[] = []
  const userRules = { exclusions: project.exclusions.filter((r) => !r.ownerOnly) }
  for (const src of groupSources(project, library)) {
    const t = groupTemplate(src)
    const who = src.characterId
    const axis = templateTarget(project, t)
    if (!axis?.values.some((v) => v.groupTags?.[who] !== undefined)) continue
    const missing = new Set(missingTemplateValues(axis, t))
    const untagged = new Set(
      perCharacterUpdates(axis, t)
        .filter((u) => {
          const x = axis.values.find((v) => v.id === u.valueId)
          return (
            !!x &&
            x.enabled !== false &&
            !u.replace &&
            !u.group &&
            x.groupTags?.[who] === undefined &&
            (!u.before.trim() || pairExcluded(project, axis.id, who, x.id, true)) &&
            !pairExcluded(userRules, axis.id, who, x.id)
          )
        })
        .map((u) => (u.from ?? u.label).trim().toLowerCase())
    )
    const values = t.values.filter((v) => {
      if (!missing.has(v) && !untagged.has(v.label.trim().toLowerCase())) return false
      const tags = normTags(v.prompt)
      return !tags || !axis.values.some((x) => normTags(tagsFor(x, who)) === tags || normTags(x.groupTags?.[who]) === tags)
    })
    if (values.length) out.push({ template: { ...t, values }, axisName: axis.name, labels: values.map((v) => v.label) })
  }
  return out
}
