import {
  check,
  id,
  idOrNull,
  integer,
  name,
  number,
  optionalText,
  page,
  requireIdle,
  short,
  storageReady,
  unchanged,
  type Handler
} from './mcpCore'
import {
  composeCaption,
  liveCursorKeys,
  VARIATION_KINDS,
  VARIATION_MODES,
  type CastOptions,
  type CastSlot,
  type SlotCandidate,
  type VariationGroup,
  type VariationItem
} from './nai/cast'
import { modelCapabilities, sentModelFor } from './nai/models'
import { freePositions, positionFor } from './lib/position'
import { isRestoring } from './lib/restoring'
import { slotProblem } from './lib/castSummary'
import { uid } from './lib/util'
import { cursorEpochOf, dropSlotCursors, newSlot, useCharacters, type Character, type SlotSetup } from './stores/characters'
import { usePrompt } from './stores/prompt'
import { useSource } from './stores/source'
import { toast } from './stores/toast'

/**
 * 캐릭터 라이브러리·출연 슬롯·출연 세트.
 * 캐릭터 캡션 = 고정(base) + 고른 변형 + 가변(additional) + 디테일(detail), 네거티브는 따로.
 * 슬롯 순서 = 보내는 순서. source#·target#·mutual# 같은 상호작용 태그는 각 캐릭터 칸에 그대로 넣는다 (앱은 따로 처리하지 않는다)
 */

const TEXT = ['base', 'additional', 'detail', 'negative'] as const
type TextKey = (typeof TEXT)[number]
const TEXT_LABEL: Record<TextKey, string> = { base: '고정', additional: '가변', detail: '디테일', negative: '네거티브' }
const SLOT_MODES = ['fixed', 'random', 'sequential', 'chance'] as const
const MAX_SLOTS = 32
const RESTORING = '백업 복원 중이거나 앱 저장소를 준비하는 중입니다. 끝난 뒤 다시 요청하세요.'

/** 생성 중에도 되는 쓰기(배치는 출연 사본을 들고 간다) — 복원(스토어를 통째로 바꿈)·저장소 준비 중만 피한다. 승인 앞뒤로 본다 */
function notRestoring(): void {
  check(storageReady() && !isRestoring(), RESTORING)
}

const preview = (v: string, full: boolean): string => (full || v.length <= 120 ? v : v.slice(0, 119) + '…')

function folderName(fid: number | null): string {
  if (fid === null) return '미분류'
  return useCharacters.getState().folders.find((f) => f.id === fid)?.name ?? '(지워진 폴더)'
}

/** 라이브러리에서 고정 슬롯 출연 상태 — on(켜진 고정 슬롯) / off(꺼 둔 고정 슬롯만) / none */
function castState(charId: number, slots: readonly CastSlot[]): 'on' | 'off' | 'none' {
  const mine = slots.filter((s) => s.mode === 'fixed' && s.charId === charId)
  if (mine.some((s) => s.enabled)) return 'on'
  return mine.length ? 'off' : 'none'
}

/** 변형 그룹을 고정·첫 항목으로 골라 본 캡션 (무작위·순차는 첫 항목 — 표본) */
function sampleCaption(c: Character): string {
  const picked: { prompt: string }[] = []
  for (const g of c.variations) {
    if (g.mode === 'off' || !g.items.length) continue
    const item = g.mode === 'fixed' ? (g.items.find((i) => i.id === g.fixedId) ?? g.items[0]) : g.items[0]
    picked.push(item)
  }
  return composeCaption(c, picked)
}

function characterView(c: Character, full: boolean): Record<string, unknown> {
  const slots = useCharacters.getState().slots
  return {
    id: c.id,
    name: c.name,
    folderId: c.folderId,
    folder: folderName(c.folderId),
    cast: castState(c.id, slots),
    base: preview(c.base, full),
    additional: preview(c.additional, full),
    detail: preview(c.detail, full),
    negative: preview(c.negative, full),
    variationGroups: c.variations.length
  }
}

const listCharacters: Handler = async (a) => {
  const { offset, limit } = page(a)
  check(a.query === undefined || (typeof a.query === 'string' && a.query.length <= 100), 'query는 100자 이하입니다.')
  check(a.folderId === undefined || idOrNull(a.folderId), 'folderId는 정수 또는 null(미분류)입니다.')
  check(a.includeText === undefined || typeof a.includeText === 'boolean')
  const s = useCharacters.getState()
  const q = typeof a.query === 'string' ? a.query.trim().toLowerCase() : ''
  const list = s.characters.filter(
    (c) =>
      (a.folderId === undefined || c.folderId === a.folderId) &&
      (!q || c.name.toLowerCase().includes(q) || c.base.toLowerCase().includes(q))
  )
  return {
    data: {
      total: list.length,
      folders: [
        { id: null, name: '미분류', count: s.characters.filter((c) => c.folderId === null).length },
        ...s.folders.map((f) => ({ id: f.id, name: f.name, count: s.characters.filter((c) => c.folderId === f.id).length }))
      ],
      items: list.slice(offset, offset + limit).map((c) => characterView(c, a.includeText === true))
    }
  }
}

