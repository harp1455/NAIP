import { Fragment, useMemo, useState, type ReactNode } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Dices,
  FolderPlus,
  Layers,
  MapPin,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Users,
  X
} from 'lucide-react'
import { modelCapabilities } from '../nai/models'
import {
  checkPeopleCount,
  createDrawState,
  fixPeopleCount,
  mulberry32,
  resolveCast,
  type CastCursors,
  type CastResolution
} from '../nai/cast'
import {
  castOptionsSummary,
  castPreviewWarning,
  castSlotsSummary,
  castSlotsWarning,
  librarySummary,
  sequenceMoved,
  slotProblem
} from '../lib/castSummary'
import { useSectionOpen, type SectionEntry } from '../lib/sections'
import { cx } from '../lib/util'
import { snapshotCastPlan, useCharacters, type Character } from '../stores/characters'
import { mergePromptParts, usePrompt } from '../stores/prompt'
import { toast } from '../stores/toast'
import { CastSetSheet } from './CastSetSheet'
import { CharacterEditor } from './CharacterEditor'
import { LibraryTree } from './LibraryTree'
import { PositionCanvas } from './PositionCanvas'
import {
  SearchBox,
  Segmented,
  slotSummary,
  SlotEditor,
  toastRemovedSlots,
  useLibraryFilter
} from './SlotEditor'
import { Button, FoldAllButton, IconButton, Row, Section, Sheet, Toggle } from './ui'

/** 캐릭터 시트의 접는 구역 (열쇠는 'naip-sections'에 기억) — 뽑기 설정·위치는 처음에 접어 둔다 (예전과 같게) */
const SHEET_SECTIONS = {
  slots: { key: 'char.slots', defaultOpen: true },
  options: { key: 'char.options', defaultOpen: false },
  preview: { key: 'char.preview', defaultOpen: true },
  position: { key: 'char.position', defaultOpen: false },
  library: { key: 'char.library', defaultOpen: true }
} as const satisfies Record<string, SectionEntry>

/**
 * 시드 난수로 한 배치를 처음부터 n장째까지 뽑아 n장째 결과 (같은 시드면 늘 같은 결과 — 렌더가 두 번 돌아도 안전).
 * 배치에 한 번 순차는 다음 배치가 시작할 자리(cursors)에서 뽑는다 — 미리보기는 자리를 넘기지 않는다
 */
function previewDraw(seed: number, n: number, max: number, cursors: CastCursors): CastResolution {
  const plan = snapshotCastPlan()
  const state = createDrawState(cursors)
  const rng = mulberry32(seed)
  let res = resolveCast(plan, state, rng, max)
  for (let i = 1; i < n; i++) res = resolveCast(plan, state, rng, max)
  return res
}

