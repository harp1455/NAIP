import { create } from 'zustand'
import { randomSeed } from '../lib/util'
import type { DrawState } from '../nai/cast'
import type { Batch, DrawSnapshot, PlanItem } from './generation'

/**
 * "실패 N장 다시 생성" — 지난 실행(생성 버튼 한 번 + 그사이 대기열)에서 그림이 나오지 않은 장을 같은 설정·같은 시드로 다시 돌린다.
 * - 메모리에만 둔다 (앱을 다시 열면 없다). 새 실행이 시작되면 지운다
 * - 씬 예약 장은 실패하면 예약으로 돌아가고(씬 탭에서 다시 생성), 프로젝트 장은 행렬의 "빠진 것 생성"이 맡으므로 넣지 않는다 —
 *   여기서도 다시 돌리면 같은 장이 두 번 생성된다
 * - 다시 생성을 누르면 바로 비운다 (두 번 눌러도 한 번만 돈다). 생성 쪽이 받지 않으면(토큰 없음·공간 경고 취소) 되돌려 놓는다
 * - 장마다 그 장을 뽑을 때의 순차 조각(<*이름>)·출연 순서 자리에서 다시 뽑는다 — 원래 계획에서 떨어진 장은 다시 생성 배치를 나눈다
 * - 오류로 멈추면 보내지 못한 장과 그 때문에 돌지 못한 대기열 배치의 장도 넣는다 ("못 만든 N장")
 * - 잘못된 요청(400·413·422)으로 실패한 장은 같은 요청을 다시 보내도 똑같이 실패하므로 넣지 않는다 —
 *   그 오류로 멈췄으면 보내지 못한 장도 넣지 않는다
 */

export interface FailedItem {
  item: PlanItem
  /** 요청을 보냈다가 실패했다 (false = 앞 장의 오류로 멈춰 보내지 못했다) */
  sent: boolean
  /** 실패한 장이 쓴 시드 — 보내지 못한 장은 없다 (원래 규칙대로: 고정 시드면 +offset, 아니면 무작위) */
  seed?: number
  /**
   * 그 장을 뽑기 전 뽑기 상태 (순차 조각·배치에 한 번 뽑기를 같은 자리에서). null = 다시 생성(문장 그대로)이라 뽑지 않는다.
   * 보내지 못한 장은 멈춘 뒤 첫 장만 있다 (그 뒤 장은 바로 이어 뽑는다)
   */
  draw?: DrawSnapshot | null
  /** 원래 배치 계획에서의 자리 (없으면 계획에서 찾는다) */
  pos?: number
  /** 생성이 시작된 뒤 연결이 끊겼다 — 서버가 이미 그리고 과금했을 수 있다 */
  interrupted?: boolean
  /** 마지막 실패의 HTTP 상태 (0 = 네트워크, 없으면 HTTP 오류가 아니다) */
  status?: number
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
  /** 모든 장을 그때(또는 원래 규칙대로 고정 시드)의 시드로 다시 보낸다 — 무작위 시드로 보내지 못한 장이 있으면 false */
  sameSeed: boolean
}

/** 같은 요청을 다시 보내도 똑같이 실패하는 오류 (요청 내용이 잘못됐다) */
const PAYLOAD_ERRORS = new Set([400, 413, 422])

export function retryableStatus(status: number | undefined): boolean {
  return status === undefined || !PAYLOAD_ERRORS.has(status)
}

/** 원래 배치가 고정 시드였다 (보내지 못한 장도 고정 시드 + offset 그대로) */
function hasFixedSeed(batch: Batch): boolean {
  return batch.fixedSeed !== null && Number.isFinite(batch.fixedSeed)
}

/** 실패해도 여기서 다시 돌리지 않는 장 (씬 예약 — 예약으로 돌아간다, 프로젝트 — 행렬에서 다시) */
export function canRetry(item: PlanItem): boolean {
  return !item.project && !item.scene?.reserved
}

/**
 * 한 배치가 끝난 뒤 다시 돌릴 장 (계획 순서). withUnsent: 오류로 멈춰 보내지 못한 장도 넣는다
 * (잘못된 요청으로 멈췄으면 넣지 않는다 — 남은 장도 같은 이유로 실패한다).
 * unsentDraw: 보내지 못한 첫 장(pos)을 뽑기 전 상태 — 멈춘 그때의 뽑기 상태 (그 뒤 장은 거기서 차례로 이어 뽑는다)
 */
export function failedItemsOf(
  plan: readonly PlanItem[],
  generated: ReadonlySet<number>,
  failedAt: ReadonlyMap<number, Omit<FailedItem, 'item' | 'sent'>>,
  withUnsent: boolean,
  unsentDraw?: { pos: number; draw: DrawSnapshot | null }
): FailedItem[] {
  const badRequest = [...failedAt.values()].some((f) => !retryableStatus(f.status))
  const out: FailedItem[] = []
  plan.forEach((item, i) => {
    if (!canRetry(item) || generated.has(i)) return
    const f = failedAt.get(i)
    if (f) {
      if (retryableStatus(f.status)) out.push({ item, sent: true, ...f, pos: i })
    } else if (withUnsent && !badRequest)
      out.push({ item, sent: false, pos: i, ...(unsentDraw?.pos === i ? { draw: unsentDraw.draw } : {}) })
  })
  return out
}