const getCharacter: Handler = async (a) => {
  check(id(a.id), 'id는 캐릭터 id입니다.')
  const c = useCharacters.getState().characters.find((x) => x.id === a.id)
  check(c, '그 id의 캐릭터가 없습니다. naip_list_characters로 확인하세요.')
  return {
    data: {
      ...characterView(c, true),
      variations: c.variations.map((g) => ({
        id: g.id,
        kind: g.kind,
        name: g.name,
        mode: g.mode,
        fixedItemId: g.fixedId,
        perBatch: !!g.perBatch,
        items: g.items.map((i) => ({ id: i.id, label: i.label, prompt: i.prompt, weight: i.weight }))
      })),
      sampleCaption: sampleCaption(c)
    }
  }
}

// ── 캐릭터 만들기·고치기 ─────────────────────────────────────────

interface CharacterEdit {
  id?: number
  name?: string
  folderId?: number | null
  texts: Partial<Record<TextKey, string>>
  variations?: VariationGroup[]
}

function parseVariations(raw: unknown, prev: readonly VariationGroup[]): VariationGroup[] {
  check(Array.isArray(raw) && raw.length <= 30, 'variations는 그룹 30개 이하의 배열입니다.')
  const kinds = VARIATION_KINDS.map((k) => k.value) as string[]
  const modes = VARIATION_MODES.map((m) => m.value) as string[]
  // 그룹 id는 순서 자리 열쇠·화면 편집 대상, 항목 id는 fixedItemId가 가리키는 것 — 한 요청 안에서 겹치면 안 된다
  const groupIds = new Set<unknown>()
  return raw.map((g: unknown) => {
    check(g && typeof g === 'object', 'variations의 각 그룹은 객체입니다.')
    const r = g as Record<string, unknown>
    const old = typeof r.id === 'number' ? prev.find((x) => x.id === r.id) : undefined
    check(r.id === undefined || old, '그룹 id ' + String(r.id) + '은(는) 이 캐릭터에 없습니다. 새 그룹은 id를 빼세요.')
    check(r.id === undefined || !groupIds.has(r.id), '같은 그룹 id ' + String(r.id) + '을(를) 두 번 줄 수 없습니다.')
    groupIds.add(r.id)
    check(typeof r.kind === 'string' && kinds.includes(r.kind), 'kind는 ' + kinds.join(', ') + ' 중 하나입니다.')
    check(typeof r.mode === 'string' && modes.includes(r.mode), 'mode는 ' + modes.join(', ') + ' 중 하나입니다.')
    check(optionalText(r.name, 60), '그룹 name은 60자 이하입니다.')
    check(r.perBatch === undefined || typeof r.perBatch === 'boolean')
    check(Array.isArray(r.items) && r.items.length <= 200, 'items는 200개 이하의 배열입니다.')
    const itemIds = new Set<unknown>()
    const items: VariationItem[] = r.items.map((it: unknown) => {
      check(it && typeof it === 'object', 'items의 각 항목은 객체입니다.')
      const x = it as Record<string, unknown>
      const was = typeof x.id === 'number' ? old?.items.find((i) => i.id === x.id) : undefined
      check(x.id === undefined || was, '항목 id ' + String(x.id) + '은(는) 이 그룹에 없습니다. 새 항목은 id를 빼세요.')
      check(x.id === undefined || !itemIds.has(x.id), '같은 항목 id ' + String(x.id) + '을(를) 두 번 줄 수 없습니다.')
      itemIds.add(x.id)
      check(typeof x.prompt === 'string' && x.prompt.length <= 2000, '항목 prompt는 2000자 이하 문자열입니다 (빈 문자열은 "없음").')
      check(optionalText(x.label, 60), '항목 label은 60자 이하입니다.')
      check(x.weight === undefined || number(x.weight, 0, 1000), 'weight는 0~1000입니다.')
      return {
        id: was?.id ?? uid(),
        label: (x.label as string | undefined) ?? was?.label ?? '',
        prompt: x.prompt,
        weight: (x.weight as number | undefined) ?? was?.weight ?? 1
      }
    })
    const fixed = r.fixedItemId
    check(fixed === undefined || fixed === null || items.some((i) => i.id === fixed), 'fixedItemId는 이 그룹 items의 id입니다.')
    return {
      id: old?.id ?? uid(),
      kind: r.kind as VariationGroup['kind'],
      name: (r.name as string | undefined) ?? old?.name ?? '',
      mode: r.mode as VariationGroup['mode'],
      fixedId: fixed === undefined ? (old && items.some((i) => i.id === old.fixedId) ? old.fixedId : null) : (fixed as number | null),
      ...(r.perBatch ?? old?.perBatch ? { perBatch: true } : {}),
      items
    }
  })
}

function parseTexts(r: Record<string, unknown>): Partial<Record<TextKey, string>> {
  const out: Partial<Record<TextKey, string>> = {}
  for (const k of TEXT) {
    if (r[k] === undefined) continue
    check(optionalText(r[k]), TEXT_LABEL[k] + ' 칸은 8000자 이하 문자열입니다.')
    out[k] = r[k] as string
  }
  return out
}

