import { create } from 'zustand'
import type { Batch, DrawSnapshot, PlanItem } from './generation'

/**
 * "실패 N장 다시 생성" — 지난 실행(생성 버튼 한 번 + 그사이 대기열)에서 그림이 나오지 않은 장을 같은 설정·같은 시드로 다시 돌린다.
 * - 메모리에만 둔다 (앱을 다시 열면 없다). 새 실행이 시작되면 지운다
 * - 씬 예약 장은 실패하면 예약으로 돌아가고(씬 탭에서 다시 생성), 프로젝트 장은 행렬의 "빠진 것 생성"이 맡으므로 넣지 않는다 —
 *   여기서도 다시 돌리면 같은 장이 두 번 생성된다
 * - 다시 생성을 누르면 바로 비운다 (두 번 눌러도 한 번만 돈다)
 */

export interface FailedItem {
  item: PlanItem
  /** 요청을 보냈다가 실패했다 (false = 앞 장의 오류로 멈춰 보내지 못했다) */
  sent: boolean
  /** 실패한 장이 쓴 시드 — 보내지 못한 장은 없다 (원래 규칙대로: 고정 시드면 +offset, 아니면 무작위) */
  seed?: number
  /** 그 장을 뽑기 전 뽑기 상태 (순차 조각·배치에 한 번 뽑기를 같은 자리에서) */
  draw?: DrawSnapshot | null
  /** 생성이 시작된 뒤 연결이 끊겼다 — 서버가 이미 그리고 과금했을 수 있다 */
  interrupted?: boolean
}

export interface FailedBatch {
  batch: Batch
  items: FailedItem[]
}

export interface RetrySummary {
  /** 보냈다가 실패한 장 */
  failed: number
  /** 오류로 멈춰 보내지 못한 장 */
  unsent: number
  /** 그중 생성 도중 끊긴 장 */
  interrupted: number
}

/** 실패해도 여기서 다시 돌리지 않는 장 (씬 예약 — 예약으로 돌아간다, 프로젝트 — 행렬에서 다시) */
export function canRetry(item: PlanItem): boolean {
  return !item.project && !item.scene?.reserved
}

/** 한 배치가 끝난 뒤 다시 돌릴 장 (계획 순서). withUnsent: 오류로 멈춰 보내지 못한 장도 넣는다 */
export function failedItemsOf(
  plan: readonly PlanItem[],
  generated: ReadonlySet<number>,
  failedAt: ReadonlyMap<number, Omit<FailedItem, 'item' | 'sent'>>,
  withUnsent: boolean
): FailedItem[] {
  const out: FailedItem[] = []
  plan.forEach((item, i) => {
    if (!canRetry(item) || generated.has(i)) return
    const f = failedAt.get(i)
    if (f) out.push({ item, sent: true, ...f })
    else if (withUnsent) out.push({ item, sent: false })
  })
  return out
}

export function summarize(records: readonly FailedBatch[]): RetrySummary | null {
  const s: RetrySummary = { failed: 0, unsent: 0, interrupted: 0 }
  for (const r of records)
    for (const f of r.items) {
      if (f.sent) s.failed++
      else s.unsent++
      if (f.interrupted) s.interrupted++
    }
  return s.failed + s.unsent > 0 ? s : null
}

/** 다시 돌릴 배치 — 원래 배치의 설정 그대로, 계획만 그 장들로 (실패한 장은 그때의 시드로) */
export function retryBatchesFrom(records: readonly FailedBatch[], newId: () => number): Batch[] {
  const out: Batch[] = []
  for (const { batch, items } of records) {
    if (!items.length) continue
    const plan: PlanItem[] = items.map((f) => {
      const { key: _key, ...item } = f.item
      void _key
      return f.seed !== undefined && Number.isFinite(f.seed) ? { ...item, seed: f.seed } : item
    })
    // 첫 장을 뽑기 전 상태에서 이어 뽑는다. 아무 장도 뽑지 못하고 멈춘 배치는 원래 시작 상태 그대로
    const first = items[0]
    const resumeDraw = first.draw ?? (!first.sent && first.item === batch.plan[0] ? batch.resumeDraw : undefined)
    const { resumeDraw: _old, ...rest } = batch
    void _old
    out.push({
      ...rest,
      id: newId(),
      label: `${batch.label.replace(/ · 다시 \d+장$/, '')} · 다시 ${plan.length}장`,
      plan,
      ...(resumeDraw ? { resumeDraw } : {})
    })
  }
  return out
}

interface RetryState {
  records: FailedBatch[]
  summary: RetrySummary | null
  /** 배치 하나가 끝났다 — 다시 돌릴 장이 있으면 남긴다 */
  note: (record: FailedBatch) => void
  /** 새 실행이 시작됐다 / 사용자가 닫았다 */
  reset: () => void
  /** 다시 돌릴 배치를 꺼내고 비운다 */
  take: (newId: () => number) => Batch[]
}

export const useRetry = create<RetryState>()((set, get) => ({
  records: [],
  summary: null,
  note: (record) => {
    if (!record.items.length) return
    const records = [...get().records, record]
    set({ records, summary: summarize(records) })
  },
  reset: () => {
    if (get().records.length || get().summary) set({ records: [], summary: null })
  },
  take: (newId) => {
    const batches = retryBatchesFrom(get().records, newId)
    set({ records: [], summary: null })
    return batches
  }
}))

/** "실패 3장 다시 생성" / 오류로 멈춰 못 보낸 장이 있으면 "못 만든 8장 다시 생성" */
export function retryLabel(s: RetrySummary): string {
  const n = s.failed + s.unsent
  return s.unsent ? `못 만든 ${n}장 다시 생성` : `실패 ${n}장 다시 생성`
}
