import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Pencil, Plus, Search, X } from 'lucide-react'
import { releaseActiveField, setActiveField, useActiveField } from '../lib/activeField'
import { castSlotsSummary, variationChipText } from '../lib/castSummary'
import { createDraftSaver } from '../lib/draftSave'
import { cx } from '../lib/util'
import { useCharacters, type CharFolder, type Character } from '../stores/characters'
import { toast } from '../stores/toast'
import { CharacterEditor } from './CharacterEditor'
import { chipClass, matchesLibraryQuery, SearchBox, toastRemovedSlots } from './SlotEditor'
import { Section, TextArea, Toggle } from './ui'

/** 칸마다 제목을 눌러 접고 편다 — 접은 상태는 칸별로 이 기기에 기억한다 (캐릭터를 바꿔도 그대로, 'naip-sections') */
const FIELDS = [
  { key: 'base', title: '고정', rows: 3, placeholder: '얼굴·체형·머리 등 늘 유지할 프롬프트', fold: 'panel.char.base' },
  { key: 'additional', title: '가변', rows: 2, placeholder: '복장·표정·자세 등 바꿔 쓸 프롬프트', fold: 'panel.char.additional' },
  { key: 'detail', title: '디테일', rows: 2, placeholder: '뒤에 붙일 세부 묘사', fold: 'panel.char.detail' },
  { key: 'negative', title: '네거티브', rows: 2, placeholder: '이 캐릭터에서 제외할 요소', fold: 'panel.char.negative' }
] as const satisfies readonly { key: keyof Character; title: string; rows: number; placeholder: string; fold: string }[]

/** 접은 칸 제목 옆에 보일 한 줄 — 내용의 앞부분 (비었으면 "비어 있음") */
export function fieldSummary(value: string): string {
  const line = value.replace(/\s+/g, ' ').trim()
  return line ? (line.length > 60 ? `${line.slice(0, 60)}…` : line) : '비어 있음'
}

/** 라이브러리의 그 캐릭터에 저장한다 — 그 사이 바뀐 것(변형 그룹 등)을 덮지 않게 지금 저장된 것에 덧쓴다 */
function saveCharacterPatch(id: number, patch: Partial<Character>): void {
  const now = useCharacters.getState().characters.find((x) => x.id === id)
  if (now) useCharacters.getState().saveCharacter({ ...now, ...patch })
}

/**
 * 프롬프트 칸은 치는 동안 저장하지 않고 이만큼 멈추거나 칸을 떠날 때 저장한다 — 글자마다 라이브러리 전체(변형 그룹 포함)를
 * localStorage에 쓰면 캐릭터가 많을 때 입력이 늦게 따라온다
 */
export const PANEL_SAVE_MS = 300

/** 지금 칸의 글 — 치는 동안은 이 칸에만 두고, 멈추거나 떠날 때·패널을 닫을 때·앱이 가려질 때 저장한다 */
function useDraftText(value: string, commit: (v: string) => void): { text: string; set: (v: string) => void; flush: () => void } {
  const commitRef = useRef(commit)
  commitRef.current = commit
  const [saver] = useState(() => createDraftSaver<string>((v) => commitRef.current(v), PANEL_SAVE_MS))
  const [text, setText] = useState(value)
  // 밖에서 바뀐 값(편집 창에서 저장 등)은 미뤄 둔 글이 없을 때만 따라간다
  const [seen, setSeen] = useState(value)
  if (value !== seen) {
    setSeen(value)
    if (!saver.pending()) setText(value)
  }
  useEffect(() => {
    const hidden = (): void => {
      if (document.visibilityState === 'hidden') saver.flush()
    }
    document.addEventListener('visibilitychange', hidden)
    return () => {
      document.removeEventListener('visibilitychange', hidden)
      saver.flush()
    }
  }, [saver])
  return {
    text,
    set: (v) => {
      setText(v)
      saver.set(v)
    },
    flush: saver.flush
  }
}

/** 고른 캐릭터를 패널을 닫았다 열어도, 탭을 오가도 기억한다 (이 기기 화면 설정 — 백업에 넣지 않는다) */
export const CAST_PICK_KEY = 'naip-cast-pick'
let lastPick: number | null | undefined