/** "이번 장 예시" — 지금 슬롯 설정으로 한 장씩 뽑아 본다 (순차·배치에 한 번은 배치 안에서처럼 이어서) */
function CastPreview(props: { max: number }): ReactNode {
  const s = useCharacters()
  const p = usePrompt()
  const [n, setN] = useState(1)
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 2 ** 32))
  // 슬롯·라이브러리·한도·순서 자리가 바뀌면 같은 시드로 다시, "다음 장"은 같은 배치의 다음 장, "처음부터"는 새 배치
  const res: CastResolution = useMemo(
    () => previewDraw(seed, n, props.max, s.cursors),
    [s.slots, s.characters, s.options, s.cursors, props.max, seed, n] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const main = mergePromptParts(p)
  const check = checkPeopleCount(main, res.chars.length)
  const fix = s.options.autoCountTags ? fixPeopleCount(main, res.chars) : null
  const [open] = useSectionOpen(SHEET_SECTIONS.preview.key, SHEET_SECTIONS.preview.defaultOpen)
  if (!s.slots.some((x) => x.enabled)) return null
  return (
    <Section
      card
      persistKey={SHEET_SECTIONS.preview.key}
      defaultOpen={SHEET_SECTIONS.preview.defaultOpen}
      icon={<Users size={16} className="shrink-0 text-accent" />}
      title="이번 장 예시"
      hint={`${n}장째 · ${res.chars.length}명`}
      summary={res.chars.length ? `${n}장째 · ${res.chars.map((c) => c.name).join(', ')}` : `${n}장째 · 아무도 안 나옴`}
      warn={castPreviewWarning(res, check, !!fix)}
      right={
        open && (
          <>
            <button
              type="button"
              className="flex h-10 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-dim active:bg-raised"
              onClick={() => {
                setN(1)
                setSeed(Math.floor(Math.random() * 2 ** 32))
              }}
            >
              <RotateCcw size={13} />
              처음부터
            </button>
            <button
              type="button"
              className="flex h-10 shrink-0 items-center gap-1 rounded-md px-2 text-xs text-accent active:bg-raised"
              onClick={() => setN(n + 1)}
            >
              <Dices size={14} />
              다음 장
            </button>
          </>
        )
      }
    >
      {res.chars.length === 0 ? (
        <p className="py-2 text-center text-xs text-dim">이번 장에는 캐릭터가 나오지 않습니다</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {res.chars.map((c) => (
            <li key={`${c.slotId}-${c.charId}`} className="rounded-md border border-line bg-panel px-2.5 py-2">
              <div className="flex items-center gap-1.5">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.name}</span>
                <span className="shrink-0 text-[11px] text-dim">
                  슬롯 {s.slots.findIndex((x) => x.id === c.slotId) + 1}
                  {c.center ? ' · 위치 지정' : ''}
                </span>
              </div>
              {c.variations.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {c.variations.map((v) => (
                    <span key={v.groupId} className="rounded-full bg-raised px-2 py-0.5 text-[11px]">
                      {v.group}: {v.label}
                    </span>
                  ))}
                </div>
              )}
              <p className="mt-1 line-clamp-3 break-words font-mono text-[11px] text-dim">{c.prompt}</p>
            </li>
          ))}
        </ul>
      )}
      {res.notes.map((note) => (
        <p key={note} className={cx('mt-1.5 text-xs', res.dropped.length && note.startsWith('모델') ? 'text-danger' : 'text-dim')}>
          {note}
        </p>
      ))}
      {check?.conflict && (
        <p className={cx('mt-1.5 text-xs', fix ? 'text-dim' : 'text-danger')}>
          메인 프롬프트의 인원 태그({check.tags.join(', ')})와 캐릭터 {check.actual}명이 맞지 않습니다
          {fix ? ` → 보낼 때 "${fix.to}"(으)로 고칩니다` : ''}
        </p>
      )}
    </Section>
  )
}

/**
 * 슬롯 줄의 설명 ("2번 · 순차 · 3명 · 다음 서연") — " · " 조각 단위로 다음 줄로 넘긴다.
 * 한 줄 말줄임이면 좁은 화면(360px)에서 정작 중요한 "다음 서연"이 잘린다. 조각 하나가 줄보다 길면 그 조각만 줄인다
 */
export function SlotSubLine(props: { parts: readonly string[]; className?: string }): ReactNode {
  return (
    <span className={props.className}>
      {props.parts.map((part, i) => (
        <Fragment key={i}>
          {/* 점은 앞 조각에 붙여 줄 머리에 오지 않게 */}
          {i > 0 && '\u00a0· '}
          <span className="inline-block max-w-full truncate align-top">{part}</span>
        </Fragment>
      ))}
    </span>
  )
}

