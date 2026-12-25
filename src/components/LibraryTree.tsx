import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronRight, Copy, Folder, GripVertical, Pencil, Trash2 } from 'lucide-react'
import { useBackClose } from '../lib/back'
import { sectionOpen, setSectionsOpen, useSectionOpen } from '../lib/sections'
import { cx } from '../lib/util'
import { useCharacters, type CharFolder, type Character } from '../stores/characters'
import { toast } from '../stores/toast'
import { charactersUsage } from './CharacterEditor'
import { Button, Empty, IconButton, settleSuggestOffset } from './ui'

/**
 * 캐릭터 라이브러리 — 폴더 아래에 캐릭터를 넣어 접고 펴며, 줄 왼쪽 ≡를 끌어 순서와 폴더를 바꾼다.
 * 폴더 펼침은 'naip-sections'에 기억한다 (이 기기 화면 설정). 찾는 중에는 맞는 캐릭터만 폴더 이름과 함께 늘어놓고 끌지 않는다.
 */

/** 폴더(null = 미분류)의 펼침 열쇠 */
export function libraryFolderKey(folderId: number | null): string {
  return folderId === null ? 'char.lib.loose' : `char.lib.folder.${folderId}`
}

/** 놓을 곳: folderId 폴더의 beforeId 앞 (null = 그 폴더 끝). header = 폴더 머리 위에 놓음 */
interface DropTarget {
  folderId: number | null
  beforeId: number | null
  header: boolean
}

/** 폴더를 끌 때 놓을 곳: beforeId 폴더 앞 (null = 맨 뒤, 미분류 바로 위) */
interface FolderTarget {
  beforeId: number | null
}

interface DragState {
  kind: 'char' | 'folder'
  id: number
  pointerId: number
  startY: number
  startScroll: number
  y: number
  scroller: HTMLElement | null
  raf: number
  target: DropTarget | null
  folderTarget: FolderTarget | null
  hover: { key: string; since: number } | null
}

/** 끌어서 놓을 곳 머리 위에 이만큼 머물면 접힌 폴더를 편다 */
const OPEN_ON_HOVER_MS = 600
/** 스크롤 칸 위·아래 끝에서 이 안쪽으로 끌면 그쪽으로 스크롤한다 */
const EDGE = 56

export interface LibraryTreeProps {
  characters: readonly Character[]
  folders: readonly CharFolder[]
  query: string
  /** 켜진 고정 슬롯의 캐릭터 */
  fixedOn: ReadonlySet<number | null>
  /** 꺼 둔 고정 슬롯만 있는 캐릭터 */
  fixedOff: ReadonlySet<number | null>
  onTap: (c: Character) => void
  onEdit: (c: Character) => void
}

