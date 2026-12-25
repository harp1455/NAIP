import { isValidElement, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, ChevronUp, Minus, Plus, TriangleAlert, X } from 'lucide-react'
import { useBackClose } from '../lib/back'
import { setSectionsOpen, useAnySectionOpen, useSectionOpen, type SectionEntry } from '../lib/sections'
import { clamp, cx } from '../lib/util'

/**
 * 자동완성 줄이 막 사라진 뒤 400ms 동안은 body.suggesting 이 남는다 (아래 단추를 누르는 도중 화면이 밀려 탭이 빗나가지 않게).
 * 그사이 새로 연 시트는 줄이 없는데도 아래 48px 를 비워 검은 띠가 생긴다 — 줄이 없으면 바로 거둔다.
 * 시트가 화면을 덮은 뒤라 뒤의 화면이 48px 움직여도 누를 것이 밀리지 않는다. 거뒀으면 true
 */
export function settleSuggestOffset(doc: Pick<Document, 'body' | 'querySelector'> = document): boolean {
  if (!doc.body.classList.contains('suggesting')) return false
  if (doc.querySelector('[role="listbox"][aria-label="태그 자동완성"]')) return false
  doc.body.classList.remove('suggesting')
  return true
}

/** 창 머리를 이만큼 넘게 끌어내리면 닫는다 */
export const SHEET_PULL_CLOSE_PX = 96

export function sheetPullCloses(moved: number): boolean {
  return moved > SHEET_PULL_CLOSE_PX
}

interface SheetProps {
  title: ReactNode
  onClose: () => void
  actions?: ReactNode
  footer?: ReactNode
  children: ReactNode
  /** 본문 패딩 제거 (캔버스 등) */
  flush?: boolean
  /** 이미지 뷰어 위에 띄운다 */
  top?: boolean
}

