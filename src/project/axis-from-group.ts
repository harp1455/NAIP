/**
 * 캐릭터 변형 그룹에서 축 가져오기 — 라이브러리 캐릭터에 만들어 둔 의상·표정 … 변형 그룹의 항목을 축의 값
 * (이름 · 파일 이름 · 프롬프트 조각)으로. 빠른 시작 세트(axis-templates)와 같은 길로 넣는다: 같은 종류·이름의 축이
 * 있으면 빠진 값만 더하고, 이미 있는 같은 값이 이 캐릭터에게 다른 프롬프트면 그 캐릭터 전용 프롬프트로 적는다.
 * 새로 더한 값의 태그도 그 캐릭터 전용이다 (공용 태그는 비워 다른 캐릭터 조합에 붙지 않게 — applyAxisTemplate).
 * 순수 함수 (저장소·화면과 무관).
 */
import { variationGroupLabel, type CastCharacter, type VariationGroup, type VariationKind } from '../nai/cast'
import type { AxisTemplate, AxisTemplateValue } from './axis-templates'
import { splitLabelSlug } from './model'
import type { AxisKind, Project } from './types'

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
 * 파일 이름은 괄호 안 → (이름이 한글 등이면) 프롬프트 첫 태그. 같은 이름·파일 이름이 겹치면 뒤에 _2 / " 2"를 붙인다.
 * 프롬프트에서 지어낸 파일 이름은 slugAuto — 축의 있던 값과 같은지 볼 때 쓰지 않는다 ("미소"·"웃음"이 둘 다 smile이어도
 * 다른 값). 이름도 프롬프트도 빈 항목("없음" 선택지)은 뺀다
 */
export function groupValues(group: VariationGroup): AxisTemplateValue[] {
  const out: AxisTemplateValue[] = []
  const labels = new Set<string>()
  const slugs = new Set<string>()
  const unique = (base: string, used: Set<string>, sep: string): string => {
    let name = base
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}${sep}${n}`
    used.add(name.toLowerCase())
    return name
  }
  for (const item of group.items) {
    const prompt = item.prompt.trim()
    const split = splitLabelSlug(item.label)
    const rawLabel = split.label || prompt.split(',')[0].trim().slice(0, 30)
    if (!rawLabel && !prompt) continue
    const label = unique(rawLabel || '이름 없음', labels, ' ')
    const auto = !split.slug && !plainName(label)
    const rawSlug = split.slug ?? (auto ? slugFromPrompt(prompt) : undefined)
    const slug = rawSlug ? unique(rawSlug, slugs, '_') : undefined
    out.push({ label, ...(slug ? { slug, ...(auto ? { slugAuto: true } : {}) } : {}), prompt })
  }
  return out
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
