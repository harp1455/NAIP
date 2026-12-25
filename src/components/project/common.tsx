/** 에셋 프로젝트 화면들이 같이 쓰는 작은 부품 — 상태 배지, 진행 막대, 미루어 저장하는 입력, 히스토리 썸네일 */
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronUp, ImageOff } from 'lucide-react'
import { useBackClose } from '../../lib/back'
import * as db from '../../lib/db'
import { cx } from '../../lib/util'
import { ASSET_STATUS_LABEL, useProjects, type AssetStatus, type Project } from '../../project'
import { Button, TextArea, TextInput } from '../ui'

type ProjectPatch = Parameters<ReturnType<typeof useProjects.getState>['patch']>[1]

/**
 * 저장소에 있는 지금의 프로젝트로 고칠 내용을 만든다 (null이면 그대로). 렌더할 때의 프로젝트로 배열·객체를 통째로
 * 덮어쓰면, 그 사이에 바뀐 것(방금 지운 규칙 등)이 되살아나거나 다른 칸의 수정이 사라진다 — 특히 DraftInput이
 * 화면을 떠나며 남은 글을 늦게 저장할 때
 */
export function patchLatest(projectId: string, fn: (latest: Project) => ProjectPatch | null): void {
  const s = useProjects.getState()
  const latest = s.projects.find((x) => x.id === projectId)
  if (!latest) return
  const patch = fn(latest)
  if (patch) s.patch(projectId, patch)
}

export const STATUS_STYLE: Record<AssetStatus, string> = {
  pending: 'bg-raised text-dim',
  queued: 'bg-accent/15 text-accent',
  generating: 'bg-accent text-accent-fg',
  review: 'bg-tag-meta/20 text-tag-meta',
  adopted: 'bg-ok/20 text-ok',
  redo: 'bg-danger/15 text-danger',
  exported: 'bg-ok text-black'
}

export function StatusBadge(props: { status: AssetStatus; className?: string }): ReactNode {
  return (
    <span className={cx('inline-flex h-5 shrink-0 items-center rounded-full px-2 text-[11px] font-medium', STATUS_STYLE[props.status], props.className)}>
      {ASSET_STATUS_LABEL[props.status]}
    </span>
  )
}

export function ProgressBar(props: { value: number; className?: string; label?: string }): ReactNode {
  const pct = Math.round(Math.min(1, Math.max(0, props.value)) * 100)
  return (
    <div
      role="progressbar"
      aria-label={props.label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cx('h-1.5 overflow-hidden rounded-full bg-raised', props.className)}
    >
      <div className="h-full rounded-full bg-ok transition-[width]" style={{ width: `${pct}%` }} />
    </div>
  )
}

/** 이름표가 붙은 입력 묶음 */
export function Field(props: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }): ReactNode {
  return (
    <div className={cx('flex flex-col gap-1 text-xs text-dim', props.className)}>
      <span>{props.label}</span>
      {props.children}
      {props.hint && <span className="text-[11px] text-dim/80">{props.hint}</span>}
    </div>
  )
}

// ── 탭을 바꿔도 남는 화면 상태 ──────────────────────────────────────────────
// 프로젝트 화면은 다른 탭(히스토리·결과)으로 가면 내려갔다가 돌아오면 다시 그려진다. 보던 화면(행렬·설정·내보내기),
// 거르기, 내려 본 자리를 프로젝트마다 기억해 둔다 — 앱 프로세스 안에서만 (저장하지 않는다. CharacterSheet의 위치 패널과 같은 방식)

const kept = new Map<string, unknown>()

/** useState와 같지만 값을 key에 기억해 두었다가 다시 그릴 때 이어 쓴다 */
export function useKept<T>(key: string, init: T | (() => T)): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => (kept.has(key) ? (kept.get(key) as T) : typeof init === 'function' ? (init as () => T)() : init))
  const set = useCallback(
    (next: T) => {
      kept.set(key, next)
      setV(next)
    },
    [key]
  )
  return [v, set]
}

