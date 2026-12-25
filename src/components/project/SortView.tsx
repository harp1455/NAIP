/**
 * "뽑아 둔 그림 정리" 방식 화면 — 그림 넣기(히스토리·파일), 선별(남김/뺌 + 캐릭터 이름·상황), 내보내기("캐릭터이름_상황.확장자").
 * 원본(히스토리·기기 파일)은 지우거나 바꾸지 않는다. 뺌은 표시만 한다.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, CheckSquare, ChevronLeft, ChevronRight, FileDown, FileImage, History, ImagePlus, ListChecks, Search, Star, Tag, Trash2, X } from 'lucide-react'
import { useBackClose } from '../../lib/back'
import * as db from '../../lib/db'
import { pickImageFiles } from '../../lib/image'
import { useLongPress } from '../../lib/longpress'
import { haptic } from '../../lib/native'
import { SCROLL_FADE, useScrollFade } from '../../lib/scrollFade'
import { cx } from '../../lib/util'
import { useVirtualGrid } from '../../lib/virtual'
import {
  PICK_MARK_LABEL,
  PROJECT_MODE_LABEL,
  clashNotice,
  describePreset,
  missingName,
  nameSuggestions,
  pathKey,
  pickCounts,
  pickExt,
  pickSnapshot,
  planSortExport,
  projectMode,
  projectPicks,
  sortFolderName,
  useProjects,
  type PickedImage,
  type PickMark,
  type PickPatch,
  type Project,
  type ProjectMode
} from '../../project'
import { existingPaths, projectExportTarget, type ExportTarget } from '../../project/save'
import { R2ExportPane } from '../remote/R2Target'
import { describeAdded, importPickFiles, NO_PICK_FILTER, PICK_FILE_ACCEPT, pickFromMeta, pickHistoryQuery, type PickFilter } from '../../project/sort-import'
import { getStorage } from '../../storage'
import { useScenes } from '../../stores/scenes'
import { runSortExport, sortExportExt, sortExportPreset } from '../../project/sort-save'
import { imageUrl, toggleFavNoted, useHistory } from '../../stores/history'
import { useCharacters } from '../../stores/characters'
import { toast } from '../../stores/toast'
import { Button, Empty, IconButton, Row, Section, Select, Sheet, TextInput, Toggle } from '../ui'
import { ZoomImage } from '../ZoomImage'
import { Chip, DraftInput, Field, PullPanel, Segmented, Thumb, useKept, useKeptScroll, useMetas, type DraftHandle } from './common'
import { exportTargets, PresetManager, startExportRun, SummaryCard, useExportRun } from './ExportView'

const EXT_LABEL: Record<string, string> = { png: 'PNG', jpg: 'JPG', webp: 'WebP' }
/** 확장자를 뺀 경로 (지난 파일과 이름은 같고 형식만 바뀌었는지) */
const stem = (path: string): string => pathKey(path).replace(/\.[^./]+$/, '')

const MODE_HINT: Record<ProjectMode, string> = {
  generate: '캐릭터 × 표정 × 의상 같은 조합마다 그림을 생성해서 고르고, 정해 둔 이름 규칙으로 내보냅니다.',
  sort: '이미 뽑아 둔 그림을 넣어 직접 고르고, 상황 이름을 붙여 "캐릭터이름_상황" 이름으로 새 폴더에 내보냅니다.'
}

export const MODE_OPTIONS: { value: ProjectMode; label: string }[] = [
  { value: 'generate', label: PROJECT_MODE_LABEL.generate },
  { value: 'sort', label: PROJECT_MODE_LABEL.sort }
]

/** 작업 방식 고르기 (새 프로젝트 · 설정) */
export function ModePicker(props: { value: ProjectMode; onChange: (m: ProjectMode) => void; note?: string; titled?: boolean }): ReactNode {
  return (
    <div className="flex flex-col gap-1.5">
      {props.titled && <span className="text-xs text-dim">작업 방식</span>}
      <Segmented label="작업 방식" value={props.value} onChange={props.onChange} options={MODE_OPTIONS} />
      <p className="text-xs text-dim">{MODE_HINT[props.value]}</p>
      {props.note && <p className="text-[11px] text-dim">{props.note}</p>}
    </div>
  )
}

/** 설정 화면 맨 위의 작업 방식 */
export function ModeSection(props: { project: Project }): ReactNode {
  const p = props.project
  return (
    <Section title={`작업 방식: ${PROJECT_MODE_LABEL[projectMode(p)]}`} defaultOpen={projectMode(p) === 'sort'} persistKey="project-mode">
      <div className="pb-2">
        <ModePicker
          value={projectMode(p)}
          onChange={(m) => useProjects.getState().setMode(p.id, m)}
          note="바꿔도 다른 방식에서 만든 그림·선별·설정은 지우지 않고 그대로 둡니다."
        />
      </div>
    </Section>
  )
}

// ── 설정 ─────────────────────────────────────────────────────────────────────

export function SortSettings(props: { project: Project; onPicks: () => void }): ReactNode {
  const p = props.project
  const c = pickCounts(p)
  return (
    <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-2 p-3">
        <ModeSection project={p} />
        <section className="rounded-xl border border-line bg-panel p-3 text-sm">
          <h3 className="font-semibold">순서</h3>
          <ol className="mt-1 list-decimal pl-5 text-xs text-dim">
            <li>선별 화면에서 "히스토리에서"나 "파일에서"로 그림을 넣습니다 (원본은 그대로).</li>
            <li>그림을 눌러 한 장씩 크게 보며 남김·뺌을 고르고 캐릭터 이름과 상황을 적습니다 (여러 장은 "선택"으로 한꺼번에).</li>
            <li>내보내기에서 폴더 이름을 정하고 "캐릭터이름_상황" 이름으로 내보냅니다 (원본 형식 그대로, 변환 프리셋을 고르면 그 형식).</li>
          </ol>
          <p className="mt-2 text-xs">
            그림 {c.total}장 · 남김 {c.kept} · 뺌 {c.dropped} · 미선별 {c.unreviewed}
            {c.missing ? <span className="text-danger"> · 이름 빠짐 {c.missing}</span> : null}
          </p>
          <Button variant="primary" className="mt-2 w-full" onClick={props.onPicks}>
            선별 화면으로
          </Button>
        </section>
        <section className="rounded-xl border border-line bg-panel px-3 py-1 text-sm">
          <Row label="골라 넣은 그림은 남김으로" hint="결과·히스토리·크게 보기의 폴더 단추로 넣은 그림. 끄면 미선별로 넣습니다">
            <Toggle
              label="골라 넣은 그림은 남김으로"
              checked={p.sortAddKept !== false}
              onChange={(on) => useProjects.getState().patch(p.id, { sortAddKept: on })}
            />
          </Row>
        </section>
      </div>
    </div>
  )
}

