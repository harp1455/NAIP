import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowDown, ArrowUp, ClipboardPaste, Eraser, Eye, EyeOff, Undo2, X } from 'lucide-react'
import { readClipboard } from '../lib/native'
import { adjustEmphasis, formatWeight, weighTarget } from '../nai/emphasis'
import { highlightRanges } from '../nai/weights'
import { disabledSpans, enableAll, toggleDisabled } from '../nai/disabled'
import { formatCount, searchTags, type TagCategory, type TagHit, type TagSourceSetting } from '../lib/tags'
import { cx } from '../lib/util'
import { fragmentSourceFrom, useFragments } from '../stores/fragments'
import { useSettings } from '../stores/settings'
import { boostUsedTags, useTagUsage } from '../stores/tagUsage'
import { toast } from '../stores/toast'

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
  /** 고르면 바꿀 범위의 끝 — 치는 중이면 커서, 커서만 옮겨 띄웠으면 그 태그 끝 */
  end: number
  query: string
  artistOnly: boolean
}

/** 커서 뒤로 이어진 태그의 끝 (다음 구분자 앞, 끝 빈칸 제외) */
function tokenEnd(text: string, caret: number): number {
  let end = caret
  while (end < text.length && !/[,\n{}[\]|<>]/.test(text[end]) && !text.startsWith('::', end)) end++
  while (end > caret && /\s/.test(text[end - 1])) end--
  return end
}

/**
 * 커서 자리의, 자동완성할 태그 한 개.
 * whole: 치지 않고 커서만 옮겼다 — 커서 뒤까지 이어진 태그 전체로 찾고 고르면 통째로 바꾼다 ("musc|ular"를 누르고 고르면
 * "ular"가 남지 않게). 치는 중이면 커서 앞만 (태그 앞에 커서를 두고 새 태그를 치면 뒤 태그를 덮지 않게)
 */
export function currentToken(text: string, caret: number, whole = false): Token | null {
  const before = text.slice(0, caret)
  // 조각 <...> 안이나 주석 줄에서는 자동완성하지 않는다
  if (before.lastIndexOf('<') > before.lastIndexOf('>')) return null
  const lineStart = before.lastIndexOf('\n') + 1
  if (before.slice(lineStart).trimStart().startsWith('#')) return null
  // 꺼 둔 곳 안에서도 (끄기를 누르면 커서가 그 안에 남는다)
  if (before.includes('/*') && disabledSpans(text).some((s) => s.start < caret && caret < s.end)) return null
  let start = lineStart
  for (const sep of [',', '|', '{', '}', '[', ']']) start = Math.max(start, before.lastIndexOf(sep) + 1)
  const weight = before.lastIndexOf('::')
  if (weight >= 0) start = Math.max(start, weight + 2)
  const raw = before.slice(start)
  const trimmed = raw.trimStart()
  start += raw.length - trimmed.length
  let end = caret
  if (whole) {
    // 쉼표 바로 뒤 빈칸(", |long hair")처럼 태그 앞 빈칸에 있으면 태그 위가 아니다
    if (!trimmed && /\s/.test(text[caret] ?? '')) return null
    end = tokenEnd(text, caret)
  }
  const tag = text.slice(start, end)
  const artist = /^artist:\s*/i.exec(tag)
  return artist
    ? { start, end, query: tag.slice(artist[0].length), artistOnly: true }
    : { start, end, query: tag, artistOnly: false }
}

/** 추천 tag로 token 자리를 바꾼다 — 뒤에 이미 구분자나 가중치 닫기가 있으면 쉼표를 덧붙이지 않는다. 바꾼 글과 그 뒤 커서 */
export function completeTag(value: string, token: Token, tag: string): { text: string; caret: number } {
  const rest = value.slice(token.end)
  const tail = /^\s*(,|::|\}|\]|\|)/.test(rest) ? '' : ', '
  return { text: value.slice(0, token.start) + tag + tail + rest, caret: token.start + tag.length + tail.length }
}

/**
 * 한글 등을 조합하는 중에 추천·단추로 값을 바꾼 뒤, IME가 조합하던 글자(data)를 다시 넣은 값인지 —
 * 맞으면 넣은 자리(value에서 그 글자를 빼면 expected), 아니면 null
 */
