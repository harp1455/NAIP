/**
 * 축 추가 — 빠른 시작 세트(표정 기본 세트 등), 프로젝트 캐릭터의 라이브러리 변형 그룹, 빈 축. 세트는 같은 종류의 축이
 * 있으면 그 축에 빠진 값만 더하고(있던 값은 그대로), 없으면 새 축으로 만든다. 넣은 뒤에는 축 편집 시트가 열려 바로 고칠 수 있다.
 * 이미 그림이 있는데 세트가 새 축이 되면 지금까지의 그림이 값 하나의 조합으로 들어가니, 어느 값에 둘지 먼저 묻는다.
 * 변형 그룹이 있던 값의 그 캐릭터 태그를 바꾸게 되면 무엇이 바뀌는지 보여 주고 먼저 묻는다 (적어 둔 전용 태그를 말없이 덮어쓰지 않게).
 * 변형 그룹의 태그는 그 캐릭터 조합에만 들어간다 (새 값도). 다른 캐릭터가 있으면 그 캐릭터들 × 새 값 조합을 만들지 먼저 묻는다
 * (만들면 태그 없는 같은 프롬프트가 값마다 한 벌씩 생성된다 — 기본은 제외 규칙으로 빼기). 뒤에 그 캐릭터들도 그 값의 태그를 받게 되면
 * (자기 그룹의 전용 태그, 빠른 시작 세트가 채운 공용 태그) 그 제외를 풀고, 세트 줄·질문·알림이 "제외됐던 하늘 × 미소 조합도 만듦"이라고 알린다.
 * 넣은 뒤 알림의 "되돌리기"로 되돌린다
 */
import { useMemo, useState, type ReactNode } from 'react'
import { Plus, Sparkles, UserRound, X } from 'lucide-react'
import {
  AXIS_KIND_LABEL,
  AXIS_TEMPLATES,
  applyAxisTemplate,
  groupNews,
  groupSources,
  groupTemplate,
  keepValueFor,
  missingTemplateValues,
  pairExcluded,
  perCharacterToApply,
  perCharacterUpdates,
  sharedFills,
  templateCarry,
  templateResultText,
  templatePairs,
  templateTarget,
  useProjects,
  type AxisKind,
  type AxisTemplate,
  type GroupNews,
  type LiftedPair,
  type PerCharacterMode,
  type Project
} from '../../project'
import { useSectionOpen } from '../../lib/sections'
import { useCharacters } from '../../stores/characters'
import { toast } from '../../stores/toast'
import { Button, IconButton, Sheet } from '../ui'
import { confirmKeyChange } from './EditorSheets'

const EMPTY_KINDS: AxisKind[] = ['expression', 'outfit', 'situation', 'location', 'action', 'custom']

/**
 * 세트를 넣고 넣은 축 id (취소했거나 더할 것이 없으면 null).
 * keepExisting: 지금까지의 그림을 세트 첫 값 대신 따로 만든 빈 값("기본 의상")에 둔다 (CarryChoice에서 고름).
 * perCharacter: 변형 그룹이 있던 값의 그 캐릭터 태그를 어디까지 바꿀지 (PerCharacterChoice에서 고름 — 고르지 않았으면 그대로).
 * onlyOwner: 변형 그룹의 새 값은 그 캐릭터 조합만 (OthersChoice에서 고름 — 다른 캐릭터 × 새 값을 제외 규칙으로)
 */
