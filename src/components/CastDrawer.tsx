import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, Users } from 'lucide-react'
import { useBackClose } from '../lib/back'
import { tapGate } from '../lib/clickGuard'
import {
  DRAWER_DRAG_SLOP_PX,
  DRAWER_HANDLE_PX,
  clampDrawer,
  dragDrawer,
  drawerDefault,
  drawerState,
  setDrawer,
  settleDrawer,
  toggleDrawer,
  useDrawer
} from '../lib/drawer'
import { castSlotsSummary } from '../lib/castSummary'
import { cx } from '../lib/util'
import { modelCapabilities } from '../nai/models'
import { useCharacters } from '../stores/characters'
import { usePrompt } from '../stores/prompt'
import { CastPanel } from './CastPanel'

/** 패널이 열려 있는 동안 안드로이드 뒤로가기가 패널부터 닫게 한다 */
function BackCloses(props: { onClose: () => void }): null {
  useBackClose(props.onClose)
  return null
}

/**
 * 프롬프트 화면 아래에 걸려 있는 캐릭터 패널. 손잡이를 위로 끌거나 누르면 열리고, 아래로 끌면 닫힌다.
 * 화면을 덮지 않고 프롬프트 칸과 위아래로 나눠 쓰므로, 메인 프롬프트와 캐릭터 프롬프트를 오가며 고칠 수 있다.
 * 뽑기 슬롯·뽑기 설정·위치·라이브러리 정리는 캐릭터 창(openAdvanced)에서 한다.
 */
export function CastDrawer(props: { openAdvanced: () => void }): ReactNode {
  const state = useDrawer()
  const s = useCharacters()
  const max = modelCapabilities(usePrompt((p) => p.params.model)).maxCharacters
  const enabled = s.slots.filter((x) => x.enabled).length
  const root = useRef<HTMLDivElement>(null)
  /** 끄는 동안의 내용 높이 (끄지 않을 때 null) */
  const [dragging, setDragging] = useState<number | null>(null)
  const drag = useRef<{ id: number; y: number; from: number; moved: boolean } | null>(null)
  const [gate] = useState(tapGate)

  /** 프롬프트 칸과 패널이 나눠 쓰는 높이 (아래 생성 줄은 뺀다) */
  const container = (): number => {
    const el = root.current
    if (!el) return window.innerHeight
    return el.offsetHeight + ((el.previousElementSibling as HTMLElement | null)?.offsetHeight ?? 0)
  }

  // 화면이 줄면(돌리기·창 나누기) 기억한 높이가 프롬프트 칸을 다 덮지 않게 맞춘다 — 기억한 값은 그대로 둔다
  const [limit, setLimit] = useState<number | null>(null)
  useEffect(() => {
    const on = (): void => setLimit(container())
    on()
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])

  // 밖에서 연 경우(생성 줄의 설정 단추 등) 높이를 정한 적이 없으면 화면의 절반
  const openHeight = state.height > 0 ? state.height : drawerDefault(limit ?? 600)
  const body = dragging ?? (state.open ? (limit ? clampDrawer(openHeight, limit) : openHeight) : 0)
  const shown = body > 0
  const close = (): void => setDrawer({ ...drawerState(), open: false })

  const onDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    drag.current = { id: e.pointerId, y: e.clientY, from: body, moved: false }
    gate.down()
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
    gate.up(d.moved)
    // 누르기는 onClick에서 여닫는다 — 여기서 바꾸면 (움직임 줄이기 기기에서는 높이가 한 번에 바뀌어) 뒤따르는 click이
    // 손가락 밑에 새로 온 캐릭터 칸으로 간다
    if (d.moved) {
      const h = container()
      setDrawer(settleDrawer(dragDrawer(d.from, e.clientY - d.y, h), drawerState(), h))
    }
    setDragging(null)
  }
  const onCancel = (): void => {
    drag.current = null
    gate.cancel()
    setDragging(null)
  }
  const onClick = (): void => {
    if (gate.click()) setDrawer(toggleDrawer(drawerState(), container()))
  }

  return (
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
        className="relative flex shrink-0 cursor-grab touch-none items-center gap-2 px-3 active:cursor-grabbing"
        style={{ height: DRAWER_HANDLE_PX }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
        onClick={onClick}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== ' ') return
          e.preventDefault()
          setDrawer(toggleDrawer(drawerState(), container()))
        }}
      >
        <span className="pointer-events-none absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-line" />
        <Users size={16} className="shrink-0 text-accent" />
        <span className="shrink-0 text-sm font-medium">캐릭터</span>
        <span className={cx('shrink-0 font-mono text-xs tabular-nums', enabled > max ? 'text-danger' : 'text-dim')}>
          {enabled}/{max}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-dim">
          {s.slots.length ? castSlotsSummary(s.slots, s.characters) : '위로 끌어 캐릭터 프롬프트 쓰기'}
        </span>
        {shown ? <ChevronDown size={16} className="shrink-0 text-dim" /> : <ChevronUp size={16} className="shrink-0 text-dim" />}
      </div>

      {shown && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-line">
          {state.open && dragging === null && <BackCloses onClose={close} />}
          <CastPanel openAdvanced={props.openAdvanced} />
        </div>
      )}
    </div>
  )
}