export function rememberedPick(): number | null {
  if (lastPick === undefined) {
    try {
      const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(CAST_PICK_KEY)
      const v = raw === null ? NaN : Number(raw)
      lastPick = Number.isFinite(v) ? v : null
    } catch {
      lastPick = null
    }
  }
  return lastPick
}

export function rememberPick(id: number | null): void {
  lastPick = id
  try {
    if (typeof localStorage === 'undefined') return
    if (id === null) localStorage.removeItem(CAST_PICK_KEY)
    else localStorage.setItem(CAST_PICK_KEY, String(id))
  } catch {
    // 기억하지 못해도 이번 실행 동안은 기억한다
  }
}

/** 시험용: 기억한 것을 다시 읽게 한다 */
export function reloadPick(): void {
  lastPick = undefined
}

/** 새로 만들 캐릭터 이름 — "새 캐릭터"가 이미 있으면 "새 캐릭터 2", "새 캐릭터 3" … */
export function newCharacterName(names: readonly string[]): string {
  const taken = new Set(names.map((n) => n.trim()))
  if (!taken.has('새 캐릭터')) return '새 캐릭터'
  let n = 2
  while (taken.has(`새 캐릭터 ${n}`)) n++
  return `새 캐릭터 ${n}`
}

/** 고른 칩이 칩 줄 밖에 있으면 보이게 옆으로 밀 거리 (보이면 0) — 위아래로는 움직이지 않는다 */
export function chipScrollDelta(
  list: { left: number; right: number },
  chip: { left: number; right: number },
  pad = 12
): number {
  if (chip.left < list.left) return chip.left - list.left - pad
  if (chip.right > list.right) return chip.right - list.right + pad
  return 0
}

type SlotLike = { mode: string; enabled: boolean; charId: number | null }

/** 캐릭터가 고정 슬롯으로 출연 중인가 (켜진 고정 슬롯이 있다) */
export function isCast(slots: readonly SlotLike[], charId: number): boolean {
  return slots.some((x) => x.mode === 'fixed' && x.enabled && x.charId === charId)
}

/**
 * 패널에서 처음 고를 캐릭터 — 고른 것이 아직 있으면 그대로, 없으면 출연 중인 첫 캐릭터, 그것도 없으면 라이브러리의 첫 캐릭터
 */
export function pickedCharacter(
  characters: readonly Character[],
  slots: readonly SlotLike[],
  picked: number | null
): Character | undefined {
  return (
    characters.find((c) => c.id === picked) ?? characters.find((c) => isCast(slots, c.id)) ?? characters[0]
  )
}

/** 칩 줄 거르기 — 'cast' 출연 중, 'all' 전체, 숫자는 그 라이브러리 폴더 */
export type CastFilter = 'cast' | 'all' | number

/** 고른 거르기는 이번 실행 동안만 기억한다 (다시 켜면 출연 중인 캐릭터가 있는지로 정한다) */
let lastFilter: CastFilter | null = null

export function rememberedCastFilter(): CastFilter | null {
  return lastFilter
}

export function rememberCastFilter(f: CastFilter | null): void {
  lastFilter = f
}

/**
 * 패널을 열 때의 거르기 — 이번에 고른 것이 아직 쓸 만하면 그대로(지운 폴더, 아무도 나오지 않는 '출연 중'은 빼고),
 * 아니면 출연 중인 캐릭터가 있으면 '출연 중', 없으면 '전체'
 */
export function initialCastFilter(
  remembered: CastFilter | null,
  characters: readonly Character[],
  slots: readonly SlotLike[],
  folders: readonly CharFolder[]
): CastFilter {
  const anyCast = characters.some((c) => isCast(slots, c.id))
  if (remembered === 'all' || (remembered === 'cast' && anyCast)) return remembered
  if (typeof remembered === 'number' && folders.some((f) => f.id === remembered)) return remembered
  return anyCast ? 'cast' : 'all'
}