function CastOptionsPanel(): ReactNode {
  const { options, setOptions, cursors, resetCursors, slots, characters } = useCharacters()
  // 지금 이어 가는 순차 슬롯·변형 그룹이 첫 차례를 지났으면 되돌리기를 보여 준다 (쓰이지 않는 옛 자리는 세지 않는다)
  const moved = sequenceMoved(cursors, slots, characters, options)
  return (
    <Section
      card
      persistKey={SHEET_SECTIONS.options.key}
      defaultOpen={SHEET_SECTIONS.options.defaultOpen}
      icon={<SlidersHorizontal size={16} className="shrink-0 text-accent" />}
      title="뽑기 설정"
      summary={`${castOptionsSummary(options)}${moved ? ' · 순서 이어 가는 중' : ''}`}
    >
      <h4 className="mb-1 text-xs text-dim">무작위·순차·확률 슬롯을 뽑는 때</h4>
      <Segmented
        label="뽑는 때"
        value={options.scope}
        options={[
          { value: 'image', label: '장마다' },
          { value: 'batch', label: '배치에 한 번' }
        ]}
        onChange={(scope) => setOptions({ scope })}
      />
      <p className="mt-1.5 text-xs text-dim">
        {options.scope === 'batch'
          ? '배치 안에서는 처음 뽑은 결과를 계속 씁니다. 순차 슬롯은 새 배치마다 다음 후보로 넘어갑니다. 변형은 그룹 설정대로 뽑습니다.'
          : '장마다 새로 뽑습니다. 순차 슬롯은 장마다 다음 후보로 — 1장씩 생성해도 이어 갑니다("한 바퀴만" 슬롯은 배치마다 처음부터). 변형은 그룹 설정대로 뽑습니다.'}
      </p>
      {moved && (
        <Row label="순서 처음부터" hint="순차 슬롯·변형 그룹을 모두 다음 생성부터 첫 후보·항목으로 되돌립니다">
          <Button
            onClick={() => {
              if (window.confirm('순차 슬롯·변형 그룹을 모두 다음 생성부터 처음으로 되돌릴까요?')) resetCursors()
            }}
          >
            <RotateCcw size={16} />
            처음부터
          </Button>
        </Row>
      )}
      <Row label="같은 캐릭터 중복 허용" hint="끄면 한 장에 같은 캐릭터가 두 슬롯에 나오지 않습니다">
        <Toggle
          label="같은 캐릭터 중복 허용"
          checked={options.allowDuplicates}
          onChange={(allowDuplicates) => setOptions({ allowDuplicates })}
        />
      </Row>
      <Row label="씬마다 따로 뽑기" hint="씬 여러 개를 돌릴 때 씬이 바뀌면 순서·배치 뽑기를 그 배치의 시작 자리부터 다시">
        <Toggle label="씬마다 따로 뽑기" checked={options.perScene} onChange={(perScene) => setOptions({ perScene })} />
      </Row>
      <Row label="인원 태그 자동 고침" hint="메인 프롬프트의 2girls·solo 등을 실제 캐릭터 수에 맞춰 고쳐 보냅니다">
        <Toggle
          label="인원 태그 자동 고침"
          checked={options.autoCountTags}
          onChange={(autoCountTags) => setOptions({ autoCountTags })}
        />
      </Row>
    </Section>
  )
}

/** 캐릭터 창의 두 화면 — 기본(출연·라이브러리)과 고급(뽑기 슬롯·뽑기 설정·예시·위치) */
export type CharacterTab = 'basic' | 'advanced'

