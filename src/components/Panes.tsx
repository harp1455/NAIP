import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, CheckSquare, Copy, Download, FolderKanban, FolderPlus, Minimize2, Search, Share2, Star, Trash2, X } from 'lucide-react'
import * as db from '../lib/db'
import type { HistoryMeta } from '../lib/db'
import { checkerStyle, hasAlphaBackground } from '../lib/alpha'
import { useLongPress } from '../lib/longpress'
import { haptic, isNative } from '../lib/native'
import { quickSaveOrOpen, useQuickSaveReady } from '../lib/save'
import { copyImage, shareHistoryImages } from '../lib/share'
import { SCROLL_FADE, useScrollFade } from '../lib/scrollFade'
import { cx } from '../lib/util'
import { anchorShift, usePinchGrid } from '../lib/pinchGrid'
import { colsLimit, gridShape, useScrollReset, useVirtualGrid } from '../lib/virtual'
import { useGeneration } from '../stores/generation'
import { useScenes } from '../stores/scenes'
import { useSaver } from '../stores/saver'
import { allFavorite, imageUrl, shouldAskUnfav, toggleFavNoted, unfavQuestion, useHistory, type PruneRisk } from '../stores/history'
import { useSettings } from '../stores/settings'
import { toast } from '../stores/toast'
import { Button, Empty, IconButton } from './ui'
import { AddToProjectSheet } from './project/AddToProjectSheet'
import { useDeleteImages } from './DeleteImagesDialog'
import { ZoomImage, type ZoomHandle } from './ZoomImage'
import { projectImageIdSet } from '../project/imageUse'
import { useProjects } from '../project/store'

/** 한 번에 공유하는 장수 한도 — 공유 창으로 너무 많이 넘기면 받는 앱이 멈춘다 */
const SHARE_MAX = 100

/** 히스토리 격자 — 폭에 맞춘 기본 칸(104px 이상), 두 손가락으로 오므려 늘릴 수 있는 열 수 */
const HISTORY_GRID = { min: 104, gap: 6 }
const HISTORY_MAX_COLS = 8
/** 칸이 이보다 작으면 표시를 아이콘만, 더 작으면(TINY) 종류 표시는 뺀다 (px) */
const COMPACT_CELL = 100
const TINY_CELL = 56
/** 기본보다 크게 벌렸고 칸이 화면 픽셀로 이보다 크면 썸네일(긴 변 320px) 대신 원본을 띄운다 */
const SHARP_CELL_PX = 360
/** 스크롤을 멈추고 이만큼 지나면 원본을 읽기 시작한다 (빠르게 넘길 때 원본을 줄줄이 읽지 않게) */
const SCROLL_IDLE_MS = 150

/**
 * 칸에 띄울 원본 주소. 휴대폰은 파일 주소라 가볍고, 브라우저는 칸마다 주소를 만들어 칸이 빠질 때 놓는다
 * (저장소가 기억해 두는 주소에 원본이 줄줄이 쌓이지 않게)
 */
async function cellOriginal(id: number, mime: string): Promise<{ url: string; release: () => void } | null> {
  if (isNative) {
    const url = await imageUrl(id, mime)
    return url ? { url, release: () => {} } : null
  }
  const blob = await db.getBlob(id, mime)
  if (!blob) return null
  const url = URL.createObjectURL(blob)
  return { url, release: () => URL.revokeObjectURL(url) }
}

const OVERLAY_BUTTON =
  'no-callout flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white active:bg-black/80 disabled:opacity-50'

/** 결과 화면이 고른 지난 그림을 붙잡고 있다 (PreviewPane) — 그동안 나온 새 그림은 보지 않았다 (useMarkSeenWhile에 넘긴다) */
export function usePickHeld(): boolean {
  const pinned = useGeneration((g) => g.pinned)
  const latestId = useGeneration((g) => g.latestId)
  return useHistory((h) => pinned && h.recent.some((m) => m.id === latestId))
}

/**
 * 결과 탭: 가장 최근 결과를 크게 + 최근 결과 스트립.
 * 히스토리 탭의 필터(씬·즐겨찾기·검색·미저장)와 상관없이 최근 목록을 쓴다 — 방금 만든 그림이 늘 보이게.
 * 그림은 두 손가락으로 벌려 그 자리에서 확대하고(확대 중에는 한 손가락으로 이동), 오므리면 원래 크기로 —
 * 확대하는 동안에는 새 그림이 나와도 넘기지 않는다 (지난 그림을 고른 것처럼 붙잡고 "새 그림 N장 · 최신 보기")
 */