// ── 선별 ─────────────────────────────────────────────────────────────────────

type Filter = 'all' | 'fav' | 'unreviewed' | 'kept' | 'missing' | 'dropped'

function matches(x: PickedImage, f: Filter, favs: ReadonlySet<number>): boolean {
  if (f === 'all') return true
  if (f === 'fav') return favs.has(x.id)
  if (f === 'missing') return missingName(x)
  return x.mark === f
}

/**
 * 히스토리 즐겨찾기인 그림 id — 히스토리·결과 탭이나 한 장씩 보기에서 ★를 바꾸면 다시 읽는다.
 * (넣은 그림은 모두 히스토리 그림이라 즐겨찾기도 히스토리의 것을 그대로 쓴다)
 */
function useFavIds(): ReadonlySet<number> {
  const items = useHistory((h) => h.items)
  const recent = useHistory((h) => h.recent)
  const [ids, setIds] = useState<ReadonlySet<number>>(() => new Set())
  useEffect(() => {
    let live = true
    void useHistory
      .getState()
      .favoriteIds()
      .then((list) => live && setIds(new Set(list)))
      .catch((e) => console.warn('즐겨찾기 목록을 읽지 못했습니다', e))
    return () => {
      live = false
    }
  }, [items, recent])
  return ids
}

const MARK_STYLE: Record<PickMark, string> = {
  unreviewed: 'bg-black/60 text-white',
  kept: 'bg-ok text-white',
  dropped: 'bg-danger text-white'
}