/**
 * 보냈다가 실패한 장을 다시 뽑을 상태 — 그 장을 뽑기 전 상태(before)에, 그 장을 뽑으며 처음 정한 "배치에 한 번" 결과
 * (슬롯·변형 그룹, 그때 쓴 순차 자리)를 더한다. 배치의 첫 장이 실패하면 before에는 아직 배치의 뽑기 결과가 없어
 * 다시 생성이 다른 캐릭터를 새로 뽑았다 (같은 배치의 다른 장과 달라진다). 장마다 뽑는 순차·무작위는 before 그대로
 */
export function withBatchPicks(before: DrawSnapshot, after: DrawSnapshot): DrawSnapshot {
  const states = new Map<string, DrawState>(
    (before.states ?? []).map(([k, st]) => [k, { ...st, seq: { ...st.seq }, slots: { ...st.slots }, vars: { ...st.vars } }])
  )
  for (const [key, a] of after.states ?? []) {
    let st = states.get(key)
    for (const field of ['slots', 'vars'] as const) {
      for (const [k, v] of Object.entries(a[field] ?? {})) {
        if (st && k in st[field]) continue
        if (!st) states.set(key, (st = { seq: {}, slots: {}, vars: {}, ...(a.cursors ? { cursors: { ...a.cursors } } : {}) }))
        st[field][k] = v
        // 처음 뽑을 때 쓴 순차 자리도 (그림이 나오면 그 자리의 다음으로 넘긴다)
        if (a.seq?.[k] !== undefined) st.seq[k] = a.seq[k]
      }
    }
  }
  return { ...before, states: [...states] }
}

/** 계획 안 자리 */
function posOf(batch: Batch, f: FailedItem): number {
  return f.pos ?? batch.plan.indexOf(f.item)
}

/** 키 순서와 상관없이 같은 값이면 같은 글 */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  return JSON.stringify(v ?? null)
}

const isEmptyState = (s: DrawState | undefined): boolean =>
  !s || (!Object.keys(s.seq ?? {}).length && !Object.keys(s.slots ?? {}).length && !Object.keys(s.vars ?? {}).length)

/**
 * 뽑기 상태를 견줄 글. 아직 아무것도 뽑지 않은 칸은 없는 칸과 같다 (처음 뽑을 때 똑같이 새로 만든다)
 */