export function PreviewPane(): ReactNode {
  const { recent, total, view, recentHasMore, loadMoreRecent } = useHistory()
  const { latestId, setLatest, running, phase, preview, pinned, newSincePin } = useGeneration()
  const picked = recent.find((m) => m.id === latestId)
  const meta = picked ?? recent[0]
  /** 지난 그림을 골라 보는 중 — 새 그림이 나와도 넘기지 않고, 생성 중 미리보기로 가리지 않는다 */
  const holding = pinned && !!picked
  /** 생성 중 미리보기를 닫고 완성 그림을 본다 (미리보기 표시를 누르면 다시) */
  const [streamHidden, setStreamHidden] = useState(false)
  const index = meta ? recent.findIndex((m) => m.id === meta.id) : -1
  /** undefined = 읽는 중, null = 원본 파일이 없다 */
  const [url, setUrl] = useState<string | null | undefined>(undefined)
  /** 원본 주소는 있는데 그림을 읽지 못했다 (휴대폰에서 원본 파일이 없는 기록) */
  const [broken, setBroken] = useState(false)
  const [saving, setSaving] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  const quickReady = useQuickSaveReady()
  /** 그림을 두 손가락으로 확대해 보는 중 */
  const [zoomed, setZoomed] = useState(false)
  const zoomedNow = useRef(false)
  const zoomBox = useRef<ZoomHandle>(null)
  /** 확대하면서 붙잡은 그림 id — 확대를 풀면 (그동안 새 그림이 없었으면) 다시 가장 새 그림을 따라간다 */
  const zoomHeld = useRef<number | null>(null)
  const onZoomChange = (z: boolean): void => {
    if (z === zoomedNow.current) return
    zoomedNow.current = z
    setZoomed(z)
    const g = useGeneration.getState()
    if (z) {
      if (meta && !g.pinned) {
        g.setLatest(meta.id, true)
        zoomHeld.current = meta.id
      }
      return
    }
    const id = zoomHeld.current
    zoomHeld.current = null
    // 확대하는 동안 새 그림이 나왔으면 붙잡은 채 둔다 ("새 그림 N장 · 최신 보기"로 넘어간다)
    if (id !== null && g.pinned && g.latestId === id && g.newSincePin === 0) g.setLatest(id, false)
  }
  // 좌우로 밀어 이전·다음 결과 (왼쪽으로 밀면 더 이전에 만든 그림) — 확대하지 않았을 때만 (ZoomImage)
  const swipe = (dir: 1 | -1): void => {
    const next = recent[index + dir]
    if (next) setLatest(next.id, index + dir > 0)
  }
  // 꾹 누르면 저장 설정(저장 시트)을 연다
  const savePress = useLongPress(() => meta && void quickSaveOrOpen(meta, true))

  useEffect(() => {
    setUrl(undefined)
    setBroken(false)
    // 다른 그림으로 바뀌면 확대는 처음부터 (ZoomImage는 key로 새로 그린다)
    zoomedNow.current = false
    zoomHeld.current = null
    setZoomed(false)
    if (!meta) return
    let live = true
    void imageUrl(meta.id, meta.mime).then((u) => live && setUrl(u))
    return () => {
      live = false
    }
  }, [meta?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 목록 끝 근처까지 넘겨 보면 다음 페이지를 읽어 둔다
  useEffect(() => {
    if (index >= 0 && index >= recent.length - 3 && recentHasMore) void loadMoreRecent()
  }, [index, recent.length, recentHasMore, loadMoreRecent])

  // 생성 중 스트리밍 미리보기가 있으면 그것을 크게 보여 준다 (완성되면 결과로 바뀐다) — 지난 그림을 골라 보는 중이거나
  // 미리보기를 닫았으면 고른 그림을 그대로 두고, 위의 작은 표시로만 진행을 보인다
  const streaming = running && preview ? preview : null
  const streamFrame = streaming && !(meta && (holding || streamHidden)) ? streaming : null

  if (!meta && !streamFrame) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
        <p className="text-lg font-semibold">{running ? '생성하고 있어요' : '아직 결과가 없어요'}</p>
        <p className="text-sm text-dim">생성된 이미지가 여기에 표시됩니다</p>
      </div>
    )
  }
  const shown = url && !broken ? url : null
  const missing = url === null || broken
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative min-h-0 flex-1 bg-black/40">
        {streamFrame && (
          <div className="absolute inset-0 z-10 bg-black/60" aria-live="polite">
            {streamFrame.url ? (
              <img
                src={streamFrame.url}
                alt="생성 중 미리보기"
                className="absolute inset-0 h-full w-full object-contain"
              />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-sm text-dim">그리는 중…</div>
            )}
            <div className="absolute inset-x-3 bottom-3 rounded-full bg-black/60 p-1">
              <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-200"
                  style={{ width: `${Math.round((streamFrame.step / Math.max(1, streamFrame.total)) * 100)}%` }}
                />
              </div>
            </div>
            <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2.5 py-1 text-[11px] text-accent">
              미리보기 · {streamFrame.step}/{streamFrame.total}단계
            </span>
            {meta && (
              <button
                type="button"
                onClick={() => setStreamHidden(true)}
                className="absolute right-2 top-2 h-10 rounded-full bg-black/60 px-3 text-xs text-white active:bg-black/80"
              >
                완성 그림 보기
              </button>
            )}
          </div>
        )}
        {meta && (
          <ZoomImage
            key={meta.id}
            ref={zoomBox}
            src={shown ?? meta.thumb}
            alt={`생성 이미지 seed ${meta.seed}`}
            label="이미지 크게 보기 (두 손가락으로 확대, 꾹 누르면 복사)"
            onTap={() => view(meta.id, 'recent')}
            onSwipe={swipe}
            onZoomChange={onZoomChange}
            onLongPress={() => void copyImage(meta, { haptic: true })}
            onError={() => shown && setBroken(true)}
            imgStyle={shown && hasAlphaBackground(meta) ? checkerStyle(meta.width, meta.height) : undefined}
            imgClassName={url === undefined ? 'blur-sm' : undefined}
          />
        )}
        {meta && zoomed && !streamFrame && (
          <button
            type="button"
            onClick={() => zoomBox.current?.reset()}
            className="absolute right-2 top-2 flex h-10 items-center gap-1.5 rounded-full bg-black/60 px-3 text-xs text-white active:bg-black/80"
          >
            <Minimize2 size={14} />
            원래 크기로
          </button>
        )}
        {meta && !streamFrame && (total > 1 || missing) && (
          <div className="pointer-events-none absolute bottom-2 left-2 right-14 flex items-end gap-1.5">
            {total > 1 && (
              <span className="shrink-0 rounded-full bg-black/60 px-2 py-0.5 font-mono text-[11px] text-white">
                {index + 1}/{Math.max(total, recent.length)}
              </span>
            )}
            {holding && newSincePin > 0 && recent[0] && (
              <button
                type="button"
                onClick={() => setLatest(recent[0].id)}
                className="pointer-events-auto h-8 shrink-0 rounded-full bg-accent px-3 text-xs font-semibold text-accent-fg active:brightness-90"
              >
                새 그림 {newSincePin}장 · 최신 보기
              </button>
            )}
            {missing && (
              <span className="ml-auto min-w-0 truncate rounded-full bg-black/70 px-2.5 py-0.5 text-[11px] text-dim">
                원본 파일이 없어 썸네일만 보입니다
              </span>
            )}
          </div>
        )}
        {running && phase === 'generating' && !streamFrame && (
          streaming ? (
            // 닫아 둔 미리보기 — 누르면 다시 크게 (지난 그림을 보던 중이면 가장 새 그림으로 돌아간다)
            <button
              type="button"
              onClick={() => {
                setStreamHidden(false)
                if (holding && recent[0]) setLatest(recent[0].id)
              }}
              className="absolute left-2 top-2 h-8 rounded-full bg-black/70 px-2.5 text-[11px] text-accent active:bg-black/80"
            >
              미리보기 · {streaming.step}/{streaming.total}단계
            </button>
          ) : (
            <span className="pointer-events-none absolute left-2 top-2 rounded-full bg-black/70 px-2.5 py-1 text-[11px] text-accent">
              다음 장 생성 중…
            </span>
          )
        )}
        {/* 단추는 오른쪽 아래 끝에 세로로 — 위에 가로로 두면 세로 그림의 머리·머리장식을 가렸다 (★·저장이 손에 가까운 아래) */}
        {meta && !streamFrame && (
        <div className="absolute bottom-2 right-2 flex flex-col-reverse gap-1.5" data-testid="result-actions">
          <button
            type="button"
            aria-label={meta.fav ? '즐겨찾기에서 빼기' : '즐겨찾기에 넣기'}
            aria-pressed={!!meta.fav}
            title="즐겨찾기"
            onClick={() => void toggleFavNoted(meta.id, (text, error) => toast(text, error))}
            className={OVERLAY_BUTTON}
          >
            <Star size={18} className={meta.fav ? 'fill-accent text-accent' : ''} />
          </button>
          {/* 지난 저장 설정으로 바로 저장 (처음·이미 저장한 장은 저장 시트). 꾹 누르면 늘 저장 시트 */}
          <button
            type="button"
            aria-label={meta.saved ? '다시 저장' : quickReady ? '바로 저장 (꾹 누르면 저장 설정)' : '저장'}
            title={meta.saved ? '다시 저장' : quickReady ? '바로 저장' : '저장'}
            disabled={saving}
            onClick={() => {
              setSaving(true)
              void quickSaveOrOpen(meta).finally(() => setSaving(false))
            }}
            {...savePress}
            className={OVERLAY_BUTTON}
          >
            <Download size={18} className={meta.saved ? 'text-ok' : ''} />
          </button>
          <button
            type="button"
            aria-label="클립보드에 복사"
            title="클립보드에 복사"
            onClick={() => void copyImage(meta)}
            className={OVERLAY_BUTTON}
          >
            <Copy size={18} />
          </button>
          <button
            type="button"
            aria-label="공유"
            title="공유"
            onClick={() => void shareHistoryImages([meta])}
            className={OVERLAY_BUTTON}
          >
            <Share2 size={18} />
          </button>
          <button
            type="button"
            aria-label="프로젝트에 넣기"
            title="프로젝트에 넣기"
            onClick={() => setProjectOpen(true)}
            className={OVERLAY_BUTTON}
          >
            <FolderPlus size={18} />
          </button>
        </div>
        )}
      </div>
      <ul className="scroll-thin flex shrink-0 gap-1.5 overflow-x-auto border-t border-line p-2">
        {recent.slice(0, 30).map((m) => (
          <li key={m.id} className="shrink-0">
            <StripThumb meta={m} active={m.id === meta?.id} onPick={() => setLatest(m.id, m.id !== recent[0]?.id)} />
          </li>
        ))}
      </ul>
      {projectOpen && meta && <AddToProjectSheet ids={[meta.id]} metas={[meta]} onClose={() => setProjectOpen(false)} />}
    </div>
  )
}

