import { useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { MODELS, SAMPLERS, UC_PRESET_OPTIONS } from '../nai/constants'
import {
  applyImport,
  availableParts,
  castCreates,
  defaultCastFrom,
  defaultParts,
  importLoses,
  type CastFrom,
  type ImportPart
} from '../lib/apply'
import { castSlotsSummary } from '../lib/castSummary'
import { cx } from '../lib/util'
import { useCharacters } from '../stores/characters'
import { useImporter } from '../stores/importer'
import { autoPresetName, hasUnsavedPrompt, usePrompt } from '../stores/prompt'
import { toast } from '../stores/toast'
import { toastPromptReplaced } from './PresetSwitchDialog'
import { Button, Row, Select, Sheet, TextInput, Toggle } from './ui'

const PART_LABEL: Record<ImportPart, string> = {
  prompt: '프롬프트',
  scene: '씬 프롬프트',
  negative: '네거티브',
  chars: '캐릭터',
  model: '모델',
  size: '해상도',
  sampling: '샘플링 설정',
  quality: '퀄리티 태그 · UC 프리셋',
  seed: '시드',
  vibes: '바이브 트랜스퍼'
}

const CAST_FROM: readonly { value: CastFrom; label: string }[] = [
  { value: 'plan', label: '그때 출연 설정' },
  { value: 'image', label: '이 그림의 캐릭터' }
]

/** 불러온 설정을 항목별로 골라 적용하고, 원하면 새 프리셋으로 저장한다 */
export function ImportSheet(): ReactNode {
  const { data, origin, close } = useImporter()
  const [checked, setChecked] = useState<Set<ImportPart>>(() =>
    data ? defaultParts(data, useCharacters.getState().slots) : new Set()
  )
  const [castFrom, setCastFrom] = useState<CastFrom>(() => (data ? defaultCastFrom(data) : 'image'))
  const [asPreset, setAsPreset] = useState(true)
  const [name, setName] = useState(origin)
  const [vibeModel, setVibeModel] = useState('nai-diffusion-4-5-full')
  const prompt = usePrompt()
  const slots = useCharacters((s) => s.slots)
  if (!data) return null

  const parts = availableParts(data)
  const p = data.params
  const active = prompt.presets.find((x) => x.id === prompt.activePresetId)
  // 적용하면 바뀌는, 프리셋에 저장하지 않은 칸 (가변은 프리셋에 저장하지 않는다)
  const loses = importLoses(data, checked, prompt)
  const unsaved = hasUnsavedPrompt(prompt)
  const drawSlots = slots.filter((s) => s.mode !== 'fixed').length
  // 캐릭터를 고르면 라이브러리에 새로 만들 캐릭터 (미리 알린다 — 되돌려도 남는다)
  const creates = checked.has('chars') ? castCreates(data, castFrom) : []
  const quality = data.params.transparentBackground ? `${PART_LABEL.quality} · 배경 투명` : PART_LABEL.quality
  const promptLines = (
    [
      ['고정', data.base],
      ['가변', data.additional],
      ['디테일', data.detail]
    ] as const
  )
    .filter(([, v]) => v.trim())
    .map(([k, v]) => `${k}  ${v.trim()}`)
  const drawn = data.chars.filter((c) => c.prompt.trim())
  const preview: Record<ImportPart, string> = {
    prompt: promptLines.join('\n'),
    scene: [
      [data.scene?.name && `「${data.scene.name}」`, data.scene?.prompt.trim()].filter(Boolean).join(' '),
      data.scene?.negative.trim() && `네거티브  ${data.scene.negative.trim()}`,
      data.scene?.size && `해상도  ${data.scene.size.width}×${data.scene.size.height}`
    ]
      .filter(Boolean)
      .join('\n'),
    negative: data.negative,
    chars:
      castFrom === 'plan' && data.cast?.slots.length
        ? `슬롯 ${data.cast.slots.length}개 — ${castSlotsSummary(data.cast.slots, data.cast.characters)}`
        : drawn.length
          ? drawn.map((c, i) => `${c.name || i + 1}: ${c.prompt}`).join('\n')
          : '이 그림에는 캐릭터가 없습니다 (슬롯을 비웁니다)',
    model: `${MODELS.find((m) => m.value === p.model)?.label ?? p.model ?? ''}${data.modelGuessed ? ' (추정 — 그림에서 버전만 확인, Full·Curated 등은 모름)' : ''}`,
    size: `${p.width}×${p.height}`,
    sampling: [
      p.steps !== undefined && `스텝 ${p.steps}`,
      p.cfgScale !== undefined && `CFG ${p.cfgScale}`,
      p.cfgRescale !== undefined && `리스케일 ${p.cfgRescale}`,
      p.sampler && (SAMPLERS.find((s) => s.value === p.sampler)?.label ?? p.sampler),
      p.noiseSchedule,
      p.variety && 'Variety+'
    ]
      .filter(Boolean)
      .join(' · '),
    quality: [
      p.qualityToggle !== undefined && `퀄리티 태그 ${p.qualityToggle ? '켬' : '끔'}`,
      p.ucPreset !== undefined && `UC ${UC_PRESET_OPTIONS.find((o) => o.value === p.ucPreset)?.label ?? p.ucPreset}`,
      p.transparentBackground && '배경 투명'
    ]
      .filter(Boolean)
      .join(' · '),
    seed: String(data.seed ?? ''),
    vibes: `${data.vibes?.length ?? 0}개 (강도 ${(data.vibes ?? []).map((v) => v.strength.toFixed(2)).join(', ')}) — 원본 그림 없이 그대로 다시 켭니다`
  }
  // 네거티브만 골라도 UC 프리셋은 그림대로 바뀐다 (apply.ts importPatch) — 지금과 다를 때만 알린다
  const ucLabel = UC_PRESET_OPTIONS.find((o) => o.value === p.ucPreset)?.label
  const ucChange = !checked.has('quality') && p.ucPreset !== undefined && p.ucPreset !== prompt.params.ucPreset
  /** 항목 아래에 덧붙이는 설명 (체크했을 때만) */
  const note: Partial<Record<ImportPart, ReactNode>> = {
    ...(ucChange
      ? { negative: `UC 프리셋도 이 그림대로(${ucLabel ?? p.ucPreset}) 바꿉니다 — 이 네거티브는 그 프리셋 뒤에 붙어 갔습니다.` }
      : {}),
    scene: (
      <>
        {data.scene?.prompt.trim() || data.scene?.negative.trim()
          ? `디테일 끝에 붙입니다 (씬 네거티브는 네거티브 끝에)${data.scene?.size ? ', 해상도도 이 그림대로' : ''} — 이 그림을 보낸 그대로. `
          : '해상도를 이 그림대로 바꿉니다. '}
        <span className="text-fg">씬 탭에서 이 씬으로 만들 거라면 끄세요</span> — 씬 프롬프트가 두 번 붙습니다.
      </>
    ),
    chars: (
      <>
        {data.cast?.slots.length ? (
          <>
            <div role="radiogroup" aria-label="출연 되살리기" className="flex gap-1 rounded-lg border border-line bg-field p-1">
              {CAST_FROM.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  role="radio"
                  aria-checked={castFrom === o.value}
                  onClick={() => setCastFrom(o.value)}
                  className={cx(
                    'h-9 min-w-0 flex-1 truncate rounded-md px-1 text-[13px]',
                    castFrom === o.value ? 'bg-accent text-accent-fg' : 'text-dim active:bg-raised'
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <p className="mt-1">
              {castFrom === 'plan'
                ? '이 그림을 만들 때의 슬롯(무작위·순차·위치)을 그대로 되살립니다. 라이브러리 캐릭터를 그대로 씁니다.'
                : '이 그림에 나온 캐릭터를 고정 슬롯으로 넣습니다. 라이브러리 캐릭터로는 똑같이 보낼 수 없으면(무작위 변형 등) 새로 만듭니다.'}
            </p>
          </>
        ) : (
          <p>이 그림에 나온 캐릭터를 고정 슬롯으로 넣습니다.</p>
        )}
        {creates.length > 0 &&
          // 그때 출연 설정은 그사이 지운 캐릭터를 다시 만들고, 이 그림의 캐릭터는 없던 사본을 새로 만든다
          (castFrom === 'plan' && data.cast?.slots.length ? (
            <p className="mt-1 text-fg">
              그사이 지운 캐릭터 {creates.length}명({creates.join(', ')})을 라이브러리에 다시 만듭니다 — 되돌려도 라이브러리에
              남습니다.
            </p>
          ) : (
            <p className="mt-1 text-fg">
              라이브러리에 없는 캐릭터 {creates.length}명({creates.join(', ')})을 「가져온 캐릭터」 폴더에 새로 만듭니다 — 되돌려도
              라이브러리에 남습니다.
            </p>
          ))}
        {slots.length > 0 &&
          (castFrom === 'plan' && data.cast && JSON.stringify(data.cast.slots) === JSON.stringify(slots) ? (
            <p className="mt-1">지금 출연 슬롯과 같은 설정입니다.</p>
          ) : (
            <p className="mt-1 text-fg">
              지금 출연 슬롯 {slots.length}개{drawSlots ? `(무작위·순차·확률 ${drawSlots}개 포함)` : ''}를 바꿉니다 — 적용한 뒤
              알림의 "되돌리기"로 돌아갈 수 있습니다
            </p>
          ))}
      </>
    )
  }
  const toggle = (part: ImportPart): void => {
    const next = new Set(checked)
    if (next.has(part)) next.delete(part)
    else next.add(part)
    setChecked(next)
  }
  const saveFirst = (to: 'active' | 'new'): void => {
    const s = usePrompt.getState()
    const target = s.presets.find((x) => x.id === s.activePresetId)
    if (to === 'active' && target) {
      s.overwritePreset(target.id)
      toast(`「${target.name}」에 저장했습니다`)
    } else {
      const n = autoPresetName(new Date(), s.presets.map((x) => x.name))
      s.savePreset(n)
      toast(`새 프리셋 「${n}」에 저장했습니다`)
    }
  }

  return (
    <Sheet
      title="설정 불러오기"
      onClose={close}
      actions={
        <button
          type="button"
          className="h-10 px-2 text-xs text-dim"
          onClick={() => setChecked(checked.size === parts.length ? new Set() : new Set(parts))}
        >
          {checked.size === parts.length ? '모두 해제' : '모두 선택'}
        </button>
      }
      footer={
        <>
          <Button onClick={close}>취소</Button>
          <Button
            variant="primary"
            className="flex-1"
            disabled={checked.size === 0}
            onClick={() => {
              const { undoable, created } = applyImport(data, checked, asPreset ? name : null, { vibeModel, castFrom })
              close()
              const saved = asPreset ? usePrompt.getState().presets.find((x) => x.id === usePrompt.getState().activePresetId) : null
              toastPromptReplaced(
                `${saved ? `「${saved.name}」 프리셋으로 불러왔습니다` : '설정을 불러왔습니다'}${created.length ? ` · 캐릭터 ${created.length}명 새로 만듦` : ''}`,
                undoable
              )
            }}
          >
            {asPreset ? `${checked.size}개 항목을 새 프리셋으로` : `${checked.size}개 항목 적용`}
          </Button>
        </>
      }
    >
      <p className="mb-2 text-xs text-dim">
        불러올 항목만 체크하세요. 체크하지 않은 항목은 지금 설정을 그대로 둡니다.
      </p>
      {loses.length > 0 && (
        <div className="mb-2 rounded-lg border border-line bg-field px-3 py-2 text-xs text-dim">
          <p>
            <span className="text-fg">저장하지 않은 내용을 바꿉니다</span> ({loses.join(' · ')}).{' '}
            {active ? `「${active.name}」에 저장하지 않은 내용입니다. ` : ''}적용한 뒤 알림의 "되돌리기"로 돌아갈 수 있습니다.
            {loses.includes('가변') ? ' 가변은 프리셋에 저장되지 않습니다.' : ''}
          </p>
          {unsaved && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {active && (
                <button
                  type="button"
                  onClick={() => saveFirst('active')}
                  className="flex h-9 min-w-0 max-w-full items-center rounded-lg bg-raised px-3 text-[13px] text-fg"
                >
                  <span className="truncate">「{active.name}</span>
                  <span className="shrink-0">」에 먼저 저장</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => saveFirst('new')}
                className="h-9 shrink-0 rounded-lg bg-raised px-3 text-[13px] text-fg"
              >
                새 프리셋으로 먼저 저장
              </button>
            </div>
          )}
        </div>
      )}
      {parts.length === 0 && <p className="py-8 text-center text-sm text-dim">불러올 수 있는 항목이 없습니다</p>}
      <ul className="flex flex-col gap-1.5">
        {parts.map((part) => {
          const on = checked.has(part)
          return (
            <li key={part}>
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(part)}
                className={cx(
                  'flex w-full items-start gap-3 rounded-lg border bg-field px-3 py-2.5 text-left',
                  on ? 'border-accent' : 'border-line'
                )}
              >
                <span
                  className={cx(
                    'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border',
                    on ? 'border-accent bg-accent text-accent-fg' : 'border-dim'
                  )}
                >
                  {on && <Check size={14} strokeWidth={3} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm">{part === 'quality' ? quality : PART_LABEL[part]}</span>
                  <span className="mt-0.5 line-clamp-3 whitespace-pre-wrap break-all font-mono text-xs text-dim">
                    {preview[part]}
                  </span>
                </span>
              </button>
              {on && note[part] && <div className="mt-1 px-1 text-xs text-dim">{note[part]}</div>}
            </li>
          )
        })}
      </ul>
      {checked.has('vibes') && (
        <div className="mt-2 rounded-lg border border-line bg-field p-3 text-xs text-dim">
          {data.vibeModel ? (
            <p>
              이 바이브는 {MODELS.find((m) => m.value === data.vibeModel)?.label ?? data.vibeModel} 전용 인코딩입니다. 다른
              모델에서는 쓸 수 없고, 지금 켜 둔 바이브는 꺼집니다.
            </p>
          ) : (
            <label className="flex flex-col gap-1.5">
              어느 모델로 만든 그림인지 이미지에서 알 수 없습니다. 만든 모델을 골라 주세요 (틀리면 결과가 이상해집니다).
              <Select
                label="바이브 모델"
                value={vibeModel}
                options={[
                  { value: 'nai-diffusion-4-5-full', label: 'V4.5 Full' },
                  { value: 'nai-diffusion-4-5-curated', label: 'V4.5 Curated' }
                ]}
                onChange={setVibeModel}
              />
            </label>
          )}
        </div>
      )}
      <div className="mt-3 rounded-lg border border-line bg-field px-3">
        <Row label="새 프리셋으로 저장" hint="끄면 지금 프리셋은 그대로 두고 화면의 설정만 바꿉니다">
          <Toggle label="새 프리셋으로 저장" checked={asPreset} onChange={setAsPreset} />
        </Row>
        {asPreset && (
          <div className="pb-3">
            <TextInput label="프리셋 이름" value={name} onChange={setName} placeholder="프리셋 이름" />
            {checked.has('prompt') && data.additional.trim() !== '' && (
              <p className="mt-1.5 text-xs text-dim">
                가변 프롬프트는 화면에만 넣고 프리셋에는 저장하지 않습니다 (프리셋은 고정·디테일·네거티브·생성 설정만).
              </p>
            )}
          </div>
        )}
      </div>
    </Sheet>
  )
}