export function insertTemplate(
  p: Project,
  t: AxisTemplate,
  opts: { keepExisting?: boolean; perCharacter?: PerCharacterMode; onlyOwner?: boolean } = {}
): string | null {
  const target = templateTarget(p, t)
  const adds = missingTemplateValues(target, t)
  const updates = perCharacterUpdates(target, t)
  const fills = sharedFills(target, t).length
  const mode = opts.perCharacter ?? 'none'
  const applied = perCharacterToApply(updates, mode).length
  if (!adds.length && !applied && !fills) {
    toast(updates.length ? `"${target?.name ?? t.axisName}" 축은 그대로입니다` : `"${target?.name ?? t.axisName}" 축에 ${t.title}의 값이 이미 모두 있습니다`)
    return target?.id ?? null
  }
  const full = { ...opts, perCharacter: mode }
  const pre = applyAxisTemplate(p, t, full)
  const next = pre.project
  if (!confirmKeyChange(p, next, `${t.title}을(를) 넣으면`, true)) return null
  // 제외 규칙으로 뺀 캐릭터 · 그 캐릭터들에게 더한 빈 값 · 지금까지의 그림이 있어 빼지 않은 새 값 (알림 글)
  const outIds = pre.excluded?.when.character ?? []
  const outValues = new Set(pre.excluded?.when[pre.axisId] ?? [])
  const axisAfter = next.axes.find((a) => a.id === pre.axisId)
  const labelOf = (id: string): string => axisAfter?.values.find((v) => v.id === id)?.label ?? ''
  const keptForImages = pre.excluded ? pre.added.filter((id) => !outValues.has(id) && axisAfter?.values.find((v) => v.id === id)?.groupTags) : []
  // 그 캐릭터 조합에서 뺀 태그 없는 빈 값 (다른 캐릭터 몫으로 방금 더한 빈 값은 위 글이 말한다)
  const baseOut = (pre.baseExcluded?.when[pre.axisId] ?? []).filter((id) => id !== pre.othersBase)
  // 빠른 시작 세트는 id로, 변형 그룹 세트는 그대로 넘긴다 (저장소가 같은 applyAxisTemplate로 넣는다)
  const r = useProjects.getState().insertAxisTemplate(p.id, t.fromGroup ? t : t.id, full)
  if (!r) return null
  toast(
    templateResultText({
      axisName: target?.name ?? t.axisName,
      newAxis: !target,
      title: t.title,
      added: adds.length,
      perApplied: applied,
      perKept: updates.length - applied,
      characterName: t.fromGroup?.characterName,
      keepLabel: opts.keepExisting ? keepValueFor(t).label : undefined,
      ownTags: otherCharacters(p, t).length > 0 && adds.some((v) => v.prompt.trim()),
      othersOut: outIds.length ? nameList(p.characters.filter((c) => outIds.includes(c.id))) : undefined,
      othersBase: pre.othersBase ? labelOf(pre.othersBase) : undefined,
      baseOut: baseOut.length ? baseOut.map(labelOf).join('·') : undefined,
      othersKept: keptForImages.length ? keptForImages.map(labelOf).join('·') : undefined,
      sharedFilled: fills,
      lifted: pre.lifted.length ? liftText(p, axisAfter, pre.lifted) : undefined
    }),
    false,
    {
      label: '되돌리기',
      run: () => {
        const ok = useProjects.getState().undoAxisTemplate(p.id, r.undo)
        toast(ok ? `${t.title}을(를) 넣기 전으로 되돌렸습니다` : '그 사이 축·그림이 바뀌어 되돌리지 않았습니다 — 축 편집에서 직접 고쳐 주세요', !ok)
      }
    }
  )
  return r.axisId
}

/** 변형 그룹을 넣을 때 그 캐릭터 말고 프로젝트의 다른 캐릭터 (빠른 시작 세트면 없음) */
function otherCharacters(p: Project, t: AxisTemplate): Project['characters'] {
  const who = t.fromGroup?.characterId
  return who ? p.characters.filter((c) => c.id !== who) : []
}

/** "하늘·유령", 셋 넘으면 "하늘·유령 외 2명" */
function nameList(list: readonly { name: string }[]): string {
  const head = list.slice(0, 2).map((c) => c.name).join('·')
  return list.length > 2 ? `${head} 외 ${list.length - 2}명` : head
}

/** "미소·윙크", 넷 넘으면 "미소·윙크·화남·울음 외 2개" */
function labelList(labels: readonly string[]): string {
  const head = labels.slice(0, 4).join('·')
  return labels.length > 4 ? `${head} 외 ${labels.length - 4}개` : head
}

/**
 * 제외 규칙에서 푼 캐릭터 × 값 — 같은 값들을 푼 캐릭터끼리 묶어 "하늘 × 미소·윙크", "하늘·유령 × 윙크".
 * 묶음이 셋 이상이면 앞의 둘만 보이고 "외"를 붙인다
 */
