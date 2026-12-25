import { useMemo, useState, type ReactNode } from 'react'
import { ChevronDown, FileSearch, Image as ImageIcon, Layers, Puzzle, ScanFace, ScanText, Users, Wand2 } from 'lucide-react'
import { releaseActiveField, setActiveField, useActiveField, type PromptFieldKey } from '../lib/activeField'
import { openCastDrawer } from '../lib/drawer'
import { modelCapabilities, promptTokenLimit, isMediumEffortModel, MEDIUM_EFFORT_FIXED, sentModelFor } from '../nai/models'
import { fromMetadata } from '../lib/apply'
import { pickImageFiles } from '../lib/image'
import { readImageSettings } from '../lib/metadata'
import { useDeferredTokenCounts } from '../lib/tokens'
import { referencesForModel } from '../nai/reference'
import { cx } from '../lib/util'
import { checkPeopleCount, createDrawState, resolveCast } from '../nai/cast'
import { useCharacters } from '../stores/characters'
import { useDirector } from '../stores/director'
import { useFragments } from '../stores/fragments'
import { promptTokenTexts } from '../stores/generation'
import { useImporter } from '../stores/importer'
import { hasUnsavedPrompt, mergePromptParts, usePrompt } from '../stores/prompt'
import { useRefs } from '../stores/refs'
import { useSource } from '../stores/source'
import { fieldSummary } from './CastPanel'
import { SourceSizeNote } from './SourceSheet'
import { RecentAdditionalButton } from './RecentPromptSheet'
import { ResolutionSelect } from './ResolutionSelect'
import { SendPreviewSheet } from './SendPreviewSheet'
import { Section, Stepper, TextArea } from './ui'

export type SheetName = 'characters' | 'castOptions' | 'source' | 'vibes' | 'refs' | 'params' | 'presets' | 'fragments'

/** 쓴 토큰 수 / 모델의 토큰 한도 (V4·V4.5는 T5 512, V5 Full은 Qwen 1471, V5 Curated는 703) */
function TokenBadge(props: { count: number | null; limit: number }): ReactNode {
  return (
    <span
      className={cx(
        'font-mono tabular-nums',
        props.count !== null && props.count > props.limit ? 'text-danger' : 'text-dim'
      )}
      title="쓴 토큰 수 / 토큰 한도"
    >
      {props.count ?? '…'}/{props.limit}
    </span>
  )
}

/**
 * 접어 둔 고정 칸 머리의 한 줄 — 내용의 앞부분(넘치면 …)과 "펴기". 머리 전체(44px)를 누르면 펴고 그 칸에 커서를 둔다.
 * 고정 칸(작가·화풍)은 드물게 바꾸므로 처음엔 접혀 있다 — 접고 편 것은 기억한다 (naip-sections의 prompt.base)
 */
function FoldedSummary(props: { text: string }): ReactNode {
  return (
    <span className="flex min-h-11 min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 truncate">{fieldSummary(props.text)}</span>
      <span className="shrink-0 pr-1 text-accent">펴기</span>
    </span>
  )
}

function ToolButton(props: {
  icon: ReactNode
  label: string
  badge?: number
  onClick: () => void
  disabled?: boolean
}): ReactNode {
  return (
    <button
      type="button"
      onClick={props.onClick}
      className={cx(
        'flex h-11 min-w-0 flex-1 items-center justify-center gap-1 rounded-lg text-[13px] active:bg-raised',
        props.disabled ? 'text-dim/50' : 'text-dim hover:text-fg'
      )}
    >
      {props.icon}
      {props.label}
      {!!props.badge && (
        <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-accent px-1 text-[10px] font-semibold text-accent-fg">
          {props.badge}
        </span>
      )}
    </button>
  )
}