export function Sheet(props: SheetProps): ReactNode {
  useBackClose(props.onClose)
  useLayoutEffect(() => void settleSuggestOffset(), [])
  // 머리 줄을 아래로 끌어내려 닫는다 (단추를 누른 것은 끌기로 보지 않는다)
  const [pull, setPull] = useState<number | null>(null)
  const pulling = useRef<{ id: number; y: number } | null>(null)
  const endPull = (e: React.PointerEvent<HTMLElement>, cancel = false): void => {
    const d = pulling.current
    if (!d || d.id !== e.pointerId) return
    pulling.current = null
    const moved = e.clientY - d.y
    setPull(null)
    if (!cancel && sheetPullCloses(moved)) props.onClose()
  }
  return (
    <div
      className={cx(
        'sheet-overlay fixed inset-0 flex items-end justify-center bg-black/60 sm:items-center',
        props.top ? 'z-[55]' : 'z-40'
      )}
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        // 알림은 확인 카드처럼 이 창 위로 비키지 않고 창 안 아래(아래 단추 줄 위)에 뜬다 (lib/toastFloor.ts)
        data-toast-sheet=""
        className={cx(
          'sheet-in safe-top flex h-full w-full flex-col bg-panel sm:h-[min(90vh,820px)] sm:max-w-xl sm:rounded-2xl sm:border sm:border-line',
          pull === null && 'transition-transform duration-150 motion-reduce:transition-none'
        )}
        style={pull ? { transform: `translateY(${pull}px)` } : undefined}
      >
        <header
          className="relative flex h-12 shrink-0 touch-none items-center gap-2 border-b border-line px-3"
          onPointerDown={(e) => {
            if (e.button !== 0 || (e.target as Element).closest?.('button, a, input, select, textarea')) return
            pulling.current = { id: e.pointerId, y: e.clientY }
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={(e) => {
            const d = pulling.current
            if (d && d.id === e.pointerId) setPull(Math.max(0, e.clientY - d.y))
          }}
          onPointerUp={(e) => endPull(e)}
          onPointerCancel={(e) => endPull(e, true)}
        >
          <span className="pointer-events-none absolute left-1/2 top-1 h-1 w-10 -translate-x-1/2 rounded-full bg-line" />
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{props.title}</h2>
          {props.actions}
          <IconButton label="닫기" onClick={props.onClose}>
            <X size={20} />
          </IconButton>
        </header>
        <div className={cx('scroll-thin min-h-0 flex-1 overflow-y-auto', !props.flush && 'p-3')}>
          {props.children}
        </div>
        {props.footer && (
          <footer className="safe-bottom shrink-0 border-t border-line">
            <div className="flex gap-2 p-3">{props.footer}</div>
          </footer>
        )}
      </div>
    </div>
  )
}

export function IconButton(props: {
  label: string
  onClick?: () => void
  children: ReactNode
  active?: boolean
  disabled?: boolean
  className?: string
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className={cx(
        'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg active:bg-raised',
        props.active ? 'bg-raised text-accent' : 'text-dim hover:text-fg',
        props.className
      )}
    >
      {props.children}
    </button>
  )
}

export function Button(props: {
  onClick?: () => void
  children: ReactNode
  variant?: 'primary' | 'ghost' | 'danger' | 'default'
  disabled?: boolean
  className?: string
}): ReactNode {
  const v = props.variant ?? 'default'
  return (
    <button
      type="button"
      disabled={props.disabled}
      onClick={props.onClick}
      className={cx(
        'flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-4 text-sm font-medium',
        v === 'primary' && 'bg-accent text-accent-fg active:brightness-90',
        v === 'default' && 'bg-raised text-fg active:brightness-125',
        v === 'ghost' && 'text-dim hover:text-fg active:bg-raised',
        v === 'danger' && 'bg-danger/15 text-danger active:bg-danger/25',
        props.className
      )}
    >
      {props.children}
    </button>
  )
}

/** 접은 구역 머리에 띄우는 경고 칩 — 접어 두어도 확인할 것을 놓치지 않게 */
export function WarnChip(props: { children: ReactNode }): ReactNode {
  return (
    <span className="flex min-w-0 max-w-[60%] shrink items-center gap-0.5 rounded-full bg-danger/15 px-1.5 py-0.5 text-[11px] leading-none text-danger">
      <TriangleAlert size={11} className="shrink-0" />
      <span className="truncate">{props.children}</span>
    </span>
  )
}

/**
 * 접을 수 있는 구역 (스크린샷의 "고정 ^" 헤더). persistKey를 주면 접힘 상태를 기억한다 (src/lib/sections.ts).
 * - summary: 접었을 때 제목 옆 한 줄 요약 / hint: 펼쳤을 때 제목 옆 짧은 설명
 * - warn: 접었을 때 머리에 띄울 경고 (펼친 내용 안에서 보이는 경고와 같은 것)
 * - card: 테두리 카드 모양 (아이콘·큰 머리)
 * - onToggle: 머리를 눌러 접거나 편 뒤 (편 칸에 커서를 두거나, 접은 칸에 있던 도구 줄을 옮길 때)
 */
export function Section(props: {
  title: ReactNode
  right?: ReactNode
  summary?: ReactNode
  hint?: ReactNode
  warn?: ReactNode
  icon?: ReactNode
  card?: boolean
  defaultOpen?: boolean
  persistKey?: string
  onToggle?: (open: boolean) => void
  children: ReactNode
}): ReactNode {
  const [open, setOpen] = useSectionOpen(props.persistKey, props.defaultOpen ?? true)
  const toggle = (): void => {
    setOpen(!open)
    props.onToggle?.(!open)
  }
  const side = open ? props.hint : props.summary
  const chevron = open ? <ChevronUp size={14} className="shrink-0" /> : <ChevronDown size={14} className="shrink-0" />
  if (props.card) {
    return (
      <section className="rounded-lg border border-line bg-field">
        <div className="flex items-center pr-1">
          <button
            type="button"
            aria-expanded={open}
            onClick={toggle}
            className={cx('flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left text-sm', props.right ? 'pl-3' : 'px-3')}
          >
            {props.icon}
            <span className="shrink-0">{props.title}</span>
            <span className="min-w-0 flex-1 truncate text-right text-xs text-dim">{side}</span>
            {!open && props.warn ? <WarnChip>{props.warn}</WarnChip> : null}
            <span className="text-dim">{chevron}</span>
          </button>
          {props.right}
        </div>
        {open && <div className="border-t border-line px-3 py-2">{props.children}</div>}
      </section>
    )
  }
  return (
    <section>
      {/* 머리는 40px, 펼치면 아래 칸과 4px 띄운다 — 칸 윗부분을 누르려다 머리를 눌러 접히지 않게 (접힘은 기억된다) */}
      <div className={cx('flex min-h-10 items-center gap-2', open && 'mb-1')}>
        <button
          type="button"
          aria-expanded={open}
          onClick={toggle}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-1 text-left text-xs text-dim"
        >
          <span className="shrink-0">{props.title}</span>
          {chevron}
          {side ? (
            <span className={cx('ml-1 min-w-0 flex-1 truncate', open ? 'text-[11px] text-dim/80' : 'text-fg/70')}>{side}</span>
          ) : null}
          {!open && props.warn ? <WarnChip>{props.warn}</WarnChip> : null}
        </button>
        {props.right ? <div className="ml-auto flex shrink-0 items-center gap-2 text-xs">{props.right}</div> : null}
      </div>
      {open && props.children}
    </section>
  )
}

/** "모두 접기 / 모두 펴기" — 보이는 구역 중 하나라도 펼쳐져 있으면 접기 */
export function FoldAllButton(props: { sections: readonly SectionEntry[] }): ReactNode {
  const anyOpen = useAnySectionOpen(props.sections)
  return (
    <button
      type="button"
      onClick={() => setSectionsOpen(props.sections.map((s) => s.key), !anyOpen)}
      className="flex h-9 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-dim active:bg-raised"
    >
      {anyOpen ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
      {anyOpen ? '모두 접기' : '모두 펴기'}
    </button>
  )
}

type ToggleProps = {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}

/**
 * 켜고 끄는 스위치. 그림은 44×24 이지만 누르는 곳은 위아래로 넓혀 48px 높이다 (::before).
 * 옆으로는 4px 만 넓힌다 — 바로 옆 단추와 gap-1(4px)로 붙은 줄에서도 옆 단추를 덮지 않게.
 * Row 안에 스위치 하나만 두면 줄 전체(이름·설명)를 눌러도 바뀐다 — rowToggle
 */
export function Toggle(props: ToggleProps): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
      className={cx(
        'relative h-6 w-11 shrink-0 rounded-full transition-colors',
        "before:absolute before:-inset-x-1 before:-inset-y-3 before:content-['']",
        props.checked ? 'bg-accent' : 'bg-raised'
      )}
    >
      <span
        className={cx(
          'absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all',
          props.checked ? 'left-[22px]' : 'left-0.5'
        )}
      />
    </button>
  )
}

/** 줄의 내용이 스위치 하나뿐이면 그 스위치 — 줄을 누를 때 바꿀 것 */
export function rowToggle(children: ReactNode): ToggleProps | null {
  return isValidElement<ToggleProps>(children) && children.type === Toggle ? children.props : null
}

/**
 * 줄을 눌렀을 때 — 스위치나 다른 단추·입력칸을 누른 것이면 그쪽이 처리하므로 건드리지 않는다 (두 번 바뀌지 않게).
 * 바꿨으면 true
 */
export function rowClickToggles(toggle: ToggleProps | null, target: EventTarget | null): boolean {
  if (!toggle || toggle.disabled) return false
  const el = target as { closest?: (sel: string) => unknown } | null
  if (el?.closest?.('button, a, input, select, textarea, label, [role="switch"]')) return false
  toggle.onChange(!toggle.checked)
  return true
}

export function Row(props: { label: ReactNode; hint?: ReactNode; children: ReactNode }): ReactNode {
  // 스위치 하나뿐인 줄은 줄 전체가 누르는 곳이다. 키보드·화면 읽기는 그대로 스위치(role=switch)를 쓴다
  const toggle = rowToggle(props.children)
  return (
    <div
      className={cx('flex min-h-12 items-center gap-3 py-1.5', toggle && !toggle.disabled && 'cursor-pointer')}
      onClick={toggle ? (e) => rowClickToggles(toggle, e.target) : undefined}
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm">{props.label}</div>
        {props.hint && <div className="mt-0.5 text-xs text-dim">{props.hint}</div>}
      </div>
      {props.children}
    </div>
  )
}

export function SliderRow(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  format?: (v: number) => string
  disabled?: boolean
}): ReactNode {
  return (
    <label className="block py-1.5">
      <div className="flex items-baseline justify-between text-sm">
        <span>{props.label}</span>
        <span className="font-mono text-xs tabular-nums text-dim">
          {props.format ? props.format(props.value) : props.value}
        </span>
      </div>
      <input
        type="range"
        className="mt-1 h-8 w-full"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  )
}

