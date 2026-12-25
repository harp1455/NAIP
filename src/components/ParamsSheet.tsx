import { useState, type ReactNode } from 'react'
import { ArrowLeftRight, Dices, SlidersHorizontal } from 'lucide-react'
import { MODELS, NOISE_SCHEDULES, SAMPLERS, UC_PRESET_OPTIONS } from '../nai/constants'
import {
  isMediumEffortModel,
  isV5Model,
  MEDIUM_EFFORT_FIXED,
  modelCapabilities,
  sendsTransparentBackground
} from '../nai/models'
import { fitTypedSize, isListedSize, sizeProblem, sizeText } from '../nai/resolutionList'
import { usePrompt } from '../stores/prompt'
import { useSettings } from '../stores/settings'
import { useSource } from '../stores/source'
import { ResolutionListSheet } from './ResolutionListSheet'
import { ResolutionSelect, resolutionPrefs } from './ResolutionSelect'
import { IconButton, Row, Select, Sheet, SliderRow, TextInput, Toggle } from './ui'

export function ParamsSheet(props: { onClose: () => void }): ReactNode {
  const p = usePrompt()
  const { params } = p
  const caps = modelCapabilities(params.model)
  const medium = isMediumEffortModel(params.model)
  // 배경 투명은 V5만 — 인페인트 중이면 실제로 보낼 인페인트 모델 기준
  const inpaint = useSource((s) => !!(s.image && s.mask))
  const alpha = sendsTransparentBackground(params.model, inpaint)
  const [w, setW] = useState(String(params.width))
  const [h, setH] = useState(String(params.height))
  // 목록에 없는 크기면 처음부터 사용자 지정 입력을 펼친다
  const [custom, setCustom] = useState(() => !isListedSize(resolutionPrefs(), params.width, params.height))
  const resolutions = useSettings((s) => s.resolutions)
  const hiddenResolutions = useSettings((s) => s.hiddenResolutions)
  // 직접 넣은 크기가 목록에 없으면 목록에 더할 수 있다 — 칸에 친 크기(아직 "적용" 전이어도, "적용"과 같이 맞춘 값)를,
  // 칸이 비었거나 잘못됐으면 지금 쓰는 크기를 내놓는다
  const offer = fitTypedSize(w, h, 'width') ?? { width: params.width, height: params.height }
  const canAdd = !isListedSize({ resolutions, hiddenResolutions }, offer.width, offer.height) && !sizeProblem(offer.width, offer.height)
  const [adding, setAdding] = useState<{ width: number; height: number } | null>(null)

  const commitSize = (edited: 'width' | 'height'): void => {
    const fit = fitTypedSize(w, h, edited)
    if (!fit) {
      setW(String(params.width))
      setH(String(params.height))
      return
    }
    p.patchParams(fit)
    setW(String(fit.width))
    setH(String(fit.height))
  }

  return (
    <Sheet title="생성 설정" onClose={props.onClose}>
      <div className="flex flex-col divide-y divide-line">
        <Row label="모델">
          <Select label="모델" className="w-48" value={params.model} options={MODELS} onChange={p.setModel} />
        </Row>
        <div className="py-1.5">
          <div className="flex min-h-12 items-center gap-2">
            <span className="flex-1 text-sm">해상도</span>
            <ResolutionSelect
              className="w-56"
              width={params.width}
              height={params.height}
              custom={custom}
              onPick={(size) => {
                setCustom(false)
                p.patchParams(size)
                setW(String(size.width))
                setH(String(size.height))
              }}
              onCustom={() => setCustom(true)}
            />
            <button
              type="button"
              aria-label="가로세로 바꾸기"
              title="가로세로 바꾸기"
              className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-dim active:bg-raised"
              onClick={() => {
                p.patchParams({ width: params.height, height: params.width })
                setW(String(params.height))
                setH(String(params.width))
              }}
            >
              <ArrowLeftRight size={16} />
            </button>
          </div>
          {custom && (
            <div className="flex flex-col gap-1 pb-1 pt-1.5">
              <div className="flex items-center justify-end gap-1.5">
                <TextInput
                  label="너비"
                  inputMode="numeric"
                  className="!w-[72px] text-center font-mono"
                  value={w}
                  onChange={setW}
                />
                <span className="text-dim">×</span>
                <TextInput
                  label="높이"
                  inputMode="numeric"
                  className="!w-[72px] text-center font-mono"
                  value={h}
                  onChange={setH}
                />
                <button
                  type="button"
                  className="h-11 shrink-0 whitespace-nowrap rounded-lg bg-raised px-3 text-sm"
                  onClick={() => commitSize('width')}
                >
                  적용
                </button>
              </div>
              <div className="flex min-h-9 items-center gap-2">
                <span className="mr-auto text-xs text-dim">64 배수로 맞춰집니다 (최대 약 3MP)</span>
                {canAdd && (
                  <button
                    type="button"
                    className="h-9 shrink-0 rounded-lg px-1 text-xs text-accent active:bg-raised"
                    onClick={() => setAdding(offer)}
                  >
                    {sizeText(offer.width, offer.height)} 목록에 추가…
                  </button>
                )}
              </div>
            </div>
          )}
          {adding && (
            <ResolutionListSheet
              prefill={adding}
              appliesAdded
              onClose={() => setAdding(null)}
              onAdded={(size) => {
                setAdding(null)
                // 더한 크기를 바로 쓴다 ("적용"과 같다) — 칸에만 쳐 두고 예전(유료일 수 있는) 크기로 생성하지 않게.
                // 목록 항목이 됐으니 사용자 지정 입력은 접는다
                p.patchParams(size)
                setW(String(size.width))
                setH(String(size.height))
                setCustom(false)
              }}
            />
          )}
        </div>
        <SliderRow
          label="스텝"
          value={medium ? MEDIUM_EFFORT_FIXED.steps : params.steps}
          min={1}
          max={50}
          step={1}
          disabled={medium}
          onChange={(steps) => p.patchParams({ steps })}
        />
        <SliderRow
          label="프롬프트 가이던스 (CFG)"
          value={params.cfgScale}
          min={0}
          max={10}
          step={0.1}
          format={(v) => v.toFixed(1)}
          onChange={(cfgScale) => p.patchParams({ cfgScale })}
        />
        <SliderRow
          label="가이던스 리스케일"
          value={params.cfgRescale}
          min={0}
          max={1}
          step={0.02}
          format={(v) => v.toFixed(2)}
          disabled={medium}
          onChange={(cfgRescale) => p.patchParams({ cfgRescale })}
        />
        <Row label="샘플러">
          <Select
            label="샘플러"
            className="w-48"
            value={medium ? MEDIUM_EFFORT_FIXED.sampler : params.sampler}
            options={SAMPLERS}
            disabled={medium}
            onChange={(sampler) => p.patchParams({ sampler })}
          />
        </Row>
        <Row label="노이즈 스케줄">
          <Select
            label="노이즈 스케줄"
            className="w-48"
            value={isV5Model(params.model) ? 'karras' : params.noiseSchedule}
            options={NOISE_SCHEDULES}
            disabled={!caps.noiseScheduleSelection}
            onChange={(noiseSchedule) => p.patchParams({ noiseSchedule })}
          />
        </Row>
        <Row label="시드" hint="비워 두면 매 장 무작위, 입력하면 장마다 +1">
          <div className="flex items-center gap-1">
            <TextInput
              label="시드"
              inputMode="numeric"
              className="!w-36 font-mono"
              placeholder="무작위"
              value={p.seed}
              onChange={(v) => p.set({ seed: v.replace(/\D/g, '').slice(0, 10) })}
            />
            <IconButton label="시드 무작위로" onClick={() => p.set({ seed: '' })}>
              <Dices size={18} />
            </IconButton>
          </div>
        </Row>
        <Row label="퀄리티 태그" hint="프롬프트 뒤에 품질 태그를 자동으로 붙입니다">
          <Toggle
            label="퀄리티 태그"
            checked={params.qualityToggle}
            onChange={(qualityToggle) => p.patchParams({ qualityToggle })}
          />
        </Row>
        <Row label="UC 프리셋" hint="네거티브 앞에 붙는 기본 제외 태그">
          <Select
            label="UC 프리셋"
            className="w-40"
            value={medium ? MEDIUM_EFFORT_FIXED.ucPreset : params.ucPreset}
            options={UC_PRESET_OPTIONS}
            disabled={medium}
            onChange={(ucPreset) => p.patchParams({ ucPreset })}
          />
        </Row>
        <Row label="Variety+" hint="구도 다양성을 높입니다 (V4 계열)">
          <Toggle
            label="Variety+"
            checked={caps.variety && params.variety}
            disabled={!caps.variety}
            onChange={(variety) => p.patchParams({ variety })}
          />
        </Row>
        <Row
          label="배경 투명 (V5)"
          hint={
            alpha
              ? '배경 없이 캐릭터만 투명 PNG로 받습니다'
              : isV5Model(params.model)
                ? '이 모델의 인페인트에서는 쓸 수 없습니다'
                : 'V5 모델에서만 쓸 수 있습니다'
          }
        >
          <Toggle
            label="배경 투명 (V5)"
            checked={alpha && !!params.transparentBackground}
            disabled={!alpha}
            onChange={(transparentBackground) => p.patchParams({ transparentBackground })}
          />
        </Row>
      </div>
    </Sheet>
  )
}

