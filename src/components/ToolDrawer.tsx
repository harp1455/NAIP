import { useEffect, useRef, useState, type ReactNode } from 'react'
import { History, Image as ImageIcon, Images, Layers, Puzzle, ScanFace, SlidersHorizontal, Users, type LucideIcon } from 'lucide-react'
import { useBackClose } from '../lib/back'
import {
  DRAWER_DRAG_SLOP_PX,
  DRAWER_HANDLE_PX,
  DRAWER_VIEWS,
  clampDrawer,
  dragDrawer,
  drawerDefault,
  drawerState,
  isDrawerTool,
  pickDrawerTool,
  setDrawer,
  settleDrawer,
  toggleDrawer,
  useDrawer,
  type DrawerTool
} from '../lib/drawer'
import { cx } from '../lib/util'
import { modelCapabilities } from '../nai/models'
import { referencesForModel } from '../nai/reference'
import { useCharacters } from '../stores/characters'
import { useFragments } from '../stores/fragments'
import { useGeneration } from '../stores/generation'
import { usePrompt } from '../stores/prompt'
import { useRefs } from '../stores/refs'
import { useSource } from '../stores/source'
import { CastPanel } from './CastPanel'
import { FragmentSheet } from './FragmentSheet'
import { HistoryPane, PreviewPane } from './Panes'
import { ParamsSheet } from './ParamsSheet'
import { CharRefSheet, VibeSheet } from './RefSheets'
import { SourceSheet } from './SourceSheet'

/** 패널이 열려 있는 동안 안드로이드 뒤로가기가 패널부터 닫게 한다 */
function BackCloses(props: { onClose: () => void }): null {
  useBackClose(props.onClose)
  return null
}

interface ToolChip {
  id: DrawerTool
  label: string
  icon: LucideIcon
  badge: number
  /** 지금 모델에서 못 쓰는 도구 (흐리게 — 눌러서 이유는 볼 수 있다) */
  off?: boolean
}

/**
 * 손잡이 줄의 도구들 — 켜 둔 수를 배지로 보인다 (예전 프롬프트 화면의 캐릭터·이미지·바이브·레퍼런스·조각 단추).
 * views: 결과·히스토리도 넣는다 (좁은 화면 — 탭을 옮기지 않고 프롬프트 아래에서 본다)
 */
function useToolChips(views: boolean): ToolChip[] {
  const running = useGeneration((g) => g.running)
  const model = usePrompt((p) => p.params.model)
  const slots = useCharacters((s) => s.slots)
  const refs = useRefs()
  const source = useSource()
  const fragments = useFragments((f) => f.fragments.length)
  const caps = modelCapabilities(model)
  return [
    { id: 'characters', label: '캐릭터', icon: Users, badge: slots.filter((x) => x.enabled).length },
    {
      id: 'source',
      label: source.image ? (source.mask ? '인페인트' : 'i2i') : '이미지',
      icon: ImageIcon,
      badge: source.image ? 1 : 0
    },
    {
      id: 'vibes',
      label: '바이브',
      icon: Layers,
      badge: caps.vibes ? refs.vibes.filter((v) => v.enabled).length : 0,
      off: !caps.vibes
    },
    {
      id: 'refs',
      label: '레퍼런스',
      icon: ScanFace,
      badge: referencesForModel(refs.charRefs, model, !!(source.image && source.mask)).length,
      off: !caps.characterReferences
    },
    { id: 'fragments', label: '조각', icon: Puzzle, badge: fragments },
    { id: 'params', label: '설정', icon: SlidersHorizontal, badge: 0 },
    ...(views
      ? ([
          { id: 'result', label: running ? '생성 중' : '결과', icon: Images, badge: 0 },
          { id: 'history', label: '히스토리', icon: History, badge: 0 }
        ] satisfies ToolChip[])
      : [])
  ]
}

/**
 * 프롬프트 화면 아래에 걸려 있는 도구 패널. 손잡이 줄을 위로 끌거나 도구를 누르면 열리고, 아래로 끌면 닫힌다.
 * 화면을 덮지 않고 프롬프트 칸과 위아래로 나눠 쓰며, 열린 채로 도구를 눌러 다른 도구로 바로 넘어간다 —
 * 창을 닫고 다시 여는 일 없이 프롬프트·캐릭터·이미지·바이브·레퍼런스·조각·생성 설정을 오간다.
 * views 를 주면(좁은 화면) 결과·히스토리도 여기서 본다 — 프롬프트를 고치고 생성하고 결과를 보는 동안 탭을 옮기지 않는다.
 */