export function PromptPanel(props: { open: (s: SheetName) => void }): ReactNode {
  const p = usePrompt()
  const { slots, characters, options, cursors } = useCharacters()
  const refs = useRefs()
  const source = useSource()
  const fragments = useFragments((f) => f.fragments)
  const fragmentFolders = useFragments((f) => f.folders)
  const fragmentCount = fragments.length
  const importSettings = (): void => {
    void pickImageFiles().then(async ([file]) => {
      if (!file) return
      const meta = await readImageSettings(file).catch(() => null)
      if (!meta) return window.alert('이 이미지에서 NovelAI 생성 정보를 찾지 못했습니다.\n(메신저·SNS를 거치면 정보가 지워집니다)')
      useImporter.getState().open(fromMetadata(meta), file.name.replace(/\.[^.]+$/, ''))
    })
  }
  const caps = modelCapabilities(p.params.model)
  // 토큰은 실제로 보낼 모델로 센다 (V5 Curated 인페인트는 V4.5 인페인트 모델 — 보낼 문장 보기·생성 전 경고와 같은 한도)
  const sentModel = sentModelFor(p.params.model, !!(source.image && source.mask))
  const limit = promptTokenLimit(sentModel)
  const medium = isMediumEffortModel(p.params.model)

  // 토큰 수·인원 확인용 예시 — 무작위 슬롯·변형은 첫 후보로 고정해 화면이 흔들리지 않게 한다
  // (배치에 한 번 순차는 다음 배치가 쓸 차례로)
  const castPreview = useMemo(
    () => resolveCast({ slots, options, characters }, createDrawState(cursors), () => 0, caps.maxCharacters),
    [slots, options, characters, cursors, caps.maxCharacters]
  )
  const activeChars = castPreview.chars
  const activeSlots = slots.filter((x) => x.enabled).length
  const countCheck = checkPeopleCount(mergePromptParts(p), activeChars.length)
  // 토큰 수는 생성 전 토큰 경고·"보낼 문장 보기"와 같은 문장으로 센다 — 배경 투명 태그·V5 자동 문구·퀄리티 태그·UC 프리셋까지
  // (예전에는 배경 투명 태그를 빼고 세어, 표시는 한도 아래인데 생성을 누르면 한도를 넘었다고 물었다).
  // 보낼 문장은 치기를 멈추고 250ms 뒤에 한 번 만든다 (큰 조각 라이브러리에서도 글자마다 배치를 만들지 않게)
  const [posCount = null, negCount = null] = useDeferredTokenCounts(
    () => {
      const t = promptTokenTexts()
      return t && { model: t.model, lists: [t.positive, t.negative] }
    },
    [p, slots, characters, options, cursors, fragments, fragmentFolders, source.image, source.mask]
  )

  const preset = p.presets.find((x) => x.id === p.activePresetId)
  const edited = !!preset && hasUnsavedPrompt(p)
  const [sendOpen, setSendOpen] = useState(false)
  // 도구 줄(강조·약화·끄기·붙여넣기·비우기)은 마지막으로 누른 칸 아래에만 — 처음엔 가변 칸 (lib/activeField.ts)
  const active = useActiveField('prompt')
  const toolRow = (key: PromptFieldKey): { shown: boolean; activate: () => void } => ({
    shown: active === key,
    activate: () => setActiveField('prompt', key)
  })
  /** 칸을 접으면 거기 있던 도구 줄은 가변 칸으로 */
  const folded = (key: PromptFieldKey) => (open: boolean) => {
    if (!open) releaseActiveField('prompt', key)
  }
  /** 접어 둔 고정 칸을 눌러 폈다 — 펴진 칸에 바로 커서를 둔다 */
  const [focusBase, setFocusBase] = useState(false)
  return (
    <div className="flex flex-col gap-1 p-3">
      <button
        type="button"
        onClick={() => props.open('presets')}
        className="flex h-11 items-center gap-2 rounded-lg border border-line bg-field px-3 text-left"
      >
        <span className="min-w-0 truncate font-semibold">{preset?.name ?? '프리셋 없음'}</span>
        {edited && <span className="shrink-0 text-[11px] text-accent">수정됨</span>}
        <span className="ml-auto shrink-0 text-xs text-dim">프롬프트 프리셋</span>
        <ChevronDown size={16} className="shrink-0 text-dim" />
      </button>

      <Section
        title="프롬프트"
        persistKey="prompt"
        right={
          <>
            <button
              type="button"
              aria-label="보낼 문장 보기"
              title="보낼 문장 보기"
              onClick={() => setSendOpen(true)}
              className="relative flex h-8 items-center gap-1 rounded-md px-1.5 text-dim active:bg-raised before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']"
            >
              <ScanText size={14} />
              보낼 문장
            </button>
            <TokenBadge count={posCount} limit={limit} />
          </>
        }
      >
        {/* 머리 줄 단추(보낼 문장·최근)는 보이는 높이 32px 그대로, 누르는 곳은 40px (::before) — 넓힌 곳이 옆 칸을 덮지 않게
            보낼 문장 아래(pt-1)와 칸 사이(gap-2)에 4px씩 더 둔다 */}
        <div className="flex flex-col gap-2 pl-0.5 pt-1">
          <Section
            title="고정"
            persistKey="prompt.base"
            defaultOpen={false}
            summary={<FoldedSummary text={p.base} />}
            onToggle={(open) => {
              setFocusBase(open)
              folded('base')(open)
            }}
          >
            <TextArea
              label="고정 프롬프트"
              rows={6}
              value={p.base}
              onChange={(base) => p.set({ base })}
              placeholder="작가·화풍 등 매번 유지할 프롬프트"
              toolRow={toolRow('base')}
              autoFocus={focusBase}
            />
          </Section>
          <Section title="가변" persistKey="prompt.additional" right={<RecentAdditionalButton />} onToggle={folded('additional')}>
            <TextArea
              label="가변 프롬프트"
              rows={3}
              value={p.additional}
              onChange={(additional) => p.set({ additional })}
              placeholder="매번 지우고 바꿀 프롬프트"
              toolRow={toolRow('additional')}
            />
          </Section>
          <Section title="디테일" persistKey="prompt.detail" onToggle={folded('detail')}>
            <TextArea
              label="디테일 프롬프트"
              rows={2}
              value={p.detail}
              onChange={(detail) => p.set({ detail })}
              placeholder="조명·품질 등 뒤에 붙일 프롬프트"
              toolRow={toolRow('detail')}
            />
          </Section>
        </div>
      </Section>

      <Section
        title="네거티브"
        persistKey="prompt.negative"
        right={<TokenBadge count={negCount} limit={limit} />}
        onToggle={folded('negative')}
      >
        <TextArea
          label="네거티브 프롬프트"
          rows={3}
          value={p.negative}
          onChange={(negative) => p.set({ negative })}
          placeholder={medium ? 'V5 Medium은 네거티브를 보내지 않습니다' : '제외할 요소'}
          toolRow={toolRow('negative')}
        />
      </Section>

      <div className="mt-1 flex gap-1">
        <ToolButton
          icon={<Users size={16} />}
          label="캐릭터"
          badge={activeSlots}
          onClick={openCastDrawer}
        />
        <ToolButton
          icon={<ImageIcon size={16} />}
          label={source.image ? (source.mask ? '인페인트' : 'i2i') : '이미지'}
          badge={source.image ? 1 : 0}
          onClick={() => props.open('source')}
        />
        <ToolButton
          icon={<Layers size={16} />}
          label="바이브"
          badge={caps.vibes ? refs.vibes.filter((v) => v.enabled).length : 0}
          disabled={!caps.vibes}
          onClick={() => props.open('vibes')}
        />
        <ToolButton
          icon={<ScanFace size={16} />}
          label="레퍼런스"
          badge={referencesForModel(refs.charRefs, p.params.model, !!(source.image && source.mask)).length}
          disabled={!caps.characterReferences}
          onClick={() => props.open('refs')}
        />
      </div>
      {countCheck?.conflict && (
        <button
          type="button"
          onClick={() => props.open('castOptions')}
          className={cx(
            'rounded-lg border px-3 py-1.5 text-left text-xs',
            options.autoCountTags ? 'border-line text-dim' : 'border-danger/50 text-danger'
          )}
        >
          인원 태그({countCheck.tags.join(', ')})와 출연 캐릭터 {countCheck.actual}명이 맞지 않습니다
          {options.autoCountTags ? ' — 보낼 때 자동으로 고칩니다' : ' — 캐릭터 화면에서 자동 고침을 켤 수 있습니다'}
        </button>
      )}

      <div className="flex gap-1">
        <ToolButton
          icon={<Puzzle size={16} />}
          label={fragmentCount ? `조각 ${fragmentCount}` : '조각'}
          onClick={() => props.open('fragments')}
        />
        <ToolButton icon={<Wand2 size={16} />} label="디렉터 툴" onClick={() => useDirector.getState().show()} />
        <ToolButton icon={<FileSearch size={16} />} label="설정 불러오기" onClick={importSettings} />
      </div>

      <div className="mt-1 flex gap-2">
        <ResolutionSelect
          className="min-w-0 flex-1"
          width={p.params.width}
          height={p.params.height}
          onPick={(size) => p.patchParams(size)}
          onCustom={() => props.open('params')}
        />
        <div className="flex items-center gap-2" title={medium ? 'V5 Medium은 스텝이 14로 고정됩니다' : undefined}>
          <span className="text-xs text-dim">스텝</span>
          {/* Medium은 14로 고정 — 눌러도 숨은 High 스텝 값이 바뀌지 않게 막는다 (생성 설정의 슬라이더와 같게) */}
          <Stepper
            label="스텝"
            value={medium ? MEDIUM_EFFORT_FIXED.steps : p.params.steps}
            min={1}
            max={50}
            disabled={medium}
            onChange={(steps) => p.patchParams({ steps })}
          />
        </div>
      </div>
      <SourceSizeNote />
      {sendOpen && <SendPreviewSheet onClose={() => setSendOpen(false)} />}
    </div>
  )
}