export function LibraryTree(props: LibraryTreeProps): ReactNode {
  const { characters, folders } = props
  const listRef = useRef<HTMLDivElement>(null)
  const drag = useRef<DragState | null>(null)
  const [dragView, setDragView] = useState<{ kind: 'char' | 'folder'; id: number; dy: number } | null>(null)
  const [target, setTarget] = useState<DropTarget | null>(null)
  const [folderTarget, setFolderTarget] = useState<FolderTarget | null>(null)
  const charDrag = dragView?.kind === 'char' ? dragView : null
  const folderDrag = dragView?.kind === 'folder' ? dragView : null
  const foldersRef = useRef(folders)
  foldersRef.current = folders

  /** 폴더별 지금 화면 순서 (끌어 놓기 계산용) */
  const groupOf = (folderId: number | null): number[] =>
    characters.filter((c) => c.folderId === folderId).map((c) => c.id)
  const groupsRef = useRef(groupOf)
  groupsRef.current = groupOf

  useEffect(() => () => void stop(), []) // eslint-disable-line react-hooks/exhaustive-deps

  /** 손가락 높이 y에서 놓을 곳 — 끌고 있는 줄은 빼고 가장 가까운 줄·폴더 머리로 정한다. 제자리면 null */
  function targetAt(y: number, dragId: number): DropTarget | null {
    const list = listRef.current
    if (!list) return null
    let best: HTMLElement | null = null
    let bestD = Infinity
    for (const n of list.querySelectorAll<HTMLElement>('[data-drop]')) {
      if (n.dataset.id === String(dragId)) continue
      const r = n.getBoundingClientRect()
      if (!r.height) continue
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
      if (d < bestD) {
        bestD = d
        best = n
      }
    }
    if (!best) return null
    const folderId = best.dataset.folder ? Number(best.dataset.folder) : null
    const moving = characters.find((c) => c.id === dragId)
    const group = groupsRef.current(folderId).filter((id) => id !== dragId)
    let t: DropTarget
    if (best.dataset.drop === 'header') t = { folderId, beforeId: null, header: true }
    else if (best.dataset.drop === 'empty') t = { folderId, beforeId: null, header: false }
    else {
      const id = Number(best.dataset.id)
      const r = best.getBoundingClientRect()
      if (y < r.top + r.height / 2) t = { folderId, beforeId: id, header: false }
      else t = { folderId, beforeId: group[group.indexOf(id) + 1] ?? null, header: false }
    }
    // 같은 폴더의 같은 자리면 제자리
    if (moving && moving.folderId === t.folderId) {
      const own = groupsRef.current(t.folderId)
      const next = own[own.indexOf(dragId) + 1] ?? null
      if (next === t.beforeId && !t.header) return null
      if (t.header && next === null) return null
    }
    return t
  }

  /** 폴더를 끌 때 손가락 높이 y에서 놓을 곳 — 끄는 폴더는 빼고 가장 가까운 폴더 묶음 앞·뒤. 제자리면 null */
  function folderTargetAt(y: number, dragId: number): FolderTarget | null {
    const list = listRef.current
    if (!list) return null
    let best: HTMLElement | null = null
    let bestD = Infinity
    for (const n of list.querySelectorAll<HTMLElement>('[data-group]')) {
      if (n.dataset.group === String(dragId)) continue
      const r = n.getBoundingClientRect()
      if (!r.height) continue
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0
      if (d < bestD) {
        bestD = d
        best = n
      }
    }
    if (!best) return null
    const order = foldersRef.current.map((f) => f.id)
    const rest = order.filter((id) => id !== dragId)
    let beforeId: number | null
    if (!best.dataset.group) beforeId = null // 미분류 — 폴더 맨 뒤
    else {
      const id = Number(best.dataset.group)
      // 펼친 폴더는 길어서 가운데 대신 머리 줄의 가운데로 앞·뒤를 가른다
      const head = best.querySelector<HTMLElement>('[data-drop="header"]') ?? best
      const r = head.getBoundingClientRect()
      beforeId = y < r.top + r.height / 2 ? id : (rest[rest.indexOf(id) + 1] ?? null)
    }
    const next = order[order.indexOf(dragId) + 1] ?? null
    return next === beforeId ? null : { beforeId }
  }

  function tick(): void {
    const d = drag.current
    if (!d) return
    if (d.scroller) {
      const r = d.scroller.getBoundingClientRect()
      let v = 0
      if (d.y < r.top + EDGE) v = -Math.ceil((r.top + EDGE - d.y) / 4)
      else if (d.y > r.bottom - EDGE) v = Math.ceil((d.y - (r.bottom - EDGE)) / 4)
      if (v) d.scroller.scrollTop += v
    }
    const dy = d.y - d.startY + (d.scroller ? d.scroller.scrollTop - d.startScroll : 0)
    setDragView((prev) => (prev && prev.kind === d.kind && prev.id === d.id && prev.dy === dy ? prev : { kind: d.kind, id: d.id, dy }))
    if (d.kind === 'folder') {
      const ft = folderTargetAt(d.y, d.id)
      d.folderTarget = ft
      setFolderTarget((prev) => (prev && ft && prev.beforeId === ft.beforeId ? prev : ft))
      d.raf = requestAnimationFrame(tick)
      return
    }
    const t = targetAt(d.y, d.id)
    d.target = t
    setTarget((prev) =>
      prev && t && prev.folderId === t.folderId && prev.beforeId === t.beforeId && prev.header === t.header
        ? prev
        : t
    )
    // 접힌 폴더 머리 위에 잠깐 머물면 편다
    const key = t?.header ? libraryFolderKey(t.folderId) : null
    if (!key) d.hover = null
    else if (d.hover?.key !== key) d.hover = { key, since: performance.now() }
    else if (performance.now() - d.hover.since > OPEN_ON_HOVER_MS && !sectionOpen(key, true)) setSectionsOpen([key], true)
    d.raf = requestAnimationFrame(tick)
  }

  function stop(): DragState | null {
    const d = drag.current
    drag.current = null
    if (d) cancelAnimationFrame(d.raf)
    setDragView(null)
    setTarget(null)
    setFolderTarget(null)
    return d
  }

  function finish(commit: boolean): void {
    const d = stop()
    if (commit && d?.kind === 'folder' && d.folderTarget) {
      useCharacters.getState().placeFolder(d.id, d.folderTarget.beforeId)
      return
    }
    if (!commit || !d?.target || d.kind !== 'char') return
    const store = useCharacters.getState()
    const moving = store.characters.find((c) => c.id === d.id)
    const undo = store.placeCharacter(d.id, d.target.folderId, d.target.beforeId)
    if (!undo || !moving) return
    const now = useCharacters.getState().characters.find((c) => c.id === d.id)
    // 폴더를 옮겼을 때만 알린다 (같은 폴더 안 순서는 다시 끌면 되니까)
    if (now && now.folderId !== undo.folderId) {
      const where = now.folderId === null ? '미분류' : (store.folders.find((f) => f.id === now.folderId)?.name ?? '폴더')
      toast(`${moving.name}을(를) ${where}(으)로 옮겼습니다`, false, {
        label: '되돌리기',
        run: () => useCharacters.getState().restoreLibraryPlacement(undo)
      })
    }
  }

  const handleProps = (kind: 'char' | 'folder', id: number) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      if (e.button !== 0 || drag.current) return
      e.preventDefault()
      e.currentTarget.setPointerCapture?.(e.pointerId)
      const scroller = e.currentTarget.closest<HTMLElement>('.overflow-y-auto')
      drag.current = {
        kind,
        id,
        pointerId: e.pointerId,
        startY: e.clientY,
        startScroll: scroller?.scrollTop ?? 0,
        y: e.clientY,
        scroller,
        raf: 0,
        target: null,
        folderTarget: null,
        hover: null
      }
      drag.current.raf = requestAnimationFrame(tick)
    },
    onPointerMove: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const d = drag.current
      if (d && d.pointerId === e.pointerId) d.y = e.clientY
    },
    onPointerUp: (e: ReactPointerEvent<HTMLButtonElement>) => {
      const d = drag.current
      if (d && d.pointerId === e.pointerId) {
        d.y = e.clientY
        if (d.kind === 'folder') d.folderTarget = folderTargetAt(e.clientY, d.id)
        else d.target = targetAt(e.clientY, d.id)
        finish(true)
      }
    },
    onPointerCancel: () => finish(false),
    onLostPointerCapture: () => {
      if (drag.current) finish(false)
    }
  })

  const q = props.query.trim().toLowerCase()
  if (q) {
    const shown = characters.filter((c) => c.name.toLowerCase().includes(q) || c.base.toLowerCase().includes(q))
    if (!shown.length) return <Empty>찾는 캐릭터가 없습니다</Empty>
    return (
      <ul className="flex flex-col gap-1.5">
        {shown.map((c) => (
          <CharacterRow
            key={c.id}
            c={c}
            {...props}
            folderName={c.folderId === null ? undefined : folders.find((f) => f.id === c.folderId)?.name}
          />
        ))}
      </ul>
    )
  }
  if (!characters.length && !folders.length) return <Empty>캐릭터를 추가하세요</Empty>

  const rows = (folderId: number | null): ReactNode => {
    const list = characters.filter((c) => c.folderId === folderId)
    const visible = list.filter((c) => c.id !== charDrag?.id)
    const last = visible[visible.length - 1]?.id
    if (!list.length || (list.length === 1 && charDrag?.id === list[0].id)) {
      const on = !!target && !target.header && target.folderId === folderId && target.beforeId === null
      return (
        <>
          {list.map((c) => (
            <CharacterRow key={c.id} c={c} {...props} handle={handleProps('char', c.id)} dy={charDrag?.id === c.id ? charDrag.dy : undefined} />
          ))}
          <li
            data-drop="empty"
            data-folder={folderId ?? ''}
            className={cx(
              'rounded-lg border border-dashed px-3 py-2.5 text-xs text-dim',
              on ? 'border-accent bg-accent/10' : 'border-line'
            )}
          >
            비어 있음 — 캐릭터 줄의 ≡를 끌어다 놓으세요
          </li>
        </>
      )
    }
    return list.map((c) => {
      const mark =
        target && !target.header && target.folderId === folderId
          ? target.beforeId === c.id
            ? 'before'
            : target.beforeId === null && c.id === last
              ? 'after'
              : null
          : null
      return (
        <CharacterRow
          key={c.id}
          c={c}
          {...props}
          handle={handleProps('char', c.id)}
          dy={charDrag?.id === c.id ? charDrag.dy : undefined}
          mark={mark}
        />
      )
    })
  }

  return (
    <div ref={listRef} className={cx('flex flex-col gap-2', dragView && 'select-none')}>
      {folders.map((f) => (
        <FolderGroup
          key={f.id}
          folder={f}
          count={characters.filter((c) => c.folderId === f.id).length}
          highlight={!!target?.header && target.folderId === f.id}
          handle={handleProps('folder', f.id)}
          dy={folderDrag?.id === f.id ? folderDrag.dy : undefined}
          mark={!!folderTarget && folderTarget.beforeId === f.id}
        >
          {rows(f.id)}
        </FolderGroup>
      ))}
      {folders.length ? (
        <FolderGroup
          folder={null}
          count={characters.filter((c) => c.folderId === null).length}
          highlight={!!target?.header && target.folderId === null}
          mark={!!folderTarget && folderTarget.beforeId === null}
        >
          {rows(null)}
        </FolderGroup>
      ) : (
        <ul className="flex flex-col gap-1.5">{rows(null)}</ul>
      )}
    </div>
  )
}

