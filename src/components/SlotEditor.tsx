import { useLayoutEffect, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, Check, Copy, Folder, Plus, RotateCcw, Search, Trash2, User, X } from 'lucide-react'
import {
  SLOT_MODES,
  orderedCandidates,
  slotCarriesOver,
  weightedCandidates,
  type CastCursors,
  type CastOptions,
  type CastSlot,
  type SlotCandidate
} from '../nai/cast'
import { drawableCount, slotProblem, slotSequenceNext } from '../lib/castSummary'
import { setSectionsOpen, useSectionOpen } from '../lib/sections'
import { cx } from '../lib/util'
import { candidateName, useCharacters, type CharFolder, type Character, type RemovedSlots } from '../stores/characters'
import { toast } from '../stores/toast'
import { Button, IconButton, Row, Section, Sheet, SliderRow, Stepper, Toggle } from './ui'

/**
 * 처음 열 때 채울 것이 있는 구역(새 슬롯·빈 후보, 새 캐릭터의 프롬프트 칸)은 기억한 접힘 대신 펼쳐서 시작한다.
 * 그런 구역은 이번에만 쓰는 열쇠(`<열쇠>~new`)를 쓰고 열 때 펼친다 — 다른 슬롯·캐릭터에 기억한 접힘은 그대로 둔다.
 * 어느 구역이 그런지는 연 순간에 정한다 (후보를 넣자마자 기억한 접힘으로 도로 접히지 않게)
 */