function liftText(p: Project, axis: { values: readonly { id: string; label: string }[] } | undefined, pairs: readonly LiftedPair[]): string {
  const byChar = new Map<string, string[]>()
  for (const x of pairs) byChar.set(x.characterId, [...(byChar.get(x.characterId) ?? []), x.valueId])
  const groups = new Map<string, { chars: string[]; values: string[] }>()
  for (const [c, values] of byChar) {
    const key = values.join(',')
    const g = groups.get(key) ?? { chars: [], values }
    g.chars.push(c)
    groups.set(key, g)
  }
  const label = (id: string): string => axis?.values.find((v) => v.id === id)?.label ?? '?'
  const parts = [...groups.values()].map(
    (g) => `${nameList(g.chars.map((c) => ({ name: p.characters.find((x) => x.id === c)?.name ?? '?' })))} × ${labelList(g.values.map(label))}`
  )
  return parts.length > 2 ? `${parts.slice(0, 2).join(', ')} 외` : parts.join(', ')
}

/**
 * 세트 한 줄 설명 — 어디에 무엇이 들어가는지 (지금까지의 그림이 옮겨지면 그것도).
 * 변형 그룹이 새 값을 더하고 다른 캐릭터가 있으면 그 캐릭터들 조합은 태그 없이 만들어진다고 (others)
 */
function templateNote(p: Project, t: AxisTemplate): { text: string; full: boolean; carry: string | null; others: string | null } {
  const target = templateTarget(p, t)
  const carry = templateCarry(p, t)
  const carryText = carry ? `지금까지의 그림 ${carry.images}장을 어느 값에 둘지 먼저 묻습니다` : null
  const missing = missingTemplateValues(target, t)
  const rest = otherCharacters(p, t)
  const others = asksOthers(p, t) ? `태그는 ${t.fromGroup!.characterName} 조합에만 · ${nameList(rest)} 조합을 만들지 먼저 묻습니다` : null
  if (!target) return { text: `새 "${t.axisName}" 축으로 ${t.values.length}개`, full: false, carry: carryText, others }
  const n = missing.length
  const updates = perCharacterUpdates(target, t)
  const per = updates.length
  const perText = per && t.fromGroup ? `${t.fromGroup.characterName} 태그가 다른 있던 값 ${per}개는 바꿀지 묻습니다` : ''
  // 빠른 시작 세트: 그룹에서 가져와 공용 태그가 빈 값은 세트 태그로 채운다 (이름이 다르면 "미소←웃음")
  const fills = sharedFills(target, t)
  const fillText = fills.length
    ? `공용 태그가 빈 ${fills.length}개(${fills.map((f) => (f.from ? `${f.label}←${f.from}` : f.label)).join('·')})는 세트 태그로 채움`
    : ''
  // 채우면 다른 캐릭터도 그 태그를 받으니 "조합만" 제외 규칙에서 그 값을 푼다
  const lifted = fills.length ? applyAxisTemplate(p, t).lifted : []
  const liftNote = lifted.length ? `제외됐던 ${liftText(p, target, lifted)} 조합도 만듦` : ''
  // 이름이 다른데 괄호 안 파일 이름이 같아 있는 값으로 보는 것 (위에서 이미 이름을 보인 것은 빼고)
  const pairs = templatePairs(target, t).filter((x) => !fills.some((f) => f.from === x.label) && !updates.some((u) => u.from === x.label))
  const pairText = pairs.length ? `같은 파일 이름이라 있는 값으로 봄: ${pairs.map((x) => `${x.label}→${x.to}`).join('·')}` : ''
  const extra = [perText, fillText, liftNote, pairText].filter(Boolean).join(' · ')
  if (n) return { text: `"${target.name}" 축에 없는 ${n}개만 더함${extra ? ` · ${extra}` : ''}`, full: false, carry: carryText, others }
  return extra
    ? { text: `"${target.name}" 축에 모두 있음 · ${extra}`, full: false, carry: null, others: null }
    : { text: `"${target.name}" 축에 이미 모두 있음`, full: true, carry: null, others: null }
}

/** 변형 그룹이 태그 있는 새 값을 더하고 다른 캐릭터가 있다 — 그 캐릭터들 조합을 만들지 묻는다 (OthersChoice) */
function asksOthers(p: Project, t: AxisTemplate): boolean {
  return !!t.fromGroup && otherCharacters(p, t).length > 0 && missingTemplateValues(templateTarget(p, t), t).some((v) => v.prompt.trim())
}