export function ToolDrawer(props: { openCharacters: () => void; views?: boolean }): ReactNode {
  const stored = useDrawer()
  const views = !!props.views
  // 넓은 화면에는 결과·히스토리 도구가 없다 (옆에 늘 보인다) — 기억한 도구가 그것이면 캐릭터로
  const state = !views && DRAWER_VIEWS.includes(stored.tool) ? { ...stored, tool: 'characters' as const } : stored
  const chips = useToolChips(views)
  const root = useRef<HTMLDivElement>(null)
  /** 끄는 동안의 내용 높이 (끄지 않을 때 null) */
  const [dragging, setDragging] = useState<number | null>(null)
  const drag = useRef<{ id: number; y: number; from: number; moved: boolean; tool: DrawerTool | null } | null>(null)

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
    const tool = (e.target as Element).closest?.('[data-tool]')?.getAttribute('data-tool')
    drag.current = { id: e.pointerId, y: e.clientY, from: body, moved: false, tool: isDrawerTool(tool) ? tool : null }
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const onMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dy = e.clientY - d.y
    if (!d.moved && Math.abs(dy) < DRAWER_DRAG_SLOP_PX) return
    if (!d.moved) {
      d.moved = true
      // 닫힌 채 도구 위에서 끌어올리면 그 도구로 연다 (끄는 동안에도 그 도구가 보이게 먼저 바꾼다)
      const before = drawerState()
      if (!before.open && d.tool && before.tool !== d.tool) setDrawer({ ...before, tool: d.tool })
    }
    setDragging(dragDrawer(d.from, dy, container()))
  }
  const onUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    const h = container()
    const before = drawerState()
    if (d.moved) setDrawer(settleDrawer(dragDrawer(d.from, e.clientY - d.y, h), before, h))
    else if (d.tool) setDrawer(pickDrawerTool(before, d.tool, h))
    else setDrawer(toggleDrawer(before, h))
    setDragging(null)
  }
  const onCancel = (): void => {
    drag.current = null
    setDragging(null)
  }

  return (
    <div
      ref={root}
      data-testid="tool-drawer"
      className={cx(
        'tool-drawer flex shrink-0 flex-col overflow-hidden border-t border-line bg-panel',
        dragging === null && 'transition-[height] duration-200 ease-out motion-reduce:transition-none'
      )}
      style={{ height: DRAWER_HANDLE_PX + body }}
    >
      <div
        role="toolbar"
        aria-label="도구 패널 — 위로 끌어 열고 아래로 끌어 닫습니다"
        className="relative flex shrink-0 cursor-grab touch-none items-stretch px-1 active:cursor-grabbing"
        style={{ height: DRAWER_HANDLE_PX }}
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onCancel}
      >
        <span className="pointer-events-none absolute left-1/2 top-1 h-1 w-10 -translate-x-1/2 rounded-full bg-line" />
        {chips.map((t) => {
          const active = shown && state.tool === t.id
          return (
            <button
              key={t.id}
              type="button"
              data-tool={t.id}
              aria-pressed={active}
              aria-label={`${t.label}${t.badge ? ` ${t.badge}` : ''}`}
              // 손가락·마우스는 줄 전체의 끌기·누르기 처리(onUp)가 맡는다. 여기는 키보드·화면 읽기의 누르기만 (detail 0)
              onClick={(e) => {
                if (e.detail === 0) setDrawer(pickDrawerTool(drawerState(), t.id, container()))
              }}
              className={cx(
                'relative flex min-w-0 flex-1 flex-col items-center justify-end gap-0.5 pb-1.5',
                chips.length > 6 ? 'text-[10px] tracking-tight' : 'text-[11px]',
                active ? 'text-accent' : t.off ? 'text-dim/50' : 'text-dim'
              )}
            >
              <span className="relative">
                <t.icon size={17} />
                {!!t.badge && (
                  <span className="absolute -right-3 -top-1.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-danger px-1 text-[9px] font-semibold leading-none text-white">
                    {t.badge}
                  </span>
                )}
              </span>
              <span className="max-w-full truncate">{t.label}</span>
              {active && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />}
            </button>
          )
        })}
      </div>

      {shown && (
        <div className="flex min-h-0 flex-1 flex-col border-t border-line">
          {state.open && dragging === null && <BackCloses onClose={close} />}
          {state.tool === 'characters' && <CastPanel openAdvanced={props.openCharacters} />}
          {state.tool === 'source' && <SourceSheet inline onClose={close} />}
          {state.tool === 'vibes' && <VibeSheet inline onClose={close} />}
          {state.tool === 'refs' && <CharRefSheet inline onClose={close} />}
          {state.tool === 'fragments' && <FragmentSheet inline onClose={close} />}
          {state.tool === 'params' && <ParamsSheet inline onClose={close} />}
          {state.tool === 'result' && <PreviewPane />}
          {state.tool === 'history' && <HistoryPane />}
        </div>
      )}
    </div>
  )
}