export function Select<T extends string | number>(props: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (v: T) => void
  className?: string
  disabled?: boolean
}): ReactNode {
  const numeric = typeof props.value === 'number'
  return (
    <div className={cx('relative', props.className)}>
      <select
        aria-label={props.label}
        value={String(props.value)}
        disabled={props.disabled}
        onChange={(e) => props.onChange((numeric ? Number(e.target.value) : e.target.value) as T)}
        className="h-11 w-full appearance-none truncate rounded-lg border border-line bg-field pl-3 pr-8 text-sm text-fg"
      >
        {props.options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown
        size={16}
        className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-dim"
      />
    </div>
  )
}

/**
 * 숫자 칸에 치는 동안 바로 반영할 값 (null = 아직 반영하지 않는다). 치는 동안은 칸을 비울 수 있다 — 지우자마자 최솟값으로
 * 돌아가 뒤에 친 숫자가 붙던 때는 장수 "1"을 지우고 "20"을 치면 120장이 됐다. 최솟값보다 작으면 칸을 떠날 때 맞춘다
 */
export function stepperTyped(text: string, min: number, max: number): number | null {
  const digits = text.replace(/\D/g, '')
  if (!digits) return null
  const v = Number(digits)
  return v < min ? null : clamp(v, min, max)
}

/** 칸을 떠날 때(또는 Enter) 반영할 값 — 비웠으면 지금 값 그대로, 범위 밖이면 맞춘다 */
export function stepperCommit(text: string, current: number, min: number, max: number): number {
  const digits = text.replace(/\D/g, '')
  return digits ? clamp(Number(digits), min, max) : current
}

export function Stepper(props: {
  label: string
  value: number
  min: number
  max: number
  onChange: (v: number) => void
  /** 바꿀 수 없는 값(모델이 고정하는 등) — 흐리게 보이고 누르거나 입력해도 바뀌지 않는다 */
  disabled?: boolean
}): ReactNode {
  /** 치는 중인 글 (null = 치고 있지 않다 — 값을 그대로 보인다) */
  const [draft, setDraft] = useState<string | null>(null)
  const set = (v: number): void => {
    if (props.disabled) return
    setDraft(null)
    props.onChange(clamp(Math.round(v) || props.min, props.min, props.max))
  }
  const commit = (): void => {
    if (draft === null) return
    setDraft(null)
    if (props.disabled) return
    const v = stepperCommit(draft, props.value, props.min, props.max)
    if (v !== props.value) props.onChange(v)
  }
  const step = 'flex h-full w-10 items-center justify-center text-dim active:text-fg disabled:opacity-40 disabled:active:text-dim'
  return (
    <div className={cx('flex h-11 items-center rounded-lg border border-line bg-field', props.disabled && 'opacity-60')}>
      <button
        type="button"
        aria-label={`${props.label} 줄이기`}
        disabled={props.disabled}
        className={step}
        onClick={() => set(props.value - 1)}
      >
        <Minus size={16} />
      </button>
      <input
        aria-label={props.label}
        inputMode="numeric"
        disabled={props.disabled}
        className="h-full w-10 bg-transparent text-center font-mono text-sm tabular-nums outline-none disabled:text-dim"
        value={draft ?? props.value}
        onChange={(e) => {
          if (props.disabled) return
          const text = e.target.value.replace(/\D/g, '')
          setDraft(text)
          const v = stepperTyped(text, props.min, props.max)
          if (v !== null && v !== props.value) props.onChange(v)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
        }}
      />
      <button
        type="button"
        aria-label={`${props.label} 늘리기`}
        disabled={props.disabled}
        className={step}
        onClick={() => set(props.value + 1)}
      >
        <Plus size={16} />
      </button>
    </div>
  )
}

/** 프롬프트용 여러 줄 입력 — 가중치 색상 표시와 태그 자동완성이 붙은 에디터 */
export { PromptEditor as TextArea } from './PromptEditor'

export function TextInput(props: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  label: string
  type?: string
  inputMode?: 'numeric' | 'text'
  className?: string
}): ReactNode {
  return (
    <input
      aria-label={props.label}
      type={props.type ?? 'text'}
      inputMode={props.inputMode}
      value={props.value}
      placeholder={props.placeholder}
      spellCheck={false}
      autoCapitalize="off"
      autoCorrect="off"
      onChange={(e) => props.onChange(e.target.value)}
      className={cx(
        'h-11 w-full rounded-lg border border-line bg-field px-3 text-sm text-fg placeholder:text-dim/60',
        props.className
      )}
    />
  )
}

export function Empty(props: { children: ReactNode }): ReactNode {
  return <div className="px-4 py-10 text-center text-sm text-dim">{props.children}</div>
}