function FolderGroup(props: {
  folder: CharFolder | null
  count: number
  highlight: boolean
  /** 폴더를 끄는 손잡이 (미분류는 없음 — 늘 맨 뒤) */
  handle?: Record<string, unknown>
  /** 끄는 중이면 원래 자리에서 옮겨 간 높이 */
  dy?: number
  /** 폴더를 끌 때 이 묶음 앞에 놓임 */
  mark?: boolean
  children: ReactNode
}): ReactNode {
  const { folder } = props
  const [open, setOpen] = useSectionOpen(libraryFolderKey(folder?.id ?? null), true)
  const [asking, setAsking] = useState(false)
  const name = folder?.name ?? '미분류'
  const dragging = props.dy !== undefined
  return (
    <div
      data-group={folder?.id ?? ''}
      style={dragging ? { transform: `translateY(${props.dy}px)` } : undefined}
      className={cx(
        'relative rounded-lg',
        dragging && 'z-20 bg-raised shadow-lg shadow-black/50',
        props.mark && 'before:absolute before:-top-[5px] before:left-1 before:right-1 before:h-0.5 before:rounded before:bg-accent'
      )}
    >
      <div
        data-drop="header"
        data-folder={folder?.id ?? ''}
        className={cx('flex items-center rounded-lg', props.highlight && 'bg-accent/10 ring-2 ring-accent')}
      >
        {props.handle && (
          <button
            type="button"
            aria-label={`${name} 폴더 끌어서 옮기기`}
            title="끌어서 폴더 순서 바꾸기"
            className="flex h-10 w-10 shrink-0 cursor-grab touch-none items-center justify-center text-dim active:cursor-grabbing"
            {...props.handle}
          >
            <GripVertical size={16} />
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          className="flex min-h-10 min-w-0 flex-1 items-center gap-1.5 px-1 text-left text-sm"
          onClick={() => setOpen(!open)}
        >
          <ChevronRight size={16} className={cx('shrink-0 text-dim transition-transform', open && 'rotate-90')} />
          {folder && <Folder size={15} className="shrink-0 text-dim" />}
          <span className={cx('truncate', folder ? 'font-medium' : 'text-dim')}>{name}</span>
          <span className="shrink-0 text-xs text-dim">{props.count}</span>
        </button>
        {folder && (
          <>
            <IconButton
              label={`${name} 폴더 이름 바꾸기`}
              onClick={() => {
                const next = window.prompt('폴더 이름', folder.name)
                if (next !== null) useCharacters.getState().renameFolder(folder.id, next)
              }}
            >
              <Pencil size={15} />
            </IconButton>
            <IconButton label={`${name} 폴더 삭제`} onClick={() => setAsking(true)}>
              <Trash2 size={15} />
            </IconButton>
          </>
        )}
        {folder && asking && <FolderDeleteDialog folder={folder} onDone={() => setAsking(false)} />}
      </div>
      {open && <ul className="ml-2 mt-1.5 flex flex-col gap-1.5 border-l border-line pl-2">{props.children}</ul>}
    </div>
  )
}

/** 폴더를 지우고 "되돌리기" 알림을 띄운다 (캐릭터까지 지웠으면 캐릭터·변형 그룹·출연 슬롯도 되돌린다) */
export function removeFolder(folder: CharFolder, withCharacters: boolean): void {
  const r = useCharacters.getState().deleteFolder(folder.id, withCharacters)
  if (!r) return
  const text = r.removed.length
    ? `「${folder.name}」 폴더와 캐릭터 ${r.removed.length}명을 지웠습니다`
    : r.moved.length
      ? `「${folder.name}」 폴더를 지웠습니다 — 캐릭터 ${r.moved.length}명은 미분류로`
      : `「${folder.name}」 폴더를 지웠습니다`
  toast(text, false, { label: '되돌리기', run: () => useCharacters.getState().restoreFolder(r) })
}

/**
 * 폴더 지우기 — 한 창에서 고른다: 폴더만(캐릭터는 미분류로) / 캐릭터까지 / 그만두기.
 * 캐릭터까지 지울 때 그 캐릭터들을 쓰는 프로젝트·씬·출연 세트를 함께 알린다. 뒤로가기·바깥 누르기는 그만두기
 */
export function FolderDeleteDialog(props: { folder: CharFolder; onDone: () => void }): ReactNode {
  useBackClose(props.onDone)
  useLayoutEffect(() => void settleSuggestOffset(), [])
  const ids = useCharacters((s) => s.characters).filter((c) => c.folderId === props.folder.id).map((c) => c.id)
  const usage = ids.length ? charactersUsage(ids) : []
  const run = (withCharacters: boolean): void => {
    props.onDone()
    removeFolder(props.folder, withCharacters)
  }
  const dialog = (
    <div
      className="sheet-overlay fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-3 sm:items-center"
      onClick={(e) => e.target === e.currentTarget && props.onDone()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-delete-title"
        className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4"
      >
        <h2 id="folder-delete-title" className="break-words text-base font-semibold">
          {`「${props.folder.name}」 폴더 지우기`}
        </h2>
        <p className="mt-1.5 break-words text-sm leading-relaxed">
          {ids.length ? `안에 캐릭터 ${ids.length}명이 있습니다. 폴더만 지우면 캐릭터는 미분류로 옮깁니다.` : '빈 폴더입니다.'}
        </p>
        {usage.length > 0 && (
          <div className="mt-2 rounded-lg bg-danger/10 p-2 text-xs leading-relaxed text-danger">
            <p>캐릭터까지 지우면:</p>
            <ul className="mt-0.5 list-disc pl-4">
              {usage.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="mt-4 flex flex-col gap-2">
          {ids.length ? (
            <>
              <Button onClick={() => run(false)}>폴더만 지우기 (캐릭터는 미분류로)</Button>
              <Button variant="danger" onClick={() => run(true)}>
                {`캐릭터 ${ids.length}명까지 지우기`}
              </Button>
            </>
          ) : (
            <Button variant="danger" onClick={() => run(false)}>
              폴더 지우기
            </Button>
          )}
          <Button variant="ghost" onClick={props.onDone}>
            그만두기
          </Button>
        </div>
      </div>
    </div>
  )
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body)
}

function CharacterRow(
  props: LibraryTreeProps & {
    c: Character
    /** 끄는 손잡이 (찾는 중에는 없음) */
    handle?: Record<string, unknown>
    /** 끄는 중이면 원래 자리에서 옮겨 간 높이 */
    dy?: number
    /** 놓을 곳 표시: 이 줄 앞 / 뒤 */
    mark?: 'before' | 'after' | null
    /** 찾는 중: 들어 있는 폴더 */
    folderName?: string
  }
): ReactNode {
  const { c } = props
  const on = props.fixedOn.has(c.id)
  const off = !on && props.fixedOff.has(c.id)
  const groups = c.variations.filter((g) => g.mode !== 'off' && g.items.length).length
  const dragging = props.dy !== undefined
  return (
    <li
      data-drop="row"
      data-id={c.id}
      data-folder={c.folderId ?? ''}
      style={dragging ? { transform: `translateY(${props.dy}px)` } : undefined}
      className={cx(
        'relative flex items-center rounded-lg border',
        on ? 'border-accent' : 'border-line',
        dragging ? 'z-20 bg-raised shadow-lg shadow-black/50' : 'bg-field',
        props.mark === 'before' && 'before:absolute before:-top-[5px] before:left-1 before:right-1 before:h-0.5 before:rounded before:bg-accent',
        props.mark === 'after' && 'after:absolute after:-bottom-[5px] after:left-1 after:right-1 after:h-0.5 after:rounded after:bg-accent'
      )}
    >
      {props.handle && (
        <button
          type="button"
          aria-label={`${c.name} 끌어서 옮기기`}
          title="끌어서 순서·폴더 바꾸기"
          className="flex h-11 w-10 shrink-0 cursor-grab touch-none items-center justify-center text-dim active:cursor-grabbing"
          {...props.handle}
        >
          <GripVertical size={16} />
        </button>
      )}
      <button
        type="button"
        aria-pressed={on}
        className={cx('flex min-w-0 flex-1 items-center gap-3 py-2.5 pr-2 text-left', !props.handle && 'pl-3')}
        onClick={() => props.onTap(c)}
      >
        <span
          className={cx(
            'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
            on ? 'border-accent bg-accent text-accent-fg' : off ? 'border-dashed border-accent' : 'border-dim'
          )}
        >
          {on && <Check size={14} strokeWidth={3} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{c.name}</span>
            {off && (
              <span className="shrink-0 rounded-full border border-dashed border-line px-1.5 text-[10px] text-dim">꺼짐</span>
            )}
            {groups > 0 && <span className="shrink-0 rounded-full bg-raised px-1.5 text-[10px] text-accent">변형 {groups}</span>}
            {props.folderName && (
              <span className="min-w-0 shrink truncate rounded-full border border-line px-1.5 text-[10px] text-dim">
                {props.folderName}
              </span>
            )}
          </span>
          <span className="block truncate font-mono text-xs text-dim">{c.base || '(빈 고정 프롬프트)'}</span>
        </span>
      </button>
      <IconButton label={`${c.name} 복제`} onClick={() => useCharacters.getState().duplicateCharacter(c.id)}>
        <Copy size={17} />
      </IconButton>
      <IconButton label={`${c.name} 편집`} onClick={() => props.onEdit(c)}>
        <Pencil size={17} />
      </IconButton>
    </li>
  )
}
