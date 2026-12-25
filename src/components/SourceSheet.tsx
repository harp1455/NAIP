import { useEffect, useState, type ReactNode } from 'react'
import { ImageIcon, ImagePlus, Paintbrush, Trash2 } from 'lucide-react'
import { normalizeInpaintMask, pickImageFiles, pngDataUrl } from '../lib/image'
import { isV5Model, sentModelFor } from '../nai/models'
import { referenceBlockReason } from '../nai/reference'
import { OPUS_FREE_PIXELS, stretchesSource } from '../nai/resolution'
import { estimateCurrent } from '../stores/generation'
import { usePrompt } from '../stores/prompt'
import { useRefs } from '../stores/refs'
import { useSettings } from '../stores/settings'
import { sourceFitSize, useSource } from '../stores/source'
import { useHistory } from '../stores/history'
import { useImporter } from '../stores/importer'
import { fromSnapshot } from '../lib/apply'
import * as db from '../lib/db'
import type { HistoryMeta } from '../lib/db'
import { MaskEditor } from './MaskEditor'
import { Button, Sheet, SliderRow } from './ui'

/** 읽어 둔 목록(히스토리 탭·결과 탭) 중 원본 그림 — 결과 탭에서 연 그림은 히스토리 필터에 안 맞아 히스토리 목록에 없을 수 있다 */
export function listedOrigin(
  lists: { items: readonly HistoryMeta[]; recent: readonly HistoryMeta[] },
  originId: number | null
): HistoryMeta | undefined {
  if (originId === null) return undefined
  return lists.items.find((m) => m.id === originId) ?? lists.recent.find((m) => m.id === originId)
}

/** 칠한 곳이 NovelAI의 8px 블록 기준(블록의 약 10%)에 못 미치면 보낼 마스크가 빈다 — 그때 알릴 말 */
export const TINY_MASK_NOTE = '칠한 부분이 너무 작아 NovelAI가 무시합니다. 조금 더 크게 칠해 주세요.'

/** 이 마스크를 생성 해상도로 정리하면 남는 곳이 있는지 — 없으면 알릴 말 (읽지 못하면 막지 않는다) */
export async function tinyMaskProblem(mask: string, width: number, height: number): Promise<string | null> {
  const normalized = await normalizeInpaintMask(mask, width, height).catch(() => 'unreadable')
  return normalized ? null : TINY_MASK_NOTE
}

/** 소스와 지금 생성 해상도 — 비율이 달라 늘어나는지, Opus 무료 범위를 넘는지, 소스에 맞춘 크기 */
export function sourceSizeState(
  source: { width: number; height: number },
  gen: { width: number; height: number },
  opus: boolean
): { fit: { width: number; height: number }; stretched: boolean; overFree: boolean } {
  const fit = sourceFitSize(source.width, source.height)
  return {
    fit,
    stretched: stretchesSource(source, gen, fit),
    overFree: opus && gen.width * gen.height > OPUS_FREE_PIXELS && fit.width * fit.height <= OPUS_FREE_PIXELS
  }
}

/** 프롬프트 탭 해상도 아래 — 소스가 있는데 비율이 다른 해상도를 고르면 한 줄 (그 밖에는 아무것도 없다) */
export function SourceSizeNote(): ReactNode {
  const s = useSource()
  const params = usePrompt((p) => p.params)
  if (!s.image) return null
  const st = sourceSizeState(s, params, false)
  if (!st.stretched) return null
  return (
    <p className="flex items-center gap-2 text-xs text-danger">
      <span className="min-w-0 flex-1">i2i 소스와 비율이 달라 그림이 늘어납니다</span>
      <button
        type="button"
        className="h-8 shrink-0 rounded-md px-2 text-accent active:bg-raised"
        onClick={() => usePrompt.getState().patchParams(st.fit)}
      >
        소스 비율로 ({st.fit.width}×{st.fit.height})
      </button>
    </p>
  )
}

