import { useState, type ReactNode } from 'react'
import { ChevronRight, Plus, Settings2 } from 'lucide-react'
import { castSlotsSummary } from '../lib/castSummary'
import { cx } from '../lib/util'
import { useCharacters, type Character } from '../stores/characters'
import { toast } from '../stores/toast'
import { CharacterEditor } from './CharacterEditor'
import { toastRemovedSlots } from './SlotEditor'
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

/** 치는 대로 라이브러리의 그 캐릭터에 저장한다 — 그 사이 바뀐 것(변형 그룹 등)을 덮지 않게 지금 저장된 것에 덧쓴다 */
function saveCharacterPatch(id: number, patch: Partial<Character>): void {
  const now = useCharacters.getState().characters.find((x) => x.id === id)
  if (now) useCharacters.getState().saveCharacter({ ...now, ...patch })
}

/** 캐릭터가 고정 슬롯으로 출연 중인가 (켜진 고정 슬롯이 있다) */
export function isCast(slots: readonly { mode: string; enabled: boolean; charId: number | null }[], charId: number): boolean {
  return slots.some((x) => x.mode === 'fixed' && x.enabled && x.charId === charId)
}

/**
 * 패널에서 처음 고를 캐릭터 — 고른 것이 아직 있으면 그대로, 없으면 출연 중인 첫 캐릭터, 그것도 없으면 라이브러리의 첫 캐릭터
 */
export function pickedCharacter(
  characters: readonly Character[],
  slots: readonly { mode: string; enabled: boolean; charId: number | null }[],
  picked: number | null
): Character | undefined {
  return (
    characters.find((c) => c.id === picked) ?? characters.find((c) => isCast(slots, c.id)) ?? characters[0]
  )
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
 * 끌어올리는 캐릭터 패널의 내용 — 라이브러리의 모든 캐릭터를 칩으로 고르고, 고른 캐릭터의 출연·이름·프롬프트를 그 자리에서 고친다.
 * 무작위·순차·확률 슬롯, 뽑기 설정, 위치, 출연 세트, 폴더 정리 같은 것은 "출연 슬롯 · 고급"(캐릭터 창)에서 한다.
 */
export function CastPanel(props: { openAdvanced: () => void }): ReactNode {
  const s = useCharacters()
  const [picked, setPicked] = useState<number | null>(null)
  const [editing, setEditing] = useState<Character | null>(null)
  const c = pickedCharacter(s.characters, s.slots, picked)
  const drawn = s.slots.filter((x) => x.mode !== 'fixed').length

  const add = (): void => {
    const id = s.saveCharacter({ name: '새 캐릭터', folderId: null, base: '', additional: '', detail: '', negative: '' })
    useCharacters.getState().toggleFixed(id)
    setPicked(id)
    toast('새 캐릭터를 만들어 출연시켰습니다 — 이름과 프롬프트를 적으세요')
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        role="tablist"
        aria-label="캐릭터 고르기"
        className="no-scrollbar flex shrink-0 gap-1.5 overflow-x-auto px-3 py-2"
      >
        <button
          type="button"
          onClick={add}
          className="flex h-9 shrink-0 items-center gap-1 rounded-full border border-dashed border-line px-3 text-[13px] text-dim"
        >
          <Plus size={14} />새 캐릭터
        </button>
        {s.characters.map((x) => {
          const on = isCast(s.slots, x.id)
          const active = x.id === c?.id
          return (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={active}
              title={on ? '출연 중' : undefined}
              onClick={() => setPicked(x.id)}
              className={cx(
                'flex h-9 max-w-40 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px]',
                active ? 'border-accent bg-accent/15 text-fg' : 'border-line text-dim'
              )}
            >
              {on && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-label="출연 중" />}
              <span className="truncate">{x.name}</span>
            </button>
          )
        })}
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3">
        {!c ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-dim">
            아직 캐릭터가 없습니다. 위의 "새 캐릭터"를 누르면 바로 만들어 여기서 프롬프트를 적을 수 있습니다
          </p>
        ) : (
          <div key={c.id} className="rounded-lg border border-line bg-field">
            <div className="flex items-center gap-2 py-1.5 pl-3 pr-1">
              <input
                aria-label="캐릭터 이름"
                defaultValue={c.name}
                maxLength={60}
                onBlur={(e) => {
                  if (e.target.value.trim() !== c.name) saveCharacterPatch(c.id, { name: e.target.value })
                  e.target.value = useCharacters.getState().characters.find((x) => x.id === c.id)?.name ?? e.target.value
                }}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                className="h-9 min-w-0 flex-1 rounded-md bg-transparent px-1 text-sm font-medium outline-none focus:bg-panel"
              />
              <span className="shrink-0 text-xs text-dim">출연</span>
              <Toggle label={`${c.name} 출연`} checked={isCast(s.slots, c.id)} onChange={(on) => setCast(c, on)} />
              <button
                type="button"
                aria-label={`${c.name} 변형·폴더·지우기`}
                title="변형 그룹·폴더·복제·지우기"
                onClick={() => setEditing(c)}
                className="ml-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-dim active:bg-raised"
              >
                <Settings2 size={17} />
              </button>
            </div>
            <div className="flex flex-col gap-0.5 px-3 pb-3">
              {FIELDS.map((f) => (
                <Section key={f.key} title={f.title} persistKey={f.fold} summary={fieldSummary(c[f.key])}>
                  <TextArea
                    label={`${c.name} ${f.title} 프롬프트`}
                    rows={f.rows}
                    value={c[f.key]}
                    onChange={(v) => saveCharacterPatch(c.id, { [f.key]: v })}
                    placeholder={f.placeholder}
                  />
                </Section>
              ))}
              {c.variations.length > 0 && (
                <button type="button" className="text-left text-xs text-dim" onClick={() => setEditing(c)}>
                  변형 그룹 {c.variations.length}개 — 눌러서 편집
                </button>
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
      {editing && <CharacterEditor initial={editing} onClose={() => setEditing(null)} />}
    </div>
  )
}
