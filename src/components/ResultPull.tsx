import { useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import { create } from 'zustand'
import { useBackClose } from '../lib/back'
import { tapGate } from '../lib/clickGuard'
import { DRAWER_DRAG_SLOP_PX } from '../lib/drawer'
import { cx } from '../lib/util'
import { useGeneration } from '../stores/generation'
import { useHistory } from '../stores/history'
import { useMarkSeenWhile, useUnseenCount } from '../stores/resultSeen'
import { PreviewPane, usePickHeld } from './Panes'

/** 이만큼 넘게 끌고 놓으면 열고(끌어내림) 닫는다(밀어 올림). 그보다 적으면 제자리로 */
export const RESULT_PULL_PX = 120

/** 끌어내린 결과가 열려 있나 — 기억하지 않는다 (앱을 다시 열면 닫힌 채) */
export const useResultPull = create<{ open: boolean; setOpen: (open: boolean) => void }>()((set) => ({
  open: false,
  setOpen: (open) => set({ open })
}))

/**
 * 손을 뗐을 때 열려 있을지 — 누르기(끌지 않음)는 바꾸고, 끌었으면 RESULT_PULL_PX를 넘었을 때만 바꾼다.
 * 누르기는 손을 뗄 때가 아니라 뒤따르는 click에서 바꾼다 (tapGate — 결과 화면의 단추가 그 click을 받지 않게)
 */
export function settlePull(wasOpen: boolean, moved: boolean, dy: number): boolean {
  if (!moved) return !wasOpen
  return wasOpen ? dy >= -RESULT_PULL_PX : dy > RESULT_PULL_PX
}

/** 결과 줄의 글 — 생성 중이면 진행, 아니면 안 본 그림 수. 둘 다 아니면 null (줄을 보이지 않는다) */
export function pullStripText(g: { running: boolean; done: number; failed: number; total: number }, unseen: number): string | null {
  if (g.running) return `${Math.min(g.total, g.done + g.failed + 1)}/${g.total} 생성 중${unseen ? ` · 새 결과 ${unseen}장` : ''}`
  return unseen > 0 ? `새 결과 ${unseen}장` : null
}

function BackCloses(props: { onClose: () => void }): null {
  useBackClose(props.onClose)
  return null
}

/**
 * 프롬프트 화면 위에서 끌어내리는 결과 (좁은 화면). 생성 중이거나 안 본 그림이 있으면 맨 위에 결과 줄이 보이고,
 * 줄을 끌어내리거나 누르면 결과(결과 탭과 같은 화면)가 이 영역을 덮는다. 아래 손잡이를 밀어 올리거나 누르면(뒤로가기도) 돌아간다.
 * 감싼 것(프롬프트 칸·캐릭터 패널)은 그대로 두므로 돌아오면 쓰던 자리 그대로다. 아래 생성 줄은 이 영역 밖이라 늘 보인다.
 * enabled가 아니면(넓은 화면 — 결과가 옆에 늘 보인다) 감싼 것만 그린다.
 */
export function ResultPull(props: { enabled: boolean; children: ReactNode }): ReactNode {
  const { open, setOpen } = useResultPull()
  const g = useGeneration()
  const unseen = useUnseenCount()
  const thumb = useHistory((h) => h.recent[0]?.thumb)
  const root = useRef<HTMLDivElement>(null)
  /** 끄는 동안 덮개가 내려온 길이(px) — 끄지 않을 때 null */
  const [drag, setDrag] = useState<number | null>(null)
  const pointer = useRef<{ id: number; y: number; moved: boolean } | null>(null)
  const [gate] = useState(tapGate)
  const shown = props.enabled && open
  // 고른 지난 그림을 보고 있는 동안 나온 새 그림은 본 것으로 치지 않는다 (줄의 "새 결과 N장"이 그대로)
  const held = usePickHeld()
  useMarkSeenWhile(shown && !held)

  if (!props.enabled) return <>{props.children}</>
  const text = pullStripText(g, unseen)
  const full = (): number => root.current?.clientHeight ?? window.innerHeight

  const down = (e: React.PointerEvent<HTMLElement>): void => {
    if (e.button !== 0) return
    pointer.current = { id: e.pointerId, y: e.clientY, moved: false }
    gate.down()
    e.currentTarget.setPointerCapture?.(e.pointerId)
  }
  const move = (e: React.PointerEvent<HTMLElement>): void => {
    const p = pointer.current
    if (!p || p.id !== e.pointerId) return
    const dy = e.clientY - p.y
    if (!p.moved && Math.abs(dy) < DRAWER_DRAG_SLOP_PX) return
    p.moved = true
    const h = full()
    setDrag(Math.max(0, Math.min(h, open ? h + dy : dy)))
  }
  const up = (e: React.PointerEvent<HTMLElement>): void => {
    const p = pointer.current
    if (!p || p.id !== e.pointerId) return
    pointer.current = null
    setDrag(null)
    gate.up(p.moved)
    // 누르기는 click에서 바꾼다 — 여기서 열면 뒤따르는 click이 새로 그려진 결과의 단추(바로 저장 등)로 간다
    if (p.moved) setOpen(settlePull(open, true, e.clientY - p.y))
  }
  const cancel = (): void => {
    pointer.current = null
    gate.cancel()
    setDrag(null)
  }
  const click = (): void => {
    if (gate.click()) setOpen(settlePull(open, false, 0))
  }
  const handlers = { onPointerDown: down, onPointerMove: move, onPointerUp: up, onPointerCancel: cancel, onClick: click }
  const progress = g.running && g.total > 0 ? Math.round(((g.done + g.failed) / g.total) * 100) : 0

  return (
    <div ref={root} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
      {text && (
        <div
          role="button"
          tabIndex={0}
          aria-label={`${text} — 끌어내리거나 눌러서 결과 보기`}
          data-testid="result-strip"
          className="typing-hide relative flex h-11 shrink-0 cursor-grab touch-none items-center gap-2.5 overflow-hidden border-b border-accent/30 bg-accent/10 px-3 active:cursor-grabbing"
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            setOpen(true)
          }}
          {...handlers}
        >
          <span className="pointer-events-none absolute inset-y-0 left-0 bg-accent/15 transition-[width]" style={{ width: `${progress}%` }} />
          {thumb && <img src={thumb} alt="" draggable={false} className="relative h-8 w-6 shrink-0 rounded-sm object-cover" />}
          <span className="relative min-w-0 flex-1 truncate text-[13px] text-accent">{text}</span>
          <span className="relative shrink-0 text-[11px] text-dim">끌어내려 보기</span>
          <ChevronDown size={16} className="relative shrink-0 text-accent" />
        </div>
      )}
      {props.children}
      {(shown || drag !== null) && (
        <div
          data-testid="result-pull"
          className={cx(
            'absolute inset-x-0 top-0 z-20 flex flex-col overflow-hidden bg-bg shadow-[0_8px_24px_rgba(0,0,0,0.5)]',
            drag === null && 'transition-transform duration-200 ease-out motion-reduce:transition-none'
          )}
          // 끄는 동안에는 결과 화면이 통째로 손가락을 따라 내려오고 올라간다 (찌그러지지 않게 높이는 늘 영역 전체)
          style={{ height: '100%', transform: drag === null ? undefined : `translateY(calc(${drag}px - 100%))` }}
        >
          {shown && drag === null && <BackCloses onClose={() => setOpen(false)} />}
          <PreviewPane />
          <div
            role="button"
            tabIndex={0}
            aria-label="결과 닫고 프롬프트로"
            className="flex h-11 shrink-0 cursor-grab touch-none items-center justify-center gap-1.5 border-t border-accent/30 bg-accent/10 text-[13px] text-accent active:cursor-grabbing"
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return
              e.preventDefault()
              setOpen(false)
            }}
            {...handlers}
          >
            <ChevronUp size={16} />
            위로 밀어 프롬프트로
          </div>
        </div>
      )}
    </div>
  )
}