/** 씬 탭 생성 막대 위 — 프롬프트 탭에서 넣어 둔 i2i·인페인트 소스를 씬 배치도 쓴다는 것 (소스가 있을 때만) */
export function SourceInUse(): ReactNode {
  const s = useSource()
  const { width, height } = usePrompt((p) => p.params)
  const [open, setOpen] = useState(false)
  if (!s.image) return null
  return (
    <>
      <div className="mx-3 mb-1.5 flex shrink-0 items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 py-1 pl-3 pr-1 text-xs">
        <ImageIcon size={14} className="shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          모든 씬에 {s.mask ? '인페인트' : 'i2i'} 소스를 씁니다 · 씬 해상도 대신 {width}×{height}
        </span>
        <button type="button" className="h-8 shrink-0 rounded-md px-2 text-accent active:bg-raised" onClick={() => setOpen(true)}>
          보기
        </button>
        <button type="button" className="h-8 shrink-0 rounded-md px-2 text-dim active:bg-raised" onClick={() => s.clear()}>
          빼기
        </button>
      </div>
      {open && <SourceSheet onClose={() => setOpen(false)} />}
    </>
  )
}

export function SourceSheet(props: { onClose: () => void }): ReactNode {
  const s = useSource()
  const { width, height } = usePrompt((p) => p.params)
  const [editing, setEditing] = useState(false)
  const model = usePrompt((p) => p.params.model)
  // 인페인트는 보낼 모델(인페인트 모델) 기준 — V5 Full은 레퍼런스를 함께 못 보내고, V5 Curated는 V4.5 인페인트 모델로 간다
  const refsOn = useRefs.getState().charRefs.some((r) => r.enabled)
  const toV45 = isV5Model(model) && !isV5Model(sentModelFor(model, true))
  const refNote = toV45
    ? ` V5 Curated는 V4.5 Curated 인페인트 모델로 요청됩니다.${refsOn ? ' 켜 둔 레퍼런스도 V4.5 방식(강도 1까지, 의상 제외)으로 보냅니다.' : ''}`
    : refsOn && referenceBlockReason(model, true) && !referenceBlockReason(model)
      ? ' V5 Full 인페인트에는 켜 둔 레퍼런스가 적용되지 않습니다.'
      : ''
  const [error, setError] = useState<string | null>(null)
  // 원본 그림 — 히스토리 탭(필터 적용)이나 결과 탭 목록에 있으면 그것, 없으면(필터·페이지 밖) DB에서 읽는다
  const listed = useHistory((h) => listedOrigin(h, s.originId))
  const inList = !!listed
  const [read, setRead] = useState<HistoryMeta | null>(null)
  useEffect(() => {
    setRead(null)
    if (s.originId === null || inList) return
    let live = true
    db.getMeta(s.originId)
      .then((m) => live && setRead(m))
      .catch(() => {}) // 못 읽으면 불러오기 링크만 없다
    return () => {
      live = false
    }
  }, [s.originId, inList])
  const origin = listed ?? (read && read.id === s.originId ? read : undefined)
  const opus = useSettings((x) => x.subscription?.tier === 'opus')
  const size = s.image ? sourceSizeState(s, { width, height }, opus) : null
  const perImage = size?.overFree ? estimateCurrent().perImage : 0

  const pick = (): void => {
    void pickImageFiles().then(([file]) => {
      if (!file) return
      setError(null)
      s.setImage(file).catch((e: Error) => setError(e.message))
    })
  }

  return (
    <>
      <Sheet
        title={s.image ? (s.mask ? '인페인트' : '이미지 → 이미지') : '이미지 (i2i · 인페인트)'}
        onClose={props.onClose}
        footer={
          s.image ? (
            <>
              <Button variant="danger" onClick={s.clear}>
                <Trash2 size={16} />
                제거
              </Button>
              <Button className="flex-1" onClick={pick}>
                <ImagePlus size={16} />
                이미지 변경
              </Button>
            </>
          ) : (
            <Button variant="primary" className="flex-1" onClick={pick}>
              <ImagePlus size={16} />
              이미지 선택
            </Button>
          )
        }
      >
        {error && <p className="mb-2 text-xs text-danger">{error}</p>}
        {!s.image ? (
          <div className="px-2 py-8 text-center text-sm text-dim">
            <p>원본 이미지를 고르면 i2i로 생성합니다.</p>
            <p className="mt-1">마스크를 칠하면 칠한 부분만 다시 그리는 인페인트가 됩니다.</p>
            <p className="mt-1">히스토리의 이미지에서도 바로 보낼 수 있습니다.</p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="relative mx-auto max-h-[42vh] overflow-hidden rounded-lg bg-black">
              <img
                src={pngDataUrl(s.image)}
                alt="원본 이미지"
                className="block max-h-[42vh] w-auto max-w-full"
              />
              {/* 칠한 곳을 마스크 편집기의 기본 색으로 보여 준다 (흰색이면 흰 배경 그림에서 보이지 않았다) */}
              {s.mask && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-0 bg-accent opacity-60"
                  style={{
                    WebkitMaskImage: `url(${s.mask})`,
                    maskImage: `url(${s.mask})`,
                    WebkitMaskSize: '100% 100%',
                    maskSize: '100% 100%'
                  }}
                />
              )}
            </div>
            <p className="text-center text-xs text-dim">
              원본 {s.width}×{s.height} → 생성 {width}×{height}
              {s.width !== width || s.height !== height ? ' (전송 시 맞춰 리사이즈)' : ''}
            </p>
            {size && (size.stretched || size.overFree) && (
              <div className="flex flex-col items-center gap-1 text-xs text-danger">
                {size.stretched && <p>비율이 달라 그림이 늘어납니다</p>}
                {size.overFree && <p>Opus 무료 범위(1024×1024)를 넘어 장마다 {perImage} Anlas가 듭니다</p>}
                <button
                  type="button"
                  className="h-8 rounded-md px-2 text-accent underline active:bg-raised"
                  onClick={() => usePrompt.getState().patchParams(size.fit)}
                >
                  소스 비율{opus ? ' 무료 크기' : ''}로 ({size.fit.width}×{size.fit.height})
                </button>
              </div>
            )}
            {origin?.snap && (
              <button
                type="button"
                className="self-center text-xs text-accent underline"
                onClick={() => useImporter.getState().open(fromSnapshot(origin.snap!, origin.seed, origin), `seed ${origin.seed}`)}
              >
                원본 그림의 프롬프트·설정·시드 골라서 불러오기
              </button>
            )}
            <div className="flex gap-2">
              <Button className="flex-1" onClick={() => setEditing(true)}>
                <Paintbrush size={16} />
                {s.mask ? '마스크 편집' : '마스크 칠하기 (인페인트)'}
              </Button>
              {s.mask && <Button onClick={() => s.setMask(null)}>마스크 제거</Button>}
            </div>
            <SliderRow
              label={s.mask ? '인페인트 강도 (Strength)' : '강도 (Strength)'}
              value={s.strength}
              min={0.01}
              max={1}
              step={0.01}
              format={(v) => v.toFixed(2)}
              onChange={(strength) => s.patch({ strength })}
            />
            <SliderRow
              label="노이즈 (Noise)"
              value={s.noise}
              min={0}
              max={0.99}
              step={0.01}
              format={(v) => v.toFixed(2)}
              onChange={(noise) => s.patch({ noise })}
            />
            <p className="text-xs text-dim">
              {s.mask
                ? `인페인트는 모델의 인페인팅 버전으로 자동 전환되어 요청됩니다.${refNote}`
                : '강도가 낮을수록 원본에 가깝고, 높을수록 많이 바뀝니다.'}
            </p>
          </div>
        )}
      </Sheet>
      {editing && s.image && (
        <MaskEditor
          image={s.image}
          width={s.width}
          height={s.height}
          mask={s.mask}
          target={{ width, height }}
          check={(m) => tinyMaskProblem(m, width, height)}
          onSave={s.setMask}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  )
}
