import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, ListPlus, Plus, RefreshCw, RotateCcw, Trash2, TriangleAlert } from 'lucide-react'
import {
  comboCursorKey,
  comboGroups,
  createDrawState,
  DEFAULT_CAST_OPTIONS,
  fixedSlots,
  resolveCast,
  VARIATION_KINDS,
  VARIATION_MODES,
  variationGroupLabel,
  type VariationGroup,
  type VariationItem,
  type VariationKind
} from '../nai/cast'
import { dropDisabledLines } from '../nai/disabled'
import {
  comboSequenceNext,
  EMPTY_TEXT,
  groupSequenceNext,
  textExcerpt,
  variationGroupSummary,
  variationProblem,
  variationsSummary,
  variationsWarning
} from '../lib/castSummary'
import { useBackClose } from '../lib/back'
import { useSectionOpen, type SectionEntry } from '../lib/sections'
import { cx, uid } from '../lib/util'
import { useProjects } from '../project/store'
import { useCharacters, type Character } from '../stores/characters'
import { useScenes } from '../stores/scenes'
import { Segmented, useFreshKeys } from './SlotEditor'
import {
  Button,
  FoldAllButton,
  IconButton,
  Row,
  Section,
  Select,
  Sheet,
  Stepper,
  TextArea,
  TextInput,
  Toggle
} from './ui'

/**
 * 캐릭터 편집의 접는 구역 (열쇠는 'naip-sections'에 기억 — 모든 캐릭터에 같이 적용). 처음엔 모두 펼침.
 * 새 캐릭터는 기억한 접힘과 상관없이 모두 펼쳐서 열고, 고정이 빈 캐릭터는 고정을 펼쳐서 연다 (useFreshKeys)
 */
const EDITOR_KEYS = {
  base: 'charedit.base',
  additional: 'charedit.additional',
  detail: 'charedit.detail',
  negative: 'charedit.negative',
  variations: 'charedit.variations',
  sample: 'charedit.sample'
} as const

const MODE_HINT: Record<VariationGroup['mode'], string> = {
  fixed: '고른 항목 하나를 매번 씁니다',
  random: '비중에 따라 장마다 하나를 뽑습니다',
  sequential: '위에서부터 차례로 하나씩 씁니다 — 1장씩 생성해도 다음 항목으로 이어 갑니다',
  combo: '조합으로 둔 그룹끼리 모든 조합을 한 번씩 차례로 씁니다 (앞 그룹이 천천히 바뀝니다)',
  off: '이 그룹은 넣지 않습니다'
}

/** 키 순서와 상관없이 같은 내용인지 보려고 — 값이 false·undefined인 perBatch는 없는 것과 같다 */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(
          Object.entries(x as Record<string, unknown>)
            .filter(([k, y]) => y !== undefined && !(k === 'perBatch' && !y))
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        )
      : x
  )
}

/** 편집 중인 캐릭터 칸 */
interface CharacterDraft {
  name: string
  folderId: number | null
  base: string
  additional: string
  detail: string
  negative: string
  variations: VariationGroup[]
}

/**
 * 저장하지 않은 내용이 있는가 — 새 캐릭터는 무언가 적었거나 변형 그룹을 넣었을 때(폴더만 고른 것은 아님),
 * 있던 캐릭터는 처음 연 내용과 다를 때
 */
export function characterDraftDirty(initial: Partial<Character>, draft: CharacterDraft): boolean {
  if (initial.id === undefined) {
    return (
      [draft.name, draft.base, draft.additional, draft.detail, draft.negative].some((t) => t.trim() !== '') ||
      draft.variations.length > 0
    )
  }
  const before: CharacterDraft = {
    name: initial.name ?? '',
    folderId: initial.folderId ?? null,
    base: initial.base ?? '',
    additional: initial.additional ?? '',
    detail: initial.detail ?? '',
    negative: initial.negative ?? '',
    variations: initial.variations ?? []
  }
  return stableJson(before) !== stableJson(draft)
}

/** 이 캐릭터를 쓰는 곳 (지우기 전에 알린다) — 프로젝트 이름, 씬 수, 출연 세트 수 */
export function characterUsage(id: number): string[] {
  return charactersUsage([id])
}

