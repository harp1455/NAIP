import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Library, ListTree, Plus, Settings2, Users, X } from 'lucide-react'
import { useBackClose } from '../lib/back'
import { castSlotsSummary, slotProblem } from '../lib/castSummary'
import {
  DRAWER_DRAG_SLOP_PX,
  DRAWER_HANDLE_PX,
  clampDrawer,
  dragDrawer,
  readDrawer,
  settleDrawer,
  toggleDrawer,
  writeDrawer,
  type DrawerState
} from '../lib/drawer'
import { cx } from '../lib/util'
import { modelCapabilities } from '../nai/models'
import { useCharacters, type Character } from '../stores/characters'
import { usePrompt } from '../stores/prompt'
import { CharacterEditor } from './CharacterEditor'
import { slotSummary, SlotEditor, toastRemovedSlots } from './SlotEditor'
import { IconButton, TextArea, Toggle } from './ui'

/** 패널이 열려 있는 동안 안드로이드 뒤로가기가 패널부터 닫게 한다 */
function BackCloses(props: { onClose: () => void }): null {
  useBackClose(props.onClose)
  return null
}

const FIELDS = [
  { key: 'base', title: '고정', rows: 3, placeholder: '얼굴·체형·머리 등 늘 유지할 프롬프트' },
  { key: 'additional', title: '가변', rows: 2, placeholder: '복장·표정·자세 등 바꿔 쓸 프롬프트' },
  { key: 'detail', title: '디테일', rows: 2, placeholder: '뒤에 붙일 세부 묘사' },
  { key: 'negative', title: '네거티브', rows: 2, placeholder: '이 캐릭터에서 제외할 요소' }
] as const satisfies readonly { key: keyof Character; title: string; rows: number; placeholder: string }[]

/** 고정 슬롯의 캐릭터 프롬프트 — 치는 대로 라이브러리의 그 캐릭터에 저장한다 (메인 프롬프트 칸과 같게) */
function CharacterFields(props: { character: Character }): ReactNode {
  const c = props.character
  const save = (patch: Partial<Character>): void => {
    // 그 사이 바뀐 것(변형 그룹 등)을 덮지 않게 지금 저장된 것에 덧쓴다
    const now = useCharacters.getState().characters.find((x) => x.id === c.id)
    if (now) useCharacters.getState().saveCharacter({ ...now, ...patch })
  }
  return (
    <div className="flex flex-col gap-1.5 px-3 pb-3">
      {FIELDS.map((f) => (
        <div key={f.key}>
          <div className="pb-0.5 text-xs text-dim">{f.title}</div>
          <TextArea
            label={`${c.name} ${f.title} 프롬프트`}
            rows={f.rows}
            value={c[f.key]}
            onChange={(v) => save({ [f.key]: v })}
            placeholder={f.placeholder}
          />
        </div>
      ))}
    </div>
  )
}

/**
 * 프롬프트 화면 아래에 걸려 있는 캐릭터 패널. 손잡이를 위로 끌면(또는 누르면) 열리고 아래로 끌면 닫힌다.
 * 화면을 덮지 않고 프롬프트 칸과 위아래로 나눠 쓰므로, 메인 프롬프트와 캐릭터 프롬프트를 오가며 고칠 수 있다.
 * 라이브러리 정리·뽑기 설정·위치 같은 나머지는 "캐릭터 화면"(예전 창)에서 한다.
 */