/**
 * 변형 그룹을 넣기 전 — 있던 값 중 이 캐릭터의 태그가 그룹과 다른 것을 보여 주고 어떻게 할지 묻는다.
 * 전용 태그를 이미 적어 둔 값은 "덮어씀"으로 따로 표시하고, 그것만 두고 나머지를 바꾸는 길도 준다.
 * 적어 둔 전용 태그를 덮어쓰게 되면 덮어쓰지 않는 쪽이 주 단추이고 덮어쓰기는 맨 아래 보통 단추다.
 * 그룹 항목 이름이 값 이름과 다르면(괄호 안 파일 이름이 같아 같은 값으로 본 것) "웃음 ← 미소"처럼 함께 보인다.
 * 앞서 다른 캐릭터의 그룹을 "조합만"으로 넣어 이 캐릭터 × 그 값이 빠져 있으면 바꿀 때 그 제외를 푼다고 알린다
 */
export function PerCharacterChoice(props: {
  project: Project
  template: AxisTemplate
  onPick: (mode: PerCharacterMode) => void
  onCancel: () => void
}): ReactNode {
  const t = props.template
  const target = templateTarget(props.project, t)
  const updates = perCharacterUpdates(target, t)
  const missing = missingTemplateValues(target, t)
  const adds = missing.length
  const who = t.fromGroup?.characterName ?? '캐릭터'
  const replaces = updates.filter((u) => u.replace).length
  const fills = updates.length - replaces
  // 모두 전에 그룹이 적은 태그다 (라이브러리 그룹을 고친 뒤 다시 가져오기)
  const resync = updates.length > 0 && updates.every((u) => u.group)
  // 덮어쓰지 않는 쪽 (덮어쓸 것이 없으면 모두 바꾸기가 곧 안전한 쪽). 주 단추로 맨 위에
  const safe: PerCharacterMode | null = !replaces ? 'all' : fills ? 'fill' : adds ? 'none' : null
  const options: { mode: PerCharacterMode; label: string }[] = [
    ...(replaces > 0 && fills > 0 ? [{ mode: 'fill' as const, label: `적어 둔 전용 태그 ${replaces}개는 두고 ${fills}개만 바꾸기` }] : []),
    ...(adds > 0 ? [{ mode: 'none' as const, label: `있던 값은 그대로 · 새 값 ${adds}개만 더하기` }] : []),
    {
      mode: 'all' as const,
      label: replaces
        ? `적어 둔 ${replaces}개도 덮어쓰고 모두 바꾸기 (${updates.length}개)`
        : resync
          ? `그룹의 새 태그로 바꾸기 (${updates.length}개)`
          : `${who} 태그로 바꾸기 (${updates.length}개)`
    }
  ].sort((x, y) => Number(y.mode === safe) - Number(x.mode === safe))
  return (
    <section aria-label="있던 값의 태그" className="flex flex-col gap-2 rounded-lg border border-tag-meta/40 bg-tag-meta/10 p-3">
      <p className="text-sm">
        "{target?.name ?? t.axisName}" 축의 있던 값 {updates.length}개는 {who} 태그가 그룹과 다릅니다. 바꿀까요?
      </p>
      <ul className="flex flex-col gap-1.5" aria-label="바뀌는 값">
        {updates.map((u) => (
          <li key={u.valueId} className="rounded-md bg-field px-2.5 py-1.5 text-xs">
            <span className="flex flex-wrap items-baseline gap-x-1.5">
              <b className="font-semibold">{u.label}</b>
              {u.from && <span className="text-[11px]">← 그룹의 "{u.from}"</span>}
              <span className={u.replace ? 'text-[11px] text-danger' : 'text-[11px] text-dim'}>
                {u.replace ? `적어 둔 ${who} 전용 태그를 덮어씀` : u.group ? `전에 그룹에서 넣은 태그를 새 태그로` : `공용 태그 대신 ${who} 전용으로`}
              </span>
              {target && t.fromGroup && pairExcluded(props.project, target.id, t.fromGroup.characterId, u.valueId, true) && (
                <span className="text-[11px] text-tag-meta">바꾸면 제외됐던 {who} 조합도 만듦</span>
              )}
            </span>
            <span className="block break-words font-mono text-[11px] text-dim line-through">{u.before || '(비어 있음)'}</span>
            <span className="block break-words font-mono text-[11px]">{u.prompt}</span>
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-dim">
        바꾸면 {who} 조합에만 그룹의 태그가 들어갑니다. 공용 태그와 다른 캐릭터는 그대로입니다.
        {asksOthers(props.project, t)
          ? ` 새 값 ${adds}개도 태그는 ${who} 전용입니다 (${nameList(otherCharacters(props.project, t))} 조합을 만들지는 다음에 묻습니다).`
          : ''}
      </p>
      {options.map((o) => (
        <Button
          key={o.mode}
          variant={o.mode === safe ? 'primary' : 'default'}
          className="h-auto min-h-11 py-1.5 text-center"
          onClick={() => props.onPick(o.mode)}
        >
          <span className="whitespace-normal">{o.label}</span>
        </Button>
      ))}
      <Button variant="ghost" onClick={props.onCancel}>
        취소
      </Button>
    </section>
  )
}

/**
 * 변형 그룹이 태그 있는 새 값을 더하고 프로젝트에 다른 캐릭터가 있을 때 — 그 캐릭터 조합만 만들지(다른 캐릭터 × 새 값은
 * 제외 규칙 하나로), 다른 캐릭터 조합도 태그 없이 만들지. 태그 없는 다른 캐릭터 조합은 값마다 같은 프롬프트라 같은 그림을
 * 값마다 한 벌씩 생성하고 값 이름으로 내보내게 되니 "그 캐릭터 조합만"이 주 단추다
 */
export function OthersChoice(props: { project: Project; template: AxisTemplate; onPick: (onlyOwner: boolean) => void; onCancel: () => void }): ReactNode {
  const t = props.template
  const tagged = missingTemplateValues(templateTarget(props.project, t), t).filter((v) => v.prompt.trim())
  const who = t.fromGroup?.characterName ?? '캐릭터'
  const others = nameList(otherCharacters(props.project, t))
  const labels = tagged.length > 4 ? `${tagged.slice(0, 4).map((v) => v.label).join('·')} 외 ${tagged.length - 4}개` : tagged.map((v) => v.label).join('·')
  // 새 축이고 옮길 그림도 없으면 다른 캐릭터가 쓸 값이 없다 — 태그 없는 빈 값을 더해 거기서 만든다 (applyAxisTemplate onlyOwner)
  const target = templateTarget(props.project, t)
  const base = !target?.values.some((v) => v.enabled !== false) && !templateCarry(props.project, t) ? keepValueFor(t).label : null
  return (
    <section aria-label="다른 캐릭터 조합" className="flex flex-col gap-2 rounded-lg border border-tag-meta/40 bg-tag-meta/10 p-3">
      <p className="text-sm">
        새 값 {tagged.length}개({labels})의 태그는 {who} 전용입니다. {others} 조합도 만들까요?
      </p>
      <p className="text-[11px] text-dim">
        만들면 {others} 조합은 이 태그 없이 그려져, 값마다 같은 프롬프트로 한 번씩 더 생성되고 값 이름으로 내보내집니다.
      </p>
      <Button variant="primary" className="h-auto min-h-11 flex-col gap-0 px-3 py-1.5 text-center" onClick={() => props.onPick(true)}>
        <span>{who} 조합만 만들기</span>
        <span className="whitespace-normal text-[11px] font-normal opacity-80">
          {base
            ? `태그 없는 "${base}" 값을 더해 ${others} 조합은 거기서 한 벌만 만듭니다 (${who} 조합은 자기 값만 · 나머지는 제외 규칙)`
            : `${others} × 새 값은 제외 규칙으로 뺍니다 (설정의 제외 규칙에서 지울 수 있음)`}
        </span>
      </Button>
      <Button variant="default" className="h-auto min-h-11 flex-col gap-0 px-3 py-1.5 text-center" onClick={() => props.onPick(false)}>
        <span>{others} 조합도 만들기</span>
        <span className="whitespace-normal text-[11px] font-normal text-dim">이 태그 없이 · 값 편집에서 캐릭터별 태그를 적을 수 있습니다</span>
      </Button>
      <Button variant="ghost" onClick={props.onCancel}>
        취소
      </Button>
    </section>
  )
}

/**
 * 세트를 넣기 전 — 지금까지 만든 그림을 세트 첫 값(교복)에 둘지, 빈 값(기본 의상)을 따로 만들어 둘지.
 * 그 그림은 이 축의 태그 없이 만든 것이라 기본은 빈 값 쪽이다 (교복으로 두면 파일 이름에도 uniform이 붙는다)
 */
export function CarryChoice(props: { project: Project; template: AxisTemplate; onPick: (keepExisting: boolean) => void; onCancel: () => void }): ReactNode {
  const t = props.template
  const carry = templateCarry(props.project, t)
  if (!carry) return null
  const keep = keepValueFor(t)
  return (
    <section aria-label="지금까지의 그림" className="flex flex-col gap-2 rounded-lg border border-tag-meta/40 bg-tag-meta/10 p-3">
      <p className="text-sm">
        지금까지 만든 그림 {carry.images}장{carry.adopted ? ` (채택 ${carry.adopted}장)` : ''}은 어느 값에 둘까요?
      </p>
      <p className="text-[11px] text-dim">
        {t.title}을(를) 넣으면 지금까지의 그림은 새 "{t.axisName}" 값 하나의 조합으로 들어가고, 내보낼 때 파일 이름에도 그 값이 붙습니다.
      </p>
      <Button variant="primary" className="h-auto min-h-11 flex-col gap-0 px-3 py-1.5 text-center" onClick={() => props.onPick(true)}>
        <span className="whitespace-normal">"{keep.label}" 값을 따로 만들어 거기에</span>
        <span className="whitespace-normal text-[11px] font-normal opacity-80">
          {t.axisName} 태그 없이 만든 그림이라 이쪽이 맞습니다 (파일 이름 {keep.slug})
        </span>
      </Button>
      <Button variant="default" className="h-auto min-h-11 flex-col gap-0 px-3 py-1.5 text-center" onClick={() => props.onPick(false)}>
        <span className="whitespace-normal">"{carry.label}"에 넣기</span>
        <span className="whitespace-normal text-[11px] font-normal text-dim">{carry.label} 태그 없이 만든 그림도 {carry.label} 조합이 됩니다</span>
      </Button>
      <Button variant="ghost" onClick={props.onCancel}>
        취소
      </Button>
    </section>
  )
}

/** 세트 한 줄 (빠른 시작 세트·변형 그룹 공용) */
function TemplateRow(props: { project: Project; template: AxisTemplate; onPick: (t: AxisTemplate) => void }): ReactNode {
  const t = props.template
  const note = templateNote(props.project, t)
  return (
    <li>
      <button
        type="button"
        disabled={note.full}
        onClick={() => props.onPick(t)}
        className="flex w-full items-center gap-2 rounded-lg border border-line bg-field px-3 py-2.5 text-left active:bg-raised disabled:opacity-60"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm">{t.title}</span>
          <span className="block truncate text-[11px] text-dim">{t.values.map((v) => v.label).join(' · ')}</span>
          <span className="block text-[11px] text-accent">{note.text}</span>
          {note.others && <span className="block text-[11px] text-dim">{note.others}</span>}
          {note.carry && <span className="block text-[11px] text-tag-meta">{note.carry}</span>}
        </span>
        <Plus size={18} className="shrink-0 text-dim" />
      </button>
    </li>
  )
}

/**
 * 세트 하나를 넣는 흐름 — 묻는 것이 있으면 차례로 묻고(per: 있던 값의 캐릭터 태그를 바꿀지 → others: 다른 캐릭터 × 새 값 조합을
 * 만들지 → carry: 지금까지의 그림을 어디에 둘지) 넣는다. onDone은 넣은 축 id(취소·더할 것 없음이면 null)를 받는다.
 * view: 묻는 중인 시트 (아니면 null). onClose가 없으면 시트를 닫으면 묻기만 그만둔다
 */
function useTemplateFlow(p: Project, onDone: (id: string | null) => void, onClose?: () => void): { pick: (t: AxisTemplate) => void; view: ReactNode } {
  /** 넣기 전에 묻는 중인 세트 — mode·onlyOwner는 앞에서 고른 것 */
  const [asking, setAsking] = useState<{
    t: AxisTemplate
    step: 'per' | 'others' | 'carry'
    mode?: PerCharacterMode
    onlyOwner?: boolean
  } | null>(null)
  const insert = (t: AxisTemplate, opts: Parameters<typeof insertTemplate>[2]): void => {
    const id = insertTemplate(p, t, opts)
    if (id) setAsking(null)
    onDone(id)
  }
  const proceed = (t: AxisTemplate, mode?: PerCharacterMode, onlyOwner?: boolean): void => {
    if (templateCarry(p, t)) setAsking({ t, step: 'carry', mode, onlyOwner })
    else insert(t, { perCharacter: mode, onlyOwner })
  }
  const others = (t: AxisTemplate, mode?: PerCharacterMode): void => {
    if (asksOthers(p, t)) setAsking({ t, step: 'others', mode })
    else proceed(t, mode)
  }
  const pick = (t: AxisTemplate): void => {
    if (perCharacterUpdates(templateTarget(p, t), t).length) setAsking({ t, step: 'per' })
    else others(t)
  }
  const a = asking
  const view = a ? (
    <Sheet title={a.t.title} onClose={onClose ?? (() => setAsking(null))}>
      {a.step === 'per' ? (
        <PerCharacterChoice project={p} template={a.t} onPick={(mode) => others(a.t, mode)} onCancel={() => setAsking(null)} />
      ) : a.step === 'others' ? (
        <OthersChoice project={p} template={a.t} onPick={(onlyOwner) => proceed(a.t, a.mode, onlyOwner)} onCancel={() => setAsking(null)} />
      ) : (
        <CarryChoice
          project={p}
          template={a.t}
          onPick={(keepExisting) => insert(a.t, { keepExisting, perCharacter: a.mode, onlyOwner: a.onlyOwner })}
          onCancel={() => setAsking(null)}
        />
      )}
    </Sheet>
  ) : null
  return { pick, view }
}

/**
 * 행렬 위 한 줄 — 전에 가져온 변형 그룹에 새 항목이 생겼다 ("도윤 · 복장에 새 값 1개 (수영복)"). 넣기는 축 추가와 같은 길
 * (묻는 것이 있으면 묻는다), 닫으면 그 항목들은 이 기기에서 다시 알리지 않는다 (항목이 또 생기면 다시)
 */
export function GroupNewsCard(props: { project: Project }): ReactNode {
  const p = props.project
  const library = useCharacters((s) => s.characters)
  const news = useMemo(() => groupNews(p, library), [p, library])
  const flow = useTemplateFlow(p, () => {})
  if (!news.length && !flow.view) return null
  return (
    <>
      {news.map((n) => (
        <GroupNewsRow key={n.template.id} project={p} news={n} onAdd={() => flow.pick(n.template)} />
      ))}
      {flow.view}
    </>
  )
}

function GroupNewsRow(props: { project: Project; news: GroupNews; onAdd: () => void }): ReactNode {
  const n = props.news
  const [shown, setShown] = useSectionOpen(`notice:group-news:${props.project.id}:${n.template.id}:${n.labels.join('|')}`, true)
  if (!shown) return null
  return (
    <div role="status" className="mt-2 flex items-center gap-1 rounded-lg border border-line bg-field py-1 pl-3 pr-1">
      <span className="min-w-0 flex-1 text-xs">
        {n.template.title}에 새 값 {n.labels.length}개{' '}
        <span className="text-dim">
          ({labelList(n.labels)}){n.axisName !== n.template.axisName ? ` → "${n.axisName}" 축` : ''}
        </span>
      </span>
      <Button variant="default" className="shrink-0 px-3" onClick={props.onAdd}>
        넣기
      </Button>
      <IconButton label="이 알림 닫기" onClick={() => setShown(false)}>
        <X size={16} />
      </IconButton>
    </div>
  )
}

export function AxisAddSheet(props: { project: Project; onAdded: (axisId: string) => void; onClose: () => void }): ReactNode {
  const p = props.project
  const library = useCharacters((s) => s.characters)
  // 프로젝트 캐릭터의 라이브러리 변형 그룹 (의상·표정 …) — 축 값으로 바로 가져온다
  const groups = useMemo(() => groupSources(p, library).map(groupTemplate), [p, library])
  const done = (id: string | null): void => {
    if (!id) return
    props.onClose()
    props.onAdded(id)
  }
  const { pick, view } = useTemplateFlow(p, done, props.onClose)
  if (view) return view
  return (
    <Sheet title="축 추가" onClose={props.onClose}>
      <div className="flex flex-col gap-4">
        <p className="text-xs text-dim">
          축은 캐릭터와 곱할 항목입니다. 축의 값(예: 표정 축의 웃음·울음)마다 그림이 따로 만들어집니다. 캐릭터 2명 × 표정 6개 = 조합 12개.
        </p>
        <section>
          <h3 className="mb-1.5 flex items-center gap-1 text-xs font-semibold">
            <Sparkles size={14} className="text-accent" />
            빠른 시작 세트
          </h3>
          <ul className="flex flex-col gap-1.5">
            {AXIS_TEMPLATES.map((t) => (
              <TemplateRow key={t.id} project={p} template={t} onPick={pick} />
            ))}
          </ul>
          <p className="mt-1.5 text-[11px] text-dim">넣은 뒤 값 이름·파일 이름·태그를 고치거나 지울 수 있습니다.</p>
        </section>
        {groups.length > 0 && (
          <section>
            <h3 className="mb-1.5 flex items-center gap-1 text-xs font-semibold">
              <UserRound size={14} className="text-accent" />
              캐릭터 변형 그룹에서
            </h3>
            <ul className="flex flex-col gap-1.5" aria-label="캐릭터 변형 그룹">
              {groups.map((t) => (
                <TemplateRow key={t.id} project={p} template={t} onPick={pick} />
              ))}
            </ul>
            <p className="mt-1.5 text-[11px] text-dim">
              라이브러리 캐릭터에 만들어 둔 그룹의 항목을 값(이름·파일 이름·태그)으로 가져옵니다. 태그는 그 캐릭터 조합에만 들어가고, 다른
              캐릭터 조합을 만들지는 먼저 묻습니다. 축에 같은 이름(또는 괄호 안 파일 이름)의 값이 이미 있고 태그가 다르면 바꿀지도 묻습니다. 넣은
              뒤 알림의 "되돌리기"로 되돌릴 수 있습니다.
            </p>
          </section>
        )}
        <section>
          <h3 className="mb-1.5 text-xs font-semibold">빈 축</h3>
          <div className="grid grid-cols-3 gap-1.5">
            {EMPTY_KINDS.map((k) => (
              <Button
                key={k}
                variant="default"
                className="px-2"
                onClick={() => done(useProjects.getState().addAxis(p.id, k))}
              >
                {AXIS_KIND_LABEL[k]}
              </Button>
            ))}
          </div>
          <p className="mt-1.5 text-[11px] text-dim">종류에 따라 파일 이름 변수({'{emotion}'}·{'{outfit}'} …)와 태그를 넣을 곳이 정해집니다.</p>
        </section>
      </div>
    </Sheet>
  )
}

/** 축이 하나도 없을 때 설정 화면에 바로 보이는 세트 단추 */
export function AxisQuickStart(props: { project: Project; onAdded: (axisId: string) => void; onMore: () => void }): ReactNode {
  const p = props.project
  const quick = AXIS_TEMPLATES.filter((t) => t.id === 'expression-basic' || t.id === 'outfit-basic')
  const library = useCharacters((s) => s.characters)
  const hasGroups = useMemo(() => groupSources(p, library).length > 0, [p, library])
  const [asking, setAsking] = useState<AxisTemplate | null>(null)
  const put = (t: AxisTemplate, opts?: { keepExisting?: boolean }): void => {
    setAsking(null)
    const id = insertTemplate(p, t, opts)
    if (id) props.onAdded(id)
  }
  if (asking) return <CarryChoice project={p} template={asking} onPick={(keepExisting) => put(asking, { keepExisting })} onCancel={() => setAsking(null)} />
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-1.5">
        {quick.map((t) => (
          <Button
            key={t.id}
            variant="default"
            className="h-auto min-h-11 flex-col gap-0 px-2 py-1.5"
            onClick={() => (templateCarry(p, t) ? setAsking(t) : put(t))}
          >
            <span className="flex items-center gap-1">
              <Sparkles size={14} className="text-accent" />
              {t.title}
            </span>
            <span className="max-w-full truncate text-[11px] font-normal text-dim">{t.values.map((v) => v.label).join('·')}</span>
          </Button>
        ))}
      </div>
      <Button variant="ghost" className="text-xs" onClick={props.onMore}>
        <Plus size={14} />
        {hasGroups ? '다른 세트 · 변형 그룹 · 빈 축 만들기' : '다른 세트 · 빈 축 만들기'}
      </Button>
    </div>
  )
}