/** 이 캐릭터들(폴더째 지울 때) 중 하나라도 쓰는 곳 — 프로젝트 이름, 씬 수, 출연 세트 수 */
export function charactersUsage(ids: readonly number[]): string[] {
  const has = new Set(ids)
  const one = ids.length === 1 ? '이 캐릭터를' : '이 캐릭터들을'
  const projects = useProjects
    .getState()
    .projects.filter((p) => p.characters.some((c) => c.libraryId !== null && has.has(c.libraryId)))
    .map((p) => `「${p.name}」`)
  const scenes = useScenes.getState().scenes.filter((sc) => sc.cast?.some((id) => has.has(id))).length
  const sets = useCharacters
    .getState()
    .castSets.filter((cs) =>
      cs.slots.some((sl) => (sl.charId !== null && has.has(sl.charId)) || sl.candidates.some((c) => c.kind === 'char' && c.id !== null && has.has(c.id)))
    ).length
  const out: string[] = []
  if (projects.length) {
    const names = projects.length > 3 ? `${projects.slice(0, 3).join(', ')} 외 ${projects.length - 3}개` : projects.join(', ')
    out.push(`프로젝트 ${names}에서 ${one} 씁니다 — 지우면 그 프로젝트는 캐릭터 프롬프트 없이 프로젝트 조각만 보냅니다.`)
  }
  if (scenes) out.push(`씬 ${scenes}개에 출연합니다 — 지우면 그 씬에서는 빠집니다.`)
  if (sets) out.push(`출연 세트 ${sets}개에 들어 있습니다 — 세트를 불러올 때 빼고 불러옵니다.`)
  return out
}

/**
 * 프롬프트 칸 구역 — 접어도 입력란을 치우지 않고 숨기기만 한다
 * (비우기 → 되돌리기, 커서 위치가 접었다 펴도 그대로 남게). 머리는 ui.tsx의 Section 그대로
 */
function FieldSection(props: { persistKey: string; title: string; hint: string; summary: ReactNode; children: ReactNode }): ReactNode {
  const [open] = useSectionOpen(props.persistKey)
  return (
    <div>
      <Section persistKey={props.persistKey} title={props.title} hint={props.hint} summary={props.summary}>
        {null}
      </Section>
      <div hidden={!open}>{props.children}</div>
    </div>
  )
}

