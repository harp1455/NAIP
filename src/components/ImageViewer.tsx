import { useEffect, useState, type ReactNode } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Dices,
  Download,
  FolderPlus,
  ImageUp,
  ScanFace,
  Info,
  Pin,
  RefreshCw,
  Share2,
  SlidersHorizontal,
  Star,
  Wand2,
  Trash2,
  X
} from 'lucide-react'
import * as db from '../lib/db'
import { checkerStyle, generatedTransparent, hasAlphaBackground } from '../lib/alpha'
import { fromMetadata, fromSnapshot } from '../lib/apply'
import { useBackClose } from '../lib/back'
import { useLongPress } from '../lib/longpress'
import { readImageSettings } from '../lib/metadata'
import { fileNameFor } from '../lib/native'
import { quickSaveOrOpen, useQuickSaveReady } from '../lib/save'
import { copyImage, copyTextWithToast, describeImage, shareHistoryImages } from '../lib/share'
import { cx } from '../lib/util'
import { imageUrl, toggleFavNoted, useHistory } from '../stores/history'
import { useDirector } from '../stores/director'
import { regenerateBusyNote, useGeneration } from '../stores/generation'
import { useImporter } from '../stores/importer'
import { useRefs, type RefType } from '../stores/refs'
import { Sheet } from './ui'
import { AddToProjectSheet } from './project/AddToProjectSheet'
import { RemoteLinks } from './remote/RemoteLinks'
import { ZoomImage } from './ZoomImage'
import { usePrompt } from '../stores/prompt'
import { useSource } from '../stores/source'

function Action(props: {
  label: string
  onClick: () => void
  children: ReactNode
  danger?: boolean
  pressed?: boolean
  /** 꾹 눌렀을 때 (주면 길게 누르기를 받는다) */
  onLongPress?: () => void
  /** 화면 읽기 프로그램용 이름 (기본은 label) */
  ariaLabel?: string
  disabled?: boolean
}): ReactNode {
  const press = useLongPress(() => props.onLongPress?.())
  return (
    <button
      type="button"
      aria-pressed={props.pressed}
      aria-label={props.ariaLabel}
      disabled={props.disabled}
      onClick={props.onClick}
      {...(props.onLongPress ? press : {})}
      className={cx(
        'no-callout flex h-14 min-w-[68px] shrink-0 grow flex-col items-center justify-center gap-1 whitespace-nowrap px-2 text-[11px] active:bg-white/10 disabled:opacity-50',
        props.danger ? 'text-danger' : 'text-fg'
      )}
    >
      {props.children}
      <span>{props.label}</span>
    </button>
  )
}

function CopyChip(props: { onClick: () => void; children: ReactNode }): ReactNode {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className="flex h-8 items-center gap-1 rounded-full border border-line px-3 text-xs text-fg active:bg-raised"
    >
      <Copy size={13} />
      {props.children}
    </button>
  )
}

/** 정보 칸 한 덩어리 — 제목 옆의 복사 단추로 글만 복사한다 */
function InfoBlock(props: { label: string; text: string; what: string; copyText?: string }): ReactNode {
  return (
    <div className="mt-2">
      <div className="flex items-center justify-between">
        <span className="text-dim">{props.label}</span>
        <button
          type="button"
          aria-label={`${props.label} 복사`}
          onClick={() => void copyTextWithToast(props.copyText ?? props.text, props.what)}
          className="flex h-7 items-center gap-1 rounded-md px-2 text-[11px] text-accent active:bg-raised"
        >
          <Copy size={12} />
          복사
        </button>
      </div>
      <p className="whitespace-pre-wrap break-words font-mono">{props.text}</p>
    </div>
  )
}

