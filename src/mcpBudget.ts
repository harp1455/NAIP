import { requestId, type Approver, type Quote } from './mcpApproval'
import { isOpusUsageDepleted } from './nai/subscription'
import type { SubscriptionInfo } from './nai/types'
import type { FreeBasis } from './stores/generation'

type Receipt =
  | 'checking'
  | 'free'
  | 'awaiting_approval'
  | 'approved'
  | 'denied'
  | 'expired'
  | 'unavailable'
  | 'cancelled'
  | 'limit'
  | 'unknown'
  | 'blocked'
/** MCP 생성 한 번에 보낼 수 있는 장수 */
export const MCP_MAX_IMAGES = 20

/**
 * MCP 생성 주문 — 메인은 count(와 additional), 씬 예약·다시 생성은 start의 scenes/regenerate 계획 그대로라 count를 주지 않는다
 */
export interface McpOrder {
  count?: number
  additional?: string
  budget: McpBudget
}
export class BudgetStop extends Error {}

// One instance per immutable main batch. No session, grant or callback goes into the saved queue.
export class McpBudget {
  readonly id = requestId().slice(0, 8)
  state: Receipt = 'checking'
  /** 이 주문으로 받은 그림의 결과 기록 id (받은 순서) */
  readonly images: number[] = []
  /** 보내기 전에 앱이 그만둔 이유 (토큰 초과·저장 공간·예약 없음 등 앱이 만든 말) */
  reason?: string
  /** 이 주문의 배치가 끝났을 때의 장수 — 뒤에 이어 도는 대기열(앱에서 누른 배치)과 섞지 않는다 */
  result?: { done: number; failed: number; error: boolean }
  private settle!: () => void
  /** 이 주문의 배치가 끝나면(대기열의 다음 배치를 기다리지 않고) 풀린다 */
  readonly finished = new Promise<void>((resolve) => (this.settle = resolve))
  private granted = 0
  private charged = new Map<string, number>()
  estimate = 0
  constructor(
    private approver: Approver,
    private cap: number,
    private sameAccount: () => boolean
  ) {}
  finish(result: { done: number; failed: number; error: boolean }) {
    if (this.result) return
    this.result = result
    this.settle()
  }
  private stop(state: Receipt, message: string): never {
    this.state = state
    throw new BudgetStop(message)
  }
  valid(signal: AbortSignal) {
    if (signal.aborted || !this.sameAccount() || !this.approver.live())
      this.stop('cancelled', 'MCP 연결이나 계정이 바뀌어 생성을 중단했습니다.')
  }
  async check(
    key: string,
    signal: AbortSignal,
    read: () => Promise<SubscriptionInfo>,
    price: (basis: FreeBasis) => Omit<Quote, 'batch'> & { next: number }
  ) {
    // A retry of a definitively rejected operation replaces its estimate. Unknown outcomes are never replayed.
    this.charged.delete(key)
    const prior = Array.from(this.charged.values()).reduce((a, b) => a + b, 0)
    for (let pass = 0; pass < 2; pass++) {
      this.valid(signal)
      this.state = 'checking'
      const sub = await read().catch(() => null)
      this.valid(signal)
      if (!sub) return this.stop('unknown', '최신 구독 정보를 확인하지 못해 전송하지 않았습니다.')
      const { next, ...quote } = price({
        opus: sub.tier === 'opus' && !sub.expired,
        exhausted: sub.usage ? isOpusUsageDepleted(sub.usage) : undefined
      })
      this.estimate = prior + quote.cost
      if (
        !Number.isSafeInteger(this.estimate) ||
        !Number.isSafeInteger(next) ||
        next < 0 ||
        quote.cost < next ||
        this.estimate > this.cap
      )
        this.stop('limit', '예상 Anlas가 요청 한도를 넘거나 비용을 확인할 수 없습니다.')
      if (quote.cost > 0 && !this.approver.ready())
        this.stop('unavailable', '이 AI 클라이언트는 MCP 승인 창을 지원하지 않아 유료 생성을 중단했습니다.')
      if (quote.cost === 0 || this.estimate <= this.granted) {
        // 한 번이라도 유료로 승인했거나 매긴 장이 있으면 남은 장이 무료여도 '승인됨'으로 남긴다
        this.state = quote.cost === 0 && prior === 0 && this.granted === 0 ? 'free' : 'approved'
        this.charged.set(key, next)
        return
      }
      if (pass) this.stop('limit', '승인 후 예상 비용이 올라 생성을 중단했습니다.')
      this.state = 'awaiting_approval'
      const answer = await this.approver.ask({ ...quote, batch: this.id }, signal)
      this.valid(signal)
      if (answer !== 'approved') this.stop(answer, '원격 승인을 받지 못해 생성하지 않았습니다.')
      this.granted = this.estimate
      // An approval is not a subscription snapshot. Re-price before the first actual send.
    }
  }
}