/** 저장하지 않은 채 닫으려 할 때 묻는 창 (안드로이드 뒤로가기 = 계속 편집) */
function UnsavedDialog(props: {
  name: string
  isNew: boolean
  onSave: () => void
  onDiscard: () => void
  onCancel: () => void
}): ReactNode {
  useBackClose(props.onCancel)
  return (
    <div
      className="sheet-overlay fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center"
      onClick={(e) => e.target === e.currentTarget && props.onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="char-unsaved-title"
        className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4"
      >
        <h2 id="char-unsaved-title" className="text-base font-semibold">
          저장하지 않은 내용이 있습니다
        </h2>
        <p className="mt-1.5 break-words text-sm leading-relaxed">
          {props.isNew ? '새 캐릭터를 아직 저장하지 않았습니다.' : `「${props.name}」에서 바꾼 내용을 아직 저장하지 않았습니다.`}{' '}
          저장하지 않고 닫으면 바꾼 내용은 사라집니다.
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <Button variant="primary" onClick={props.onSave}>
            저장하고 닫기
          </Button>
          <Button variant="danger" onClick={props.onDiscard}>
            저장하지 않고 닫기
          </Button>
          <Button variant="ghost" onClick={props.onCancel}>
            계속 편집
          </Button>
        </div>
      </div>
    </div>
  )
}

/** 이름이 아니라 프롬프트 문법인 접두어 (artist:이름, text: 글자, 단부루 분류 접두어) — 줄을 프롬프트 그대로 둔다 */
const PROMPT_PREFIXES = new Set(['artist', 'text', 'character', 'copyright', 'general', 'meta', 'rating'])

/** "이름: 프롬프트" 또는 프롬프트만 — 한 줄에 항목 하나 */
export function parseItemLines(text: string): VariationItem[] {
  return dropDisabledLines(text)
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((line) => {
      // "교복: school uniform" — 콜론 앞이 짧은 이름일 때만 이름으로 본다 (가중치 문법 1.2::…:: 과 artist: 같은 접두어는 제외)
      const found = /^([^:,{}[\]<>]{1,24}):(?!:)\s*(.+)$/.exec(line)
      const m = found && !PROMPT_PREFIXES.has(found[1].trim().toLowerCase()) ? found : null
      return m
        ? { id: uid(), label: m[1].trim(), prompt: m[2].trim(), weight: 1 }
        : { id: uid(), label: '', prompt: line, weight: 1 }
    })
}

/** 접은 프롬프트 칸 요약 — 앞부분을 고정폭으로 (비었으면 "비어 있음") */
function Excerpt(props: { text: string }): ReactNode {
  const t = textExcerpt(props.text)
  return t === EMPTY_TEXT ? <span className="text-dim">{t}</span> : <span className="font-mono">{t}</span>
}

function ItemRow(props: {
  item: VariationItem
  group: VariationGroup
  index: number
  count: number
  totalWeight: number
  open: boolean
  onToggle: () => void
  onChange: (p: Partial<VariationItem>) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
  onPickFixed: () => void
}): ReactNode {
  const { item, group } = props
  const fixedOn = group.mode === 'fixed' && (group.fixedId ?? group.items[0]?.id) === item.id
  const share = props.totalWeight > 0 ? Math.round((Math.max(0, item.weight) / props.totalWeight) * 100) : 0
  const title = item.label.trim() || item.prompt.trim() || '(빈 항목 — 아무것도 넣지 않음)'
  return (
    <li className={cx('rounded-md border bg-panel', fixedOn ? 'border-accent' : 'border-line')}>
      <div className="flex items-center gap-1 pl-1 pr-1">
        {group.mode === 'fixed' && (
          <button
            type="button"
            role="radio"
            aria-checked={fixedOn}
            aria-label={`${title} 고정`}
            onClick={props.onPickFixed}
            className="flex h-10 w-9 shrink-0 items-center justify-center"
          >
            <span
              className={cx(
                'h-4 w-4 rounded-full border-2',
                fixedOn ? 'border-accent bg-accent' : 'border-dim'
              )}
            />
          </button>
        )}
        <button
          type="button"
          aria-expanded={props.open}
          onClick={props.onToggle}
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pl-1.5 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm">{title}</span>
            {item.label.trim() && item.prompt.trim() && (
              <span className="block truncate font-mono text-[11px] text-dim">{item.prompt}</span>
            )}
          </span>
          {group.mode === 'random' && (
            <span className="shrink-0 font-mono text-[11px] text-dim">
              {item.weight > 0 ? `${share}%` : '안 뽑음'}
            </span>
          )}
          {props.open ? <ChevronUp size={15} className="shrink-0 text-dim" /> : <ChevronDown size={15} className="shrink-0 text-dim" />}
        </button>
      </div>
      {props.open && (
        <div className="flex flex-col gap-2 border-t border-line p-2">
          <TextInput label="항목 이름" value={item.label} onChange={(label) => props.onChange({ label })} placeholder="예: 교복" />
          <TextArea
            label="항목 프롬프트"
            rows={2}
            value={item.prompt}
            onChange={(prompt) => props.onChange({ prompt })}
            placeholder="school uniform, ... (조각 <이름> 사용 가능)"
          />
          <div className="flex items-center gap-1">
            {group.mode === 'random' && (
              <>
                <span className="text-xs text-dim">비중</span>
                <Stepper label={`${title} 비중`} value={item.weight} min={0} max={99} onChange={(weight) => props.onChange({ weight })} />
              </>
            )}
            <span className="flex-1" />
            <IconButton label="위로" disabled={props.index === 0} onClick={() => props.onMove(-1)}>
              <ArrowUp size={16} />
            </IconButton>
            <IconButton label="아래로" disabled={props.index === props.count - 1} onClick={() => props.onMove(1)}>
              <ArrowDown size={16} />
            </IconButton>
            <IconButton label="항목 삭제" onClick={props.onRemove}>
              <Trash2 size={16} />
            </IconButton>
          </div>
        </div>
      )}
    </li>
  )
}

/** 그룹 카드 이름 아래 줄의 경고 — ui.tsx WarnChip과 같은 모양이되 그 줄 폭을 다 쓴다 (짧은 칸에서 글자가 잘리지 않게) */
function GroupWarn(props: { children: ReactNode }): ReactNode {
  return (
    <span className="flex min-w-0 max-w-full items-center gap-0.5 rounded-full bg-danger/15 px-1.5 py-0.5 text-[11px] leading-none text-danger">
      <TriangleAlert size={11} className="shrink-0" />
      <span className="truncate">{props.children}</span>
    </span>
  )
}

function GroupCard(props: {
  group: VariationGroup
  index: number
  count: number
  /** 라이브러리에 저장된 캐릭터의 id (새 캐릭터면 없음) — 순차의 다음 차례를 보여 준다 */
  charId?: number
  /** 조합 그룹들의 조합 수와 다음 조합 (groups = 조합 그룹 수) */
  combo?: { at: number; total: number; next: string; groups: number } | null
  /** 캐릭터 패널에서 이 그룹을 눌러 열었다 — 펼쳐서 보이는 곳으로 */
  focus?: boolean
  onChange: (g: VariationGroup) => void
  onMove: (dir: -1 | 1) => void
  onRemove: () => void
}): ReactNode {
  const g = props.group
  const cursors = useCharacters((s) => s.cursors)
  const resetCursors = useCharacters((s) => s.resetCursors)
  const seq = props.charId === undefined ? null : groupSequenceNext(g, props.charId, cursors)
  const [open, setOpen] = useState(g.items.length === 0 || !!props.focus)
  const root = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (props.focus) root.current?.scrollIntoView?.({ block: 'start' })
    // 연 순간 한 번만
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [openItem, setOpenItem] = useState<number | null>(null)
  const [bulk, setBulk] = useState<string | null>(null)
  const totalWeight = g.items.reduce((a, x) => a + Math.max(0, x.weight), 0)
  const set = (p: Partial<VariationGroup>): void => props.onChange({ ...g, ...p })
  const setItems = (items: VariationItem[]): void => set({ items })
  const label = variationGroupLabel(g)
  const problem = variationProblem(g)

  return (
    <li ref={root} className="scroll-mt-2 rounded-lg border border-line bg-field">
      <div className="flex items-center gap-1 pr-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-12 min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left"
        >
          {open ? <ChevronUp size={16} className="shrink-0 text-dim" /> : <ChevronDown size={16} className="shrink-0 text-dim" />}
          {/* 경고 칩은 이름 아래 줄에 — 같은 줄에 두면 긴 그룹 이름이 몇 글자로 줄어 어느 그룹인지 모른다 */}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{label}</span>
            {problem && (
              <span className="mt-0.5 flex">
                <GroupWarn>{problem}</GroupWarn>
              </span>
            )}
          </span>
          <span className={cx('shrink-0 text-xs', g.mode === 'off' ? 'text-dim' : 'text-accent')}>
            {variationGroupSummary(g)}
          </span>
        </button>
        <IconButton label={`${label} 위로`} disabled={props.index === 0} onClick={() => props.onMove(-1)}>
          <ArrowUp size={16} />
        </IconButton>
        <IconButton label={`${label} 아래로`} disabled={props.index === props.count - 1} onClick={() => props.onMove(1)}>
          <ArrowDown size={16} />
        </IconButton>
      </div>
      {open && (
        <div className="flex flex-col gap-2 border-t border-line p-2.5">
          <div className="flex gap-1.5">
            <Select
              label="그룹 종류"
              className="w-32 shrink-0"
              value={g.kind}
              options={VARIATION_KINDS}
              onChange={(kind: VariationKind) => set({ kind })}
            />
            <TextInput
              label="그룹 이름"
              value={g.name}
              onChange={(name) => set({ name })}
              placeholder={VARIATION_KINDS.find((k) => k.value === g.kind)?.label}
            />
          </div>
          <Segmented label={`${label} 모드`} value={g.mode} options={VARIATION_MODES} onChange={(mode) => set({ mode })} />
          <p className="text-xs text-dim">{MODE_HINT[g.mode]}</p>
          {g.mode === 'combo' && props.combo && (
            <p className="text-xs text-accent">
              {props.combo.groups > 1
                ? `조합 ${props.combo.total}가지 — ${props.combo.total}장이면 모두 한 번씩 나옵니다`
                : `항목 ${props.combo.total}개 — 다른 그룹도 조합으로 두면 함께 곱합니다`}
            </p>
          )}
          {g.mode === 'combo' && props.combo && props.combo.at > 0 && props.charId !== undefined && (
            <Row label={`다음 조합: ${props.combo.next}`} hint="다음 생성은 이 조합부터 씁니다 (조합 그룹 모두 함께)">
              <Button onClick={() => resetCursors([comboCursorKey(props.charId!)])}>
                <RotateCcw size={16} />
                처음부터
              </Button>
            </Row>
          )}
          {seq && seq.at > 0 && (
            <Row label={`다음 차례: ${seq.next}`} hint="다음 생성은 이 항목부터 씁니다">
              <Button onClick={() => resetCursors([`var:${props.charId}:${g.id}`])}>
                <RotateCcw size={16} />
                처음부터
              </Button>
            </Row>
          )}
          {(g.mode === 'random' || g.mode === 'sequential') && (
            <Row
              label="배치마다 한 번만 뽑기"
              hint={
                g.mode === 'sequential'
                  ? '한 배치(씬마다 따로 뽑기면 씬) 안에서는 같은 항목을 쓰고, 새 배치마다 다음 항목으로 넘어갑니다'
                  : '한 배치(씬마다 따로 뽑기면 씬) 안에서는 같은 항목을 씁니다'
              }
            >
              <Toggle label="배치마다 한 번만 뽑기" checked={!!g.perBatch} onChange={(perBatch) => set({ perBatch: perBatch || undefined })} />
            </Row>
          )}
          {g.items.length > 0 && (
            <ul className="flex flex-col gap-1">
              {g.items.map((item, i) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  group={g}
                  index={i}
                  count={g.items.length}
                  totalWeight={totalWeight}
                  open={openItem === item.id}
                  onToggle={() => setOpenItem(openItem === item.id ? null : item.id)}
                  onChange={(p) => setItems(g.items.map((x) => (x.id === item.id ? { ...x, ...p } : x)))}
                  onMove={(dir) => {
                    const j = i + dir
                    if (j < 0 || j >= g.items.length) return
                    const items = [...g.items]
                    ;[items[i], items[j]] = [items[j], items[i]]
                    setItems(items)
                  }}
                  onRemove={() =>
                    set({
                      items: g.items.filter((x) => x.id !== item.id),
                      fixedId: g.fixedId === item.id ? null : g.fixedId
                    })
                  }
                  onPickFixed={() => set({ fixedId: item.id })}
                />
              ))}
            </ul>
          )}
          {bulk !== null ? (
            <div className="flex flex-col gap-1.5 rounded-md border border-line p-2">
              <p className="text-xs text-dim">
                한 줄에 항목 하나 — <span className="font-mono">이름: 프롬프트</span> 또는 프롬프트만
              </p>
              <TextArea
                label="여러 항목 붙여넣기"
                rows={5}
                value={bulk}
                onChange={setBulk}
                placeholder={'교복: school uniform\n수영복: swimsuit\npajamas'}
              />
              <div className="flex gap-1.5">
                <Button variant="ghost" onClick={() => setBulk(null)}>
                  취소
                </Button>
                <Button
                  variant="primary"
                  className="flex-1"
                  disabled={!parseItemLines(bulk).length}
                  onClick={() => {
                    setItems([...g.items, ...parseItemLines(bulk)])
                    setBulk(null)
                  }}
                >
                  {parseItemLines(bulk).length}개 추가
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex gap-1.5">
              <Button
                className="flex-1"
                onClick={() => {
                  const item = { id: uid(), label: '', prompt: '', weight: 1 }
                  setItems([...g.items, item])
                  setOpenItem(item.id)
                }}
              >
                <Plus size={16} />
                항목
              </Button>
              <Button className="flex-1" onClick={() => setBulk('')}>
                <ListPlus size={16} />
                여러 줄 추가
              </Button>
            </div>
          )}
          <button
            type="button"
            className="h-9 self-end rounded-md px-2 text-xs text-danger active:bg-raised"
            onClick={() => {
              if (!g.items.length || window.confirm(`"${label}" 그룹과 항목 ${g.items.length}개를 지울까요?`)) props.onRemove()
            }}
          >
            그룹 삭제
          </button>
        </div>
      )}
    </li>
  )
}