/** 스크롤 칸의 내려 본 자리를 key에 기억하고, 다시 그릴 때 그 자리로 (ref 콜백으로 붙인다) */
export function useKeptScroll(key: string): (el: HTMLElement | null) => void {
  const cleanup = useRef<(() => void) | null>(null)
  return useCallback(
    (el: HTMLElement | null) => {
      cleanup.current?.()
      cleanup.current = null
      if (!el) return
      const y = kept.get(`${key}:scroll`)
      if (typeof y === 'number' && y > 0) {
        el.scrollTop = y
        // 내용(그림 칸 등)이 한 박자 늦게 그려지면 한 번 더
        requestAnimationFrame(() => {
          if (el.scrollTop < y) el.scrollTop = y
        })
      }
      const onScroll = (): void => void kept.set(`${key}:scroll`, el.scrollTop)
      el.addEventListener('scroll', onScroll, { passive: true })
      cleanup.current = () => el.removeEventListener('scroll', onScroll)
    },
    [key]
  )
}

// ── 저장하지 않은 편집 ────────────────────────────────────────────────────────

/**
 * 저장 단추로만 반영하는 시트를 고친 채 닫을 때(뒤로 가기·X·바깥 누름) 묻는 창 —
 * 저장하고 닫기 / 저장하지 않고 닫기 / 계속 편집. 뒤로 가기는 "계속 편집"
 */
export function UnsavedDialog(props: { what: string; canSave: boolean; onSave: () => void; onDiscard: () => void; onCancel: () => void }): ReactNode {
  useBackClose(props.onCancel)
  // 시트 위에 띄운다 (시트 안에 두면 열리는 움직임 동안 시트 기준으로 자리를 잡는다)
  return createPortal(
    <div
      className="sheet-overlay fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center"
      onClick={(e) => e.target === e.currentTarget && props.onCancel()}
    >
      <div role="dialog" aria-modal="true" aria-label="저장하지 않은 내용" className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4">
        <h2 className="text-base font-semibold">저장하지 않은 내용이 있습니다</h2>
        <p className="mt-1.5 text-sm leading-relaxed">{props.what}에서 고친 내용이 아직 저장되지 않았습니다.</p>
        {!props.canSave && <p className="mt-1 text-xs text-dim">조건을 하나 이상 골라야 저장할 수 있습니다.</p>}
        <div className="mt-4 flex flex-col gap-2">
          <Button variant="primary" disabled={!props.canSave} onClick={props.onSave}>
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
    </div>,
    document.body
  )
}

/**
 * 닫기 요청을 받아, 고친 것이 있으면 UnsavedDialog를 띄운다. 시트의 onClose에 request를, 화면에 dialog를 둔다
 */
export function useUnsavedGuard(opts: { dirty: boolean; what: string; canSave: boolean; save: () => void; close: () => void }): {
  request: () => void
  dialog: ReactNode
} {
  const [asking, setAsking] = useState(false)
  const request = (): void => {
    if (opts.dirty) setAsking(true)
    else opts.close()
  }
  const dialog = asking ? (
    <UnsavedDialog
      what={opts.what}
      canSave={opts.canSave}
      onSave={() => {
        setAsking(false)
        opts.save()
      }}
      onDiscard={() => {
        setAsking(false)
        opts.close()
      }}
      onCancel={() => setAsking(false)}
    />
  ) : null
  return { request, dialog }
}

/** 미루어 저장하는 칸을 밖에서 다루는 손잡이 — 지금 칸의 글(아직 저장 안 된 것 포함)과, 글을 바꾸며 바로 저장 */
export interface DraftHandle {
  current: () => string
  replace: (v: string) => void
}