/** 거르기에 그 캐릭터가 드는가 (지운 폴더를 거르던 것은 패널이 '전체'로 바꿔 넘긴다) */
export function castFilterShows(filter: CastFilter, c: Character, slots: readonly SlotLike[]): boolean {
  if (filter === 'all') return true
  if (filter === 'cast') return isCast(slots, c.id)
  return c.folderId === filter
}

/** 거르기 칩 — 출연 중·전체, 그리고 사용자가 만든 폴더마다 (이름과 캐릭터 수) */
export function castFilterChips(
  characters: readonly Character[],
  slots: readonly SlotLike[],
  folders: readonly CharFolder[]
): { filter: CastFilter; label: string; count: number }[] {
  return [
    { filter: 'cast', label: '출연 중', count: characters.filter((c) => isCast(slots, c.id)).length },
    { filter: 'all', label: '전체', count: characters.length },
    ...folders.map((f) => ({ filter: f.id, label: f.name, count: characters.filter((c) => c.folderId === f.id).length }))
  ]
}

/**
 * 칩 줄에 놓을 캐릭터 — 찾는 말이 있으면 거르기와 상관없이 라이브러리 전체에서(캐릭터 창의 라이브러리 찾기와 같게),
 * 없으면 거르기대로. 출연 중인 캐릭터를 앞으로 모으고, 나머지는 라이브러리 순서 그대로
 */
export function castPanelChips(
  characters: readonly Character[],
  slots: readonly SlotLike[],
  filter: CastFilter,
  query: string
): Character[] {
  const shown = characters.filter((c) => (query.trim() ? matchesLibraryQuery(c, query) : castFilterShows(filter, c, slots)))
  return [...shown.filter((c) => isCast(slots, c.id)), ...shown.filter((c) => !isCast(slots, c.id))]
}

/** 출연 스위치 — 캐릭터 창의 라이브러리를 누르는 것과 같다 (꺼 둔 고정 슬롯은 다시 켜고, 위치를 정해 둔 슬롯을 내리면 되돌리기를 준다) */
function setCast(c: Character, on: boolean): void {
  const s = useCharacters.getState()
  const mine = s.slots.filter((x) => x.mode === 'fixed' && x.charId === c.id)
  if (on === mine.some((x) => x.enabled)) return
  if (on) return s.toggleFixed(c.id)
  const r = s.takeSlots(mine.map((x) => x.id))
  if (r?.removed.some((x) => x.slot.center)) toastRemovedSlots(r, `${c.name}을(를) 내렸습니다 (정한 위치 포함)`)
}

/**
 * 패널의 "새 캐릭터" — 번호를 붙인 이름("새 캐릭터 2")으로 만들어 고르고, "되돌리기" 알림을 띄운다.
 * 아무도 나오지 않을 때만 바로 출연시킨다 — 이미 나오는 캐릭터가 있으면 모르는 새 2인 그림이 되지 않게.
 * 되돌리면 지우고 앞서 고르던 캐릭터(before)로 돌아간다. 만든 캐릭터 id
 */
export function addPanelCharacter(before: number | null, pick: (id: number | null) => void): number {
  const st = useCharacters.getState()
  const id = st.saveCharacter({
    name: newCharacterName(st.characters.map((x) => x.name)),
    folderId: null,
    base: '',
    additional: '',
    detail: '',
    negative: ''
  })
  const cast = !st.slots.some((x) => x.enabled)
  if (cast) useCharacters.getState().toggleFixed(id)
  pick(id)
  toast(cast ? '새 캐릭터를 만들어 출연시켰습니다' : '새 캐릭터를 만들었습니다 — 출연은 꺼 두었습니다', false, {
    label: '되돌리기',
    run: () => {
      useCharacters.getState().deleteCharacter(id)
      if (rememberedPick() === id) pick(before)
    }
  })
  return id
}

/**
 * 패널의 이름 칸 — 누르기 전에는 저장된 이름을 그대로 보이고(편집 창에서 바꾼 이름도 바로), 누른 동안만 따로 고친다.
 * 포커스를 받을 때의 이름에서 바꿨을 때만 저장한다 — 눌렀다 떼기만 해도 옛 이름으로 되돌리지 않게. 비우면 그대로 둔다
 */