export function useFreshKeys<K extends string>(
  base: Readonly<Record<K, string>>,
  fresh: () => Partial<Record<K, boolean>>
): Record<K, string> {
  const [keys] = useState(() => {
    const f = fresh()
    const out = { ...base } as Record<K, string>
    for (const k of Object.keys(base) as K[]) if (f[k]) out[k] = `${base[k]}~new`
    return out
  })
  useLayoutEffect(() => {
    const opened = (Object.keys(keys) as K[]).filter((k) => keys[k] !== base[k]).map((k) => keys[k])
    if (opened.length) setSectionsOpen(opened, true)
    // 연 순간 한 번만
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return keys
}

/** 내린 슬롯 알림 — "되돌리기"로 그 자리에 되돌린다 (순차 슬롯의 순서 자리도) */
export function toastRemovedSlots(r: RemovedSlots | null, text?: string): void {
  if (!r) return
  const n = r.removed.length
  toast(text ?? (n > 1 ? `슬롯 ${n}개를 내렸습니다` : '슬롯을 내렸습니다'), false, {
    label: '되돌리기',
    run: () => useCharacters.getState().restoreSlots(r)
  })
}

/** 몇 개 중 하나를 고르는 칩 줄 (모드 선택용) */
export function Segmented<T extends string>(props: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (v: T) => void
}): ReactNode {
  return (
    <div role="radiogroup" aria-label={props.label} className="flex gap-1 rounded-lg border border-line bg-field p-1">
      {props.options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={props.value === o.value}
          onClick={() => props.onChange(o.value)}
          className={cx(
            'h-9 min-w-0 flex-1 truncate rounded-md px-1 text-[13px]',
            props.value === o.value ? 'bg-accent text-accent-fg' : 'text-dim active:bg-raised'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 슬롯 한 줄 요약 — 제목(누가)과 설명(어떻게) */
export function slotSummary(
  slot: CastSlot,
  characters: readonly Character[],
  folders: readonly CharFolder[],
  seq?: { cursors: CastCursors; options: Pick<CastOptions, 'scope'> }
): { title: string; sub: string; short: string } {
  const names = slot.candidates.map((c) => candidateName(c, characters, folders))
  const list = names.length > 3 ? `${names.slice(0, 3).join(', ')} 외 ${names.length - 3}` : names.join(', ')
  const fixedName = characters.find((c) => c.id === slot.charId)?.name
  switch (slot.mode) {
    case 'fixed':
      return { title: fixedName ?? '(캐릭터를 고르세요)', sub: '고정', short: fixedName ?? '고정' }
    case 'random': {
      // 비중 0인 후보는 뽑히지 않으니 세지 않는다
      const n = drawableCount(slot, characters)
      return { title: list || '(후보를 추가하세요)', sub: `무작위 · ${n}명 중`, short: '무작위' }
    }
    case 'sequential': {
      const n = orderedCandidates(slot, characters).length
      const at = seq ? slotSequenceNext(slot, characters, seq.cursors, seq.options) : null
      const next = at && at.at > 0 ? (at.next ? ` · 다음 ${at.next}` : ' · 끝남') : ''
      return {
        title: list || '(후보를 추가하세요)',
        sub: `순차 · ${n}명${slot.wrap ? '' : ' · 한 바퀴만'}${next}`,
        short: '순차'
      }
    }
    case 'chance':
      return {
        title: list || fixedName || '(후보를 추가하세요)',
        sub: `확률 ${slot.chance}%`,
        short: `${slot.chance}%`
      }
  }
}

/** 폴더 필터: 'all' = 전체, null = 미분류, number = 폴더 id */
type FolderFilter = 'all' | null | number

/** 라이브러리 찾기 — 이름이나 고정 프롬프트에 찾는 말이 들어 있는가 (대소문자 무시, 빈 말이면 모두) */
export function matchesLibraryQuery(c: Pick<Character, 'name' | 'base'>, query: string): boolean {
  const q = query.trim().toLowerCase()
  return !q || c.name.toLowerCase().includes(q) || c.base.toLowerCase().includes(q)
}

/** 라이브러리 목록을 이름·프롬프트로 찾고 폴더로 거른다 */
export function useLibraryFilter(characters: readonly Character[]): {
  query: string
  setQuery: (q: string) => void
  folder: FolderFilter
  setFolder: (f: FolderFilter) => void
  shown: Character[]
} {
  const [query, setQuery] = useState('')
  const [folder, setFolder] = useState<FolderFilter>('all')
  const shown = characters.filter((c) => (folder === 'all' || c.folderId === folder) && matchesLibraryQuery(c, query))
  return { query, setQuery, folder, setFolder, shown }
}

export function chipClass(active: boolean): string {
  return cx(
    'h-9 shrink-0 rounded-full border px-3 text-[13px]',
    active ? 'border-accent bg-accent/15 text-accent' : 'border-line text-dim'
  )
}

export function SearchBox(props: { value: string; onChange: (v: string) => void; label: string; autoFocus?: boolean }): ReactNode {
  return (
    <div className="relative">
      <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
      <input
        aria-label={props.label}
        type="search"
        autoFocus={props.autoFocus}
        value={props.value}
        placeholder="이름·프롬프트로 찾기"
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(e) => props.onChange(e.target.value)}
        className="h-10 w-full rounded-lg border border-line bg-field pl-9 pr-3 text-sm text-fg placeholder:text-dim/60"
      />
    </div>
  )
}

/** 후보 고르기: 폴더(통째로)와 캐릭터를 여러 개 골라 한 번에 추가 */
function CandidatePicker(props: { slot: CastSlot; onClose: () => void }): ReactNode {
  const { characters, folders, patchSlot } = useCharacters()
  const lib = useLibraryFilter(characters)
  const has = (kind: 'char' | 'folder', id: number | null): boolean =>
    props.slot.candidates.some((c) => c.kind === kind && c.id === id)
  const [picked, setPicked] = useState<SlotCandidate[]>([])
  const isPicked = (kind: 'char' | 'folder', id: number | null): boolean =>
    picked.some((c) => c.kind === kind && c.id === id)
  const toggle = (kind: 'char' | 'folder', id: number | null): void =>
    setPicked((p) =>
      isPicked(kind, id) ? p.filter((c) => !(c.kind === kind && c.id === id)) : [...p, { kind, id, weight: 1 }]
    )
  const folderRows: { id: number | null; name: string; count: number }[] = [
    ...folders.map((f) => ({ id: f.id, name: f.name, count: characters.filter((c) => c.folderId === f.id).length })),
    { id: null, name: '미분류', count: characters.filter((c) => c.folderId === null).length }
  ].filter((f) => f.count > 0)
  const pickedFolders = picked.filter((c) => c.kind === 'folder').length
  const box = (on: boolean): ReactNode => (
    <span
      className={cx(
        'flex h-5 w-5 shrink-0 items-center justify-center rounded border',
        on ? 'border-accent bg-accent text-accent-fg' : 'border-dim'
      )}
    >
      {on && <Check size={14} strokeWidth={3} />}
    </span>
  )
  return (
    <Sheet
      title="후보 추가"
      onClose={props.onClose}
      footer={
        <Button
          variant="primary"
          className="flex-1"
          disabled={!picked.length}
          onClick={() => {
            patchSlot(props.slot.id, { candidates: [...props.slot.candidates, ...picked] })
            props.onClose()
          }}
        >
          {picked.length ? `${picked.length}개 추가` : '후보를 고르세요'}
        </Button>
      }
    >
      {folderRows.length > 0 && (
        <div className="mb-3">
          <Section
            persistKey="pick.folders"
            title="폴더 통째로"
            hint="그 폴더의 캐릭터 중에서 뽑습니다"
            summary={`${folderRows.length}개${pickedFolders ? ` · ${pickedFolders}개 고름` : ''}`}
          >
            <ul className="mb-1 flex flex-col gap-1">
              {folderRows.map((f) => {
                const already = has('folder', f.id)
                const on = isPicked('folder', f.id)
                return (
                  <li key={f.id ?? 'none'}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      disabled={already}
                      onClick={() => toggle('folder', f.id)}
                      className={cx(
                        'flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left disabled:opacity-40',
                        on ? 'border-accent' : 'border-line'
                      )}
                    >
                      {box(on)}
                      <Folder size={15} className="shrink-0 text-dim" />
                      <span className="min-w-0 flex-1 truncate text-sm">{f.name}</span>
                      <span className="shrink-0 text-[11px] text-dim">{already ? '추가됨' : `${f.count}명`}</span>
                    </button>
                  </li>
                )
              })}
            </ul>
          </Section>
        </div>
      )}
      <h3 className="mb-1 text-xs text-dim">캐릭터</h3>
      <SearchBox label="캐릭터 찾기" value={lib.query} onChange={lib.setQuery} />
      <div className="scroll-thin -mx-3 mt-2 flex gap-1.5 overflow-x-auto px-3 pb-2">
        <button type="button" className={chipClass(lib.folder === 'all')} onClick={() => lib.setFolder('all')}>
          전체
        </button>
        <button type="button" className={chipClass(lib.folder === null)} onClick={() => lib.setFolder(null)}>
          미분류
        </button>
        {folders.map((f) => (
          <button key={f.id} type="button" className={chipClass(lib.folder === f.id)} onClick={() => lib.setFolder(f.id)}>
            {f.name}
          </button>
        ))}
      </div>
      {lib.shown.length === 0 ? (
        <p className="py-6 text-center text-xs text-dim">캐릭터가 없습니다</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {lib.shown.map((c) => {
            const already = has('char', c.id)
            const on = isPicked('char', c.id)
            return (
              <li key={c.id}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={`${c.name} 후보`}
                  disabled={already}
                  onClick={() => toggle('char', c.id)}
                  className={cx(
                    'flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left disabled:opacity-40',
                    on ? 'border-accent' : 'border-line'
                  )}
                >
                  {box(on)}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{c.name}</span>
                    <span className="block truncate font-mono text-[11px] text-dim">{c.base || '(빈 고정 프롬프트)'}</span>
                  </span>
                  {already && <span className="shrink-0 text-[11px] text-dim">추가됨</span>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Sheet>
  )
}

/** 고정 슬롯의 캐릭터 고르기 (하나) */
function FixedPicker(props: { slot: CastSlot; persistKey: string }): ReactNode {
  const { characters, folders, patchSlot } = useCharacters()
  const lib = useLibraryFilter(characters)
  const chosen = characters.find((c) => c.id === props.slot.charId)
  return (
    <Section persistKey={props.persistKey} title="캐릭터" summary={chosen?.name} warn={chosen ? null : '캐릭터 없음'}>
      {!chosen && <p className="mb-1.5 text-xs text-danger">캐릭터를 고르세요 — 고르지 않으면 이 슬롯은 비어 있습니다</p>}
      <SearchBox label="캐릭터 찾기" value={lib.query} onChange={lib.setQuery} />
      <div className="scroll-thin -mx-3 mt-2 flex gap-1.5 overflow-x-auto px-3 pb-2">
        <button type="button" className={chipClass(lib.folder === 'all')} onClick={() => lib.setFolder('all')}>
          전체
        </button>
        <button type="button" className={chipClass(lib.folder === null)} onClick={() => lib.setFolder(null)}>
          미분류
        </button>
        {folders.map((f) => (
          <button key={f.id} type="button" className={chipClass(lib.folder === f.id)} onClick={() => lib.setFolder(f.id)}>
            {f.name}
          </button>
        ))}
      </div>
      {lib.shown.length === 0 ? (
        <p className="py-6 text-center text-xs text-dim">캐릭터가 없습니다</p>
      ) : (
        <ul role="radiogroup" aria-label="고정 캐릭터" className="flex flex-col gap-1">
          {lib.shown.map((c) => {
            const on = props.slot.charId === c.id
            return (
              <li key={c.id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={c.name}
                  onClick={() => patchSlot(props.slot.id, { charId: c.id })}
                  className={cx(
                    'flex w-full items-center gap-2.5 rounded-md border px-2.5 py-2 text-left',
                    on ? 'border-accent bg-accent/10' : 'border-line'
                  )}
                >
                  <span
                    className={cx(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border',
                      on ? 'border-accent bg-accent text-accent-fg' : 'border-dim'
                    )}
                  >
                    {on && <Check size={13} strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{c.name}</span>
                    <span className="block truncate font-mono text-[11px] text-dim">{c.base || '(빈 고정 프롬프트)'}</span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

/** 슬롯 편집의 접는 구역 열쇠 ('naip-sections'에 기억 — 모든 슬롯에 같이 적용) */
const SLOT_SECTIONS = {
  mode: 'slot.mode',
  fixed: 'slot.fixed',
  chance: 'slot.chance',
  order: 'slot.order',
  candidates: 'slot.candidates'
} as const

/**
 * 출연 슬롯 편집 — 고친 내용은 바로 반영된다.
 * fresh = "슬롯 추가"로 방금 만든 슬롯: 모드·후보를 펼쳐서 열고, 후보도 캐릭터도 없이 닫으면 슬롯을 넣지 않는다
 */
export function SlotEditor(props: { slotId: number; onClose: () => void; fresh?: boolean }): ReactNode {
  const s = useCharacters()
  const slot = s.slots.find((x) => x.id === props.slotId)
  const [picking, setPicking] = useState(false)
  // 비어 있는 것은 기억한 접힘과 상관없이 펼쳐서 연다 (다른 슬롯에서 접은 "후보"가 새 슬롯의 할 일을 가리지 않게)
  const keys = useFreshKeys(SLOT_SECTIONS, () => ({
    mode: props.fresh,
    candidates: !slot?.candidates.length,
    fixed: slot?.charId === null
  }))
  const [candOpen] = useSectionOpen(keys.candidates)
  /** 방금 만든 슬롯이 아직 비었는가 (후보도 고정 캐릭터도 없음) */
  const emptyNew = (x: CastSlot | undefined): boolean => !!props.fresh && !!x && !x.candidates.length && x.charId === null
  const close = (): void => {
    const now = useCharacters.getState().slots.find((x) => x.id === props.slotId)
    if (now && emptyNew(now)) {
      useCharacters.getState().takeSlots([now.id])
      toast('후보를 고르지 않아 슬롯을 넣지 않았습니다')
    }
    props.onClose()
  }
  if (!slot) return null
  const summary = slotSummary(slot, s.characters, s.folders)
  const problem = slotProblem({ ...slot, enabled: true }, s.characters)
  const index = s.slots.indexOf(slot)
  const seq = slotSequenceNext(slot, s.characters, s.cursors, s.options)
  // 장마다 + 한 바퀴만은 배치마다 첫 후보부터 (이어 가지 않는다)
  const carries = slotCarriesOver(slot, s.options)
  const patch = (p: Partial<Omit<CastSlot, 'id'>>): void => s.patchSlot(slot.id, p)
  const weighted = slot.mode === 'random' || slot.mode === 'chance'
  const totalWeight = slot.candidates.reduce((a, c) => a + Math.max(0, c.weight), 0)
  // 확률 슬롯만 후보가 없을 때 고정 캐릭터로 뽑는다 (weightedCandidates) — 숨기지 않고 보여 준다
  const fallback =
    slot.mode === 'chance' && !slot.candidates.length ? weightedCandidates(slot, s.characters)[0]?.char : undefined
  const moveCandidate = (i: number, dir: -1 | 1): void => {
    const j = i + dir
    if (j < 0 || j >= slot.candidates.length) return
    const next = [...slot.candidates]
    ;[next[i], next[j]] = [next[j], next[i]]
    patch({ candidates: next })
  }
  const setMode = (mode: CastSlot['mode']): void => {
    // 모드를 바꿔도 고른 캐릭터를 잃지 않게 — 고정 캐릭터 ↔ 첫 후보를 서로 채워 준다
    if (mode !== 'fixed' && !slot.candidates.length && slot.charId !== null) {
      return patch({ mode, candidates: [{ kind: 'char', id: slot.charId, weight: 1 }] })
    }
    if (mode === 'fixed' && slot.charId === null) {
      const first = slot.candidates.find((c) => c.kind === 'char')
      return patch({ mode, charId: first?.id ?? null })
    }
    patch({ mode })
  }

  return (
    <>
      <Sheet
        title={`슬롯 ${index + 1}`}
        onClose={close}
        footer={
          <>
            <Button
              variant="danger"
              onClick={() => {
                const r = s.takeSlots([slot.id])
                props.onClose()
                // 방금 만든 빈 슬롯은 되돌릴 것이 없다
                if (!emptyNew(slot)) toastRemovedSlots(r, `슬롯 ${index + 1}을(를) 지웠습니다`)
              }}
            >
              <Trash2 size={16} />
              삭제
            </Button>
            <Button onClick={() => s.duplicateSlot(slot.id)}>
              <Copy size={16} />
              복제
            </Button>
            <Button variant="primary" className="flex-1" onClick={close}>
              완료
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <div className="rounded-lg border border-line bg-field px-3">
            <Row label="이 슬롯 사용" hint={slot.enabled ? undefined : '비활성 — 생성할 때 이 슬롯은 건너뜁니다'}>
              <Toggle label="이 슬롯 사용" checked={slot.enabled} onChange={(enabled) => patch({ enabled })} />
            </Row>
          </div>
          <Section
            persistKey={keys.mode}
            title="누가 나올지"
            summary={SLOT_MODES.find((m) => m.value === slot.mode)?.label}
          >
            <Segmented label="슬롯 모드" value={slot.mode} options={SLOT_MODES} onChange={setMode} />
            <p className="mt-1.5 text-xs text-dim">
              {slot.mode === 'fixed' && '정한 캐릭터가 매번 나옵니다.'}
              {slot.mode === 'random' && '후보 중 한 명을 비중에 따라 뽑습니다. 폴더는 그 안의 캐릭터가 비중을 나눠 갖습니다.'}
              {slot.mode === 'sequential' &&
                (s.options.scope === 'batch'
                  ? '후보를 위에서부터 차례로 한 명씩, 새 배치마다 다음 사람으로 씁니다. 폴더는 라이브러리 순서로 펼칩니다.'
                  : `후보를 위에서부터 차례로 한 명씩, 장마다 다음 사람으로 씁니다. ${
                      carries ? '1장씩 생성해도 이어 갑니다.' : '한 바퀴만이라 배치마다 첫 후보부터 씁니다.'
                    } 폴더는 라이브러리 순서로 펼칩니다.`)}
              {slot.mode === 'chance' && '정한 확률로만 나옵니다. 나올 때는 후보 중 비중에 따라 한 명을 뽑습니다.'}
            </p>
          </Section>

          {slot.mode === 'fixed' ? (
            <FixedPicker slot={slot} persistKey={keys.fixed} />
          ) : (
            <>
              {slot.mode === 'chance' && (
                <Section persistKey={keys.chance} title="확률" summary={`${slot.chance}%`}>
                  <div className="rounded-lg border border-line bg-field px-3">
                    <SliderRow
                      label="나올 확률"
                      value={slot.chance}
                      min={0}
                      max={100}
                      step={5}
                      format={(v) => `${v}%`}
                      onChange={(chance) => patch({ chance })}
                    />
                  </div>
                </Section>
              )}
              {slot.mode === 'sequential' && (
                <Section
                  persistKey={keys.order}
                  title="순서"
                  summary={
                    seq && seq.at > 0
                      ? seq.next
                        ? `다음 ${seq.next}`
                        : '끝남'
                      : slot.wrap
                        ? '끝까지 가면 처음부터'
                        : carries
                          ? '한 바퀴만'
                          : '배치마다 한 바퀴'
                  }
                >
                  <div className="rounded-lg border border-line bg-field px-3">
                    {seq && seq.at > 0 && (
                      <Row
                        label={seq.next ? `다음 차례: ${seq.next}` : '순서가 끝났습니다'}
                        hint={seq.next ? '다음 생성은 이 후보부터 씁니다' : '처음부터를 누를 때까지 이 슬롯은 비웁니다'}
                      >
                        <Button onClick={() => s.resetCursors([`slot:${slot.id}`])}>
                          <RotateCcw size={16} />
                          처음부터
                        </Button>
                      </Row>
                    )}
                    <Row
                      label="끝까지 가면 처음부터"
                      hint={
                        slot.wrap
                          ? '후보를 다 쓰면 다시 첫 후보부터 — 1장씩 생성해도 다음 후보로 이어 갑니다'
                          : carries
                            ? '후보를 한 바퀴 다 쓰면 그 뒤 배치는 이 슬롯을 비웁니다'
                            : '끄면 배치마다 첫 후보부터 한 바퀴 — 후보보다 많은 장은 이 슬롯을 비웁니다'
                      }
                    >
                      <Toggle label="끝까지 가면 처음부터" checked={slot.wrap} onChange={(wrap) => patch({ wrap })} />
                    </Row>
                  </div>
                </Section>
              )}
              <Section
                persistKey={keys.candidates}
                title={`후보 ${slot.candidates.length}`}
                summary={slot.candidates.length ? summary.title : fallback ? `없음 — ${fallback.name}` : '없음'}
                warn={problem}
                right={candOpen && weighted && slot.candidates.length > 0 && <span className="text-dim">비중 (뽑힐 몫)</span>}
              >
                {problem && slot.candidates.length > 0 && (
                  <p className="mb-1 text-xs text-danger">
                    {problem === '비중이 모두 0'
                      ? '비중이 모두 0이라 이 슬롯은 비어 있습니다'
                      : '후보 폴더가 비었거나 지워진 캐릭터라 이 슬롯은 비어 있습니다'}
                  </p>
                )}
                {slot.candidates.length === 0 ? (
                  <p
                    className={cx(
                      'rounded-lg border border-dashed px-3 py-4 text-center text-xs',
                      problem ? 'border-danger/50 text-danger' : 'border-line text-dim'
                    )}
                  >
                    {fallback
                      ? `후보가 없어 고정 캐릭터 ${fallback.name}이(가) 확률대로 나옵니다`
                      : '후보가 없으면 이 슬롯은 비어 있습니다'}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-1">
                    {slot.candidates.map((cand, i) => {
                      const name = candidateName(cand, s.characters, s.folders)
                      const share = totalWeight > 0 ? Math.round((Math.max(0, cand.weight) / totalWeight) * 100) : 0
                      return (
                        <li
                          key={`${cand.kind}-${cand.id ?? 'none'}`}
                          className="flex items-center gap-1 rounded-lg border border-line bg-field py-1 pl-2.5 pr-1"
                        >
                          {cand.kind === 'folder' ? (
                            <Folder size={15} className="shrink-0 text-accent" aria-label="폴더" />
                          ) : (
                            <User size={15} className="shrink-0 text-dim" aria-label="캐릭터" />
                          )}
                          <span className="ml-1 min-w-0 flex-1">
                            <span className="block truncate text-sm">{name}</span>
                            {weighted && <span className="block text-[11px] text-dim">{share}%</span>}
                          </span>
                          {weighted ? (
                            <Stepper
                              label={`${name} 비중`}
                              value={cand.weight}
                              min={0}
                              max={99}
                              onChange={(weight) =>
                                patch({ candidates: slot.candidates.map((c, j) => (j === i ? { ...c, weight } : c)) })
                              }
                            />
                          ) : (
                            <>
                              <IconButton label="위로" disabled={i === 0} onClick={() => moveCandidate(i, -1)}>
                                <ArrowUp size={16} />
                              </IconButton>
                              <IconButton
                                label="아래로"
                                disabled={i === slot.candidates.length - 1}
                                onClick={() => moveCandidate(i, 1)}
                              >
                                <ArrowDown size={16} />
                              </IconButton>
                            </>
                          )}
                          <IconButton
                            label={`${name} 후보에서 빼기`}
                            onClick={() => patch({ candidates: slot.candidates.filter((_, j) => j !== i) })}
                          >
                            <X size={16} />
                          </IconButton>
                        </li>
                      )
                    })}
                  </ul>
                )}
                <Button className="mt-2 w-full" onClick={() => setPicking(true)}>
                  <Plus size={16} />
                  후보 추가 (캐릭터·폴더)
                </Button>
              </Section>
            </>
          )}
        </div>
      </Sheet>
      {picking && <CandidatePicker slot={slot} onClose={() => setPicking(false)} />}
    </>
  )
}