/** 생성 줄에 보일 짧은 모델 이름 — "V4.5 F", "V5 C", V5 Full Medium은 "V5 M" */
export function shortModelName(model: string): string {
  if (isMediumEffortModel(model)) return 'V5 M'
  const label = MODELS.find((m) => m.value === model)?.label
  if (!label) return model.replace(/^nai-diffusion-/, '')
  const [version, kind = ''] = label.split(' ')
  return kind ? `${version} ${kind[0]}` : version
}

/**
 * 생성 줄의 "생성 설정" 단추 — 지금 보낼 모델을 짧게 함께 보인다
 * (히스토리의 설정 적용·설정 불러오기·프리셋이 모델을 바꿔도 생성 전에 알 수 있게)
 */
export function ParamsButton(props: { onClick: () => void }): ReactNode {
  const model = usePrompt((s) => s.params.model)
  const name = MODELS.find((m) => m.value === model)?.label ?? model
  return (
    <button
      type="button"
      aria-label={`생성 설정 · ${name}`}
      title={`생성 설정 · ${name}`}
      onClick={props.onClick}
      className="flex h-11 min-w-11 shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-1 text-dim hover:text-fg active:bg-raised"
    >
      <SlidersHorizontal size={16} />
      <span className="max-w-14 truncate text-[11px] font-medium leading-none">{shortModelName(model)}</span>
    </button>
  )
}
