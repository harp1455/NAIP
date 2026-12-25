import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, ClipboardPaste, Eraser, Eye, EyeOff, Undo2, X } from 'lucide-react'
import { readClipboard } from '../lib/native'
import { adjustEmphasis, detectEmphasis, formatWeight } from '../nai/emphasis'
import { highlightRanges } from '../nai/weights'
import { disabledSpans, enableAll, toggleDisabled } from '../nai/disabled'
import { formatCount, searchTags, type TagCategory, type TagHit, type TagSourceSetting } from '../lib/tags'
import { cx } from '../lib/util'
import { fragmentSourceFrom, useFragments } from '../stores/fragments'
import { useSettings } from '../stores/settings'
import { boostUsedTags, useTagUsage } from '../stores/tagUsage'

const SOURCE_CYCLE: TagSourceSetting[] = ['both', 'danbooru', 'e621']
const SOURCE_LABEL: Record<TagSourceSetting, string> = {
  both: '전체',
  danbooru: '단부루',
  e621: 'e621',
  off: '끔'
}
const CATEGORY_CLASS: Record<TagCategory, string> = {
  g: 'text-fg',
  a: 'text-tag-artist',
  c: 'text-tag-character',
  s: 'text-tag-series',
  m: 'text-tag-meta',
  p: 'text-tag-species',
  l: 'text-tag-lore'
}
const CATEGORY_LABEL: Record<TagCategory, string> = {
  g: '일반',
  a: '작가',
  c: '캐릭터',
  s: '작품',
  m: '메타',
  p: '종',
  l: '설정'
}

let releaseTimer: ReturnType<typeof setTimeout> | undefined

interface Token {
  start: number
  query: string
  artistOnly: boolean
}

/** 커서 바로 앞의, 지금 입력 중인 태그 한 개 */
export function currentToken(text: string, caret: number): Token | null {
  const before = text.slice(0, caret)
  // 조각 <...> 안이나 주석 줄에서는 자동완성하지 않는다
  if (before.lastIndexOf('<') > before.lastIndexOf('>')) return null
  const lineStart = before.lastIndexOf('\n') + 1
  if (before.slice(lineStart).trimStart().startsWith('#')) return null
  let start = lineStart
  for (const sep of [',', '|', '{', '}', '[', ']']) start = Math.max(start, before.lastIndexOf(sep) + 1)
  const weight = before.lastIndexOf('::')
  if (weight >= 0) start = Math.max(start, weight + 2)
  const raw = before.slice(start)
  const trimmed = raw.trimStart()
  start += raw.length - trimmed.length
  const artist = /^artist:\s*/i.exec(trimmed)
  return artist
    ? { start, query: trimmed.slice(artist[0].length), artistOnly: true }
    : { start, query: trimmed, artistOnly: false }
}