function NameField(props: { c: Character; focus: boolean; onFocused: () => void }): ReactNode {
  const { c } = props
  const ref = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const from = useRef(c.name)
  useEffect(() => {
    if (!props.focus) return
    const el = ref.current
    if (el) {
      el.focus()
      el.select()
    }
    props.onFocused()
  }, [props.focus]) // eslint-disable-line react-hooks/exhaustive-deps
  const commit = (): void => {
    if (draft === null) return
    const next = draft.trim()
    setDraft(null)
    if (next && next !== from.current.trim()) saveCharacterPatch(c.id, { name: next })
  }
  return (
    <input
      ref={ref}
      aria-label="캐릭터 이름"
      value={draft ?? c.name}
      maxLength={60}
      placeholder="캐릭터 이름"
      onFocus={() => {
        from.current = c.name
        setDraft(c.name)
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className="h-11 min-w-0 flex-1 rounded-t-md border-b border-dashed border-dim/60 bg-transparent px-1 text-sm font-medium outline-none focus:border-solid focus:border-accent focus:bg-panel"
    />
  )
}

/**
 * 패널의 프롬프트 칸 하나 — 치는 동안은 칸에만 두고 멈추거나 떠날 때 저장한다 (useDraftText).
 * 도구 줄은 프롬프트 화면처럼 마지막으로 누른 칸 아래에만 (처음엔 가변, 캐릭터를 바꿔도 같은 칸 — lib/activeField.ts)
 */
function PromptField(props: { charId: number; field: 'base' | 'additional' | 'detail' | 'negative'; value: string; label: string; rows: number; placeholder: string }): ReactNode {
  const { charId, field } = props
  const draft = useDraftText(props.value, (v) => saveCharacterPatch(charId, { [field]: v }))
  const active = useActiveField('cast')
  return (
    <div onBlur={draft.flush}>
      <TextArea
        label={props.label}
        rows={props.rows}
        value={draft.text}
        onChange={draft.set}
        placeholder={props.placeholder}
        toolRow={{ shown: active === field, activate: () => setActiveField('cast', field) }}
      />
    </div>
  )
}

/**
 * 끌어올리는 캐릭터 패널의 내용 — 라이브러리의 캐릭터를 칩으로 고르고, 고른 캐릭터의 출연·이름·프롬프트를 그 자리에서 고친다.
 * 칩 줄 위의 거르기(출연 중·전체·폴더)와 찾기로 캐릭터가 많아도 칩을 찾는다 — 고른 캐릭터가 거르기에 들지 않아도 그대로 고친다.
 * 무작위·순차·확률 슬롯, 뽑기 설정, 위치, 출연 세트, 폴더 정리 같은 것은 "출연 슬롯 · 고급"(캐릭터 창)에서 한다.
 */
export function CastPanel(props: { openAdvanced: () => void }): ReactNode {
  const s = useCharacters()
  const [picked, setPicked] = useState<number | null>(rememberedPick)
  /** 편집 창 — group: 패널에서 누른 변형 그룹 (그 그룹을 펼쳐 연다) */
  const [editing, setEditing] = useState<{ c: Character; group?: number } | null>(null)
  /** 방금 만든 캐릭터 — 이름 칸에 커서를 두고 이름을 고른다 */
  const [focusName, setFocusName] = useState<number | null>(null)
  /** 칩 줄 거르기 — 열 때 정하고, 고른 것은 이번 실행 동안 기억한다 (출연을 켜고 꺼도 저절로 바뀌지 않게) */
  const [filter, setFilter] = useState<CastFilter>(() =>
    initialCastFilter(rememberedCastFilter(), s.characters, s.slots, s.folders)
  )
  /** 찾기 칸 — 여는 동안만 보이고, 닫으면 찾는 말을 비워 앞서 고른 거르기로 돌아간다 */
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const filters = useRef<HTMLDivElement>(null)
  const chips = useRef<HTMLDivElement>(null)
  const c = pickedCharacter(s.characters, s.slots, picked)
  const drawn = s.slots.filter((x) => x.mode !== 'fixed').length
  // 거르던 폴더를 지웠으면 전체
  const active: CastFilter = typeof filter === 'number' && !s.folders.some((f) => f.id === filter) ? 'all' : filter
  const q = searching ? query.trim() : ''
  const shown = castPanelChips(s.characters, s.slots, active, q)
  const pick = (id: number | null): void => {
    rememberPick(id)
    setPicked(id)
  }
  const choose = (f: CastFilter): void => {
    rememberCastFilter(f)
    setFilter(f)
    setSearching(false)
    setQuery('')
  }
  const edit = (x: Character, group?: number): void =>
    setEditing({ c: useCharacters.getState().characters.find((y) => y.id === x.id) ?? x, group })

  // 고른 칩이 칩 줄 밖에 있으면(다시 열었을 때, 새로 만들었을 때, 거르기를 바꿨을 때) 보이게 옆으로 민다.
  // 고른 캐릭터가 거르기에 들지 않으면 줄의 처음으로
  useEffect(() => {
    const list = chips.current
    if (!list) return
    const chip = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    if (!chip) {
      list.scrollLeft = 0
      return
    }
    const d = chipScrollDelta(list.getBoundingClientRect(), chip.getBoundingClientRect())
    if (d) list.scrollLeft += d
  }, [c?.id, active, q])

  // 고른 거르기 칩도 줄 밖이면 보이게 (다시 열었을 때, 새 캐릭터로 전체가 됐을 때)
  useEffect(() => {
    const list = filters.current
    const chip = list?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
    if (!list || !chip) return
    const d = chipScrollDelta(list.getBoundingClientRect(), chip.getBoundingClientRect())
    if (d) list.scrollLeft += d
  }, [active])

  const add = (): void => {
    const id = addPanelCharacter(c?.id ?? null, pick)
    setFocusName(id)
    // 새 캐릭터가 지금 거르기·찾기에 들지 않으면 전체로 — 만든 칩이 줄에 보이게
    const now = useCharacters.getState()
    if (!castPanelChips(now.characters, now.slots, active, q).some((x) => x.id === id)) choose('all')
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {s.characters.length > 0 && (
        <div className="flex shrink-0 items-center gap-1 pr-3 pt-1">
          <div ref={filters} role="radiogroup" aria-label="캐릭터 거르기" className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto pl-3">
            {castFilterChips(s.characters, s.slots, s.folders).map((f) => {
              // 찾는 동안에는 라이브러리 전체에서 찾으니 어느 것도 고르지 않은 것으로 보인다
              const on = !q && f.filter === active
              return (
                <button
                  key={String(f.filter)}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => choose(f.filter)}
                  className="flex h-11 shrink-0 items-center"
                >
                  <span className={cx(chipClass(on), 'flex max-w-40 items-center gap-1')}>
                    <span className="truncate">{f.label}</span>
                    <span className="shrink-0 tabular-nums opacity-70">{f.count}</span>
                  </span>
                </button>
              )
            })}
          </div>
          <button
            type="button"
            aria-pressed={searching}
            aria-label={searching ? '캐릭터 찾기 닫기' : '캐릭터 찾기'}
            onClick={() => {
              setSearching(!searching)
              setQuery('')
            }}
            className={cx(
              'flex h-11 shrink-0 items-center gap-1 rounded-lg border px-2.5 text-[13px]',
              searching ? 'border-accent text-accent' : 'border-line text-dim'
            )}
          >
            {searching ? <X size={15} /> : <Search size={15} />}
            {searching ? '닫기' : '찾기'}
          </button>
        </div>
      )}
      {searching && (
        <div className="shrink-0 px-3 pt-1">
          <SearchBox label="캐릭터 찾기" value={query} onChange={setQuery} autoFocus />
        </div>
      )}
      <div
        ref={chips}
        role="tablist"
        aria-label="캐릭터 고르기"
        className="no-scrollbar flex shrink-0 gap-1.5 overflow-x-auto px-3 pb-2 pt-1"
      >
        <button
          type="button"
          onClick={add}
          className="flex h-11 shrink-0 items-center gap-1 rounded-full border border-dashed border-line px-3 text-[13px] text-dim"
        >
          <Plus size={14} />새 캐릭터
        </button>
        {shown.map((x) => {
          const on = isCast(s.slots, x.id)
          const active = x.id === c?.id
          return (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={on ? '출연 중' : undefined}
              onClick={() => pick(x.id)}
              className={cx(
                'flex h-11 max-w-40 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px]',
                active ? 'border-accent bg-accent/15 text-fg' : 'border-line text-dim'
              )}
            >
              {on && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-label="출연 중" />}
              <span className="truncate">{x.name}</span>
            </button>
          )
        })}
        {s.characters.length > 0 && shown.length === 0 && (
          <span className="flex h-11 shrink-0 items-center px-1 text-[13px] text-dim">맞는 캐릭터가 없어요</span>
        )}
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
        {!c ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-dim">
            아직 캐릭터가 없습니다. 위의 "새 캐릭터"를 누르면 바로 만들어 여기서 프롬프트를 적을 수 있습니다
          </p>
        ) : (
          <div key={c.id} className="rounded-lg border border-line bg-field">
            <div className="flex items-center gap-2 py-1 pl-3 pr-1">
              <NameField c={c} focus={focusName === c.id} onFocused={() => setFocusName(null)} />
              <span className="shrink-0 text-xs text-dim">출연</span>
              <Toggle label={`${c.name} 출연`} checked={isCast(s.slots, c.id)} onChange={(on) => setCast(c, on)} />
              <button
                type="button"
                aria-label={`${c.name} 편집`}
                title="편집 — 변형 그룹·폴더·지우기"
                onClick={() => edit(c)}
                className="ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-dim active:bg-raised"
              >
                <Pencil size={17} />
              </button>
            </div>
            <div className="flex flex-col gap-0.5 px-3 pb-3">
              {FIELDS.map((f) => (
                <Section
                  key={f.key}
                  title={f.title}
                  persistKey={f.fold}
                  summary={fieldSummary(c[f.key])}
                  // 접은 칸에 있던 도구 줄은 가변 칸으로
                  onToggle={(open) => !open && releaseActiveField('cast', f.key)}
                >
                  <PromptField
                    charId={c.id}
                    field={f.key}
                    label={`${c.name} ${f.title} 프롬프트`}
                    rows={f.rows}
                    value={c[f.key]}
                    placeholder={f.placeholder}
                  />
                </Section>
              ))}
              {c.variations.length > 0 && (
                // 변형 그룹마다 지금 모드를 보이고, 누르면 편집 창을 그 그룹을 펼친 채 연다
                <div role="group" aria-label="변형 그룹" className="mt-1.5 flex flex-wrap gap-1.5">
                  {c.variations.map((g) => (
                    <button
                      key={g.id}
                      type="button"
                      title="눌러서 편집"
                      onClick={() => edit(c, g.id)}
                      className={cx(
                        'flex h-11 min-w-0 max-w-full items-center rounded-lg border border-line bg-panel px-3 text-[13px] active:bg-raised',
                        g.mode === 'off' || !g.items.length ? 'text-dim' : 'text-fg'
                      )}
                    >
                      <span className="truncate">{variationChipText(g)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={props.openAdvanced}
          className="mt-2 flex min-h-11 w-full items-center gap-2 rounded-lg bg-raised px-3 text-left text-[13px]"
        >
          <span className="shrink-0">출연 슬롯 · 고급</span>
          <span className="min-w-0 flex-1 truncate text-xs text-dim">
            {s.slots.length ? castSlotsSummary(s.slots, s.characters) : '무작위·순차 슬롯, 뽑기 설정, 위치, 라이브러리 정리'}
            {drawn ? ` · 뽑기 슬롯 ${drawn}개` : ''}
          </span>
          <ChevronRight size={16} className="shrink-0 text-dim" />
        </button>
      </div>
      {editing && <CharacterEditor initial={editing.c} focusGroup={editing.group} onClose={() => setEditing(null)} />}
    </div>
  )
}