export function CharacterSheet(props: { onClose: () => void; initialTab?: CharacterTab }): ReactNode {
  const [tab, setTab] = useState<CharacterTab>(props.initialTab ?? 'basic')
  const s = useCharacters()
  const model = usePrompt((p) => p.params.model)
  const max = modelCapabilities(model).maxCharacters
  const lib = useLibraryFilter(s.characters)
  const [editing, setEditing] = useState<Partial<Character> | null>(null)
  const [slotOpen, setSlotOpen] = useState<{ id: number; fresh: boolean } | null>(null)
  const [setsOpen, setSetsOpen] = useState(false)
  const [slotsOpen] = useSectionOpen(SHEET_SECTIONS.slots.key, SHEET_SECTIONS.slots.defaultOpen)
  const [libraryOpen] = useSectionOpen(SHEET_SECTIONS.library.key, SHEET_SECTIONS.library.defaultOpen)
  const { width, height } = usePrompt((p) => p.params)

  // 라이브러리 체크: 켜진 고정 슬롯이 있으면 출연, 꺼 둔 고정 슬롯만 있으면 "꺼짐" (누르면 다시 켠다)
  const fixedOn = new Set(s.slots.filter((x) => x.mode === 'fixed' && x.enabled && x.charId !== null).map((x) => x.charId))
  const fixedOff = new Set(s.slots.filter((x) => x.mode === 'fixed' && !x.enabled && x.charId !== null).map((x) => x.charId))
  const tapLibrary = (c: Character): void => {
    const mine = s.slots.filter((x) => x.mode === 'fixed' && x.charId === c.id)
    if (!mine.some((x) => x.enabled)) return s.toggleFixed(c.id)
    const r = s.takeSlots(mine.map((x) => x.id))
    // 정해 둔 위치가 있던 슬롯은 다시 눌러도 위치가 돌아오지 않으니 되돌리기를 준다
    if (r?.removed.some((x) => x.slot.center)) toastRemovedSlots(r, `${c.name}을(를) 내렸습니다 (정한 위치 포함)`)
  }
  const enabled = s.slots.filter((x) => x.enabled)
  const placed = enabled.filter((x) => x.center).length
  // "모두 접기"는 지금 보이는 구역만 (예시·위치는 켜진 슬롯이 있을 때만 보인다)
  const visibleSections: SectionEntry[] =
    tab === 'basic'
      ? [SHEET_SECTIONS.slots, SHEET_SECTIONS.library]
      : [SHEET_SECTIONS.options, ...(enabled.length ? [SHEET_SECTIONS.preview, SHEET_SECTIONS.position] : [])]
  const drawn = s.slots.filter((x) => x.mode !== 'fixed').length

  return (
    <>
      <Sheet
        title="캐릭터"
        onClose={props.onClose}
        actions={<FoldAllButton sections={visibleSections} />}
        footer={
          <Button
            variant="primary"
            className="flex-1"
            onClick={() => setEditing({ folderId: null })}
          >
            <Plus size={16} />
            캐릭터 추가
          </Button>
        }
      >
        <div className="mb-2">
          <Segmented
            label="캐릭터 화면"
            value={tab}
            options={[
              { value: 'basic', label: '출연 · 라이브러리' },
              { value: 'advanced', label: drawn ? `뽑기 · 위치 (슬롯 ${drawn})` : '뽑기 · 위치 (고급)' }
            ]}
            onChange={setTab}
          />
        </div>
        {tab === 'basic' && (
        <Section
          persistKey={SHEET_SECTIONS.slots.key}
          defaultOpen={SHEET_SECTIONS.slots.defaultOpen}
          title={
            <>
              출연 슬롯{' '}
              <span className={cx('font-mono', enabled.length > max && 'text-danger')}>
                {enabled.length}/{max}
              </span>
            </>
          }
          summary={castSlotsSummary(s.slots, s.characters)}
          warn={castSlotsWarning(s.slots, s.characters, max)}
          right={
            slotsOpen && (
              <>
                <button
                  type="button"
                  className="flex h-10 items-center gap-1 px-1.5 text-xs text-accent"
                  onClick={() => setSetsOpen(true)}
                >
                  <Layers size={13} />
                  출연 세트{s.castSets.length ? ` ${s.castSets.length}` : ''}
                </button>
                {s.slots.length > 0 && (
                  <button
                    type="button"
                    className="h-10 px-1.5 text-xs text-dim"
                    onClick={() => toastRemovedSlots(s.takeSlots(s.slots.map((x) => x.id)))}
                  >
                    모두 내리기
                  </button>
                )}
              </>
            )
          }
        >
          {enabled.length > max && (
            <p className="mb-1 text-xs text-danger">모델 한도 {max}명을 넘는 캐릭터는 뒤에서부터 빼고 보냅니다</p>
          )}
          {s.slots.length === 0 ? (
            <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-xs text-dim">
              아래 라이브러리에서 캐릭터를 누르면 출연합니다. 무작위·순차·확률 슬롯은 위의 "뽑기 · 위치"에서 만듭니다
            </p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {s.slots.map((slot, i) => {
                const sum = slotSummary(slot, s.characters, s.folders, { cursors: s.cursors, options: s.options })
                const problem = slotProblem(slot, s.characters)
                return (
                  <li key={slot.id} className={cx('rounded-lg border bg-field', problem ? 'border-danger/50' : 'border-line')}>
                    <div className="flex items-center gap-1 py-1 pl-3 pr-1">
                      <Toggle
                        label={`슬롯 ${i + 1} 사용`}
                        checked={slot.enabled}
                        onChange={(on) => s.patchSlot(slot.id, { enabled: on })}
                      />
                      <button
                        type="button"
                        aria-label={`슬롯 ${i + 1} 편집`}
                        className="ml-2 flex min-w-0 flex-1 flex-col py-1 text-left"
                        onClick={() => setSlotOpen({ id: slot.id, fresh: false })}
                      >
                        <span className={cx('truncate', !slot.enabled && 'text-dim')}>{sum.title}</span>
                        <SlotSubLine
                          className={cx(
                            'text-[11px]',
                            problem ? 'text-danger' : slot.mode === 'fixed' || !slot.enabled ? 'text-dim' : 'text-accent'
                          )}
                          parts={[`${i + 1}번`, ...(slot.enabled ? sum.sub.split(' · ') : ['비활성']), ...(problem ? [problem] : [])]}
                        />
                      </button>
                      {slot.center && slot.enabled && (
                        <MapPin size={15} className="mr-1 shrink-0 text-accent" aria-label="위치 지정됨" />
                      )}
                      <IconButton label="위로" disabled={i === 0} onClick={() => s.moveSlot(slot.id, -1)}>
                        <ArrowUp size={17} />
                      </IconButton>
                      <IconButton label="아래로" disabled={i === s.slots.length - 1} onClick={() => s.moveSlot(slot.id, 1)}>
                        <ArrowDown size={17} />
                      </IconButton>
                      <IconButton
                        label={`슬롯 ${i + 1} 내리기`}
                        onClick={() => toastRemovedSlots(s.takeSlots([slot.id]), `슬롯 ${i + 1}을(를) 내렸습니다`)}
                      >
                        <X size={17} />
                      </IconButton>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </Section>
        )}

        {tab === 'advanced' && (
        <div className="flex flex-col gap-3">
          <div>
            <Button className="w-full" onClick={() => setSlotOpen({ id: s.addSlot({ mode: 'random' }), fresh: true })}>
              <Plus size={16} />
              슬롯 추가 (무작위·순차·확률)
            </Button>
            <p className="mt-1 text-xs text-dim">
              {drawn
                ? `뽑기 슬롯 ${drawn}개 — 순서 바꾸기·편집·내리기는 "출연 · 라이브러리"의 출연 슬롯에서 합니다`
                : '장마다 후보 중에서 캐릭터를 뽑는 슬롯입니다. 만든 슬롯은 "출연 · 라이브러리"의 출연 슬롯에 함께 보입니다'}
            </p>
          </div>
          <CastOptionsPanel />
          <CastPreview max={max} />
          {enabled.length > 0 && (
            <Section
              card
              persistKey={SHEET_SECTIONS.position.key}
              defaultOpen={SHEET_SECTIONS.position.defaultOpen}
              icon={<MapPin size={16} className="shrink-0 text-accent" />}
              title="위치 정하기"
              summary={placed ? `${placed}자리 지정${placed < enabled.length ? ' · 나머지 가운데' : ''}` : '모두 AI 선택'}
              hint={placed ? `${placed}자리 지정${placed < enabled.length ? ' · 나머지 가운데' : ''}` : '모두 AI 선택'}
            >
              <div className="py-1">
                <PositionCanvas
                  width={width}
                  height={height}
                  model={model}
                  characters={enabled.map((x) => ({
                    key: x.id,
                    name: x.mode === 'fixed' ? slotSummary(x, s.characters, s.folders).short : `${s.slots.indexOf(x) + 1}번`,
                    center: x.center
                  }))}
                  onChange={(key, center) => s.patchSlot(key, { center })}
                />
                <p className="mt-1 text-[11px] text-dim">위치는 슬롯마다 정합니다 — 그 자리에 누가 뽑혀도 같은 위치에 둡니다.</p>
              </div>
            </Section>
          )}
        </div>
        )}

        {tab === 'basic' && (
        <div className="mt-4">
          <Section
            persistKey={SHEET_SECTIONS.library.key}
            defaultOpen={SHEET_SECTIONS.library.defaultOpen}
            title="라이브러리"
            hint="누르면 출연 · ≡를 끌어 옮기기"
            summary={librarySummary(s.characters, s.folders.length)}
            right={
              libraryOpen &&
              s.characters.length > 1 && (
                <button
                  type="button"
                  className="h-10 px-1.5 text-xs text-dim"
                  onClick={() => {
                    const before = s.sortCharactersByName()
                    toast('폴더마다 이름순으로 정렬했습니다', false, {
                      label: '되돌리기',
                      run: () => useCharacters.getState().setCharacterOrder(before)
                    })
                  }}
                >
                  이름순
                </button>
              )
            }
          >
            <div className="mb-2 flex items-center gap-2">
              {s.characters.length > 6 && (
                <div className="min-w-0 flex-1">
                  <SearchBox label="라이브러리 찾기" value={lib.query} onChange={lib.setQuery} />
                </div>
              )}
              <button
                type="button"
                className="flex h-10 shrink-0 items-center gap-1 rounded-lg border border-dashed border-line px-3 text-[13px] text-dim"
                onClick={() => {
                  const name = window.prompt('새 폴더 이름', '')
                  if (name !== null) s.addFolder(name)
                }}
              >
                <FolderPlus size={15} />
                새 폴더
              </button>
            </div>
            <LibraryTree
              characters={s.characters}
              folders={s.folders}
              query={lib.query}
              fixedOn={fixedOn}
              fixedOff={fixedOff}
              onTap={tapLibrary}
              onEdit={(c) => setEditing(c)}
            />
          </Section>
        </div>
        )}
      </Sheet>
      {slotOpen !== null && (
        <SlotEditor key={slotOpen.id} slotId={slotOpen.id} fresh={slotOpen.fresh} onClose={() => setSlotOpen(null)} />
      )}
      {editing && <CharacterEditor initial={editing} onClose={() => setEditing(null)} />}
      {setsOpen && <CastSetSheet onClose={() => setSetsOpen(false)} />}
    </>
  )
}