function StripThumb(props: { meta: HistoryMeta; active: boolean; onPick: () => void }): ReactNode {
  const press = useLongPress(() => void copyImage(props.meta, { haptic: true }))
  return (
    <button
      type="button"
      aria-label={`seed ${props.meta.seed} 미리보기 (꾹 누르면 복사)`}
      onClick={props.onPick}
      {...press}
      className={cx(
        'no-callout relative block h-16 w-16 overflow-hidden rounded-md border-2',
        props.active ? 'border-accent' : 'border-transparent'
      )}
    >
      {props.meta.thumb ? (
        <img src={props.meta.thumb} alt="" loading="lazy" draggable={false} className="h-full w-full object-cover" />
      ) : (
        <span className="block h-full w-full bg-raised" />
      )}
      {props.meta.fav && <Star size={12} className="absolute right-0.5 top-0.5 fill-accent text-accent drop-shadow" />}
    </button>
  )
}

/**
 * 히스토리 칸 하나 — 누르면 크게 보기(선택 중이면 선택), 꾹 누르면 클립보드에 복사(선택 중이면 여기까지 선택).
 * 스크롤할 때 목록이 프레임마다 다시 그려지므로, 바뀐 것이 없는 칸은 다시 그리지 않는다
 */
const HistoryThumb = memo(function HistoryThumb(props: {
  meta: HistoryMeta
  selecting: boolean
  selected: boolean
  /** 프로젝트에 든 그림 — 지우면 프로젝트에서도 빠진다 */
  inProject: boolean
  /** 칸 크기에 따른 표시 — full = 글자까지, icon = 아이콘만, min = 종류 표시도 빼고 */
  badges: 'full' | 'icon' | 'min'
  /** 칸이 크다 — 원본을 띄워 또렷하게 (썸네일은 원본이 뜰 때까지) */
  sharp: boolean
  /** 원본을 새로 읽어도 되는지 (스크롤을 멈췄다) — 이미 띄운 원본은 스크롤 중에도 둔다 */
  idle: boolean
  onPress: (id: number) => void
  onHold: (meta: HistoryMeta) => void
}): ReactNode {
  const m = props.meta
  const on = props.selected
  const press = useLongPress(() => props.onHold(m))
  // 썸네일 파일이 없으면 원본으로 다시 만든다 (한 장에 한 번)
  useEffect(() => {
    if (!m.thumb) void useHistory.getState().repairThumb(m.id)
  }, [m.id, m.thumb])
  const [full, setFull] = useState<{ id: number; url: string; ready: boolean } | null>(null)
  const wantFull = props.sharp && (props.idle || full !== null)
  useEffect(() => {
    if (!wantFull) return
    let live = true
    let release = (): void => {}
    void cellOriginal(m.id, m.mime).then(
      (r) => {
        if (!r) return
        if (!live) return r.release()
        release = r.release
        setFull({ id: m.id, url: r.url, ready: false })
      },
      () => {}
    )
    return () => {
      live = false
      release()
      setFull(null)
    }
  }, [wantFull, m.id, m.mime])
  const original = props.sharp && full?.id === m.id ? full : null
  const compact = props.badges !== 'full'
  return (
    <button
      type="button"
      aria-label={`seed ${m.seed}${m.saved ? ' 저장됨' : ''}`}
      aria-pressed={props.selecting ? on : undefined}
      onClick={() => props.onPress(m.id)}
      {...press}
      className={cx(
        'no-callout relative block aspect-square w-full overflow-hidden rounded-md border-2',
        on ? 'border-accent' : 'border-transparent'
      )}
    >
      {m.thumb ? (
        <img
          src={m.thumb}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => void useHistory.getState().repairThumb(m.id)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span className="block h-full w-full bg-raised" />
      )}
      {original && (
        <img
          src={original.url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          data-original=""
          onLoad={() => setFull((f) => (f && f.url === original.url ? { ...f, ready: true } : f))}
          onError={() => setFull(null)}
          className={cx('absolute inset-0 h-full w-full object-cover', original.ready ? 'opacity-100' : 'opacity-0')}
        />
      )}
      {props.inProject && (
        <span
          title="프로젝트에 든 그림"
          className={cx(
            'absolute flex items-center justify-center rounded-full bg-black/70 text-accent',
            compact ? 'left-0.5 top-0.5 h-4 w-4' : 'left-1 top-1 h-5 w-5'
          )}
        >
          <FolderKanban size={compact ? 9 : 11} />
        </span>
      )}
      {m.kind !== 't2i' && props.badges !== 'min' && (
        <span className={cx('absolute rounded bg-black/70 px-1', compact ? 'bottom-0.5 left-0.5 text-[9px]' : 'bottom-1 left-1 text-[10px]')}>
          {{ i2i: 'i2i', inpaint: '인페', director: '도구', upscale: '2x', t2i: '' }[m.kind]}
        </span>
      )}
      {m.saved &&
        (compact ? (
          <span
            title={`저장됨: ${m.saved}`}
            className="absolute bottom-0.5 right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-ok text-black"
          >
            <Download size={9} strokeWidth={3} />
          </span>
        ) : (
          <span
            title={`저장됨: ${m.saved}`}
            className="absolute bottom-1 right-1 flex h-5 items-center gap-0.5 rounded-full bg-ok px-1.5 text-[10px] font-semibold text-black"
          >
            <Download size={11} strokeWidth={3} />
            저장됨
          </span>
        ))}
      {m.fav && !on && (
        <Star size={compact ? 11 : 14} className={cx('absolute fill-accent text-accent drop-shadow', compact ? 'right-0.5 top-0.5' : 'right-1 top-1')} />
      )}
      {on && (
        <span
          className={cx(
            'absolute flex items-center justify-center rounded-full bg-accent text-accent-fg',
            compact ? 'right-0.5 top-0.5 h-4 w-4' : 'right-1 top-1 h-5 w-5'
          )}
        >
          <Check size={compact ? 10 : 13} strokeWidth={3} />
        </span>
      )}
    </button>
  )
})

/** 고른 순서와 상관없이 오래된 것부터 — 일괄 이름의 번호가 만든 순서를 따르게 (id는 만든 시각 순) */
function oldestFirst(ids: Iterable<number>): number[] {
  return [...ids].sort((a, b) => a - b)
}

export function HistoryPane(): ReactNode {
  const { items, total, hasMore, loadMore, view, filter, setFilter, matchCount, matchingIds, favoriteIds, setFav } = useHistory()
  const del = useDeleteImages()
  const projects = useProjects((s) => s.projects)
  const inProjects = useMemo(() => projectImageIdSet(projects), [projects])
  const searching = !!filter && 'search' in filter
  const [query, setQuery] = useState(searching ? (filter as { search: string }).search : '')
  const [searchOpen, setSearchOpen] = useState(searching)
  // 입력을 잠깐 멈추면 검색한다
  useEffect(() => {
    if (!searchOpen) return
    const t = setTimeout(() => {
      const q = query.trim()
      const current = useHistory.getState().filter
      if (!q) {
        if (current && 'search' in current) void setFilter(null)
      } else if (!(current && 'search' in current && current.search === q)) void setFilter({ search: q })
    }, 300)
    return () => clearTimeout(t)
  }, [query, searchOpen, setFilter])
  const scenes = useScenes((x) => x.scenes)
  const sceneName =
    filter && 'sceneId' in filter
      ? (scenes.find((x) => x.id === filter.sceneId)?.name ?? items[0]?.sceneName ?? '삭제된 씬')
      : null
  const [selected, setSelected] = useState<Set<number> | null>(null)
  const [projectOpen, setProjectOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  /** 선택 중 마지막으로 누른 칸 — 꾹 누르면 여기서부터 그 칸까지 고른다 */
  const anchor = useRef<number | null>(null)
  /** 즐겨찾기인 id (읽어 둔 페이지 밖까지 골랐을 때만 읽는다) */
  const [favIds, setFavIds] = useState<Set<number> | null>(null)
  /** 여러 장 즐겨찾기의 결과 (되돌리기) — 선택 줄 바로 아래에 잠깐 */
  const [notice, setNotice] = useState<{ text: string; undo?: () => void; seq: number } | null>(null)
  const showNotice = (n: { text: string; undo?: () => void }): void => setNotice((o) => ({ ...n, seq: (o?.seq ?? 0) + 1 }))
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), notice.undo ? 6000 : 2500)
    return () => clearTimeout(t)
  }, [notice])
  // 보이는 줄만 그린다 (수만 장이어도 칸 수십 개). 끝 근처까지 내려오면 다음 페이지를 읽는다
  const chipsFade = useScrollFade()
  const zoom = useSettings((s) => s.historyZoom)
  const grid = useVirtualGrid(items.length, { ...HISTORY_GRID, zoom, maxCols: HISTORY_MAX_COLS })
  useScrollReset(grid.ref, filter)
  // 두 손가락으로 벌리면 칸이 커지고(열 줄어듦) 오므리면 작아진다 — 손가락 사이에 있던 칸이 그 자리에 남게 스크롤을 옮긴다
  const listRef = useRef<HTMLUListElement | null>(null)
  const gridNow = useRef(grid)
  gridNow.current = grid
  /** 열 수를 바꾼 뒤 옮길 스크롤 자리 — 다시 그리기 전에 정해 둔다 (그린 뒤에는 짧아진 목록 끝으로 이미 당겨져 있다) */
  const pinchTarget = useRef<number | null>(null)
  const pinch = usePinchGrid(grid.ref, {
    content: listRef,
    cols: grid.cols,
    min: 1,
    max: colsLimit(grid.autoCols, HISTORY_MAX_COLS),
    sizeOf: (cols) => gridShape(grid.width, cols, HISTORY_GRID).size,
    change: (cols, focus) => {
      const g = gridNow.current
      const top = g.ref.current?.scrollTop ?? 0
      pinchTarget.current = Math.max(0, top + anchorShift(g, gridShape(g.width, cols, HISTORY_GRID), items.length, focus))
      useSettings.getState().patch({ historyZoom: cols - g.autoCols })
      haptic()
    }
  })
  useLayoutEffect(() => {
    const target = pinchTarget.current
    if (target === null) return
    pinchTarget.current = null
    const el = grid.ref.current
    if (!el) return
    el.scrollTop = target
    grid.sync()
  })
  // 원본은 기본보다 크게 벌렸을 때만(칸이 커서 썸네일이 흐릴 때), 스크롤을 멈춘 뒤에 읽는다
  const dpr = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1
  const sharp = grid.cols < grid.autoCols && grid.size * dpr > SHARP_CELL_PX
  const badges = grid.size < TINY_CELL ? 'min' : grid.size < COMPACT_CELL ? 'icon' : 'full'
  const [scrolling, setScrolling] = useState(false)
  useEffect(() => {
    const el = grid.ref.current
    if (!el || !sharp) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const onScroll = (): void => {
      setScrolling(true)
      clearTimeout(timer)
      timer = setTimeout(() => setScrolling(false), SCROLL_IDLE_MS)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      clearTimeout(timer)
      setScrolling(false)
    }
  }, [grid.ref, sharp])
  useEffect(() => {
    if (grid.nearEnd && hasMore) void loadMore()
  }, [grid.nearEnd, hasMore, loadMore, items.length])

  // 칸에 넘기는 누르기 함수는 늘 같은 것 — 그래야 칸이 다시 그려지지 않는다
  const pressRef = useRef<(id: number) => void>(() => {})
  const holdRef = useRef<(meta: HistoryMeta) => void>(() => {})
  const onPress = useCallback((id: number) => pressRef.current(id), [])
  const onHold = useCallback((meta: HistoryMeta) => holdRef.current(meta), [])
  const startSelecting = (): void => {
    anchor.current = null
    setFavIds(null)
    setSelected(new Set())
  }
  const toggle = (id: number): void => {
    const next = new Set(selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    anchor.current = id
    setSelected(next)
  }
  /** 마지막으로 누른 칸부터 이 칸까지 (목록 순서대로) 모두 고른다 */
  const selectRange = (id: number): void => {
    const to = items.findIndex((m) => m.id === id)
    const from = anchor.current === null ? -1 : items.findIndex((m) => m.id === anchor.current)
    if (to < 0) return
    if (from < 0) return toggle(id)
    const next = new Set(selected)
    for (let i = Math.min(from, to); i <= Math.max(from, to); i++) next.add(items[i].id)
    anchor.current = id
    haptic()
    setSelected(next)
  }
  // 두 손가락으로 칸 크기를 바꾸는 중·직후에는 칸을 누르거나 꾹 누른 것으로 치지 않는다
  pressRef.current = (id) => {
    if (pinch.busy()) return
    if (selected) toggle(id)
    else view(id, 'history')
  }
  holdRef.current = (meta) => {
    if (pinch.busy()) return
    if (selected) selectRange(meta.id)
    else void copyImage(meta, { haptic: true })
  }

  /** 고른 장 중 읽어 둔 것 (미리 보기용 — 나머지는 저장·공유할 때 읽는다) */
  const loadedOf = (ids: number[]): HistoryMeta[] => {
    const byId = new Map(items.map((m) => [m.id, m]))
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
  }
  const saveSelected = (): void => {
    if (!selected?.size) return
    const ids = oldestFirst(selected)
    useSaver.getState().openIds(ids, loadedOf(ids.slice(0, 100)), () => setSelected(null))
  }
  const shareSelected = async (): Promise<void> => {
    if (!selected?.size) return
    if (selected.size > SHARE_MAX) {
      toast(`공유는 한 번에 ${SHARE_MAX}장까지 됩니다 (지금 ${selected.size}장). 많이 보내려면 저장을 쓰세요`, true)
      return
    }
    const ids = oldestFirst(selected)
    const loaded = loadedOf(ids)
    await shareHistoryImages(loaded.length === ids.length ? loaded : await db.getMetas(ids))
  }
  const selectAll = async (): Promise<void> => {
    // 읽어 둔 페이지만이 아니라 지금 조건에 맞는 것 전부
    setBusy(true)
    try {
      setSelected(new Set(await matchingIds()))
    } catch (e) {
      toast(`모두 고르지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      setBusy(false)
    }
  }
  // 고른 것이 모두 즐겨찾기면 별 단추는 "빼기", 아니면 "넣기". 모두 선택으로 읽어 둔 페이지 밖까지 골랐으면
  // 그 장들의 즐겨찾기 여부는 DB에서 id만 읽어 본다 (즐겨찾기만 보는 중에 모두 선택해도 뺄 수 있게)
  const beyondLoaded = useMemo(() => {
    if (!selected?.size) return false
    let shown = 0
    for (const m of items) if (selected.has(m.id)) shown++
    return shown < selected.size
  }, [selected, items])
  useEffect(() => {
    if (!beyondLoaded || favIds) return
    let live = true
    void favoriteIds()
      .then((ids) => live && setFavIds(new Set(ids)))
      .catch((e: unknown) => {
        // 못 읽으면 넣기로 둔다 (단추가 계속 막혀 있지 않게)
        console.warn('즐겨찾기 목록을 읽지 못했습니다', e)
        if (live) setFavIds(new Set())
      })
    return () => {
      live = false
    }
  }, [beyondLoaded, favIds, favoriteIds])
  const unfav = useMemo(() => !!selected && allFavorite(selected, items, favIds), [selected, items, favIds])
  const favUnknown = beyondLoaded && !favIds
  /** 즐겨찾기를 바꾸고 결과를 선택 줄 아래에 알린다 (알림이 선택 단추들을 가리지 않게 토스트 대신) */
  const applyFav = async (ids: number[], on: boolean, undoable: boolean): Promise<void> => {
    setBusy(true)
    try {
      const changed = await setFav(ids, on)
      setFavIds(null) // 바뀐 것을 다시 읽는다
      // 되돌리기인데 덜 바뀌었으면 그 사이 지워진 장이 있는지 본다 (조용히 적게 되돌리지 않게)
      const gone =
        !undoable && changed.length < ids.length
          ? ids.length - (await db.getMetas(ids).then((m) => m.length, () => ids.length))
          : 0
      const lost = gone > 0 ? ` (${gone}장은 이미 히스토리에서 지워져 되돌리지 못했습니다)` : ''
      if (!changed.length) showNotice({ text: (on ? '이미 모두 즐겨찾기입니다' : '즐겨찾기인 그림이 없습니다') + lost })
      else
        showNotice({
          text: `${changed.length}장을 즐겨찾기${on ? '에 넣었습니다' : '에서 뺐습니다'}${lost}`,
          undo: undoable ? () => void applyFav(changed, !on, false) : undefined
        })
    } catch (e) {
      toast(`즐겨찾기를 바꾸지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      setBusy(false)
    }
  }
  /**
   * 별 단추. 빼기면 뺀 장이 보관 한도 정리로 지워질 수 있는지 먼저 보고, 그렇다면 몇 장인지 말하며 묻는다
   * (뺀 장은 되돌릴 틈 동안 정리에서 남겨 두므로 되돌리기는 모두 되살린다)
   */
  const favSelected = async (): Promise<void> => {
    if (!selected?.size) return
    const ids = [...selected]
    if (unfav) {
      const limit = useSettings.getState().historyLimit
      let risk: PruneRisk | null = { next: 0, max: 0 }
      if (limit > 0) {
        setBusy(true)
        try {
          risk = await useHistory.getState().pruneRisk(ids)
        } catch (e) {
          console.warn('보관 한도 정리 대상을 셀 수 없습니다', e)
          risk = null
        } finally {
          setBusy(false)
        }
      }
      if (shouldAskUnfav(risk) && !window.confirm(unfavQuestion(ids.length, risk, limit))) return
    }
    await applyFav(ids, !unfav, true)
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 선택 중에는 단추 7개가 붙어 서서 장수 칸을 넓힌다 — 360px에서 "3장 선택"이 "3장..."으로 잘렸다 */}
      <div className={cx('flex h-12 shrink-0 items-center border-b border-line pr-1', selected ? 'pl-2' : 'gap-1 pl-3')}>
        {selected ? (
          <>
            <span className="min-w-0 flex-1 truncate text-sm" data-testid="selected-count">
              <span className="font-mono font-semibold tabular-nums">{selected.size.toLocaleString('ko-KR')}</span>장
              <span className="max-[379px]:hidden"> 선택</span>
            </span>
            <IconButton label="모두 선택" disabled={busy} onClick={() => void selectAll()}>
              <CheckSquare size={18} />
            </IconButton>
            <IconButton
              label={unfav ? '선택한 이미지 즐겨찾기 빼기' : '선택한 이미지 즐겨찾기'}
              active={unfav}
              disabled={!selected.size || busy || favUnknown}
              onClick={() => void favSelected()}
            >
              <Star size={18} className={unfav ? 'fill-accent' : ''} />
            </IconButton>
            <IconButton label="선택한 이미지 공유" disabled={!selected.size} onClick={() => void shareSelected()}>
              <Share2 size={18} />
            </IconButton>
            <IconButton label="선택한 이미지 저장" disabled={!selected.size} onClick={saveSelected}>
              <Download size={18} />
            </IconButton>
            <IconButton label="선택한 이미지 프로젝트에 넣기" disabled={!selected.size} onClick={() => setProjectOpen(true)}>
              <FolderPlus size={18} />
            </IconButton>
            <IconButton
              label="선택한 이미지 삭제"
              disabled={!selected.size || busy}
              onClick={() =>
                // 프로젝트에 든 그림이 있으면 무엇이 함께 사라지는지 알리고, 남기고 지우기를 기본으로 묻는다
                del.ask([...selected], {
                  question: `선택한 ${selected.size}장을 히스토리에서 삭제할까요?`,
                  subject: `선택한 ${selected.size}장`,
                  onDone: () => setSelected(null)
                })
              }
            >
              <Trash2 size={18} className="text-danger" />
            </IconButton>
            <IconButton label="선택 취소" onClick={() => setSelected(null)}>
              <X size={18} />
            </IconButton>
          </>
        ) : (
          <>
            <span className="shrink-0 text-sm font-semibold">
              히스토리{' '}
              <span className="ml-1 font-mono text-xs font-normal text-dim">
                {matchCount !== null ? `${matchCount}/${total}` : total}
              </span>
            </span>
            <div ref={chipsFade} className={cx('scroll-thin flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-2', SCROLL_FADE)}>
              <button
                type="button"
                aria-pressed={!!filter && 'fav' in filter}
                onClick={() => {
                  setQuery('')
                  void setFilter(filter && 'fav' in filter ? null : { fav: true })
                }}
                className={cx(
                  'flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs',
                  filter && 'fav' in filter ? 'border-accent bg-accent/15 text-accent' : 'border-line text-dim'
                )}
              >
                <Star size={13} />
                즐겨찾기
              </button>
              <button
                type="button"
                aria-pressed={!!filter && 'unsaved' in filter}
                onClick={() => {
                  setQuery('')
                  void setFilter(filter && 'unsaved' in filter ? null : { unsaved: true })
                }}
                className={cx(
                  'flex h-8 shrink-0 items-center gap-1 rounded-full border px-2.5 text-xs',
                  filter && 'unsaved' in filter ? 'border-accent bg-accent/15 text-accent' : 'border-line text-dim'
                )}
              >
                <Download size={13} />
                미저장
              </button>
              {sceneName !== null && (
                <button
                  type="button"
                  onClick={() => void setFilter(null)}
                  className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-accent bg-accent/15 px-2.5 text-xs text-accent"
                >
                  <span className="max-w-32 truncate">씬: {sceneName}</span>
                  <X size={13} />
                </button>
              )}
            </div>
            <IconButton
              label="히스토리 검색"
              active={searchOpen}
              onClick={() => {
                if (searchOpen) {
                  setSearchOpen(false)
                  setQuery('')
                  if (searching) void setFilter(null)
                } else setSearchOpen(true)
              }}
            >
              <Search size={18} />
            </IconButton>
            <Button variant="ghost" disabled={!items.length} onClick={startSelecting}>
              선택
            </Button>
          </>
        )}
      </div>
      {notice ? (
        <div
          key={notice.seq}
          role="status"
          className="sheet-in flex min-h-9 shrink-0 items-center gap-1 border-b border-line bg-raised pl-3 pr-1 text-xs"
        >
          <span className="min-w-0 flex-1">{notice.text}</span>
          {notice.undo && (
            <button
              type="button"
              className="h-9 shrink-0 rounded-lg px-3 font-semibold text-accent active:bg-black/20"
              onClick={() => {
                const undo = notice.undo
                setNotice(null)
                undo?.()
              }}
            >
              되돌리기
            </button>
          )}
        </div>
      ) : (
        selected && (
          <p className="flex min-h-9 shrink-0 items-center border-b border-line px-3 text-[11px] text-dim">
            칸을 꾹 누르면 마지막으로 누른 칸부터 거기까지 한꺼번에 고릅니다
          </p>
        )
      )}
      {searchOpen && !selected && (
        <div className="flex shrink-0 items-center gap-1.5 border-b border-line px-3 py-2">
          <input
            type="search"
            aria-label="히스토리 검색어"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="프롬프트·캐릭터·씬·시드 (쉼표로 여러 개)"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-field px-3 text-sm text-fg placeholder:text-dim/60"
          />
          {query && (
            <IconButton label="검색어 지우기" onClick={() => setQuery('')}>
              <X size={17} />
            </IconButton>
          )}
        </div>
      )}
      <div ref={grid.ref} className="scroll-thin min-h-0 flex-1 touch-pan-y overflow-y-auto overflow-x-hidden p-1.5" data-testid="history-scroll">
        {items.length === 0 ? (
          <Empty>{searching ? '검색어와 맞는 이미지가 없습니다' : filter ? '조건에 맞는 이미지가 없습니다' : '생성한 이미지가 여기에 쌓입니다'}</Empty>
        ) : (
          // 두 손가락을 따라 키우고 줄여 보이는 것은 안쪽 목록만 — 바깥 상자가 높이를 지켜 스크롤 끝이 당겨지지 않게
          <div className="relative" style={{ height: grid.height }}>
            <ul ref={listRef} className="absolute inset-0" data-cols={grid.cols}>
              {items.slice(grid.start, grid.end).map((m, k) => {
                const at = grid.pos(grid.start + k)
                return (
                  <li
                    key={m.id}
                    className="absolute"
                    style={{ top: at.top, left: at.left, width: grid.size, height: grid.size }}
                  >
                    <HistoryThumb
                      meta={m}
                      selecting={!!selected}
                      selected={selected?.has(m.id) ?? false}
                      inProject={inProjects.has(m.id)}
                      badges={badges}
                      sharp={sharp}
                      idle={!sharp || !scrolling}
                      onPress={onPress}
                      onHold={onHold}
                    />
                  </li>
                )
              })}
            </ul>
          </div>
        )}
        {hasMore && <div className="h-4" />}
      </div>
      {projectOpen && selected && selected.size > 0 && (
        <AddToProjectSheet
          ids={oldestFirst(selected)}
          metas={loadedOf(oldestFirst(selected))}
          onClose={() => setProjectOpen(false)}
          onDone={() => setSelected(null)}
        />
      )}
      {del.dialog}
    </div>
  )
}