/** 캐릭터 편집: 고정 · 가변 · 디테일 · 네거티브 + 변형 그룹 (focusGroup = 캐릭터 패널에서 누른 변형 그룹 — 펼쳐 그 자리로) */
export function CharacterEditor(props: { initial: Partial<Character>; onClose: () => void; focusGroup?: number }): ReactNode {
  const { folders, saveCharacter, deleteCharacter } = useCharacters()
  const [name, setName] = useState(props.initial.name ?? '')
  const [folderId, setFolderId] = useState<number | null>(props.initial.folderId ?? null)
  const [base, setBase] = useState(props.initial.base ?? '')
  const [additional, setAdditional] = useState(props.initial.additional ?? '')
  const [detail, setDetail] = useState(props.initial.detail ?? '')
  const [negative, setNegative] = useState(props.initial.negative ?? '')
  const [variations, setVariations] = useState<VariationGroup[]>(props.initial.variations ?? [])
  const [adding, setAdding] = useState(false)
  const [roll, setRoll] = useState(0)
  const [asking, setAsking] = useState(false)
  const id = props.initial.id
  // 새 캐릭터는 모두 펼치고, 고정이 빈 캐릭터는 고정을 펼쳐서 연다 (다른 캐릭터에서 접은 것을 따르지 않게)
  const keys = useFreshKeys(EDITOR_KEYS, () =>
    id === undefined
      ? { base: true, additional: true, detail: true, negative: true, variations: true, sample: true }
      : { base: !(props.initial.base ?? '').trim(), variations: props.focusGroup !== undefined }
  )
  const sections: SectionEntry[] = Object.values(keys).map((key) => ({ key }))
  const [sampleOpen] = useSectionOpen(keys.sample)
  const cursors = useCharacters((s) => s.cursors)
  const draft: CharacterDraft = { name, folderId, base, additional, detail, negative, variations }
  const dirty = characterDraftDirty(props.initial, draft)
  const save = (): void => {
    saveCharacter({ id, ...draft })
    props.onClose()
  }
  // X·뒤로가기·바깥 누르기 — 저장하지 않은 내용이 있으면 먼저 묻는다
  const requestClose = (): void => {
    if (dirty) setAsking(true)
    else props.onClose()
  }

  // 지금 고친 내용으로 한 장 뽑아 본 캡션 (조각은 치환 전) — 순차는 다음 생성이 쓸 차례부터
  const sample = useMemo(() => {
    const c: Character = { id: id ?? -1, name, folderId, base, additional, detail, negative, variations }
    return resolveCast(
      { slots: fixedSlots([c.id]), options: DEFAULT_CAST_OPTIONS, characters: [c] },
      createDrawState(cursors)
    ).chars[0]
    // roll: "다시 뽑기"
  }, [id, name, folderId, base, additional, detail, negative, variations, roll, cursors]) // eslint-disable-line react-hooks/exhaustive-deps

  // 조합 그룹의 조합 수와 다음 조합 — 고친 내용 기준 (새 캐릭터는 저장한 자리가 없어 첫 조합부터)
  const comboNext = comboSequenceNext({ id: id ?? -1, variations }, id === undefined ? {} : cursors)
  const combo = comboNext && { ...comboNext, groups: comboGroups({ variations }).length }

  const patchGroup = (gid: number, g: VariationGroup): void =>
    setVariations((vs) => vs.map((x) => (x.id === gid ? g : x)))

  return (
    <>
      <Sheet
        title={id ? '캐릭터 편집' : '캐릭터 추가'}
        onClose={requestClose}
        actions={<FoldAllButton sections={sections} />}
        footer={
          <>
            {id !== undefined && (
              <Button
                variant="danger"
                onClick={() => {
                  // 이 캐릭터를 쓰는 프로젝트·씬·출연 세트를 함께 알린다
                  const label = props.initial.name ?? name
                  if (window.confirm([`"${label}" 캐릭터를 삭제할까요?`, ...characterUsage(id)].join('\n'))) {
                    deleteCharacter(id)
                    props.onClose()
                  }
                }}
              >
                <Trash2 size={16} />
                삭제
              </Button>
            )}
            <Button variant="primary" className="flex-1" onClick={save}>
              저장
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs text-dim">
            이름
            <TextInput label="이름" value={name} onChange={setName} placeholder="캐릭터 이름" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-dim">
            폴더
            <Select
              label="폴더"
              value={folderId ?? 0}
              options={[{ value: 0, label: '미분류' }, ...folders.map((f) => ({ value: f.id, label: f.name }))]}
              onChange={(v) => setFolderId(v === 0 ? null : v)}
            />
          </label>
          <FieldSection persistKey={keys.base} title="고정" hint="얼굴·체형·머리 등 알아보게 하는 부분" summary={<Excerpt text={base} />}>
            <TextArea label="캐릭터 고정 프롬프트" rows={4} value={base} onChange={setBase} placeholder="girl, black hair, red eyes, ..." />
          </FieldSection>
          <FieldSection
            persistKey={keys.additional}
            title="가변"
            hint="복장·표정·자세 등 바꿀 부분 (변형 그룹 뒤)"
            summary={<Excerpt text={additional} />}
          >
            <TextArea label="캐릭터 가변 프롬프트" rows={2} value={additional} onChange={setAdditional} placeholder="smile, ..." />
          </FieldSection>
          <FieldSection persistKey={keys.detail} title="디테일" hint="맨 뒤에 붙일 세부 묘사" summary={<Excerpt text={detail} />}>
            <TextArea label="캐릭터 디테일 프롬프트" rows={2} value={detail} onChange={setDetail} />
          </FieldSection>
          <FieldSection persistKey={keys.negative} title="네거티브" hint="제외할 요소 (비워도 됨)" summary={<Excerpt text={negative} />}>
            <TextArea label="캐릭터 네거티브" rows={2} value={negative} onChange={setNegative} />
          </FieldSection>

          <Section
            persistKey={keys.variations}
            title={`변형 그룹 ${variations.length}`}
            hint="고정 뒤·가변 앞에 순서대로 들어갑니다"
            summary={variationsSummary(variations)}
            warn={variationsWarning(variations)}
          >
            {variations.length > 0 && (
              <ul className="flex flex-col gap-1.5">
                {variations.map((g, i) => (
                  <GroupCard
                    key={g.id}
                    group={g}
                    index={i}
                    count={variations.length}
                    charId={id}
                    combo={combo}
                    focus={g.id === props.focusGroup}
                    onChange={(next) => patchGroup(g.id, next)}
                    onMove={(dir) =>
                      setVariations((vs) => {
                        const j = i + dir
                        if (j < 0 || j >= vs.length) return vs
                        const next = [...vs]
                        ;[next[i], next[j]] = [next[j], next[i]]
                        return next
                      })
                    }
                    onRemove={() => setVariations((vs) => vs.filter((x) => x.id !== g.id))}
                  />
                ))}
              </ul>
            )}
            {adding ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5 rounded-lg border border-line p-2">
                {VARIATION_KINDS.map((k) => (
                  <button
                    key={k.value}
                    type="button"
                    className="h-9 rounded-full border border-line px-3 text-[13px] active:bg-raised"
                    onClick={() => {
                      setVariations((vs) => [
                        ...vs,
                        { id: uid(), kind: k.value, name: '', mode: 'random', fixedId: null, items: [] }
                      ])
                      setAdding(false)
                    }}
                  >
                    {k.label}
                  </button>
                ))}
                <button type="button" className="h-9 px-2 text-[13px] text-dim" onClick={() => setAdding(false)}>
                  취소
                </button>
              </div>
            ) : (
              <Button className="mt-1.5 w-full" onClick={() => setAdding(true)}>
                <Plus size={16} />
                변형 그룹 추가 (복장·표정·자세 …)
              </Button>
            )}
          </Section>

          <Section
            card
            persistKey={keys.sample}
            title="보낼 캡션 예시"
            summary={sample?.prompt ? <Excerpt text={sample.prompt} /> : undefined}
            warn={sample?.prompt ? null : '빈 캡션'}
            right={
              sampleOpen && (
                <button
                  type="button"
                  className="flex h-9 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-accent active:bg-raised"
                  onClick={() => setRoll(roll + 1)}
                >
                  <RefreshCw size={13} />
                  다시 뽑기
                </button>
              )
            }
          >
            {sample?.variations.length ? (
              <div className="mb-1 flex flex-wrap gap-1">
                {sample.variations.map((v) => (
                  <span key={v.groupId} className="rounded-full bg-raised px-2 py-0.5 text-[11px]">
                    {v.group}: {v.label}
                  </span>
                ))}
              </div>
            ) : null}
            <p className={cx('break-words font-mono text-xs', !sample?.prompt && 'text-danger')}>
              {sample?.prompt || '(빈 캡션 — 보내지 않습니다)'}
            </p>
            <p className="mt-1 text-[11px] text-dim">조각(&lt;이름&gt;)은 생성할 때 치환합니다</p>
          </Section>
        </div>
      </Sheet>
      {asking && (
        <UnsavedDialog
          name={props.initial.name ?? name}
          isNew={id === undefined}
          onSave={save}
          onDiscard={props.onClose}
          onCancel={() => setAsking(false)}
        />
      )}
    </>
  )
}