/** 글을 칠 때마다 저장(localStorage 직렬화)하지 않고, 잠깐 멈추거나 떠날 때 반영한다 */
function useDraft(value: string, commit: (v: string) => void, delay = 500, handle?: RefObject<DraftHandle | null>): [string, (v: string) => void] {
  const [draft, setDraft] = useState(value)
  const last = useRef(value)
  const commitRef = useRef(commit)
  commitRef.current = commit
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const pending = useRef<string | null>(null)
  // 밖에서 바뀐 값(다른 화면·되돌리기)을 따라간다
  useEffect(() => {
    if (value !== last.current && pending.current === null) setDraft(value)
    last.current = value
  }, [value])
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      if (pending.current !== null) commitRef.current(pending.current)
    },
    []
  )
  const set = (v: string): void => {
    setDraft(v)
    pending.current = v
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      pending.current = null
      last.current = v
      commitRef.current(v)
    }, delay)
  }
  const draftRef = useRef(draft)
  draftRef.current = draft
  if (handle) {
    // 칩으로 변수를 넣을 때 — 저장된 값이 아니라 지금 칸의 글에 덧붙이고, 미루어 둔 저장은 거둔다
    // (거두지 않으면 0.5초 뒤 미루어 둔 글이 칩으로 넣은 것을 덮어쓴다)
    handle.current = {
      current: () => pending.current ?? draftRef.current,
      replace: (v) => {
        clearTimeout(timer.current)
        pending.current = null
        last.current = v
        draftRef.current = v
        setDraft(v)
        commitRef.current(v)
      }
    }
  }
  return [draft, set]
}

export function DraftInput(props: {
  label: string
  value: string
  onCommit: (v: string) => void
  placeholder?: string
  className?: string
  inputMode?: 'numeric' | 'text'
  /** 밖에서 지금 글을 읽고 바꿀 손잡이 (내보내기의 변수 칩) */
  handle?: RefObject<DraftHandle | null>
}): ReactNode {
  const [v, set] = useDraft(props.value, props.onCommit, 500, props.handle)
  return (
    <TextInput label={props.label} value={v} onChange={set} placeholder={props.placeholder} className={props.className} inputMode={props.inputMode} />
  )
}

export function DraftArea(props: { label: string; value: string; onCommit: (v: string) => void; placeholder?: string; rows?: number }): ReactNode {
  const [v, set] = useDraft(props.value, props.onCommit)
  return <TextArea label={props.label} value={v} onChange={set} placeholder={props.placeholder} rows={props.rows ?? 3} />
}

/** 숫자 칸 — 바로 반영하되 비우거나 범위를 벗어나면 떠날 때 되돌린다 */
export function NumberInput(props: {
  label: string
  value: number
  onCommit: (v: number) => void
  min?: number
  max?: number
  step?: number
  className?: string
  placeholder?: string
}): ReactNode {
  const [text, setText] = useState(String(props.value))
  useEffect(() => setText(String(props.value)), [props.value])
  const parse = (t: string): number | null => {
    const n = Number(t)
    if (t.trim() === '' || !Number.isFinite(n)) return null
    if (props.min !== undefined && n < props.min) return null
    if (props.max !== undefined && n > props.max) return null
    return n
  }
  return (
    <input
      aria-label={props.label}
      inputMode="decimal"
      value={text}
      placeholder={props.placeholder}
      onChange={(e) => {
        setText(e.target.value)
        const n = parse(e.target.value)
        if (n !== null && n !== props.value) props.onCommit(n)
      }}
      onBlur={() => {
        if (parse(text) === null) setText(String(props.value))
      }}
      className={cx('h-11 w-24 rounded-lg border border-line bg-field px-3 text-right font-mono text-sm tabular-nums text-fg', props.className)}
    />
  )
}