/** 키보드 바로 위에 뜨는 자동완성 줄 (정확도 순, 가로 스크롤) */
function SuggestionBar(props: {
  hits: TagHit[]
  source: TagSourceSetting
  onPick: (hit: TagHit) => void
  onCycleSource: () => void
  onDismiss: () => void
}): ReactNode {
  // 누를 때 textarea의 포커스(키보드)를 잃지 않게 한다
  const keepFocus = (e: React.SyntheticEvent): void => e.preventDefault()
  // 줄이 떠 있는 동안 화면을 그 높이만큼 줄여, 아래쪽 버튼(저장·생성)이 가려지지 않게 한다
  useEffect(() => {
    clearTimeout(releaseTimer)
    document.body.classList.add('suggesting')
    return () => {
      // 바로 되돌리면 버튼을 누르는 도중(포커스가 빠지는 순간) 화면이 밀려 탭이 빗나간다.
      // 탭이 끝날 만큼 기다렸다가 되돌린다.
      releaseTimer = setTimeout(() => document.body.classList.remove('suggesting'), 400)
    }
  }, [])
  return createPortal(
    <div
      role="listbox"
      aria-label="태그 자동완성"
      className="fixed inset-x-0 bottom-0 z-[60] flex h-12 items-center border-t border-line bg-raised"
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
    >
      <button
        type="button"
        title="자동완성 출처 바꾸기"
        onClick={props.onCycleSource}
        className="h-full w-16 shrink-0 border-r border-line text-xs text-accent"
      >
        {SOURCE_LABEL[props.source]}
      </button>
      <div className="scroll-thin flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-2">
        {props.hits.map((hit) => (
          <button
            key={hit.tag}
            type="button"
            role="option"
            aria-selected={false}
            title={CATEGORY_LABEL[hit.category]}
            onClick={() => props.onPick(hit)}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-line bg-field px-3 text-[13px]"
          >
            {hit.used !== undefined && (
              <span className="text-[10px] text-accent" title={`자주 쓴 태그 — ${hit.used}번 골랐습니다`}>
                ★
              </span>
            )}
            <span className={cx('font-mono', CATEGORY_CLASS[hit.category])}>{hit.tag}</span>
            {hit.keyword && <span className="text-xs text-dim">{hit.keyword}</span>}
            {(['danbooru', 'e621'] as const).map(
              (s) =>
                hit.counts[s] !== undefined && (
                  <span key={s} className="font-mono text-[10px] text-dim">
                    {s === 'danbooru' ? 'D' : 'E'}
                    {formatCount(hit.counts[s])}
                  </span>
                )
            )}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-label="자동완성 닫기"
        onClick={props.onDismiss}
        className="flex h-full w-11 shrink-0 items-center justify-center border-l border-line text-dim"
      >
        <X size={18} />
      </button>
    </div>,
    document.body
  )
}

/**
 * 프롬프트 입력란: 가중치·조각·주석을 배경색으로 표시하고(뒤에 깔린 복제 레이어),
 * 입력 중인 태그를 단부루/e621에서 자동완성한다.
 */
export function PromptEditor(props: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  rows?: number
  label: string
}): ReactNode {
  const area = useRef<HTMLTextAreaElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const pendingCaret = useRef<number | null>(null)
  /** 강조·약화 뒤에 다시 고를 범위 (값이 바뀐 뒤에 고른다) */
  const pendingSel = useRef<{ start: number; end: number } | null>(null)
  /** 고른 글자 (강조·약화 단추는 고른 것이 있을 때만 보인다) */
  const [sel, setSel] = useState<{ start: number; end: number } | null>(null)
  /** 마지막 커서 위치 — 붙여넣기 버튼은 포커스가 없어도 여기에 넣는다 (없으면 맨 끝) */
  const lastCaret = useRef<number | null>(null)
  /** 비우기 직전 내용 — 값이 그대로 비어 있는 동안 되돌릴 수 있다 */
  const [cleared, setCleared] = useState<string | null>(null)
  const [pasteError, setPasteError] = useState(false)
  const source = useSettings((s) => s.tagSource)
  const [focused, setFocused] = useState(false)
  const [token, setToken] = useState<Token | null>(null)
  const [hits, setHits] = useState<TagHit[] | null>(null)
  /** 지금 커서·고른 범위 (끄기·켜기 단추가 무엇을 할지 보이려고) */
  const [caret, setCaret] = useState<{ start: number; end: number } | null>(null)

  // 없는 조각 이름은 다르게 칠한다 (글자 그대로 보내진다)
  const fragments = useFragments((f) => f.fragments)
  const folders = useFragments((f) => f.folders)
  const known = useMemo(() => {
    const source = fragmentSourceFrom({ fragments, folders })
    return (path: string): boolean => !!source.getLines(path)?.length
  }, [fragments, folders])
  const ranges = useMemo(() => highlightRanges(props.value, known), [props.value, known])
  const offCount = useMemo(() => disabledSpans(props.value).length, [props.value])

  const syncToken = (): void => {
    const el = area.current
    if (el) lastCaret.current = el.selectionEnd
    setCaret((prev) =>
      !el ? null : prev?.start === el.selectionStart && prev.end === el.selectionEnd ? prev : { start: el.selectionStart, end: el.selectionEnd }
    )
    const picked = !!el && el.selectionStart !== el.selectionEnd
    setSel((prev) =>
      !picked || !el
        ? null
        : prev?.start === el.selectionStart && prev.end === el.selectionEnd
          ? prev
          : { start: el.selectionStart, end: el.selectionEnd }
    )
    if (!el || picked) return setToken(null)
    setToken(currentToken(el.value, el.selectionStart))
  }

  // 손잡이로 고른 범위를 넓히는 것처럼 키·마우스 없이 바뀐 선택도 따라간다 (React onSelect가 놓치는 경우)
  useEffect(() => {
    const onChange = (): void => {
      if (document.activeElement === area.current) syncToken()
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
    // syncToken은 ref와 setState만 쓴다 — 처음 것으로 충분하다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 값이 바뀐 뒤 커서를 삽입 위치로 (강조·약화 뒤에는 바뀐 글자를 다시 고른다)
  useEffect(() => {
    if (pendingSel.current && area.current) {
      area.current.setSelectionRange(pendingSel.current.start, pendingSel.current.end)
      pendingSel.current = null
      syncToken()
      return
    }
    if (pendingCaret.current === null || !area.current) return
    area.current.setSelectionRange(pendingCaret.current, pendingCaret.current)
    pendingCaret.current = null
    syncToken()
  }, [props.value])

  const query = focused && source !== 'off' ? (token?.query ?? '') : ''
  const artistOnly = token?.artistOnly ?? false
  useEffect(() => {
    if (!query.trim()) return setHits(null)
    let live = true
    const t = setTimeout(() => {
      void searchTags(query, source, { artistOnly }).then(
        (r) => live && setHits(boostUsedTags(r, query, source, { artistOnly }))
      )
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query, source, artistOnly])

  const pick = (hit: TagHit): void => {
    const el = area.current
    if (!el || !token) return
    const caret = el.selectionStart
    const text = (hit.category === 'a' ? 'artist:' : '') + hit.tag
    const rest = props.value.slice(caret)
    // 뒤에 이미 구분자나 가중치 닫기가 있으면 쉼표를 덧붙이지 않는다
    const tail = /^\s*(,|::|\}|\]|\|)/.test(rest) ? '' : ', '
    pendingCaret.current = token.start + text.length + tail.length
    props.onChange(props.value.slice(0, token.start) + text + tail + rest)
    useTagUsage.getState().record(hit)
    setHits(null)
    el.focus()
  }

  const paste = async (): Promise<void> => {
    try {
      const clip = await readClipboard()
      if (!clip) return
      const at = Math.min(lastCaret.current ?? props.value.length, props.value.length)
      pendingCaret.current = at + clip.length
      lastCaret.current = at + clip.length
      props.onChange(props.value.slice(0, at) + clip + props.value.slice(at))
      setCleared(null)
      setPasteError(false)
    } catch {
      setPasteError(true)
      setTimeout(() => setPasteError(false), 2500)
    }
  }
  const clear = (): void => {
    setCleared(props.value)
    lastCaret.current = 0
    props.onChange('')
  }
  /** 고른 글자를 한 단계 강조(1)·약화(-1) — 1.1::글자:: (이미 감싼 것은 0.1씩, {}·[]는 한 겹씩) */
  const weigh = (dir: 1 | -1): void => {
    const el = area.current
    if (!el) return
    const r = adjustEmphasis(props.value, el.selectionStart, el.selectionEnd, dir)
    if (!r) return
    pendingSel.current = { start: r.start, end: r.end }
    setCleared(null)
    props.onChange(r.text)
  }
  /** 고른 글자(없으면 커서 아래 태그)를 끄거나, 꺼 둔 곳에 닿아 있으면 다시 켠다 — `/* … *\/` 표시 */
  const toggle = (): void => {
    const el = area.current
    if (!el) return
    const r = toggleDisabled(props.value, el.selectionStart, el.selectionEnd)
    if (!r) return
    // 켠 뒤에는 커서만, 끈 뒤에는 감싼 범위 안에 커서를 둔다 — 한 번 더 누르면 되돌아간다
    pendingSel.current = r.disabled ? { start: r.end - 2, end: r.end - 2 } : { start: r.end, end: r.end }
    setCleared(null)
    props.onChange(r.text)
  }
  const toggleKind = focused && caret ? toggleDisabled(props.value, caret.start, caret.end) : null
  const emphasis = focused && sel ? detectEmphasis(props.value, sel.start, sel.end) : null
  // 더 올리거나 내릴 수 없으면(×5·×0.1) 그 단추는 끈다
  const canWeigh = (dir: 1 | -1): boolean => !!sel && adjustEmphasis(props.value, sel.start, sel.end, dir) !== null
  // 단추를 눌러도 textarea의 포커스·고른 범위를 잃지 않게 한다
  const keepFocus = (e: React.SyntheticEvent): void => e.preventDefault()
  // 보이는 높이는 32px 그대로, 누르는 곳은 위아래 4px씩 넓혀 40px (::before) — 넓힌 곳은 툴바 줄의 위아래 여백(py-1) 안에만 있어
  // 입력 칸 아래쪽이나 편집기 밖을 덮지 않는다 (입력 칸 맨 아래를 눌렀는데 붙여넣기가 되던 것)
  const tool =
    "relative flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs text-dim active:bg-raised disabled:opacity-40 before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']"
  // 고른 글자가 있으면 강조·약화 자리를 내주려고 붙여넣기·비우기는 아이콘만 (좁은 캐릭터 변형 칸에서도 한 줄) — 아이콘만일 때도 폭 40px
  const compact = !!emphasis
  // 꺼 둔 것이 있는 칸을 고치는 동안에는 "꺼짐 N · 모두 켜기"와 끄기·켜기 자리를 내주려고 붙여넣기·비우기를 아이콘만으로
  const pasteCompact = compact || (focused && offCount > 0)
  const iconWide = cx(tool, 'w-10 justify-center px-0')
  const iconTool = pasteCompact ? iconWide : tool

  // 입력 칸 아래 여백은 6px로 줄인다 — 툴바 위아래 여백 8px를 더해도 편집기 높이는 4px만 는다 (뒤 글자 칠하기 층도 같은 여백)
  const text = 'px-2.5 pt-2.5 pb-1.5 font-mono text-[13px] leading-relaxed whitespace-pre-wrap break-words'
  return (
    // data-field-box: 글을 치는 동안 알림이 이 칸과 도구 줄을 덮지 않게 한다 (lib/toastFloor.ts)
    <div data-field-box="" className="relative rounded-lg border border-line bg-field focus-within:border-accent">
      <div className="relative">
      <div
        ref={backdrop}
        aria-hidden="true"
        className={cx('pointer-events-none absolute inset-0 overflow-hidden text-transparent', text)}
      >
        {ranges.map((r, i) => (
          // key는 순번 — 시작 위치로 두면 앞에 한 글자만 넣어도 뒤의 span이 모두 새로 만들어진다
          <span
            key={i}
            className={r.kind ? 'rounded-[3px]' : undefined}
            style={
              r.kind === 'missing'
                ? // 없는 조각 — 글자 그대로 보내진다 (물결 밑줄)
                  { textDecoration: 'underline wavy', textDecorationColor: 'var(--color-danger)', textDecorationThickness: '1.5px' }
                : r.kind
                  ? { backgroundColor: `color-mix(in srgb, var(--mark-${r.kind}) ${Math.round(r.alpha * 100)}%, transparent)` }
                  : undefined
            }
          >
            {props.value.slice(r.start, r.end)}
          </span>
        ))}
        {'\n'}
      </div>
      <textarea
        ref={area}
        aria-label={props.label}
        value={props.value}
        rows={props.rows ?? 3}
        placeholder={props.placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        onChange={(e) => {
          setCleared(null)
          setSel(null)
          props.onChange(e.target.value)
          setToken(currentToken(e.target.value, e.target.selectionStart))
          setCaret({ start: e.target.selectionStart, end: e.target.selectionEnd })
        }}
        onSelect={syncToken}
        onFocus={() => {
          setFocused(true)
          syncToken()
        }}
        onBlur={() => setFocused(false)}
        onScroll={(e) => {
          if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop
          if (overlay.current) overlay.current.scrollTop = e.currentTarget.scrollTop
        }}
        className={cx(
          'no-scrollbar relative block w-full resize-y bg-transparent text-fg outline-none placeholder:text-dim/60',
          text
        )}
      />
      {offCount > 0 && (
        // 꺼 둔 글자는 입력 칸 위에 칸 바탕색을 반쯤 덮어 흐리게 + 취소선 (보내지 않는 글자)
        <div
          ref={overlay}
          aria-hidden="true"
          data-off-overlay=""
          className={cx('pointer-events-none absolute inset-0 overflow-hidden text-transparent', text)}
        >
          {ranges.map((r, i) => (
            <span
              key={i}
              data-off={r.kind === 'off' ? '' : undefined}
              style={
                r.kind === 'off'
                  ? {
                      backgroundColor: 'color-mix(in srgb, var(--color-field) 55%, transparent)',
                      textDecoration: 'line-through',
                      textDecorationColor: 'var(--color-dim)',
                      textDecorationThickness: '1.5px'
                    }
                  : undefined
              }
            >
              {props.value.slice(r.start, r.end)}
            </span>
          ))}
          {'\n'}
        </div>
      )}
      </div>
      <div className="relative flex items-center justify-end gap-0.5 border-t border-line/60 px-1 py-1">
        {emphasis?.kind === 'mixed' ? (
          <span
            className="mr-auto min-w-0 truncate pl-1.5 text-[11px] text-dim"
            title="고른 범위가 숫자 가중치 묶음(N::…::)의 경계에 걸치거나 묶음을 품고 있어 강조·약화할 수 없습니다. 묶음 안의 태그나 묶음 전체를 고르세요."
          >
            가중치 묶음(::) 경계에 걸쳐 있음
          </span>
        ) : emphasis ? (
          <div className="mr-auto flex min-w-0 items-center gap-0.5" onPointerDown={keepFocus} onMouseDown={keepFocus}>
            <button
              type="button"
              className={cx(tool, 'text-fg')}
              aria-label={`${props.label} 강조`}
              disabled={!canWeigh(1)}
              onClick={() => weigh(1)}
            >
              <ArrowUp size={14} />
              강조
            </button>
            <button
              type="button"
              className={cx(tool, 'text-fg')}
              aria-label={`${props.label} 약화`}
              disabled={!canWeigh(-1)}
              onClick={() => weigh(-1)}
            >
              <ArrowDown size={14} />
              약화
            </button>
            {emphasis.kind && (
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-accent" title="고른 글자의 가중치">
                ×{formatWeight(emphasis.weight)}
              </span>
            )}
          </div>
        ) : pasteError ? (
          <span className="mr-auto pl-1.5 text-xs text-danger">클립보드를 읽지 못했습니다</span>
        ) : (
          offCount > 0 && (
            <div className="mr-auto flex min-w-0 items-center gap-0.5" onPointerDown={keepFocus} onMouseDown={keepFocus}>
              <span className="shrink-0 pl-1.5 text-[11px] text-dim" title="꺼 둔 부분(/* … */)은 보내지 않습니다">
                꺼짐 {offCount}
              </span>
              <button
                type="button"
                className={cx(tool, 'text-accent')}
                aria-label={`${props.label} 모두 켜기`}
                onClick={() => {
                  setCleared(null)
                  props.onChange(enableAll(props.value))
                }}
              >
                모두 켜기
              </button>
            </div>
          )
        )}
        {focused && (
          <button
            type="button"
            className={cx(compact ? iconWide : tool, toggleKind && !toggleKind.disabled && 'text-accent')}
            aria-label={`${props.label} ${toggleKind && !toggleKind.disabled ? '켜기' : '끄기'}`}
            title="고른 글자(없으면 커서가 있는 태그)를 보내지 않게 끄거나 다시 켭니다"
            disabled={!toggleKind}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={toggle}
          >
            {toggleKind && !toggleKind.disabled ? <Eye size={14} /> : <EyeOff size={14} />}
            {!compact && (toggleKind && !toggleKind.disabled ? '켜기' : '끄기')}
          </button>
        )}
        <button type="button" className={iconTool} aria-label={`${props.label} 붙여넣기`} onClick={() => void paste()}>
          <ClipboardPaste size={14} />
          {!pasteCompact && '붙여넣기'}
        </button>
        {cleared !== null && props.value === '' ? (
          <button
            type="button"
            className={tool}
            aria-label={`${props.label} 비우기 되돌리기`}
            onClick={() => {
              props.onChange(cleared)
              setCleared(null)
            }}
          >
            <Undo2 size={14} />
            되돌리기
          </button>
        ) : (
          <button
            type="button"
            className={iconTool}
            aria-label={`${props.label} 비우기`}
            disabled={props.value === ''}
            onClick={clear}
          >
            <Eraser size={14} />
            {!pasteCompact && '비우기'}
          </button>
        )}
      </div>
      {focused && hits && hits.length > 0 && (
        <SuggestionBar
          onDismiss={() => setHits(null)}
          hits={hits}
          source={source}
          onPick={pick}
          onCycleSource={() => {
            const next = SOURCE_CYCLE[(SOURCE_CYCLE.indexOf(source) + 1) % SOURCE_CYCLE.length]
            useSettings.getState().patch({ tagSource: next })
          }}
        />
      )}
    </div>
  )
}