export function imeReinsertAt(value: string, expected: string, data: string): number | null {
  if (!data || value.length !== expected.length + data.length) return null
  let p = 0
  while (p < expected.length && value[p] === expected[p]) p++
  // 같은 글자가 이어지면 더 앞에 넣었을 수도 있다
  for (let at = p; at >= Math.max(0, p - data.length); at--) {
    if (value.startsWith(data, at) && value.slice(0, at) === expected.slice(0, at) && value.slice(at + data.length) === expected.slice(at)) return at
  }
  return null
}

/**
 * 도구 줄을 나눠 쓰는 칸(toolRow)의 비우기 되돌리기 — 줄은 다른 칸을 누르면 그리로 옮겨 가 줄 안의 되돌리기 단추도 함께
 * 사라지므로 알림으로 띄운다. 그사이 새로 적었으면 덮지 않는다 (줄 안의 되돌리기도 비어 있는 동안만 떴다).
 * 이렇게 나눠 쓰는 칸의 이름은 모두 "… 프롬프트"라 "를"로 잇는다
 */
export function toastClearUndo(label: string, before: string, now: () => string, restore: (v: string) => void): void {
  toast(`${label}를 비웠습니다`, false, {
    label: '되돌리기',
    run: () => {
      if (now() !== '') return toast('그사이 새로 적은 글이 있어 되돌리지 않았습니다')
      restore(before)
    }
  })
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
        aria-label={`자동완성 출처: ${SOURCE_LABEL[props.source]} — 눌러 바꾸기`}
        onClick={props.onCycleSource}
        className="flex h-full w-16 shrink-0 flex-col items-center justify-center border-r border-line text-xs leading-tight text-accent"
      >
        {/* 터치에서는 title이 보이지 않는다 — "전체"가 무엇의 전체인지 작게 붙인다 */}
        <span className="text-[10px] text-dim">출처</span>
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
  /**
   * 도구 줄을 칸끼리 나눠 쓴다 — 주면 마지막으로 누른 칸 아래에만 줄이 보인다 (프롬프트 화면·캐릭터 패널, lib/activeField.ts).
   * shown: 지금 이 칸 아래에 보인다 / activate: 이 칸을 눌렀다(포커스를 받았다). 포커스가 빠져도 줄은 그대로라
   * 칸에서 도구 단추로 손가락을 옮기는 사이 사라지지 않는다. 주지 않으면 줄은 늘 보인다 (창 안의 입력 칸들)
   */
  toolRow?: { shown: boolean; activate: () => void }
  /** 처음 그려질 때 이 칸에 커서를 둔다 (접어 둔 칸을 눌러 폈을 때) */
  autoFocus?: boolean
}): ReactNode {
  const area = useRef<HTMLTextAreaElement>(null)
  const backdrop = useRef<HTMLDivElement>(null)
  const overlay = useRef<HTMLDivElement>(null)
  const pendingCaret = useRef<number | null>(null)
  /** 강조·약화 뒤에 다시 고를 범위 (값이 바뀐 뒤에 고른다) */
  const pendingSel = useRef<{ start: number; end: number } | null>(null)
  /** 마지막으로 글자를 친 뒤의 커서 — 커서가 아직 여기면 치는 중 (커서만 옮긴 것과 구분한다) */
  const typedAt = useRef<number | null>(null)
  /** 치는 중 — 자동완성은 커서 앞만 바꾸고, 주석 줄을 치는 동안에는 "강조 안 됨"을 띄우지 않는다 */
  const [typing, setTyping] = useState(false)
  /** 강조·약화로 옮긴 커서 — 그 자리에서는 자동완성을 띄우지 않는다 */
  const quietAt = useRef<number | null>(null)
  /** IME 조합 중(한글 등)인지와 조합 중인 글자 */
  const composing = useRef<string | null>(null)
  /** 조합 중에 값을 바꾼 뒤(추천·강조·끄기) IME가 조합하던 글자를 다시 넣으면 그 글자만 뺀다 */
  const imeGuard = useRef<{ expected: string; data: string; until: number } | null>(null)
  /** 마지막 커서 위치 — 붙여넣기 버튼은 포커스가 없어도 여기에 넣는다 (없으면 맨 끝) */
  const lastCaret = useRef<number | null>(null)
  /** 비우기 직전 내용 — 값이 그대로 비어 있는 동안 되돌릴 수 있다 (도구 줄을 나눠 쓰는 칸은 알림으로 되돌린다) */
  const [cleared, setCleared] = useState<string | null>(null)
  /** 지금 값 — 비우기 알림의 되돌리기가 그사이 새로 적은 글을 덮지 않게 본다 */
  const latestValue = useRef(props.value)
  useEffect(() => {
    latestValue.current = props.value
  }, [props.value])
  const [pasteError, setPasteError] = useState(false)
  const source = useSettings((s) => s.tagSource)
  const [focused, setFocused] = useState(false)
  const [token, setToken] = useState<Token | null>(null)
  /** 추천과 그 추천을 찾은 태그의 시작 — 커서를 다른 태그로 옮기면 바로 숨기고, 고르지도 않는다 */
  const [hits, setHits] = useState<{ start: number; list: TagHit[] } | null>(null)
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
    // 친 뒤 따라오는 selectionchange는 치는 중으로, 그 밖에 커서가 움직였으면(누르기·손잡이·방향키) 옮긴 것으로
    const typed = !!el && !picked && el.selectionStart === typedAt.current
    if (!typed) typedAt.current = null
    setTyping(typed)
    if (el && quietAt.current !== null && (picked || el.selectionStart !== quietAt.current)) quietAt.current = null
    if (!el || picked || quietAt.current !== null) return setToken(null)
    setToken(currentToken(el.value, el.selectionStart, !typed))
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
  const tokenStart = token?.start ?? -1
  useEffect(() => {
    if (!query.trim()) return setHits(null)
    let live = true
    const t = setTimeout(() => {
      void searchTags(query, source, { artistOnly }).then(
        (r) => live && setHits({ start: tokenStart, list: boostUsedTags(r, query, source, { artistOnly }) })
      )
    }, 120)
    return () => {
      live = false
      clearTimeout(t)
    }
  }, [query, source, artistOnly, tokenStart])
  /** 지금 커서 자리의 태그를 찾은 추천만 (다른 태그로 옮겼으면 새 검색이 끝날 때까지 숨긴다) */
  const shownHits = hits && token && hits.start === token.start ? hits.list : null

  const pick = (hit: TagHit): void => {
    const el = area.current
    if (!el || !hits) return
    // 고르는 순간의 커서 자리 태그 — 추천을 찾은 태그가 아니면 넣지 않는다 (커서를 옮긴 직후 낡은 추천이 다른 태그를 덮지 않게)
    const caret = el.selectionStart
    const live = el.selectionStart === el.selectionEnd ? currentToken(props.value, caret, typedAt.current !== caret) : null
    if (!live || live.start !== hits.start) return setHits(null)
    const { text: next, caret: after } = completeTag(props.value, live, (hit.category === 'a' ? 'artist:' : '') + hit.tag)
    pendingCaret.current = after
    // 고른 것은 친 것과 같다 — 이어서 칠 자리로 (커서만 옮긴 것으로 보지 않는다)
    typedAt.current = pendingCaret.current
    replace(next)
    useTagUsage.getState().record(hit)
    setHits(null)
    el.focus()
  }

  /**
   * 단추·추천으로 값을 바꾼다. 한글 등을 조합하는 중이었으면 IME가 조합하던 글자를 곧 다시 넣을 수 있어
   * 다음 입력 한 번을 살핀다 (onChange — 그 글자만 다시 들어온 것이면 받지 않는다)
   */
  const replace = (next: string): void => {
    imeGuard.current = composing.current ? { expected: next, data: composing.current, until: Date.now() + 1500 } : null
    props.onChange(next)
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
    const before = props.value
    lastCaret.current = 0
    props.onChange('')
    if (!props.toolRow) return setCleared(before)
    toastClearUndo(props.label, before, () => latestValue.current, props.onChange)
  }
  /** 고른 글자(없으면 커서가 있는 태그)를 한 단계 강조(1)·약화(-1) — 1.1::글자:: (이미 감싼 것은 0.1씩, {}·[]는 한 겹씩) */
  const weigh = (dir: 1 | -1): void => {
    const el = area.current
    if (!el) return
    const t = weighTarget(props.value, el.selectionStart, el.selectionEnd)
    if (!t || !('info' in t)) return
    const r = adjustEmphasis(props.value, t.start, t.end, dir)
    if (!r) return
    const c = el.selectionStart
    if (c === el.selectionEnd) {
      // 커서로 정한 태그 — 고르지 않는다(손잡이·복사 메뉴가 뜨지 않게). 커서는 그 태그 안이면 태그 끝, 뒤(쉼표 뒤)면 같은 자리.
      // 다시 누르면 같은 태그가 한 단계 더
      const at = c >= t.end ? c + r.text.length - props.value.length : r.end
      pendingSel.current = { start: at, end: at }
      quietAt.current = at
    } else pendingSel.current = { start: r.start, end: r.end }
    setCleared(null)
    replace(r.text)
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
    replace(r.text)
  }
  const toggleKind = focused && caret ? toggleDisabled(props.value, caret.start, caret.end) : null
  // 강조·약화: 고른 글자, 없으면 커서가 있는 태그 (치는 중에도 — 방금 친 태그를 바로 강조할 수 있게)
  const target = focused && caret ? weighTarget(props.value, caret.start, caret.end) : null
  const weighable = target && 'info' in target ? target : null
  const emphasis = weighable?.info ?? null
  // 주석 줄을 치는 동안에는 까닭을 띄우지 않는다
  const reason = target && 'reason' in target && !(typing && caret?.start === caret?.end) ? target.reason : null
  // 더 올리거나 내릴 수 없으면(×5·×0.1) 그 단추는 끈다
  const canWeigh = (dir: 1 | -1): boolean => !!weighable && adjustEmphasis(props.value, weighable.start, weighable.end, dir) !== null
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
  const turnAllOn = (): void => {
    setCleared(null)
    props.onChange(enableAll(props.value))
  }
  // 강조·약화 단추나 까닭이 자리를 차지해도 꺼 둔 것이 있다는 것과 모두 켜기는 남긴다 — 눈 아이콘과 수만.
  // 이것까지 놓으면 좁은 칸에는 한 줄에 다 들어가지 않아, 툴바 안쪽이 320px보다 좁으면(360px 폭 휴대폰의 캐릭터 칸·변형 항목) 강조·약화를 아이콘만으로
  const narrowIcon = '@max-[20rem]:w-10 @max-[20rem]:justify-center @max-[20rem]:px-0'
  const narrowHide = '@max-[20rem]:hidden'
  const offChip = offCount > 0 && (
    <button
      type="button"
      // tool과 같되 좌우 여백·사이를 줄인다 (같은 속성의 클래스를 덧붙이면 tool 쪽이 이긴다) — 폭 40px
      className="relative flex h-8 min-w-10 shrink-0 items-center justify-center gap-0.5 whitespace-nowrap rounded-md px-1 text-xs text-dim active:bg-raised before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']"
      aria-label={`${props.label} 모두 켜기`}
      title={`꺼 둔 ${offCount}곳(/* … */)을 모두 켭니다`}
      onPointerDown={keepFocus}
      onMouseDown={keepFocus}
      onClick={turnAllOn}
    >
      <Eye size={14} />
      <span className="font-mono tabular-nums">{offCount}</span>
    </button>
  )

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
          const el = e.target
          const guard = imeGuard.current
          imeGuard.current = null
          const junkAt = guard && Date.now() < guard.until ? imeReinsertAt(el.value, guard.expected, guard.data) : null
          if (junkAt !== null) {
            // 조합 중에 값을 바꾼 뒤 IME가 조합하던 글자를 다시 넣었다 — 받지 않는다 (React가 칸을 바꾼 뒤의 값으로 되돌린다)
            requestAnimationFrame(() => area.current?.setSelectionRange(junkAt, junkAt))
            return
          }
          setCleared(null)
          quietAt.current = null
          typedAt.current = el.selectionStart === el.selectionEnd ? el.selectionStart : null
          setTyping(true)
          props.onChange(el.value)
          setToken(currentToken(el.value, el.selectionStart))
          setCaret({ start: el.selectionStart, end: el.selectionEnd })
        }}
        onCompositionStart={(e) => {
          composing.current = e.data ?? ''
          // 새로 조합을 시작했다 — 사용자가 치는 글자다 (앞서 조합하던 글자를 IME가 다시 넣는 것이 아니다)
          imeGuard.current = null
        }}
        onCompositionUpdate={(e) => (composing.current = e.data ?? '')}
        onCompositionEnd={() => (composing.current = null)}
        onSelect={syncToken}
        // 같은 자리를 다시 눌러도(커서가 그대로라 selectionchange가 없다) 커서를 옮긴 것으로 — 자동완성이 그 태그 전체로 찾는다
        onClick={() => {
          typedAt.current = null
          syncToken()
        }}
        autoFocus={props.autoFocus}
        onFocus={() => {
          setFocused(true)
          syncToken()
          props.toolRow?.activate()
        }}
        onBlur={() => {
          setFocused(false)
          composing.current = null
        }}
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
      {/* 도구 줄을 나눠 쓰는 칸은 마지막으로 누른 칸 아래에만 (toolRow) */}
      {(!props.toolRow || props.toolRow.shown) && (
        <div className="@container relative flex items-center justify-end gap-0.5 border-t border-line/60 px-1 py-1">
          {reason ? (
            <div className="mr-auto flex min-w-0 items-center gap-0.5">
              <span
                className="min-w-0 truncate pl-1.5 text-[11px] text-dim"
                title="강조·약화할 수 없는 곳입니다. 숫자 가중치 묶음(N::…::)은 묶음 안의 태그나 묶음 전체를, 주석 줄(#)·꺼 둔 곳(/* */) 밖의 태그를 고르세요."
              >
                {reason}
              </span>
              {offChip}
            </div>
          ) : emphasis ? (
            <div className="mr-auto flex min-w-0 items-center gap-0.5" onPointerDown={keepFocus} onMouseDown={keepFocus}>
              <button
                type="button"
                className={cx(tool, 'text-fg', offChip && narrowIcon)}
                aria-label={`${props.label} 강조`}
                disabled={!canWeigh(1)}
                onClick={() => weigh(1)}
              >
                <ArrowUp size={14} />
                <span className={offChip ? narrowHide : undefined}>강조</span>
              </button>
              <button
                type="button"
                className={cx(tool, 'text-fg', offChip && narrowIcon)}
                aria-label={`${props.label} 약화`}
                disabled={!canWeigh(-1)}
                onClick={() => weigh(-1)}
              >
                <ArrowDown size={14} />
                <span className={offChip ? narrowHide : undefined}>약화</span>
              </button>
              {emphasis.kind && (
                // 그래도 넘치면(가장 좁은 칸에 긴 가중치와 꺼짐 수) 이것이 줄어든다 — 단추끼리 겹치지 않게
                <span className="min-w-0 truncate font-mono text-[11px] tabular-nums text-accent" title="고른 글자의 가중치">
                  ×{formatWeight(emphasis.weight)}
                </span>
              )}
              {offChip}
            </div>
          ) : pasteError ? (
            <span className="mr-auto pl-1.5 text-xs text-danger">클립보드를 읽지 못했습니다</span>
          ) : (
            offCount > 0 && (
              <div className="mr-auto flex min-w-0 items-center gap-0.5" onPointerDown={keepFocus} onMouseDown={keepFocus}>
                <span className="shrink-0 pl-1.5 text-[11px] text-dim" title="꺼 둔 부분(/* … */)은 보내지 않습니다">
                  꺼짐 {offCount}
                </span>
                <button type="button" className={cx(tool, 'text-accent')} aria-label={`${props.label} 모두 켜기`} onClick={turnAllOn}>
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
      )}
      {focused && shownHits && shownHits.length > 0 && (
        <SuggestionBar
          onDismiss={() => setHits(null)}
          hits={shownHits}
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