export function drawKey(d: DrawSnapshot | null | undefined): string {
  if (!d) return 'null'
  const byKey = <T,>(a: [string, T], b: [string, T]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
  return canonical({
    counters: [...(d.counters ?? [])].sort(byKey),
    states: (d.states ?? []).filter(([, st]) => !isEmptyState(st)).sort(byKey),
    cursors: d.cursors ?? null,
    epoch: d.epoch ?? null
  })
}

/**
 * 다시 생성 배치 하나로 이어 돌릴 묶음으로 나눈다. 배치는 첫 장의 뽑기 상태에서 차례로 이어 뽑으므로
 * 원래 계획에서 바로 이웃한 장(앞 장을 뽑으면 그 장을 뽑을 상태가 된다)이나, 그사이 뽑기 상태가 바뀌지 않은 장
 * (순차 조각·출연 순서를 쓰지 않았다 — 순차 카운터·순서 자리는 늘기만 한다)만 이어 붙인다.
 * 예: <*머리> red/blue/green/black 4장 중 2·4번째가 실패 → [blue], [black] 두 배치 (하나로 돌리면 blue, green이 나간다)
 */
export function retryRuns(batch: Batch, items: readonly FailedItem[]): FailedItem[][] {
  if (batch.verbatim) return items.length ? [[...items]] : []
  const runs: FailedItem[][] = []
  let run: FailedItem[] = []
  let prev: FailedItem | undefined
  for (const f of items) {
    const joins =
      !!prev &&
      (posOf(batch, f) === posOf(batch, prev) + 1 ||
        (f.draw !== undefined && prev.draw !== undefined && drawKey(f.draw) === drawKey(prev.draw)))
    if (!joins && run.length) {
      runs.push(run)
      run = []
    }
    run.push(f)
    prev = f
  }
  if (run.length) runs.push(run)
  return runs
}

export function summarize(records: readonly FailedBatch[]): RetrySummary | null {
  const s: RetrySummary = { failed: 0, unsent: 0, interrupted: 0, sameSeed: true }
  for (const r of records)
    for (const f of r.items) {
      if (f.sent) s.failed++
      else s.unsent++
      if (f.interrupted) s.interrupted++
      if (f.seed === undefined && !hasFixedSeed(r.batch)) s.sameSeed = false
    }
  return s.failed + s.unsent > 0 ? s : null
}

/** 다시 보낼 시드 — 실패한 장은 그때의 시드, 보내지 못한 장은 원래 규칙대로 (고정 시드 + offset, 아니면 새 무작위) */
export function retrySeed(batch: Batch, f: FailedItem, random: () => number = randomSeed): number {
  if (f.seed !== undefined && Number.isFinite(f.seed)) return f.seed
  return hasFixedSeed(batch) ? (batch.fixedSeed! + f.item.offset) % 4294967296 : random()
}

/**
 * 다시 돌릴 배치 — 원래 배치의 설정 그대로, 계획만 그 장들로 (원래 계획에서 떨어진 장은 retryRuns대로 배치를 나눈다).
 * 장마다 시드를 정해 두려고 고정 시드 0 + offset = 그 시드로 보낸다 (생성 쪽의 고정 시드 규칙 (고정 시드 + offset) 그대로)
 */
export function retryBatchesFrom(
  records: readonly FailedBatch[],
  newId: () => number,
  random: () => number = randomSeed
): Batch[] {
  const out: Batch[] = []
  for (const { batch, items } of records) {
    const { resumeDraw: _old, ...rest } = batch
    void _old
    for (const run of retryRuns(batch, items)) {
      const plan: PlanItem[] = run.map((f) => {
        const { key: _key, ...item } = f.item
        void _key
        return { ...item, offset: retrySeed(batch, f, random) }
      })
      // 묶음 첫 장을 뽑기 전 상태에서 이어 뽑는다. 아무 장도 뽑지 못하고 멈춘 배치는 원래 시작 상태 그대로
      const first = run[0]
      const resumeDraw = first.draw ?? (first.draw === undefined && posOf(batch, first) === 0 ? batch.resumeDraw : undefined)
      out.push({
        ...rest,
        fixedSeed: 0,
        id: newId(),
        label: `${batch.label.replace(/ · 다시 \d+장$/, '')} · 다시 ${plan.length}장`,
        plan,
        ...(resumeDraw ? { resumeDraw } : {})
      })
    }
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
  /** 다시 돌릴 배치를 꺼내고 비운다. keep을 주면 그 장만 (나머지는 버린다) */
  take: (newId: () => number, keep?: (f: FailedItem) => boolean) => Batch[]
  /** 꺼낸 것을 생성 쪽이 받지 않았다 — 그대로 되돌려 놓는다 (그사이 새로 남은 것은 뒤에 둔다) */
  putBack: (records: readonly FailedBatch[]) => void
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
  take: (newId, keep) => {
    const records = keep
      ? get()
          .records.map((r) => ({ ...r, items: r.items.filter(keep) }))
          .filter((r) => r.items.length)
      : get().records
    const batches = retryBatchesFrom(records, newId)
    set({ records: [], summary: null })
    return batches
  },
  putBack: (taken) => {
    const records = [...taken.filter((r) => r.items.length), ...get().records]
    set({ records, summary: summarize(records) })
  }
}))

/**
 * "다시 생성"을 눌렀다 — 꺼내면서 비우고(두 번 눌러도 한 번만 돈다) 생성 쪽에 넘긴다.
 * 생성 쪽이 받지 않으면(토큰이 없다·공간 경고에서 취소) 그대로 되돌려 놓아 고친 뒤 다시 누를 수 있다.
 * skipInterrupted: 생성 도중 끊긴 장(이미 과금됐을 수 있다)은 빼고 다시 보낸다 — 뺀 장은 다시 생성 목록에서도 지운다
 */
export async function retryFailed(
  newId: () => number,
  enqueue: (batches: Batch[]) => Promise<boolean>,
  opts: { skipInterrupted?: boolean } = {}
): Promise<boolean> {
  const { records, take } = useRetry.getState()
  const batches = take(newId, opts.skipInterrupted ? (f) => !f.interrupted : undefined)
  if (!batches.length) {
    // 뺄 장을 빼니 남은 것이 없다 — 목록은 그대로 둔다
    useRetry.getState().putBack(records)
    return false
  }
  const accepted = await enqueue(batches)
  if (!accepted) useRetry.getState().putBack(records)
  return accepted
}

/** 끊긴 장을 빼면 다시 보낼 장 수 */
export function safeRetryCount(s: RetrySummary): number {
  return s.failed + s.unsent - s.interrupted
}

/** "실패 3장 다시 생성" / 오류로 멈춰 못 보낸 장이 있으면 "못 만든 8장 다시 생성" */
export function retryLabel(s: RetrySummary): string {
  const n = s.failed + s.unsent
  return s.unsent ? `못 만든 ${n}장 다시 생성` : `실패 ${n}장 다시 생성`
}
