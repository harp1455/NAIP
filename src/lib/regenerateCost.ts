import type { HistoryMeta } from './db'
import { estimateAnlas } from '../nai/anlas'
import { sentModelFor } from '../nai/models'
import { isOpusUsageDepleted } from '../nai/subscription'
import type { SubscriptionInfo } from '../nai/types'
import { usePrompt } from '../stores/prompt'
import { useSettings } from '../stores/settings'

/**
 * 크게 보기의 "다시 생성"·"재추첨 생성" 한 장의 예상 Anlas — 그 그림을 만들 때의 모델·스텝과 그 그림의 크기로 센다.
 * 다시 생성은 화면의 레퍼런스·바이브·i2i 소스를 싣지 않는다 (generation buildBatch). 기록에 없는 값은 지금 화면의 값
 * (보낼 때도 그렇게 채운다). 구독을 모르면 무료로 치지 않는다
 */
export function regenerateAnlas(
  meta: Pick<HistoryMeta, 'width' | 'height' | 'model' | 'snap'>,
  sub: SubscriptionInfo | null = useSettings.getState().subscription
): number {
  const params = meta.snap?.params ?? {}
  const screen = usePrompt.getState().params
  const model = typeof params.model === 'string' && params.model ? params.model : meta.model || screen.model
  const steps = typeof params.steps === 'number' ? params.steps : screen.steps
  return estimateAnlas({
    model: sentModelFor(model, false),
    width: meta.width,
    height: meta.height,
    steps,
    isOpus: sub?.tier === 'opus',
    batchCount: 1,
    opusUsageExhausted: sub?.usage ? isOpusUsageDepleted(sub.usage) : undefined
  }).total
}

/** 단추 옆에 적을 값 */
export function regenerateCostLabel(cost: number): string {
  return cost > 0 ? `${cost.toLocaleString('ko-KR')} Anlas` : '무료'
}

/** Anlas가 드는 다시 생성 전에 물을 글 (무료면 null — 묻지 않는다) */
export function regenerateQuestion(redraw: boolean, cost: number): string | null {
  if (!(cost > 0)) return null
  return `${redraw ? '같은 슬롯·변형 설정으로 다시 뽑아' : '같은 설정, 새 시드로'} 한 장 더 생성할까요?\n약 ${cost.toLocaleString('ko-KR')} Anlas가 듭니다.`
}