export function CastDrawer(props: { openCharacters: () => void }): ReactNode {
  const s = useCharacters()
  const max = modelCapabilities(usePrompt((p) => p.params.model)).maxCharacters
  const root = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<DrawerState>(readDrawer)
  /** 끄는 동안의 내용 높이 (끄지 않을 때 null) */
  const [dragging, setDragging] = useState<number | null>(null)
  const drag = useRef<{ id: number; y: number; from: number; moved: boolean } | null>(null)
  const [slotOpen, setSlotOpen] = useState<{ id: number; fresh: boolean } | null>(null)
  const [editing, setEditing] = useState<Character | null>(null)

  /** 프롬프트 칸과 패널이 나눠 쓰는 높이 (아래 생성 줄은 뺀다) */
  const container = (): number => {
    const el = root.current
    if (!el) return window.innerHeight
    return el.offsetHeight + ((el.previousElementSibling as HTMLElement | null)?.offsetHeight ?? 0)
  }
  const apply = (next: DrawerState): void => {
    setState(next)
    writeDrawer(next)
  }

  // 화면이 줄면(돌리기·창 나누기) 기억한 높이가 프롬프트 칸을 다 덮지 않게 맞춘다 — 기억한 값은 그대로 둔다
  const [limit, setLimit] = useState<number | null>(null)
  useEffect(() => {
    const on = (): void => setLimit(container())
    on()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])

  const body = dragging ?? (state.open ? (limit ? clampDrawer(state.height, limit) : state.height) : 0)
  const shown = body > 0
  const enabled = s.slots.filter((x) => x.enabled)

  const onDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    drag.current = { id: e.pointerId, y: e.clientY, from: body, moved: false }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dy = e.clientY - d.y
    if (!d.moved && Math.abs(dy) < DRAWER_DRAG_SLOP_PX) return
    d.moved = true
    setDragging(dragDrawer(d.from, dy, container()))
  }
  const onUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    const h = container()
    if (d.moved) apply(settleDrawer(dragDrawer(d.from, e.clientY - d.y, h), state, h))
    else apply(toggleDrawer(state, h))
    setDragging(null)
  }
  const onCancel = (): void => {
    drag.current = null
    setDragging(null)
  }

  return (
    <>
      <div
        ref={root}
        data-testid="cast-drawer"
        className={cx(
          'cast-drawer flex shrink-0 flex-col overflow-hidden border-t border-line bg-panel',
          dragging === null && 'transition-[height] duration-200 ease-out motion-reduce:transition-none'
        )}
        style={{ height: DRAWER_HANDLE_PX + body }}
      >
        <div
          role="button"
          tabIndex={0}
          aria-expanded={shown}
          aria-label={shown ? '캐릭터 패널 닫기' : '캐릭터 패널 열기'}
          title="위로 끌어 열고 아래로 끌어 닫습니다"
          className="relative flex h-12 shrink-0 cursor-grab touch-none items-center gap-2 px-3 active:cursor-grabbing"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onCancel}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            apply(toggleDrawer(state, container()))
          }}
        >
          <span className="pointer-events-none absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-line" />
          <Users size={16} className="shrink-0 text-accent" />
          <span className="shrink-0 text-sm font-medium">캐릭터</span>
          <span className={cx('shrink-0 font-mono text-xs tabular-nums', enabled.length > max ? 'text-danger' : 'text-dim')}>
            {enabled.length}/{max}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs text-dim">
            {s.slots.length ? castSlotsSummary(s.slots, s.characters) : '위로 끌어 캐릭터 프롬프트 쓰기'}
          </span>
          {shown ? <ChevronDown size={16} className="shrink-0 text-dim" /> : <ChevronUp size={16} className="shrink-0 text-dim" />}
        </div>

        {shown && (
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-line px-3 py-2">
            {state.open && dragging === null && <BackCloses onClose={() => apply({ open: false, height: state.height })} />}
            {s.slots.length === 0 ? (
              <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-dim">
                출연 중인 캐릭터가 없습니다. 아래 "라이브러리에서 넣기"로 캐릭터를 고르면 여기서 바로 프롬프트를 고칠 수 있습니다
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {s.slots.map((slot, i) => {
                  const sum = slotSummary(slot, s.characters, s.folders, { cursors: s.cursors, options: s.options })
                  const problem = slotProblem(slot, s.characters)
                  const character = slot.mode === 'fixed' ? s.characters.find((c) => c.id === slot.charId) : undefined
                  return (
                    <li key={slot.id} className={cx('rounded-lg border bg-field', problem ? 'border-danger/50' : 'border-line')}>
                      <div className="flex items-center gap-1 py-1 pl-3 pr-1">
                        <Toggle
                          label={`슬롯 ${i + 1} 사용`}
                          checked={slot.enabled}
                          onChange={(on) => s.patchSlot(slot.id, { enabled: on })}
                        />
                        <div className="ml-2 flex min-w-0 flex-1 flex-col py-1">
                          <span className={cx('truncate', !slot.enabled && 'text-dim')}>{sum.title}</span>
                          <span className={cx('truncate text-[11px]', problem ? 'text-danger' : 'text-dim')}>
                            {i + 1}번 · {slot.enabled ? sum.sub : '비활성'}
                            {problem ? ` · ${problem}` : ''}
                          </span>
                        </div>
                        {character ? (
                          <IconButton label={`${character.name} 변형·이름 편집`} onClick={() => setEditing(character)}>
                            <Settings2 size={17} />
                          </IconButton>
                        ) : (
                          <IconButton label={`슬롯 ${i + 1} 후보 편집`} onClick={() => setSlotOpen({ id: slot.id, fresh: false })}>
                            <ListTree size={17} />
                          </IconButton>
                        )}
                        <IconButton
                          label={`슬롯 ${i + 1} 내리기`}
                          onClick={() => toastRemovedSlots(s.takeSlots([slot.id]), `슬롯 ${i + 1}을(를) 내렸습니다`)}
                        >
                          <X size={17} />
                        </IconButton>
                      </div>
                      {character ? (
                        <CharacterFields character={character} />
                      ) : (
                        <button
                          type="button"
                          className="w-full px-3 pb-3 text-left text-xs text-dim"
                          onClick={() => setSlotOpen({ id: slot.id, fresh: false })}
                        >
                          {slot.mode === 'fixed'
                            ? '캐릭터를 고르면 여기서 프롬프트를 고칠 수 있습니다 — 눌러서 고르기'
                            : '뽑히는 캐릭터가 장마다 달라 프롬프트는 후보 편집에서 고칩니다 — 눌러서 열기'}
                        </button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-raised text-[13px]"
                onClick={props.openCharacters}
              >
                <Library size={15} />
                라이브러리에서 넣기
              </button>
              <button
                type="button"
                className="flex h-10 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg bg-raised text-[13px]"
                onClick={() => setSlotOpen({ id: s.addSlot({ mode: 'random' }), fresh: true })}
              >
                <Plus size={15} />
                무작위·순차 슬롯
              </button>
            </div>
          </div>
        )}
      </div>
      {slotOpen !== null && (
        <SlotEditor key={slotOpen.id} slotId={slotOpen.id} fresh={slotOpen.fresh} onClose={() => setSlotOpen(null)} />
      )}
      {editing && <CharacterEditor initial={editing} onClose={() => setEditing(null)} />}
    </>
  )
}