export function ImageViewer(props: { onUseSource: () => void }): ReactNode {
  const history = useHistory()
  const { viewing, view, remove } = history
  // 연 곳의 목록 안에서 넘겨 본다 — 결과 탭에서 열었으면 최근 목록(필터 무관), 히스토리 탭에서 열었으면 거른 목록
  const fromRecent = history.viewFrom === 'recent'
  const items = fromRecent ? history.recent : history.items
  const hasMore = fromRecent ? history.recentHasMore : history.hasMore
  const loadMore = fromRecent ? history.loadMoreRecent : history.loadMore
  const index = items.findIndex((m) => m.id === viewing)
  const meta = items[index]
  /** undefined = 읽는 중, null = 원본 파일이 없다 */
  const [url, setUrl] = useState<string | null | undefined>(undefined)
  /** 원본 주소는 있는데 그림을 읽지 못했다 (휴대폰에서 원본 파일이 없는 기록) */
  const [broken, setBroken] = useState(false)
  const [saving, setSaving] = useState(false)
  const quickReady = useQuickSaveReady()
  const [zoomed, setZoomed] = useState(false)
  const [info, setInfo] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [refPicker, setRefPicker] = useState(false)
  const [projectOpen, setProjectOpen] = useState(false)
  useBackClose(() => view(null))

  useEffect(() => {
    setUrl(undefined)
    setBroken(false)
    setZoomed(false)
    if (!meta) return
    let live = true
    void imageUrl(meta.id, meta.mime).then((u) => live && setUrl(u))
    return () => {
      live = false
    }
  }, [meta?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // 목록 끝 근처까지 넘겨 보면 다음 페이지를 읽어 둔다 (히스토리는 최신순으로 조금씩 읽는다)
  useEffect(() => {
    if (index >= 0 && index >= items.length - 3 && hasMore) void loadMore()
  }, [index, items.length, hasMore, loadMore])

  useEffect(() => {
    if (!note) return
    // 긴 알림(보관 한도 안내 등)은 읽을 틈을 더 준다
    const t = setTimeout(() => setNote(null), note.length > 30 ? 4000 : 2200)
    return () => clearTimeout(t)
  }, [note])

  if (!meta) return null
  const withBlob = async (fn: (blob: Blob, name: string) => Promise<void>, ok?: string): Promise<void> => {
    try {
      const blob = await db.getBlob(meta.id, meta.mime)
      if (!blob) throw new Error('원본을 찾을 수 없습니다')
      await fn(blob, fileNameFor(meta.id, meta.seed, meta.mime))
      if (ok) setNote(ok)
    } catch (e) {
      setNote((e as Error).message)
    }
  }
  const go = (d: number): void => {
    const next = items[index + d]
    if (next) view(next.id)
  }

  return (
    <div className="safe-top fixed inset-0 z-50 flex flex-col bg-black">
      <header className="flex h-12 shrink-0 items-center gap-1 px-1 text-sm">
        <button type="button" aria-label="닫기" className="flex h-10 w-10 items-center justify-center" onClick={() => view(null)}>
          <X size={22} />
        </button>
        <button
          type="button"
          title="시드 복사"
          onClick={() => void copyTextWithToast(String(meta.seed), '시드를')}
          className="flex h-10 min-w-0 flex-1 items-center gap-1 rounded-md px-1 text-left font-mono text-xs text-dim active:bg-white/10 active:text-fg"
        >
          {/* 좁으면 크기가 먼저 줄어든다 — 복사하는 시드는 늘 끝까지 보이게 */}
          <span className="min-w-0 truncate">
            {meta.width}×{meta.height} ·
          </span>
          <span className="shrink-0">seed {meta.seed}</span>
        </button>
        {meta.saved && (
          <span className="flex h-6 shrink-0 items-center gap-1 rounded-full bg-ok px-2 text-[11px] font-semibold text-black">
            <Download size={12} strokeWidth={3} />
            저장됨
          </span>
        )}
        <button
          type="button"
          aria-label="생성 정보"
          aria-pressed={info}
          className={cx('flex h-10 w-10 items-center justify-center', info && 'text-accent')}
          onClick={() => setInfo(!info)}
        >
          <Info size={20} />
        </button>
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {url && !broken ? (
          // key로 이미지가 바뀔 때마다 확대 상태를 처음으로 되돌린다
          <ZoomImage
            key={meta.id}
            src={url}
            alt={`생성 이미지 seed ${meta.seed}`}
            onSwipe={go}
            onZoomChange={setZoomed}
            onLongPress={() => void copyImage(meta, { haptic: true })}
            onError={() => setBroken(true)}
            imgStyle={hasAlphaBackground(meta) ? checkerStyle(meta.width, meta.height) : undefined}
          />
        ) : url === undefined ? (
          meta.thumb && <img src={meta.thumb} alt="" className="h-full w-full object-contain opacity-60 blur-sm" />
        ) : (
          <>
            {/* 원본 파일이 없는 기록 — 썸네일이라도 보여 주고, 넘겨 보기는 그대로 */}
            {meta.thumb && (
              <ZoomImage
                key={`thumb-${meta.id}`}
                src={meta.thumb}
                alt={`생성 이미지 seed ${meta.seed} (썸네일)`}
                onSwipe={go}
                onZoomChange={setZoomed}
              />
            )}
            <span className="pointer-events-none absolute inset-x-0 top-2 mx-auto w-fit max-w-[90%] rounded-full bg-black/70 px-3 py-1 text-[11px] text-dim">
              원본 파일이 없어 썸네일만 보입니다
            </span>
          </>
        )}
        {!zoomed && index > 0 && (
          <button
            type="button"
            aria-label="더 최근 이미지"
            className="absolute left-0 top-1/2 flex h-16 w-11 -translate-y-1/2 items-center justify-center rounded-r-lg bg-black/40"
            onClick={() => go(-1)}
          >
            <ChevronLeft size={24} />
          </button>
        )}
        {!zoomed && index < items.length - 1 && (
          <button
            type="button"
            aria-label="이전 이미지"
            className="absolute right-0 top-1/2 flex h-16 w-11 -translate-y-1/2 items-center justify-center rounded-l-lg bg-black/40"
            onClick={() => go(1)}
          >
            <ChevronRight size={24} />
          </button>
        )}
        {note && (
          <div role="status" className="absolute inset-x-0 bottom-3 mx-auto w-fit max-w-[90%] rounded-full bg-raised px-4 py-2 text-xs">
            {note}
          </div>
        )}
      </div>

      {info && (
        <div className="scroll-thin max-h-[32vh] shrink-0 select-text overflow-y-auto border-t border-line bg-panel p-3 text-xs">
          <p className="text-dim">
            {meta.model} · {meta.kind}
            {generatedTransparent(meta) ? ' · 배경 투명' : ''}
            {meta.sceneName ? ` · 씬 ${meta.sceneName}` : ''} · {new Date(meta.ts).toLocaleString('ko-KR')}
          </p>
          {meta.saved && <p className="mt-1 text-ok">저장 위치: Pictures/NAIP/{meta.saved}</p>}
          {meta.parentId !== undefined && (
            <p className="mt-1 text-dim">
              {meta.kind === 'inpaint' ? '인페인트' : 'i2i'} 원본:{' '}
              {items.some((m) => m.id === meta.parentId) ? (
                <button type="button" className="text-accent underline" onClick={() => view(meta.parentId!)}>
                  원본 그림 보기
                </button>
              ) : (
                <span>히스토리에서 지워졌거나 목록 밖에 있습니다</span>
              )}
            </p>
          )}
          <InfoBlock label="프롬프트" text={meta.prompt} what="프롬프트를" />
          {meta.negative && <InfoBlock label="네거티브" text={meta.negative} what="네거티브를" />}
          {(meta.sent?.chars ?? []).map((c, i) => {
            // 뽑힌 변형 (복장: 교복 …) — 슬롯 뽑기로 만든 이미지에만 있다
            const vars = meta.sent?.cast?.chars[i]?.variations ?? []
            return (
              <InfoBlock
                key={i}
                label={`캐릭터 ${i + 1}${c.name ? ` · ${c.name}` : ''}${vars.length ? ` · ${vars.map((v) => `${v.group} ${v.label}`).join(', ')}` : ''}`}
                text={c.prompt + (c.negative ? `\n(네거티브) ${c.negative}` : '')}
                copyText={c.prompt}
                what="캐릭터 프롬프트를"
              />
            )
          })}
          {meta.sent?.cast?.dropped?.length ? (
            <p className="mt-2 text-dim">모델 한도로 뺀 캐릭터: {meta.sent.cast.dropped.join(', ')}</p>
          ) : null}
          {meta.sent?.cast?.countFix && (
            <p className="mt-2 text-dim">
              인원 태그 자동 고침: {meta.sent.cast.countFix.from} → {meta.sent.cast.countFix.to}
            </p>
          )}
          <RemoteLinks imageId={meta.id} />
          <div className="mt-3 flex flex-wrap gap-1.5">
            <CopyChip onClick={() => void copyTextWithToast(String(meta.seed), '시드를')}>시드 복사</CopyChip>
            <CopyChip onClick={() => void copyTextWithToast(describeImage(meta), '생성 정보를')}>
              생성 정보 전부 복사
            </CopyChip>
          </div>
        </div>
      )}

      <footer className="safe-bottom shrink-0 border-t border-line bg-panel">
        <div className="scroll-thin flex overflow-x-auto">
          <Action label="즐겨찾기" pressed={!!meta.fav} onClick={() => void toggleFavNoted(meta.id, setNote)}>
            <Star size={19} className={meta.fav ? 'fill-accent text-accent' : ''} />
          </Action>
          {/* 지난 저장 설정으로 바로 저장 (처음·이미 저장한 장은 저장 시트). 꾹 누르면 늘 저장 시트 */}
          <Action
            label={meta.saved ? '다시 저장' : quickReady ? '바로 저장' : '저장'}
            ariaLabel={meta.saved ? '다시 저장' : quickReady ? '바로 저장 (꾹 누르면 저장 설정)' : '저장'}
            disabled={saving}
            onClick={() => {
              setSaving(true)
              void quickSaveOrOpen(meta).finally(() => setSaving(false))
            }}
            onLongPress={() => void quickSaveOrOpen(meta, true)}
          >
            <Download size={19} className={meta.saved ? 'text-ok' : ''} />
          </Action>
          <Action label="복사" onClick={() => void copyImage(meta)}>
            <Copy size={19} />
          </Action>
          <Action label="공유" onClick={() => void shareHistoryImages([meta])}>
            <Share2 size={19} />
          </Action>
          <Action label="프로젝트에" onClick={() => setProjectOpen(true)}>
            <FolderPlus size={19} />
          </Action>
          <Action
            label="i2i·인페인트"
            onClick={() =>
              void withBlob(async (blob) => {
                // 인페인트 결과를 다시 고칠 때는 (같은 크기·같은 계보면) 쓰던 마스크를 그대로 둔다
                await useSource.getState().setImage(blob, { originId: meta.id, parentId: meta.parentId, keepMask: true })
                view(null)
                props.onUseSource()
              })
            }
          >
            <ImageUp size={19} />
          </Action>
          <Action label="레퍼런스로" onClick={() => setRefPicker(true)}>
            <ScanFace size={19} />
          </Action>
          <Action
            label="도구"
            onClick={() =>
              void withBlob(async (blob) => {
                view(null)
                useDirector.getState().show(blob)
              })
            }
          >
            <Wand2 size={19} />
          </Action>
          <Action
            label="설정 적용"
            onClick={() => {
              const origin = meta.sceneName ?? `seed ${meta.seed}`
              if (meta.snap) {
                view(null)
                return useImporter.getState().open(fromSnapshot(meta.snap, meta.seed, meta), origin)
              }
              void withBlob(async (blob) => {
                const m = await readImageSettings(blob)
                if (!m) throw new Error('이 이미지에는 생성 정보가 없습니다')
                view(null)
                useImporter.getState().open(fromMetadata(m), origin)
              })
            }}
          >
            <SlidersHorizontal size={19} />
          </Action>
          {meta.kind === 't2i' && meta.snap && (
            <Action
              label="다시 생성"
              onClick={() => {
                const busy = regenerateBusyNote()
                if (busy) return setNote(busy)
                void useGeneration.getState().start({ regenerate: meta })
                setNote('같은 설정, 새 시드로 한 장 더 생성합니다')
              }}
            >
              <RefreshCw size={19} />
            </Action>
          )}
          {meta.kind === 't2i' && meta.snap?.cast && (
            <Action
              label="재추첨 생성"
              onClick={() => {
                const busy = regenerateBusyNote()
                if (busy) return setNote(busy)
                void useGeneration.getState().start({ regenerate: meta, redraw: true })
                setNote('같은 슬롯·변형 설정으로 다시 뽑아 한 장 더 생성합니다')
              }}
            >
              <Dices size={19} />
            </Action>
          )}
          <Action
            label="시드 고정"
            onClick={() => {
              usePrompt.getState().set({ seed: String(meta.seed) })
              setNote(`시드 ${meta.seed} 고정`)
            }}
          >
            <Pin size={19} />
          </Action>
          <Action
            label="삭제"
            danger
            onClick={() => {
              if (!window.confirm('이 이미지를 히스토리에서 삭제할까요?')) return
              const next = items[index + 1] ?? items[index - 1]
              void remove([meta.id]).then(() => view(next?.id ?? null))
            }}
          >
            <Trash2 size={19} />
          </Action>
        </div>
      </footer>
      {projectOpen && <AddToProjectSheet ids={[meta.id]} metas={[meta]} onClose={() => setProjectOpen(false)} />}
      {refPicker && (
        <Sheet top title="이 이미지를 레퍼런스로" onClose={() => setRefPicker(false)}>
          <p className="mb-2 text-xs text-dim">
            이 그림에서 무엇을 가져올지 고르세요. 레퍼런스 목록에 추가되고 바로 켜집니다.
          </p>
          <div className="flex flex-col gap-1.5">
            {(
              [
                ['character', '캐릭터', '생김새를 가져옵니다'],
                ['style', '스타일', '그림체를 가져옵니다'],
                ['costume', '의상', '옷차림을 가져옵니다 (V5 전용)'],
                ['character&style', '캐릭터 + 스타일', '생김새와 그림체를 함께'],
                ['vibe', '바이브 트랜스퍼', '분위기를 가져옵니다 (V4.5 전용, 인코딩 2 Anlas)']
              ] as const
            ).map(([kind, label, hint]) => (
              <button
                key={kind}
                type="button"
                className="rounded-lg border border-line bg-field px-3 py-2.5 text-left active:bg-raised"
                onClick={() => {
                  setRefPicker(false)
                  const name = meta.sceneName ?? `seed ${meta.seed}`
                  void withBlob(
                    (blob) =>
                      kind === 'vibe'
                        ? useRefs.getState().addVibeFrom(blob, name)
                        : useRefs.getState().addCharRefFrom(blob, name, kind as RefType),
                    `${label} 레퍼런스로 추가했습니다`
                  )
                }}
              >
                <span className="block text-sm">{label}</span>
                <span className="block text-xs text-dim">{hint}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  )
}