function checkFolder(fid: unknown): void {
  check(
    fid === undefined || fid === null || (id(fid) && useCharacters.getState().folders.some((f) => f.id === fid)),
    'folderId는 캐릭터 폴더 id 또는 null(미분류)입니다. naip_list_characters의 folders를 보세요.'
  )
}

function parseEdit(raw: unknown): CharacterEdit {
  check(raw && typeof raw === 'object', 'characters의 각 항목은 객체입니다.')
  const r = raw as Record<string, unknown>
  const lib = useCharacters.getState().characters
  const prev = r.id === undefined ? undefined : lib.find((c) => c.id === r.id)
  check(r.id === undefined || (id(r.id) && prev), '그 id의 캐릭터가 없습니다. 새 캐릭터는 id를 빼고 name을 주세요.')
  check(r.name === undefined || name(r.name, 60), 'name은 1~60자입니다.')
  check(prev || r.name !== undefined, '새 캐릭터에는 name이 필요합니다.')
  checkFolder(r.folderId)
  return {
    ...(prev ? { id: prev.id } : {}),
    ...(r.name !== undefined ? { name: (r.name as string).trim() } : {}),
    ...(r.folderId !== undefined ? { folderId: r.folderId as number | null } : {}),
    texts: parseTexts(r),
    ...(r.variations !== undefined ? { variations: parseVariations(r.variations, prev?.variations ?? []) } : {})
  }
}

/** 편집을 라이브러리에 적용한다 (만든 캐릭터 id를 돌려준다) */
function applyEdit(e: CharacterEdit): number {
  const s = useCharacters.getState()
  const prev = e.id === undefined ? undefined : s.characters.find((c) => c.id === e.id)
  if (prev) {
    s.saveCharacter({
      ...prev,
      ...(e.name !== undefined ? { name: e.name } : {}),
      ...(e.folderId !== undefined ? { folderId: e.folderId } : {}),
      ...e.texts,
      ...(e.variations ? { variations: e.variations } : {})
    })
    return prev.id
  }
  return s.saveCharacter({
    name: e.name ?? '새 캐릭터',
    folderId: e.folderId ?? null,
    base: e.texts.base ?? '',
    additional: e.texts.additional ?? '',
    detail: e.texts.detail ?? '',
    negative: e.texts.negative ?? '',
    variations: e.variations ?? []
  })
}

function editLines(e: CharacterEdit): string[] {
  const prev = e.id === undefined ? undefined : useCharacters.getState().characters.find((c) => c.id === e.id)
  const head = prev ? `「${prev.name}」 고치기` : `새 캐릭터 「${e.name}」`
  const lines = [head]
  if (prev && e.name !== undefined && e.name !== prev.name) lines.push(`  이름: ${prev.name} → ${e.name}`)
  if (e.folderId !== undefined && e.folderId !== prev?.folderId) lines.push(`  폴더: ${folderName(e.folderId)}`)
  for (const k of TEXT) {
    const v = e.texts[k]
    if (v === undefined || (prev && prev[k] === v)) continue
    lines.push(`  ${TEXT_LABEL[k]}: ${prev ? short(prev[k], 60) + ' → ' : ''}${short(v, 120) || '(비움)'}`)
  }
  if (e.variations) lines.push(`  변형 그룹 ${e.variations.length}개로 바꾸기`)
  return lines
}

const saveCharacters: Handler = async (a, { ask }) => {
  check(Array.isArray(a.characters) && a.characters.length >= 1 && a.characters.length <= MAX_SLOTS, 'characters는 1~32개 배열입니다.')
  const edits = a.characters.map(parseEdit)
  const ids = edits.flatMap((e) => (e.id === undefined ? [] : [e.id]))
  check(new Set(ids).size === ids.length, '같은 캐릭터를 두 번 고칠 수 없습니다.')
  notRestoring()
  const verify = unchanged(() => useCharacters.getState().characters, () => useCharacters.getState().folders)
  await ask('캐릭터 라이브러리 변경 · 빈 문자열은 지우기\n' + edits.flatMap(editLines).join('\n'))
  notRestoring()
  verify()
  const before = new Map(useCharacters.getState().characters.map((c) => [c.id, c]))
  const out = edits.map((e) => {
    const cid = applyEdit(e)
    const c = useCharacters.getState().characters.find((x) => x.id === cid)!
    const old = before.get(cid)
    return {
      id: cid,
      name: c.name,
      created: !old,
      ...(old ? { before: Object.fromEntries(TEXT.filter((k) => e.texts[k] !== undefined).map((k) => [k, old[k]])) } : {}),
      sampleCaption: sampleCaption(c)
    }
  })
  toast(`AI가 캐릭터 ${out.length}명을 저장했습니다`, false, {
    label: '되돌리기',
    run: () => {
      const st = useCharacters.getState()
      for (const o of out) {
        const old = before.get(o.id)
        if (old) st.saveCharacter(old)
        else st.deleteCharacter(o.id)
      }
    }
  })
  return { data: { saved: out } }
}