export function SortPicksView(props: { project: Project; onExport: () => void }): ReactNode {
  const p = props.project
  const picks = projectPicks(p)
  const counts = pickCounts(p)
  const [filter, setFilter] = useKept<Filter>(`project:${p.id}:sort-filter`, 'all')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 한 장씩 보기 — 지금 목록(필터)에서의 그림 id */
  const [open, setOpen] = useState<number | null>(null)
  /** 여러 장 고르기 (null이면 고르지 않는 중) — 고른 그림에 남김·뺌·이름을 한꺼번에 */
  const [selected, setSelected] = useState<Set<number> | null>(null)
  /** 마지막으로 누른 칸 — 꾹 누르면 여기서부터 그 칸까지 고른다 */
  const anchor = useRef<number | null>(null)
  const [nameSheet, setNameSheet] = useState(false)
  const keptScroll = useKeptScroll(`project:${p.id}:sort`)
  const favs = useFavIds()
  const favCount = picks.filter((x) => favs.has(x.id)).length
  const shown = picks.filter((x) => matches(x, filter, favs))
  // 보이는 줄만 그린다 (수천 장이어도 칸 수십 개) — 칸은 2:3 그림 + 이름 한 줄
  const grid = useVirtualGrid(shown.length, { min: 100, gap: 8, cellHeight: pickCellHeight })
  const scrollRef = useCallback(
    (el: HTMLDivElement | null) => {
      grid.ref.current = el
      keptScroll(el)
    },
    [grid.ref, keptScroll]
  )
  const visible = shown.slice(grid.start, grid.end)
  const metas = useMetas(visible.map((x) => x.id))
  // 한 장씩 보는 동안의 순서는 연 때의 목록으로 고정한다 (남김으로 바꿔 "미선별" 목록에서 빠져도 다음으로 넘어갈 수 있게)
  const [order, setOrder] = useState<number[]>([])
  const chipsFade = useScrollFade()

  const toggle = (id: number): void => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    anchor.current = id
    setSelected(next)
  }
  /** 마지막으로 누른 칸부터 이 칸까지 (지금 보기의 순서대로) 모두 고른다 */
  const selectRange = (id: number): void => {
    const to = shown.findIndex((x) => x.id === id)
    const from = anchor.current === null ? -1 : shown.findIndex((x) => x.id === anchor.current)
    if (to < 0) return
    if (from < 0) return toggle(id)
    const next = new Set(selected)
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(shown[i].id)
    anchor.current = id
    haptic()
    setSelected(next)
  }
  // 칸에 넘기는 누르기 함수는 늘 같은 것 — 그래야 바뀌지 않은 칸은 다시 그려지지 않는다
  const pressRef = useRef<(id: number) => void>(() => {})
  const holdRef = useRef<(id: number) => void>(() => {})
  pressRef.current = (id) => {
    if (selected) return toggle(id)
    setOrder(shown.map((y) => y.id))
    setOpen(id)
  }
  // 꾹 누르면 고르기 시작 (고르는 중이면 범위)
  holdRef.current = (id) => {
    if (selected) return selectRange(id)
    anchor.current = id
    haptic()
    setSelected(new Set([id]))
  }
  const onPress = useCallback((id: number) => pressRef.current(id), [])
  const onHold = useCallback((id: number) => holdRef.current(id), [])
  const allShown = !!selected && shown.length > 0 && shown.every((x) => selected.has(x.id))

  /** 고른 그림에 한꺼번에 — 알림의 되돌리기로 전의 선별·이름으로 */
  const applyBatch = (patch: PickPatch, done: string): void => {
    if (!selected?.size) return
    const ids = picks.filter((x) => selected.has(x.id)).map((x) => x.id)
    const before = pickSnapshot(p, ids)
    useProjects.getState().patchPicks(p.id, ids.map((id) => ({ id, patch })))
    toast(`${ids.length}장${done}`, false, {
      label: '되돌리기',
      run: () => {
        useProjects.getState().patchPicks(p.id, before)
        toast('이전 선별·이름으로 되돌렸습니다')
      }
    })
    setSelected(null)
  }

  const addFiles = async (): Promise<void> => {
    const files = await pickImageFiles(true, PICK_FILE_ACCEPT)
    if (!files.length) return
    setBusy(true)
    try {
      const r = await importPickFiles(p.id, files)
      toast(`파일: ${describeAdded(r)}${r.failed.length ? ` — ${r.failed[0]}` : ''}`, r.failed.length > 0 && r.added === 0)
    } finally {
      setBusy(false)
    }
  }

  // 내보내기 전에 꼭 봐야 하는 "이름 빠짐"은 전체 바로 다음 — 수가 네 자리여도 360px에서 흐림 밖에 보인다 (넘치면 끝이 흐려져 밀 수 있음을 알린다)
  const filters: { value: Filter; label: string; n: number }[] = [
    { value: 'all', label: '전체', n: counts.total },
    { value: 'missing', label: '이름 빠짐', n: counts.missing },
    { value: 'unreviewed', label: '미선별', n: counts.unreviewed },
    { value: 'kept', label: '남김', n: counts.kept },
    { value: 'dropped', label: '뺌', n: counts.dropped },
    { value: 'fav', label: '★ 즐겨찾기', n: favCount }
  ]

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line px-3 py-2">
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
          {selected ? (
            <div className="flex h-11 items-center gap-1">
              <span className="min-w-0 flex-1 truncate text-sm" aria-live="polite">
                {selected.size}장 선택
                <span className="ml-1.5 text-[11px] text-dim">꾹 누르면 거기까지</span>
              </span>
              <IconButton
                label={allShown ? '이 보기 선택 해제' : '이 보기 모두 선택'}
                active={allShown}
                onClick={() => setSelected(allShown ? new Set() : new Set(shown.map((x) => x.id)))}
              >
                <CheckSquare size={18} />
              </IconButton>
              <IconButton label="선택 취소" onClick={() => setSelected(null)}>
                <X size={18} />
              </IconButton>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button variant="default" className="flex-1 px-2" disabled={busy} onClick={() => setHistoryOpen(true)}>
                <History size={16} />
                히스토리에서
              </Button>
              <Button variant="default" className="flex-1 px-2" disabled={busy} onClick={() => void addFiles()}>
                <FileImage size={16} />
                {busy ? '넣는 중…' : '파일에서'}
              </Button>
              <Button
                variant="default"
                className="shrink-0 px-3"
                disabled={!picks.length}
                onClick={() => {
                  anchor.current = null
                  setSelected(new Set())
                }}
              >
                <ListChecks size={16} />
                선택
              </Button>
            </div>
          )}
          <div ref={chipsFade} className={cx('scroll-thin -mx-3 flex gap-1.5 overflow-x-auto px-3', SCROLL_FADE)} role="group" aria-label="보기">
            {filters.map((f) => (
              <Chip key={f.value} on={filter === f.value} onClick={() => setFilter(f.value)} label={`${f.label} ${f.n}`} className={cx('h-10', f.value === 'missing' && f.n > 0 && filter !== f.value && '!border-danger/60 !text-danger')}>
                {f.label} {f.n}
              </Chip>
            ))}
          </div>
        </div>
      </div>
      <div ref={scrollRef} className="scroll-thin mx-auto min-h-0 w-full max-w-3xl flex-1 overflow-y-auto p-3">
        {picks.length === 0 ? (
          <Empty>
            <ImagePlus size={28} className="mx-auto mb-2 text-dim" />
            이미 뽑아 둔 그림을 넣어 주세요. 히스토리 그림은 가리키기만 하고, 기기 파일은 히스토리에 한 장으로 들어갑니다. 원본은 지우지 않습니다.
          </Empty>
        ) : shown.length === 0 ? (
          <Empty>이 보기에 맞는 그림이 없습니다</Empty>
        ) : (
          <ul className="relative" style={{ height: grid.height }} aria-label="넣은 그림">
            {visible.map((x, k) => {
              const at = grid.pos(grid.start + k)
              return (
                <li key={x.id} className="absolute" style={{ top: at.top, left: at.left, width: grid.size, height: grid.cell }}>
                  <PickCell
                    pick={x}
                    meta={metas.get(x.id)}
                    fav={favs.has(x.id)}
                    selecting={!!selected}
                    selected={selected?.has(x.id) ?? false}
                    onPress={onPress}
                    onHold={onHold}
                  />
                </li>
              )
            })}
          </ul>
        )}
      </div>
      {selected ? (
        <div className="shrink-0 border-t border-line bg-panel px-3 py-2">
          <div className="mx-auto grid max-w-3xl grid-cols-3 gap-2" role="group" aria-label="고른 그림에">
            <Button variant="default" className="px-1 text-danger" disabled={!selected.size} onClick={() => applyBatch({ mark: 'dropped' }, '을 뺌으로 바꿨습니다')}>
              <X size={16} />
              뺌
            </Button>
            <Button variant="default" className="px-1 text-ok" disabled={!selected.size} onClick={() => applyBatch({ mark: 'kept' }, '을 남김으로 바꿨습니다')}>
              <Check size={16} />
              남김
            </Button>
            <Button variant="primary" className="px-1" disabled={!selected.size} onClick={() => setNameSheet(true)}>
              <Tag size={16} />
              이름 붙이기
            </Button>
          </div>
        </div>
      ) : (
        picks.length > 0 && (
          <div className="shrink-0 border-t border-line bg-panel px-3 py-2">
            <div className="mx-auto flex max-w-3xl items-center gap-2">
              <span className="min-w-0 flex-1 text-xs text-dim">
                내보낼 수 있는 그림 {counts.ready}장{counts.missing ? <span className="text-danger"> · 이름 빠짐 {counts.missing}</span> : null}
              </span>
              <Button variant="primary" className="px-3" disabled={!counts.ready} onClick={props.onExport}>
                <FileDown size={16} />
                내보내기
              </Button>
            </div>
          </div>
        )
      )}
      {historyOpen && <HistoryPickSheet project={p} onClose={() => setHistoryOpen(false)} />}
      {nameSheet && selected && selected.size > 0 && (
        <BatchNameSheet
          project={p}
          count={selected.size}
          onClose={() => setNameSheet(false)}
          onApply={(patch) => {
            setNameSheet(false)
            applyBatch(patch, '에 이름을 붙였습니다')
          }}
        />
      )}
      {open !== null && createPortal(<PickView project={p} order={order} id={open} onMove={setOpen} onClose={() => setOpen(null)} />, document.body)}
    </div>
  )
}