/** 여러 개 중 하나 (라디오) */
export function Segmented<T extends string>(props: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (v: T) => void
  className?: string
}): ReactNode {
  return (
    <div role="radiogroup" aria-label={props.label} className={cx('flex rounded-lg border border-line bg-field p-0.5', props.className)}>
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          onClick={() => props.onChange(o.value)}
          className={cx(
            'h-10 min-w-0 flex-1 truncate rounded-md px-2 text-[13px]',
            props.value === o.value ? 'bg-raised font-semibold text-fg' : 'text-dim'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

// ── 끌어올리는 작은 패널 ─────────────────────────────────────────────────────

/** 손잡이를 이만큼 위로(아래로) 끌면 연다(닫는다). 거의 움직이지 않으면 누르기 */
export const PULL_PANEL_PX = 24

/** 손을 뗐을 때 — 위로 끌었으면 열고, 아래로 끌었으면 닫고, 거의 움직이지 않았으면(누르기) 뒤집는다. 짧게 끈 것은 그대로 */
export function settlePull(open: boolean, dy: number): boolean {
  if (dy <= -PULL_PANEL_PX) return true
  if (dy >= PULL_PANEL_PX) return false
  return Math.abs(dy) < 6 ? !open : open
}

function BackCloses(props: { onClose: () => void }): null {
  useBackClose(props.onClose)
  return null
}

/**
 * 아래에서 끌어올리는 작은 패널 — 손잡이 줄을 누르거나 위로 끌면 열리고, 아래로 끌면 닫힌다.
 * 열려 있으면 뒤로 가기가 패널부터 닫는다. 닫혀 있으면 손잡이 줄 한 줄만 차지해 위의 그림이 크게 남는다
 */
export function PullPanel(props: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 손잡이 줄의 이름 (스크린 리더 · "이름 열기") */
  name: string
  /** 손잡이 줄에 보일 것 (무엇이 들었는지) */
  label: ReactNode
  /** 손잡이 줄 오른쪽에 함께 둘 단추 (눌러도 패널은 그대로) */
  extra?: ReactNode
  children: ReactNode
}): ReactNode {
  const drag = useRef<{ id: number; y: number } | null>(null)
  const { open, onOpenChange } = props
  return (
    <div className="flex flex-col">
      <div className="flex min-h-10 items-center gap-1">
        <div
          role="button"
          tabIndex={0}
          aria-expanded={open}
          aria-label={`${props.name} ${open ? '닫기' : '열기'}`}
          title="위로 끌어 열고 아래로 끌어 닫습니다"
          className="relative flex min-h-10 min-w-0 flex-1 cursor-grab touch-none select-none items-center gap-1.5 text-xs text-dim active:cursor-grabbing"
          onPointerDown={(e) => {
            if (e.button !== 0) return
            drag.current = { id: e.pointerId, y: e.clientY }
            e.currentTarget.setPointerCapture?.(e.pointerId)
          }}
          onPointerUp={(e) => {
            const d = drag.current
            if (!d || d.id !== e.pointerId) return
            drag.current = null
            const next = settlePull(open, e.clientY - d.y)
            if (next !== open) onOpenChange(next)
          }}
          onPointerCancel={() => void (drag.current = null)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== ' ') return
            e.preventDefault()
            onOpenChange(!open)
          }}
        >
          <span className="pointer-events-none absolute left-1/2 top-0.5 h-1 w-10 -translate-x-1/2 rounded-full bg-line" />
          {open ? <ChevronDown size={15} className="shrink-0" /> : <ChevronUp size={15} className="shrink-0" />}
          {props.label}
        </div>
        {props.extra}
      </div>
      <div
        className={cx('grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none', open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}
        inert={!open}
      >
        <div className="min-h-0 overflow-hidden">
          {open && <BackCloses onClose={() => onOpenChange(false)} />}
          <div className="scroll-thin max-h-[45vh] overflow-y-auto pb-2 pt-1">{props.children}</div>
        </div>
      </div>
    </div>
  )
}

/** 켜고 끄는 작은 칩 */
export function Chip(props: { on: boolean; onClick: () => void; children: ReactNode; label?: string; className?: string }): ReactNode {
  return (
    <button
      type="button"
      aria-pressed={props.on}
      aria-label={props.label}
      onClick={props.onClick}
      className={cx(
        'flex h-9 shrink-0 items-center gap-1 rounded-full border px-3 text-xs',
        props.on ? 'border-accent bg-accent/15 text-accent' : 'border-line text-dim',
        props.className
      )}
    >
      {props.children}
    </button>
  )
}

// ── 히스토리 썸네일 ─────────────────────────────────────────────────────────

/**
 * 이미 읽은 히스토리 meta (id → meta, 오래 안 쓴 것이 앞). 지운 그림은 프로젝트가 forgetImages로 뺀다.
 * META_CACHE_MAX를 넘으면 지금 화면이 쓰지 않는 것부터 잊는다 — 수천 장을 넘겨 봐도 meta(프롬프트·설정 포함)가 쌓이지 않게
 */
const metaCache = new Map<number, db.HistoryMeta | null>()
const inflight = new Map<number, Promise<void>>()
/** 지금 그려진 useMetas가 쓰는 id → 쓰는 곳 수 (잊지 않는다) */
const inUse = new Map<number, number>()
export const META_CACHE_MAX = 1500

/** 기억하는 meta 수 (시험용) */
export function metaCacheSize(): number {
  return metaCache.size
}

function touchMetas(ids: readonly number[]): void {
  for (const id of ids) {
    if (!metaCache.has(id)) continue
    const m = metaCache.get(id)!
    metaCache.delete(id)
    metaCache.set(id, m)
  }
}

function trimMetas(): void {
  if (metaCache.size <= META_CACHE_MAX) return
  for (const id of metaCache.keys()) {
    if (metaCache.size <= META_CACHE_MAX) break
    if (!inUse.has(id) && !inflight.has(id)) metaCache.delete(id)
  }
}

async function loadMetas(ids: number[]): Promise<void> {
  const want = ids.filter((id) => !metaCache.has(id) && !inflight.has(id))
  if (!want.length) {
    await Promise.all(ids.map((id) => inflight.get(id)))
    return
  }
  const p = db
    .getMetas(want)
    .then((metas) => {
      const found = new Map(metas.map((m) => [m.id, m]))
      for (const id of want) metaCache.set(id, found.get(id) ?? null)
    })
    .catch(() => {
      for (const id of want) metaCache.set(id, null)
    })
    .finally(() => {
      for (const id of want) inflight.delete(id)
      trimMetas()
    })
  for (const id of want) inflight.set(id, p)
  await Promise.all([p, ...ids.map((id) => inflight.get(id))])
}

/** id들의 히스토리 meta — 프로젝트에 기록된 id로만 읽는다 (히스토리 전체를 훑지 않음). 화면에 보이는 것만 넘기면 그만큼만 읽는다 */
export function useMetas(ids: readonly number[]): Map<number, db.HistoryMeta | null> {
  const key = ids.join(',')
  const [, bump] = useState(0)
  useEffect(() => {
    let live = true
    const list = key ? key.split(',').map(Number) : []
    for (const id of list) inUse.set(id, (inUse.get(id) ?? 0) + 1)
    touchMetas(list)
    if (!list.every((id) => metaCache.has(id))) void loadMetas(list).then(() => live && bump((n) => n + 1))
    return () => {
      live = false
      for (const id of list) {
        const n = (inUse.get(id) ?? 1) - 1
        if (n > 0) inUse.set(id, n)
        else inUse.delete(id)
      }
    }
  }, [key])
  const out = new Map<number, db.HistoryMeta | null>()
  for (const id of ids) if (metaCache.has(id)) out.set(id, metaCache.get(id) ?? null)
  return out
}

/** 분류로 태그를 붙였을 때처럼 meta가 바뀌면 캐시도 바꾼다 */
export function rememberMeta(meta: db.HistoryMeta): void {
  metaCache.delete(meta.id)
  metaCache.set(meta.id, meta)
  trimMetas()
}

export function Thumb(props: { meta: db.HistoryMeta | null | undefined; className?: string; alt?: string }): ReactNode {
  const [broken, setBroken] = useState(false)
  const m = props.meta
  if (m === null || broken || (m && !m.thumb)) {
    return (
      <div className={cx('flex items-center justify-center bg-raised text-dim', props.className)} aria-label={m === null ? '히스토리에 없는 그림' : undefined}>
        <ImageOff size={18} />
      </div>
    )
  }
  if (!m) return <div className={cx('animate-pulse bg-raised', props.className)} />
  return (
    <img
      src={m.thumb}
      alt={props.alt ?? ''}
      loading="lazy"
      draggable={false}
      onError={() => setBroken(true)}
      className={cx('object-cover', props.className)}
    />
  )
}

export function formatDate(ts: number): string {
  const d = new Date(ts)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}