// ── 출연 슬롯 ─────────────────────────────────────────────────

function currentModel(): string {
  const src = useSource.getState()
  return sentModelFor(usePrompt.getState().params.model, !!(src.image && src.mask))
}

/**
 * 상호작용 태그 짝 확인 — source#X에 target#X가, mutual#X가 두 캐릭터 이상에 있는지 (켜진 고정 슬롯 기준).
 * 가중치(1.3::…::)·괄호({…} […] (…))로 감싼 태그도 찾는다
 */
export function interactionNotes(captions: readonly { name: string; caption: string }[]): string[] {
  const found = new Map<string, Map<string, Set<string>>>()
  for (const { name: who, caption } of captions) {
    for (const m of caption.matchAll(/(?:^|[,\n])\s*(?:-?[\d.]+::)?[[{(\s]*(source|target|mutual)#([^,\n:\]})]+)/gi)) {
      const role = m[1].toLowerCase()
      const act = m[2].trim().toLowerCase()
      if (!found.has(act)) found.set(act, new Map())
      const roles = found.get(act)!
      if (!roles.has(role)) roles.set(role, new Set())
      roles.get(role)!.add(who)
    }
  }
  const notes: string[] = []
  for (const [act, roles] of found) {
    if (roles.has('source') && !roles.has('target')) notes.push(`source#${act}에 짝인 target#${act}가 켜진 고정 슬롯에 없습니다.`)
    if (roles.has('target') && !roles.has('source')) notes.push(`target#${act}에 짝인 source#${act}가 켜진 고정 슬롯에 없습니다.`)
    if (roles.has('mutual') && roles.get('mutual')!.size < 2) notes.push(`mutual#${act}가 켜진 고정 슬롯의 한 캐릭터에만 있습니다.`)
  }
  return notes
}

function candidateView(c: SlotCandidate): Record<string, unknown> {
  const s = useCharacters.getState()
  return c.kind === 'char'
    ? { characterId: c.id, name: s.characters.find((x) => x.id === c.id)?.name ?? '(지워진 캐릭터)', weight: c.weight }
    : { folderId: c.id, name: folderName(c.id), weight: c.weight }
}

/** 짝 확인에 쓸 캡션 — 고정 변형은 고른 항목, 나머지 켜진 변형 그룹은 모든 항목 (어느 항목이 뽑혀도 짝을 찾게) */
function tagCaption(c: Character): string {
  const picked = c.variations.flatMap((g) => {
    if (g.mode === 'off' || !g.items.length) return []
    return g.mode === 'fixed' ? [g.items.find((i) => i.id === g.fixedId) ?? g.items[0]] : g.items
  })
  return composeCaption(c, picked)
}

function castView(): Record<string, unknown> {
  const s = useCharacters.getState()
  const model = currentModel()
  const caps = modelCapabilities(model)
  const on = s.slots.filter((x) => x.enabled)
  const fixedCaptions = on.flatMap((x) => {
    const c = x.mode === 'fixed' ? s.characters.find((ch) => ch.id === x.charId) : undefined
    return c ? [{ name: c.name, caption: tagCaption(c) }] : []
  })
  const notes = interactionNotes(fixedCaptions)
  if (on.length > caps.maxCharacters) notes.push(`켜진 슬롯 ${on.length}개 중 이 모델은 앞 ${caps.maxCharacters}개만 보냅니다.`)
  return {
    model,
    maxCharacters: caps.maxCharacters,
    positions: freePositions(model) ? 'free' : 'grid',
    enabledCount: on.length,
    options: { ...s.options },
    slots: s.slots.map((x, i) => {
      const c = x.mode === 'fixed' ? s.characters.find((ch) => ch.id === x.charId) : undefined
      return {
        index: i + 1,
        id: x.id,
        enabled: x.enabled,
        mode: x.mode,
        ...(x.mode === 'fixed'
          ? { character: c ? { id: c.id, name: c.name } : null, caption: c ? sampleCaption(c) : '' }
          : { candidates: x.candidates.map(candidateView) }),
        ...(x.mode === 'chance' ? { chance: x.chance } : {}),
        ...(x.mode === 'sequential' ? { wrap: x.wrap } : {}),
        center: x.center,
        problem: slotProblem(x, s.characters)
      }
    }),
    notes
  }
}

const getCast: Handler = async () => ({ data: castView() })

interface SlotPlan {
  slot: CastSlot
  /** 고정 슬롯에 새로 만들 캐릭터 이름 (charId는 만든 뒤 채운다) */
  create?: string
  /** 고정 슬롯 캐릭터의 칸 고치기 */
  texts?: Partial<Record<TextKey, string>>
}

/** 이름 또는 id → 라이브러리 캐릭터 id. 이름이 없으면 undefined (만들 수 있는 곳에서만 쓴다) */
function resolveCharacter(ref: unknown): number | undefined {
  const lib = useCharacters.getState().characters
  if (typeof ref === 'number') {
    check(lib.some((c) => c.id === ref), '캐릭터 id ' + ref + '가 라이브러리에 없습니다.')
    return ref
  }
  check(name(ref, 60), 'character는 캐릭터 id(정수) 또는 이름(1~60자)입니다.')
  const hits = lib.filter((c) => c.name.trim() === ref.trim())
  check(hits.length <= 1, `이름이 「${ref}」인 캐릭터가 ${hits.length}명입니다 (id ${hits.map((c) => c.id).join(', ')}). id로 지정하세요.`)
  return hits[0]?.id
}

function parseCenter(v: unknown, model: string): CastSlot['center'] | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  check(
    v && typeof v === 'object' && number((v as { x: unknown }).x, 0, 1) && number((v as { y: unknown }).y, 0, 1),
    'center는 {x, y} (0~1 비율) 또는 null(AI 선택)입니다.'
  )
  return positionFor(v as { x: number; y: number }, model)
}

function parseSlot(raw: unknown, prevSlots: readonly CastSlot[], model: string): SlotPlan {
  check(raw && typeof raw === 'object', 'slots의 각 항목은 객체입니다.')
  const r = raw as Record<string, unknown>
  const prev = r.id === undefined ? undefined : prevSlots.find((x) => x.id === r.id)
  check(r.id === undefined || prev, '슬롯 id ' + String(r.id) + '이(가) 지금 슬롯에 없습니다. 새 슬롯은 id를 빼세요.')
  const mode = (r.mode ?? (r.character !== undefined ? 'fixed' : prev?.mode)) as string | undefined
  check(mode && (SLOT_MODES as readonly string[]).includes(mode), 'mode는 fixed, random, sequential, chance 중 하나입니다 (character만 주면 fixed).')
  check(r.enabled === undefined || typeof r.enabled === 'boolean', 'enabled는 true 또는 false입니다.')
  const center = parseCenter(r.center, model)
  const base: CastSlot = prev ? { ...prev, candidates: [...prev.candidates] } : newSlot()
  const slot: CastSlot = {
    ...base,
    mode: mode as CastSlot['mode'],
    enabled: (r.enabled as boolean | undefined) ?? base.enabled,
    ...(center !== undefined ? { center } : {})
  }
  const texts = parseTexts(r)
  if (mode === 'fixed') {
    check(r.candidates === undefined, '고정 슬롯에는 candidates 대신 character를 주세요.')
    if (r.character === undefined) {
      check(prev?.mode === 'fixed' && prev.charId !== null, '고정 슬롯에는 character(캐릭터 id 또는 이름)가 필요합니다.')
      if (!Object.keys(texts).length) return { slot }
      const cid = prev.charId
      check(useCharacters.getState().characters.some((c) => c.id === cid), '이 슬롯의 캐릭터가 라이브러리에 없습니다. character로 캐릭터를 주세요.')
      return { slot, texts }
    }
    const cid = resolveCharacter(r.character)
    if (cid === undefined) {
      return { slot: { ...slot, charId: null }, create: (r.character as string).trim(), texts }
    }
    return { slot: { ...slot, charId: cid }, ...(Object.keys(texts).length ? { texts } : {}) }
  }
  check(!Object.keys(texts).length && r.character === undefined, '뽑기 슬롯(' + mode + ')은 캐릭터 칸을 고칠 수 없습니다. candidates로 후보를 주세요.')
  if (r.candidates !== undefined) {
    check(Array.isArray(r.candidates) && r.candidates.length >= 1 && r.candidates.length <= 100, 'candidates는 1~100개 배열입니다.')
    slot.candidates = r.candidates.map((cand: unknown) => {
      check(cand && typeof cand === 'object', 'candidates의 각 항목은 {character} 또는 {folderId}입니다.')
      const c = cand as Record<string, unknown>
      check(c.weight === undefined || number(c.weight, 0, 1000), 'weight는 0~1000입니다.')
      const weight = (c.weight as number | undefined) ?? 1
      if (c.character !== undefined) {
        const cid = resolveCharacter(c.character)
        check(cid !== undefined, `후보 캐릭터 「${String(c.character)}」가 라이브러리에 없습니다.`)
        return { kind: 'char' as const, id: cid, weight }
      }
      check(c.folderId !== undefined, 'candidates의 각 항목은 {character} 또는 {folderId}입니다.')
      checkFolder(c.folderId)
      return { kind: 'folder' as const, id: c.folderId as number | null, weight }
    })
  }
  check(slot.candidates.length, mode + ' 슬롯에는 candidates가 필요합니다.')
  if (r.chance !== undefined) {
    check(integer(r.chance, 0, 100), 'chance는 0~100 정수(%)입니다.')
    slot.chance = r.chance
  }
  if (r.wrap !== undefined) {
    check(typeof r.wrap === 'boolean', 'wrap은 true 또는 false입니다.')
    slot.wrap = r.wrap
  }
  return { slot }
}

const OPTION_KEYS = ['allowDuplicates', 'scope', 'perScene', 'autoCountTags'] as const

function parseOptions(raw: unknown, prev: CastOptions): CastOptions | null {
  if (raw === undefined) return null
  check(raw && typeof raw === 'object', 'options는 객체입니다.')
  const r = raw as Record<string, unknown>
  for (const k of ['allowDuplicates', 'perScene', 'autoCountTags'] as const)
    check(r[k] === undefined || typeof r[k] === 'boolean', k + '는 true 또는 false입니다.')
  check(r.scope === undefined || r.scope === 'image' || r.scope === 'batch', 'scope는 image(장마다) 또는 batch(배치에 한 번)입니다.')
  const next = { ...prev }
  for (const k of OPTION_KEYS) if (r[k] !== undefined) (next as Record<string, unknown>)[k] = r[k]
  return next
}

function slotLine(p: SlotPlan, i: number): string {
  const s = useCharacters.getState()
  const x = p.slot
  const who =
    x.mode === 'fixed'
      ? p.create
        ? `새 캐릭터 「${p.create}」`
        : (s.characters.find((c) => c.id === x.charId)?.name ?? '?')
      : `${x.mode} 후보 ${x.candidates.length}` + (x.mode === 'chance' ? ` ${x.chance}%` : '')
  const where = x.center ? ` @(${x.center.x}, ${x.center.y})` : ''
  const texts = Object.entries(p.texts ?? {})
    .map(([k, v]) => `\n     ${TEXT_LABEL[k as TextKey]}: ${short(v, 120) || '(비움)'}`)
    .join('')
  return `${i + 1}. ${who}${where}${x.enabled ? '' : ' (꺼짐)'}${texts}`
}

/** 바뀐 뒤 슬롯 자리 (0부터) — append는 고친 슬롯이 제자리, 새 슬롯이 뒤에 붙는다 */
function slotPositions(plans: readonly SlotPlan[], prev: readonly CastSlot[], append: boolean): number[] {
  let next = prev.length
  return plans.map((p, i) => {
    if (!append) return i
    const at = prev.findIndex((x) => x.id === p.slot.id)
    return at >= 0 ? at : next++
  })
}

/** 바뀐 슬롯 설정 — 같은 id로 남고 뜻이 같은 순차 슬롯의 순서 자리만 이어 간다 (나머지는 처음부터, 기억은 해 둔다) */
function keptCursorKeys(prev: readonly CastSlot[], prevOpt: CastOptions, next: readonly CastSlot[], nextOpt: CastOptions): Set<string> {
  const before = liveCursorKeys(prev, [], prevOpt)
  const after = liveCursorKeys(next, [], nextOpt)
  const keep = new Set<string>()
  for (const x of next) {
    const k = `slot:${x.id}`
    const old = prev.find((p) => p.id === x.id)
    if (old && before.has(k) && after.has(k) && old.mode === x.mode && old.wrap === x.wrap) keep.add(k)
  }
  return keep
}

const setCast: Handler = async (a, { ask }) => {
  requireIdle()
  const s = useCharacters.getState()
  const model = currentModel()
  check(a.append === undefined || typeof a.append === 'boolean', 'append는 true 또는 false입니다.')
  check(a.slots !== undefined || a.options !== undefined, 'slots나 options를 주세요.')
  check(a.slots === undefined || (Array.isArray(a.slots) && a.slots.length <= MAX_SLOTS), 'slots는 32개 이하 배열입니다 ([]는 모두 내리기).')
  checkFolder(a.folderId)
  const plans = Array.isArray(a.slots) ? a.slots.map((x: unknown) => parseSlot(x, s.slots, model)) : null
  const ids = plans ? (a.slots as { id?: unknown }[]).flatMap((r) => (r.id === undefined ? [] : [r.id])) : []
  check(new Set(ids).size === ids.length, '같은 슬롯 id를 두 번 줄 수 없습니다.')
  // 같은 캐릭터를 다른 칸 내용으로 두 번 고치지 않게
  const textBy = new Map<string, string>()
  // 새로 만들 캐릭터의 칸 — 같은 새 이름이 여러 슬롯에 있으면 칸을 준 슬롯의 것으로 만든다
  const newTexts = new Map<string, Partial<Record<TextKey, string>>>()
  for (const p of plans ?? []) {
    if (!p.texts || !Object.keys(p.texts).length) continue
    const keyOf = p.create ? 'new:' + p.create : 'id:' + p.slot.charId
    const json = JSON.stringify(p.texts)
    check(!textBy.has(keyOf) || textBy.get(keyOf) === json, '같은 캐릭터의 칸을 슬롯마다 다르게 고칠 수 없습니다.')
    textBy.set(keyOf, json)
    if (p.create) newTexts.set(p.create, p.texts)
  }
  const options = parseOptions(a.options, s.options)
  const append = a.append === true
  const positions = plans ? slotPositions(plans, s.slots, append) : []
  const added = positions.filter((at) => at >= s.slots.length).length
  const nextLen = !plans ? s.slots.length : append ? s.slots.length + added : plans.length
  // 한도는 슬롯을 더할 때만 — 앱은 슬롯 수를 막지 않아, 이미 32개를 넘었어도 고치기·뽑기 설정만은 된다 (바꾸기는 위에서 slots ≤ 32)
  check(!plans || (append ? added === 0 || nextLen <= MAX_SLOTS : plans.length <= MAX_SLOTS), '슬롯은 32개까지입니다.')

  const lines = (plans ?? [])
    .map((p, i) => ({ at: positions[i], line: slotLine(p, positions[i]) }))
    .sort((x, y) => x.at - y.at)
    .map((x) => x.line)
  const caps = modelCapabilities(model)
  const head = plans
    ? (append ? '출연 슬롯 더하기·고치기' : '출연 슬롯 바꾸기 (지금 슬롯 ' + s.slots.length + '개 → ' + nextLen + '개)')
    : '뽑기 설정 바꾸기'
  const optLine = options
    ? '\n뽑기 설정: ' +
      OPTION_KEYS.filter((k) => options[k] !== s.options[k])
        .map((k) => `${k} ${String(s.options[k])} → ${String(options[k])}`)
        .join(', ')
    : ''
  const verify = unchanged(() => useCharacters.getState(), () => usePrompt.getState().params.model)
  await ask(
    head + '\n' + lines.join('\n') + optLine + '\n고정 슬롯에 준 칸(고정·가변·디테일·네거티브)은 라이브러리 캐릭터에 저장됩니다.',
    '적용'
  )
  requireIdle()
  verify()

  const st = useCharacters.getState()
  const before: SlotSetup = {
    slots: JSON.parse(JSON.stringify(st.slots)) as CastSlot[],
    options: { ...st.options },
    cursors: Object.fromEntries(Object.entries(st.cursors ?? {}).filter(([k]) => k.startsWith('slot:'))),
    epoch: cursorEpochOf(st)
  }
  const libBefore = new Map(st.characters.map((c) => [c.id, c]))
  const created: { id: number; name: string }[] = []
  const updated: { id: number; name: string; before: Record<string, string> }[] = []
  const madeBy = new Map<string, number>()
  const folderId = (a.folderId as number | null | undefined) ?? null
  for (const p of plans ?? []) {
    if (p.create) {
      let cid = madeBy.get(p.create)
      if (cid === undefined) {
        cid = applyEdit({ name: p.create, folderId, texts: newTexts.get(p.create) ?? {} })
        madeBy.set(p.create, cid)
        created.push({ id: cid, name: p.create })
      }
      p.slot = { ...p.slot, charId: cid }
    } else if (p.texts && Object.keys(p.texts).length && p.slot.charId !== null && !updated.some((u) => u.id === p.slot.charId)) {
      const old = libBefore.get(p.slot.charId)
      check(old, '이 슬롯의 캐릭터가 라이브러리에 없습니다. character로 캐릭터를 주세요.')
      const changed = TEXT.filter((k) => p.texts![k] !== undefined && p.texts![k] !== old[k])
      if (changed.length) {
        applyEdit({ id: old.id, texts: p.texts })
        updated.push({ id: old.id, name: old.name, before: Object.fromEntries(changed.map((k) => [k, old[k]])) })
      }
    }
  }
  let nextSlots = st.slots
  if (plans && append) {
    // 고친 슬롯은 제자리 (슬롯 순서 = 보내는 순서), 새 슬롯만 뒤에
    const edited = new Map(plans.map((p) => [p.slot.id, p.slot]))
    const fresh = plans.filter((p) => !st.slots.some((x) => x.id === p.slot.id)).map((p) => p.slot)
    nextSlots = [...st.slots.map((x) => edited.get(x.id) ?? x), ...fresh]
  } else if (plans) nextSlots = plans.map((p) => p.slot)
  const nextOptions = options ?? st.options
  useCharacters.setState((now) => ({
    slots: nextSlots,
    options: nextOptions,
    cursors: dropSlotCursors(now, keptCursorKeys(before.slots, before.options, nextSlots, nextOptions))
  }))
  // 되돌리기는 슬롯과 함께 이 요청이 고친 칸·만든 캐릭터도 — 그 뒤 앱에서 또 고친 캐릭터는 둔다
  const touched = new Set([...created.map((c) => c.id), ...updated.map((u) => u.id)])
  const written = useCharacters.getState().characters.filter((c) => touched.has(c.id))
  toast('AI가 출연 슬롯을 바꿨습니다', false, {
    label: '되돌리기',
    run: () => {
      const now = useCharacters.getState()
      for (const w of written) {
        if (now.characters.find((c) => c.id === w.id) !== w) continue
        const old = libBefore.get(w.id)
        if (old) now.saveCharacter(old)
        else now.deleteCharacter(w.id)
      }
      useCharacters.getState().restoreSlotSetup(before)
    }
  })
  const view = castView()
  const notes = [...(view.notes as string[])]
  if (!nextOptions.allowDuplicates) {
    const fixedIds = nextSlots.filter((x) => x.enabled && x.mode === 'fixed').map((x) => x.charId)
    if (new Set(fixedIds).size < fixedIds.length) notes.push('같은 캐릭터가 고정 슬롯에 두 번 있습니다 — 중복 허용(allowDuplicates)이 꺼져 있어 한 번만 보냅니다.')
  }
  if (nextSlots.filter((x) => x.enabled).length > caps.maxCharacters)
    notes.push(`이 모델은 캐릭터를 ${caps.maxCharacters}명까지 보냅니다.`)
  return { data: { ...view, notes, created, updated } }
}

// ── 출연 세트 ─────────────────────────────────────────────────

const listCastSets: Handler = async () => {
  const s = useCharacters.getState()
  return {
    data: s.castSets.map((cs) => ({
      id: cs.id,
      name: cs.name,
      savedAt: cs.savedAt,
      slots: cs.slots.length,
      summary: cs.slots
        .filter((x) => x.enabled)
        .map((x) =>
          x.mode === 'fixed' ? (s.characters.find((c) => c.id === x.charId)?.name ?? '(지워진 캐릭터)') : `${x.mode} ${x.candidates.length}`
        )
        .join(', ')
    }))
  }
}

const saveCastSet: Handler = async (a, { ask }) => {
  const s = useCharacters.getState()
  check((a.name === undefined) !== (a.overwriteId === undefined), 'name(새 세트) 또는 overwriteId(덮어쓰기) 중 하나만 주세요.')
  check(a.name === undefined || name(a.name, 60), 'name은 1~60자입니다.')
  const target = a.overwriteId === undefined ? undefined : s.castSets.find((x) => x.id === a.overwriteId)
  check(a.overwriteId === undefined || target, '그 id의 출연 세트가 없습니다.')
  notRestoring()
  const verify = unchanged(() => useCharacters.getState().castSets, () => useCharacters.getState().slots)
  await ask(
    target
      ? `출연 세트 「${target.name}」을(를) 지금 슬롯 ${s.slots.length}개로 덮어씁니다. 앱의 알림에서만 되돌릴 수 있습니다.`
      : `지금 슬롯 ${s.slots.length}개를 새 출연 세트 「${String(a.name).trim()}」로 저장합니다.`
  )
  notRestoring()
  verify()
  const sid = target ? s.saveCastSet(target.name, target.id) : s.saveCastSet(String(a.name))
  if (target) toast(`「${target.name}」을(를) 지금 슬롯으로 바꿨습니다`, false, { label: '되돌리기', run: () => useCharacters.getState().putCastSet(target) })
  return { data: { id: sid, name: useCharacters.getState().castSets.find((x) => x.id === sid)?.name } }
}

const loadCastSet: Handler = async (a, { ask }) => {
  requireIdle()
  check(id(a.id), 'id는 출연 세트 id입니다.')
  const cs = useCharacters.getState().castSets.find((x) => x.id === a.id)
  check(cs, '그 id의 출연 세트가 없습니다. naip_list_cast_sets로 확인하세요.')
  const verify = unchanged(() => useCharacters.getState())
  await ask(`출연 세트 「${cs.name}」을(를) 불러와 지금 슬롯 ${useCharacters.getState().slots.length}개를 바꿉니다. 순차 슬롯은 첫 차례부터.`)
  requireIdle()
  verify()
  const r = useCharacters.getState().loadCastSet(cs.id)
  check(r, '세트를 불러오지 못했습니다.')
  toast(`「${r.name}」을(를) 불러왔습니다`, false, { label: '되돌리기', run: () => useCharacters.getState().restoreSlotSetup(r.before) })
  return { data: { ...castView(), dropped: r.dropped, emptied: r.emptied } }
}

const resetSequence: Handler = async (a, { ask }) => {
  check(
    a.slotIds === undefined || (Array.isArray(a.slotIds) && a.slotIds.length >= 1 && a.slotIds.every(id)),
    'slotIds는 슬롯 id 배열입니다 (빼면 전부).'
  )
  const s = useCharacters.getState()
  const keys = (a.slotIds as number[] | undefined)?.map((x) => `slot:${x}`)
  check(!keys || keys.every((k) => s.slots.some((x) => `slot:${x.id}` === k)), '지금 슬롯에 없는 id가 있습니다.')
  notRestoring()
  const verify = unchanged(() => useCharacters.getState().slots)
  await ask(keys ? `순차 슬롯 ${keys.length}개를 다음 배치에 첫 후보부터 뽑습니다.` : '모든 순차 슬롯·변형 그룹을 다음 배치에 처음부터 뽑습니다.')
  notRestoring()
  verify()
  useCharacters.getState().resetCursors(keys)
  return { data: { reset: keys ? keys.length : 'all' } }
}

export const castHandlers: Record<string, Handler> = {
  list_characters: listCharacters,
  get_character: getCharacter,
  save_characters: saveCharacters,
  get_cast: getCast,
  set_cast: setCast,
  list_cast_sets: listCastSets,
  save_cast_set: saveCastSet,
  load_cast_set: loadCastSet,
  reset_sequence: resetSequence
}