/** 칸 높이 — 2:3 그림 + 이름 한 줄(24px)과 테두리 */
export function pickCellHeight(width: number): number {
  return Math.round(width * 1.5) + 26
}

/** 넣은 그림 한 칸 (바뀐 칸만 다시 그린다). 꾹 누르면 고르기 */
const PickCell = memo(function PickCell(props: {
  pick: PickedImage
  meta: db.HistoryMeta | null | undefined
  fav: boolean
  selecting: boolean
  selected: boolean
  onPress: (id: number) => void
  onHold: (id: number) => void
}): ReactNode {
  const x = props.pick
  const miss = missingName(x)
  const label = x.character || x.situation ? `${x.character ?? '?'}_${x.situation ?? '?'}` : ''
  const press = useLongPress(() => props.onHold(x.id))
  return (
    <button
      type="button"
      aria-label={`그림 ${label || x.fileName || x.id} (${PICK_MARK_LABEL[x.mark]}${props.fav ? ', 즐겨찾기' : ''}${miss ? ', 이름 빠짐' : ''})`}
      aria-pressed={props.selecting ? props.selected : undefined}
      onClick={() => props.onPress(x.id)}
      {...press}
      className={cx(
        'no-callout relative flex h-full w-full flex-col overflow-hidden rounded-lg',
        props.selected ? 'border-2 border-accent' : cx('border', miss ? 'border-danger' : 'border-line')
      )}
    >
      <Thumb meta={props.meta} className={cx('min-h-0 w-full flex-1', x.mark === 'dropped' && 'opacity-40')} />
      <span className={cx('absolute left-1 top-1 rounded px-1.5 py-0.5 text-[10px] font-semibold', MARK_STYLE[x.mark])}>{PICK_MARK_LABEL[x.mark]}</span>
      {props.selected ? (
        <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-accent-fg">
          <Check size={13} strokeWidth={3} />
        </span>
      ) : (
        <>
          {miss && <span className="absolute right-1 top-1 rounded bg-danger px-1 py-0.5 text-[10px] font-semibold text-white">이름</span>}
          {props.fav && <Star size={14} aria-hidden className={cx('absolute right-1 fill-accent text-accent drop-shadow', miss ? 'top-6' : 'top-1')} />}
        </>
      )}
      <span className={cx('block h-6 shrink-0 truncate px-1 text-left text-[11px] leading-6', label ? 'text-fg' : 'text-dim')}>{label || '이름 없음'}</span>
    </button>
  )
})

/** 고른 여러 장에 캐릭터 이름·상황을 한꺼번에 (비워 둔 칸은 그대로) */
function BatchNameSheet(props: { project: Project; count: number; onClose: () => void; onApply: (patch: PickPatch) => void }): ReactNode {
  const library = useCharacters((s) => s.characters)
  const chips = useMemo(() => nameSuggestions(props.project, library.map((c) => c.name)), [props.project, library])
  const charRef = useRef<DraftHandle | null>(null)
  const sitRef = useRef<DraftHandle | null>(null)
  // 칩이 지금 고른 이름을 표시하도록 (붙이는 것은 칸의 지금 글로)
  const [character, setCharacter] = useState('')
  const [situation, setSituation] = useState('')
  const apply = (): void => {
    const c = (charRef.current?.current() ?? character).trim()
    const sit = (sitRef.current?.current() ?? situation).trim()
    if (!c && !sit) {
      toast('캐릭터 이름이나 상황을 적어 주세요', true)
      return
    }
    props.onApply({ ...(c ? { character: c } : {}), ...(sit ? { situation: sit } : {}) })
  }
  return (
    <Sheet
      title={`${props.count}장에 이름 붙이기`}
      onClose={props.onClose}
      footer={
        <>
          <Button variant="ghost" onClick={props.onClose}>
            취소
          </Button>
          <Button variant="primary" className="flex-1" onClick={apply}>
            {props.count}장에 붙이기
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-[11px] text-dim">비워 둔 칸은 그림마다 지금 이름 그대로 둡니다. 붙인 뒤 알림의 되돌리기로 되돌릴 수 있습니다.</p>
        <NameField label="캐릭터 이름" placeholder="예: 유나" value={character} chips={chips.characters} handle={charRef} onCommit={setCharacter} />
        <NameField label="상황" placeholder="예: 웃음, 교실, 잠옷" value={situation} chips={chips.situations} handle={sitRef} onCommit={setSituation} />
      </div>
    </Sheet>
  )
}

/**
 * 한 장씩 크게 보기 — 결과 탭처럼 화면 가득 (두 손가락 확대·두 번 탭·좌우로 밀어 앞뒤 그림).
 * 남김/뺌은 아래 큰 단추, 캐릭터 이름·상황은 아래에서 끌어올리는 패널 (연 것은 기억)
 */
export function PickView(props: { project: Project; order: number[]; id: number; onMove: (id: number) => void; onClose: () => void }): ReactNode {
  const p = props.project
  const picks = projectPicks(p)
  const ids = props.order.filter((id) => picks.some((x) => x.id === id))
  const pick = picks.find((x) => x.id === props.id)
  const at = ids.indexOf(props.id)
  const library = useCharacters((s) => s.characters)
  const chips = useMemo(() => nameSuggestions(p, library.map((c) => c.name)), [p, library])
  const meta = useMetas(pick ? [pick.id] : []).get(props.id)
  const [src, setSrc] = useState<string | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const [names, setNames] = useKept('sort-pick-names', false)
  const presets = useProjects((x) => x.presets)
  const charRef = useRef<DraftHandle | null>(null)
  const sitRef = useRef<DraftHandle | null>(null)
  const favs = useFavIds()
  useBackClose(props.onClose)

  useEffect(() => {
    let live = true
    setSrc(null)
    setZoomed(false)
    if (pick) void imageUrl(pick.id, pick.mime ?? 'image/png').then((u) => live && setSrc(u)).catch(() => {})
    return () => {
      live = false
    }
  }, [pick?.id, pick?.mime])

  if (!pick) {
    return (
      <div className="safe-top fixed inset-0 z-[55] flex flex-col items-center justify-center gap-3 bg-black text-sm text-dim">
        프로젝트에서 빠진 그림입니다
        <Button onClick={props.onClose}>닫기</Button>
      </div>
    )
  }
  const s = useProjects.getState()
  const prev = at > 0 ? ids[at - 1] : null
  const next = at >= 0 && at < ids.length - 1 ? ids[at + 1] : null
  const setMark = (mark: PickMark): void => s.patchPick(p.id, pick.id, { mark: pick.mark === mark ? 'unreviewed' : mark })
  const miss = missingName(pick)
  const label = pick.character || pick.situation ? `${pick.character ?? '?'}_${pick.situation ?? '?'}` : ''
  // 내보낼 때의 확장자 — 갤러리·ZIP 변환 프리셋 형식, 메타데이터 지우기면 png, 아니면 원본 형식
  const ext = sortExportExt(p, presets).ext ?? pickExt(pick)

  return (
    <div className="safe-top fixed inset-0 z-[55] flex flex-col bg-black" role="dialog" aria-modal="true" aria-label="그림 정리">
      <header className="flex min-h-12 shrink-0 items-center gap-1 px-1 py-1 text-sm">
        <IconButton label="닫기" onClick={props.onClose}>
          <X size={22} />
        </IconButton>
        <span className="min-w-0 flex-1">
          <span className={cx('block truncate font-semibold', label ? 'text-fg' : 'text-dim')}>{label || '이름 없음'}</span>
          <span className="block truncate font-mono text-[11px] text-dim">
            {at + 1}/{ids.length}
            {pick.fileName ? ` · ${pick.fileName}` : ''}
          </span>
        </span>
        <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold', MARK_STYLE[pick.mark])}>{PICK_MARK_LABEL[pick.mark]}</span>
        <IconButton
          label={favs.has(props.id) ? '즐겨찾기에서 빼기' : '즐겨찾기에 넣기'}
          active={favs.has(props.id)}
          onClick={() => void toggleFavNoted(props.id, (text, error) => toast(text, error))}
        >
          <Star size={18} className={favs.has(props.id) ? 'fill-accent text-accent' : ''} />
        </IconButton>
        <IconButton
          label="프로젝트에서 빼기"
          onClick={() => {
            if (!window.confirm('이 그림을 프로젝트에서 뺄까요?\n원본(히스토리)은 지우지 않습니다.')) return
            s.removePicks(p.id, [pick.id])
            if (next !== null) props.onMove(next)
            else if (prev !== null) props.onMove(prev)
            else props.onClose()
          }}
        >
          <Trash2 size={18} />
        </IconButton>
      </header>
      <div className="relative min-h-0 flex-1">
        {src ? (
          <ZoomImage
            src={src}
            alt={label || `그림 ${pick.id}`}
            onSwipe={(d) => {
              const to = d === 1 ? next : prev
              if (to !== null) props.onMove(to)
            }}
            onZoomChange={setZoomed}
            onError={() => setSrc(null)}
          />
        ) : (
          <Thumb meta={meta} className="absolute inset-0 h-full w-full !object-contain" />
        )}
        {zoomed && <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">확대 중</span>}
      </div>
      <div className="safe-bottom shrink-0 border-t border-white/10 bg-panel">
        <div className="flex flex-col gap-2 px-3 pb-3 pt-1">
          <PullPanel
            open={names}
            onOpenChange={setNames}
            name="이름"
            label={
              <span className={cx('min-w-0 truncate', miss ? 'text-danger' : label ? 'font-mono text-fg' : '')}>
                {miss ? '이름 빠짐 — 캐릭터 이름과 상황을 적어야 내보냅니다' : label ? `${label}.${ext}` : '캐릭터 이름 · 상황'}
              </span>
            }
          >
            <div className="flex flex-col gap-3">
              <NameField
                key={`c${pick.id}`}
                label="캐릭터 이름"
                placeholder="예: 유나"
                value={pick.character ?? ''}
                chips={chips.characters}
                handle={charRef}
                onCommit={(character) => s.patchPick(p.id, pick.id, { character })}
              />
              <NameField
                key={`s${pick.id}`}
                label="상황"
                placeholder="예: 웃음, 교실, 잠옷"
                value={pick.situation ?? ''}
                chips={chips.situations}
                handle={sitRef}
                onCommit={(situation) => s.patchPick(p.id, pick.id, { situation })}
              />
            </div>
          </PullPanel>
          <div className="grid grid-cols-[3rem_1fr_1fr_1fr] gap-2" role="group" aria-label="선별">
            <Button variant="default" className="h-14 px-0" disabled={prev === null} onClick={() => prev !== null && props.onMove(prev)}>
              <ChevronLeft size={20} />
              <span className="sr-only">이전</span>
            </Button>
            <button
              type="button"
              aria-pressed={pick.mark === 'dropped'}
              onClick={() => setMark('dropped')}
              className={cx('flex h-14 items-center justify-center gap-1.5 rounded-lg border text-sm font-medium', pick.mark === 'dropped' ? 'border-danger bg-danger/15 text-danger' : 'border-line text-dim')}
            >
              <X size={16} />뺌
            </button>
            <button
              type="button"
              aria-pressed={pick.mark === 'kept'}
              onClick={() => setMark('kept')}
              className={cx('flex h-14 items-center justify-center gap-1.5 rounded-lg border text-sm font-medium', pick.mark === 'kept' ? 'border-ok bg-ok/15 text-ok' : 'border-line text-dim')}
            >
              <Check size={16} />남김
            </button>
            <Button variant="primary" className="h-14 px-1" onClick={() => (next !== null ? props.onMove(next) : props.onClose())}>
              {next !== null ? '다음' : '마치기'}
              {next !== null && <ChevronRight size={16} />}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

function NameField(props: {
  label: string
  placeholder: string
  value: string
  chips: string[]
  handle: RefObject<DraftHandle | null>
  onCommit: (v: string) => void
}): ReactNode {
  const [all, setAll] = useState(false)
  const list = all ? props.chips : props.chips.slice(0, 12)
  return (
    <Field label={props.label}>
      <DraftInput label={props.label} value={props.value} placeholder={props.placeholder} onCommit={props.onCommit} handle={props.handle} />
      {props.chips.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label={`${props.label} 고르기`}>
          {list.map((c) => (
            <Chip key={c} on={c === props.value} onClick={() => props.handle.current?.replace(c)} label={`${props.label} ${c}`} className="h-10">
              {c}
            </Chip>
          ))}
          {!all && props.chips.length > 12 && (
            <Chip on={false} onClick={() => setAll(true)} className="h-10">
              {props.chips.length - 12}개 더
            </Chip>
          )}
        </div>
      )}
    </Field>
  )
}

// ── 히스토리에서 고르기 ──────────────────────────────────────────────────────

const PAGE = 60

export function HistoryPickSheet(props: { project: Project; onClose: () => void }): ReactNode {
  const p = props.project
  const inProject = useMemo(() => new Set(projectPicks(p).map((x) => x.id)), [p])
  const scenes = useScenes((s) => s.scenes)
  const [items, setItems] = useState<db.HistoryMeta[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState('')
  /** 거르기 — 검색어(찾기를 누른 것)·즐겨찾기·오늘·씬 */
  const [filter, setFilter] = useState<PickFilter>(NO_PICK_FILTER)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  /** 마지막으로 누른 칸 — 꾹 누르면 여기서부터 그 칸까지 */
  const anchor = useRef<number | null>(null)
  /** 고른 그림의 meta — 거르기를 바꿔 목록에서 사라져도 넣을 수 있게 (모두 선택으로 고른 읽지 않은 그림은 넣을 때 읽는다) */
  const pickedMetas = useRef(new Map<number, db.HistoryMeta>())
  /** 늦게 끝난 이전 조회는 버린다 */
  const seq = useRef(0)

  const load = async (reset: boolean, f = filter): Promise<void> => {
    const my = ++seq.current
    setLoading(true)
    try {
      const { history } = await getStorage()
      const last = reset ? undefined : items[items.length - 1]?.id
      const list = await history.list(pickHistoryQuery(f), PAGE, last)
      if (my !== seq.current) return
      setMore(list.length === PAGE)
      setItems((old) => (reset ? list : [...old, ...list]))
    } catch (e) {
      toast(`히스토리를 읽지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      if (my === seq.current) setLoading(false)
    }
  }
  useEffect(() => {
    void load(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const refilter = (f: PickFilter): void => {
    setFilter(f)
    void load(true, f)
  }

  const toggle = (id: number): void => {
    const m = items.find((x) => x.id === id)
    if (m) pickedMetas.current.set(id, m)
    anchor.current = id
    setPicked((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }
  /** 마지막으로 누른 칸부터 이 칸까지 (목록 순서대로, 이미 넣은 그림은 빼고) */
  const selectRange = (id: number): void => {
    const to = items.findIndex((m) => m.id === id)
    const from = anchor.current === null ? -1 : items.findIndex((m) => m.id === anchor.current)
    if (to < 0) return
    if (from < 0) return toggle(id)
    const n = new Set(picked)
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
      const m = items[i]
      if (inProject.has(m.id)) continue
      pickedMetas.current.set(m.id, m)
      n.add(m.id)
    }
    anchor.current = id
    haptic()
    setPicked(n)
  }
  /** 지금 거르기에 맞는 것 전부 (읽어 둔 페이지 밖까지, 이미 넣은 그림은 빼고) */
  const selectAll = async (): Promise<void> => {
    setBusy(true)
    try {
      const { history } = await getStorage()
      const ids = (await history.ids(pickHistoryQuery(filter))).filter((id) => !inProject.has(id))
      for (const m of items) if (!inProject.has(m.id)) pickedMetas.current.set(m.id, m)
      setPicked((s) => new Set([...s, ...ids]))
    } catch (e) {
      toast(`모두 고르지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      setBusy(false)
    }
  }

  const add = async (): Promise<void> => {
    setBusy(true)
    try {
      // 모두 선택으로 고른 읽지 않은 그림은 여기서 읽는다 (수천 장이어도 한꺼번에 읽지 않게)
      const missing = [...picked].filter((id) => !pickedMetas.current.has(id))
      for (let i = 0; i < missing.length; i += 200) {
        for (const m of await db.getMetas(missing.slice(i, i + 200))) pickedMetas.current.set(m.id, m)
      }
      const chosen = [...picked].sort((a, b) => b - a).flatMap((id) => {
        const m = pickedMetas.current.get(id)
        return m ? [m] : []
      })
      const r = useProjects.getState().addPicks(p.id, chosen.map((m) => pickFromMeta(m)))
      toast(`히스토리: ${describeAdded(r)}`)
      props.onClose()
    } catch (e) {
      toast(`넣지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      setBusy(false)
    }
  }

  const filtered = !!filter.search || filter.fav || filter.today || filter.sceneId !== null
  return (
    <Sheet
      title="히스토리에서 넣기"
      onClose={props.onClose}
      actions={
        <IconButton label="조건에 맞는 것 모두 선택" disabled={busy || loading || !items.length} onClick={() => void selectAll()}>
          <CheckSquare size={18} />
        </IconButton>
      }
      footer={
        <>
          {picked.size > 0 && (
            <Button variant="ghost" onClick={() => setPicked(new Set())}>
              선택 해제
            </Button>
          )}
          <Button variant="primary" className="flex-1" disabled={!picked.size || busy} onClick={() => void add()}>
            {busy && picked.size ? '넣는 중…' : picked.size ? `${picked.size}장 넣기` : '그림을 고르세요'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            refilter({ ...filter, search: query.trim() || null })
          }}
        >
          <TextInput label="프롬프트로 찾기" value={query} onChange={setQuery} placeholder="프롬프트로 찾기 (쉼표로 여러 개)" />
          <button type="submit" aria-label="찾기" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-raised">
            <Search size={18} />
          </button>
        </form>
        <div className="scroll-thin -mx-3 flex items-center gap-1.5 overflow-x-auto px-3" role="group" aria-label="거르기">
          <Chip on={filter.fav} onClick={() => refilter({ ...filter, fav: !filter.fav })} label="즐겨찾기만 보기" className="h-10">
            ★ 즐겨찾기만
          </Chip>
          <Chip on={filter.today} onClick={() => refilter({ ...filter, today: !filter.today })} label="오늘 만든 것만 보기" className="h-10">
            오늘 만든 것
          </Chip>
          {scenes.length > 0 && (
            <Select<string>
              label="씬"
              className="min-w-28 flex-1"
              value={filter.sceneId === null ? '' : String(filter.sceneId)}
              options={[{ value: '', label: '모든 씬' }, ...scenes.map((x) => ({ value: String(x.id), label: `씬: ${x.name}` }))]}
              onChange={(v) => refilter({ ...filter, sceneId: v ? Number(v) : null })}
            />
          )}
        </div>
        <p className="text-[11px] text-dim">
          눌러서 고르고, 꾹 누르면 마지막으로 누른 칸부터 거기까지 고릅니다. ☑는 조건에 맞는 것 전부. 이미 넣은 그림은 다시 넣지 않고, 원본은 가리키기만 합니다.
        </p>
        {items.length === 0 && !loading ? (
          <Empty>{filter.search ? '찾는 그림이 없습니다' : filtered ? '조건에 맞는 그림이 없습니다' : '히스토리가 비어 있습니다'}</Empty>
        ) : (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="히스토리 그림">
            {items.map((m) => (
              <li key={m.id}>
                <HistoryPickCell meta={m} on={picked.has(m.id)} have={inProject.has(m.id)} onPress={toggle} onHold={selectRange} />
              </li>
            ))}
          </ul>
        )}
        {more && (
          <Button variant="ghost" className="w-full" disabled={loading} onClick={() => void load(false)}>
            {loading ? '읽는 중…' : '더 보기'}
          </Button>
        )}
      </div>
    </Sheet>
  )
}

function HistoryPickCell(props: { meta: db.HistoryMeta; on: boolean; have: boolean; onPress: (id: number) => void; onHold: (id: number) => void }): ReactNode {
  const m = props.meta
  const press = useLongPress(() => !props.have && props.onHold(m.id))
  return (
    <button
      type="button"
      aria-pressed={props.on}
      aria-label={`히스토리 그림 ${m.id}${props.have ? ' (이미 넣음)' : ''}`}
      disabled={props.have}
      onClick={() => props.onPress(m.id)}
      {...press}
      className={cx('no-callout relative block w-full overflow-hidden rounded-lg border-2', props.on ? 'border-accent' : 'border-transparent')}
    >
      <Thumb meta={m} className={cx('aspect-[2/3] w-full', props.have && 'opacity-40')} />
      {props.on && (
        <span className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-accent text-accent-fg">
          <Check size={14} />
        </span>
      )}
      {props.have && <span className="absolute inset-x-0 bottom-0 bg-black/60 py-0.5 text-center text-[10px] text-white">이미 넣음</span>}
    </button>
  )
}

// ── 내보내기 ─────────────────────────────────────────────────────────────────

export function SortExportView(props: { project: Project }): ReactNode {
  const p = props.project
  // 저장할 곳은 프로젝트에 적어 둔다 (앱을 다시 열어도 그대로)
  const target = projectExportTarget(p, exportTargets().map((o) => o.value))
  const setTarget = (t: ExportTarget): void => useProjects.getState().patch(p.id, { exportTarget: t })
  const [existing, setExisting] = useState<string[]>([])
  const [showAll, setShowAll] = useState(false)
  const [presetSheet, setPresetSheet] = useState(false)
  /** 이름이 바뀐 그림의 지난 갤러리 파일을 지울지 (기본 남김) */
  const [removePrevious, setRemovePrevious] = useKept(`project:${p.id}:sort-remove-previous`, false)
  const presets = useProjects((s) => s.presets)
  const preset = sortExportPreset(p, presets)
  const running = useExportRun((s) => s.running)
  const summary = useExportRun((s) => s.summaries[p.id] ?? null)
  const progress = running?.projectId === p.id ? running.progress : null
  const folder = sortFolderName(p)
  const plan = useMemo(() => planSortExport(p, { existing, ...sortExportExt(p, presets) }), [p, existing, presets])
  const notice = clashNotice(plan)
  const moved = target === 'gallery' ? plan.entries.filter((e) => e.previous).length : 0
  const scrollRef = useKeptScroll(`project:${p.id}:sort-export`)

  useEffect(() => {
    let live = true
    void existingPaths(target).then((list) => live && setExisting(list))
    return () => {
      live = false
    }
  }, [target, summary])

  const run = (): void => {
    if (notice && !window.confirm(`${notice}\n\n이대로 내보낼까요?`)) return
    void startExportRun(p, plan.entries.length, (o) => runSortExport(p, { target, folder, removePrevious: moved > 0 && removePrevious }, o))
  }

  const targetSwitch = <Segmented<ExportTarget> label="저장할 곳" value={target} onChange={setTarget} options={exportTargets()} />
  if (target === 'r2') {
    // R2 올리기의 변환 프리셋(convertPresetId)은 갤러리·ZIP의 것과 따로
    return (
      <>
        <R2ExportPane project={p} header={targetSwitch} onPresets={() => setPresetSheet(true)} />
        {presetSheet && (
          <PresetManager
            project={p}
            onSaved={(id) => useProjects.getState().patch(p.id, { convertPresetId: id })}
            useLabel="저장하고 R2 올리기에 쓰기"
            onClose={() => setPresetSheet(false)}
          />
        )}
      </>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 p-3">
          {summary && <SummaryCard summary={summary} />}
          <Section title="저장할 곳">
            <div className="flex flex-col gap-2 pb-2">
              <Field label="폴더 이름" hint="비우면 프로젝트 이름. 파일 이름에 쓸 수 없는 글자는 _로 바꿉니다">
                <DraftInput label="폴더 이름" value={p.sortFolder ?? ''} placeholder={p.name} onCommit={(v) => useProjects.getState().patch(p.id, { sortFolder: v.trim() || undefined })} />
              </Field>
              {targetSwitch}
              <p className="break-all text-[11px] text-dim">
                {target === 'gallery' ? `Pictures/NAIP/${folder}/ 에 저장합니다.` : `${folder}.zip 안의 ${folder}/ 폴더에 담습니다.`}{' '}
                {preset
                  ? `"${preset.name}" 프리셋으로 바꿉니다 (메타데이터는 남지 않음).`
                  : p.exportStripMeta
                    ? '모두 메타데이터를 지운 PNG로 다시 만듭니다.'
                    : '원본 형식 그대로 저장합니다 (PNG는 메타데이터 유지).'}
              </p>
            </div>
          </Section>
          <Section title="변환">
            <div className="flex flex-col gap-2 pb-2">
              <div className="flex gap-2">
                <Select
                  label="변환 프리셋"
                  className="min-w-0 flex-1"
                  value={preset ? preset.id : ''}
                  options={[{ value: '', label: '변환 안 함 (원본 형식)' }, ...presets.map((x) => ({ value: x.id, label: `${x.name} — ${describePreset(x)}` }))]}
                  onChange={(id) => useProjects.getState().patch(p.id, { sortExportPresetId: id || null })}
                />
                <Button variant="default" className="shrink-0 px-3" onClick={() => setPresetSheet(true)}>
                  프리셋 관리
                </Button>
              </div>
              <p className="text-[11px] text-dim">갤러리·ZIP에만 씁니다. R2로 올릴 때의 변환은 R2에서 따로 고릅니다.</p>
              {!preset ? (
                <Row label="NAI 메타데이터 지우기" hint="PNG의 프롬프트 기록과 알파 채널 숨은 정보를 지운 PNG로 (원본은 그대로)">
                  <Toggle
                    label="NAI 메타데이터 지우기"
                    checked={!!p.exportStripMeta}
                    onChange={(on) => useProjects.getState().patch(p.id, { exportStripMeta: on })}
                  />
                </Row>
              ) : preset.maxBytes ? (
                <p className="text-[11px] text-dim">최대 용량은 최선 노력 목표입니다 — 품질 하한까지 낮춰도 넘으면 가장 작은 결과를 쓰고 경고합니다.</p>
              ) : null}
            </div>
          </Section>
          <Section title={`미리보기 ${plan.entries.length}장`}>
            <div className="flex flex-col gap-1.5 pb-2">
              {notice && (
                <p className="flex gap-1.5 text-xs text-tag-meta">
                  <AlertTriangle size={14} className="shrink-0" />
                  {notice}
                </p>
              )}
              {moved > 0 && (
                <Row label="지난 파일 지우기" hint={`이름·형식이 바뀐 ${moved}장의 지난번 파일(이 앱이 쓴 것)을 새 파일을 쓴 뒤 지웁니다. 끄면 갤러리에 남습니다`}>
                  <Toggle label="지난 파일 지우기" checked={removePrevious} onChange={setRemovePrevious} />
                </Row>
              )}
              {(plan.skipped.missing > 0 || plan.skipped.unreviewed > 0 || plan.skipped.dropped > 0) && (
                <p className={cx('text-xs', plan.skipped.missing ? 'text-danger' : 'text-dim')}>
                  빠지는 그림:{' '}
                  {[
                    plan.skipped.missing ? `이름 빠짐 ${plan.skipped.missing}` : '',
                    plan.skipped.unreviewed ? `미선별 ${plan.skipped.unreviewed}` : '',
                    plan.skipped.dropped ? `뺌 ${plan.skipped.dropped}` : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
              {plan.entries.length === 0 ? (
                <Empty>내보낼 그림이 없습니다. 선별에서 남김으로 고르고 캐릭터 이름·상황을 적어 주세요</Empty>
              ) : (
                <ul className="flex flex-col gap-1" aria-label="경로 미리보기">
                  {(showAll ? plan.entries : plan.entries.slice(0, 30)).map((e) => (
                    <li key={e.pick.id} className="rounded-md bg-field px-2.5 py-1.5">
                      <div className="break-all font-mono text-[12px]">{e.path}</div>
                      {(e.renamed || e.convert || e.own || (moved > 0 && e.previous)) && (
                        <div className="flex flex-wrap gap-x-2 text-[11px]">
                          {e.renamed && <span className="text-tag-meta">번호 붙임</span>}
                          {e.own && <span className="text-accent">지난 파일 새로 씀</span>}
                          {moved > 0 && e.previous && (
                            <span className="break-all text-tag-meta">
                              {stem(e.previous) === stem(e.path) ? '형식 바뀜' : '이름 바뀜'} · 지난 파일 {e.previous.slice(e.previous.lastIndexOf('/') + 1)}{' '}
                              {removePrevious ? '지움' : '남음'}
                            </span>
                          )}
                          {e.convert && <span className="text-dim">{EXT_LABEL[e.ext] ?? e.ext.toUpperCase()}로 바꿈</span>}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {!showAll && plan.entries.length > 30 && (
                <Button variant="ghost" className="w-full" onClick={() => setShowAll(true)}>
                  {plan.entries.length - 30}개 더 보기
                </Button>
              )}
            </div>
          </Section>
        </div>
      </div>
      <div className="shrink-0 border-t border-line bg-panel p-3">
        {progress ? (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-xs" aria-live="polite">
                {progress.done}/{progress.total} · {progress.label}
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised">
                <div className="h-full bg-accent transition-[width]" style={{ width: `${progress.total ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
            </div>
            <Button variant="danger" onClick={() => running?.controller.abort()}>
              취소
            </Button>
          </div>
        ) : (
          <Button variant="primary" className="w-full" disabled={!plan.entries.length || !!running} onClick={run}>
            <FileDown size={16} />
            {running
              ? `"${running.projectName}" 내보내는 중 (${running.progress.done}/${running.progress.total})`
              : plan.entries.length
                ? `${plan.entries.length}장 내보내기`
                : '내보낼 그림이 없습니다'}
          </Button>
        )}
      </div>
      {presetSheet && (
        <PresetManager
          project={p}
          onSaved={(id) => useProjects.getState().patch(p.id, { sortExportPresetId: id })}
          useLabel="저장하고 갤러리·ZIP에 쓰기"
          onClose={() => setPresetSheet(false)}
        />
      )}
    </div>
  )
}
