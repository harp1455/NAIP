import { useEffect, useState, type ReactNode } from 'react'
import { cx } from '../lib/util'
import { KeyRound, Lock, ListPlus, LoaderCircle, RotateCcw, Square, X } from 'lucide-react'
import { estimateCurrent, useGeneration, type QueueBatch } from '../stores/generation'
import { usePrompt } from '../stores/prompt'
import { useRefs } from '../stores/refs'
import { useSource } from '../stores/source'
import { retryFailed, retryLabel, safeRetryCount, useRetry } from '../stores/retry'
import { useSettings } from '../stores/settings'
import { toast } from '../stores/toast'
import { uid } from '../lib/util'
import { ParamsButton } from './ParamsSheet'
import { Button, Empty, IconButton, Sheet, Stepper } from './ui'
import { UnsavedImages } from './UnsavedImages'

const PHASE_LABEL = {
  idle: '',
  preparing: '레퍼런스 준비 중',
  generating: '생성 중',
  waiting: '다음 장 대기',
  retrying: '재시도 대기',
  asking: '유료 확인 대기'
} as const

/**
 * 생성 단추가 중지·대기열 추가 단추로 바뀐 직후의 탭은 버린다 — 생성을 두 번 톡 치면(손가락이 튐) 두 번째 탭이
 * 막 보낸 장을 멈추거나 같은 배치를 한 번 더 넣었다
 */
export const SWAP_GUARD_MS = 700

export function tapTooSoon(since: number, now: number): boolean {
  return since > 0 && now - since < SWAP_GUARD_MS
}

/**
 * 생성이 막 시작된 시각 (performance.now, 0 = 멈춰 있다). 화면마다가 아니라 앱에 하나 — 씬 탭에서 누르면 결과 탭으로 넘어가
 * 같은 자리에 새 생성 막대가 뜨는데, 두 번째 탭이 그 막대의 중지를 누른다
 */
let runningSince = 0
useGeneration.subscribe((s, prev) => {
  if (s.running !== prev.running) runningSince = s.running ? performance.now() : 0
})

/** 프롬프트 생성 단추에 붙일 예상 비용 (" · 600 Anlas", 무료면 없음) — 씬 단추와 같게 */
function CostSuffix(): ReactNode {
  // 예상치에 영향을 주는 상태를 구독해 다시 계산한다 (머리 줄 비용 칩과 같다)
  usePrompt()
  useRefs()
  useSource()
  useSettings((s) => s.subscription)
  const token = useSettings((s) => s.token)
  const cost = estimateCurrent().total
  return token && cost > 0 ? ` · ${cost.toLocaleString()} Anlas` : null
}

/** 토큰이 없으면 생성 단추 위에 한 줄 — 누르면 설정 탭 (처음 열었을 때·새 기기에서 백업을 복원했을 때) */
function TokenHint(): ReactNode {
  const missing = useSettings((s) => s.secretsLoaded && !s.token)
  if (!missing) return null
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent('naip:tab', { detail: 'settings' }))}
      className="mb-2 flex h-9 w-full items-center gap-2 rounded-md bg-accent/10 px-2.5 text-left text-xs text-accent active:bg-accent/20"
    >
      <KeyRound size={14} className="shrink-0" />
      <span className="min-w-0 flex-1 truncate">NovelAI 토큰을 넣어야 생성할 수 있습니다</span>
      <span className="shrink-0 font-semibold">설정 열기</span>
    </button>
  )
}

function formatLeft(ms: number): string {
  const sec = Math.max(0, Math.round(ms / 1000))
  if (sec < 60) return `${sec}초`
  const min = Math.floor(sec / 60)
  return min < 60 ? `${min}분 ${sec % 60}초` : `${Math.floor(min / 60)}시간 ${min % 60}분`
}

/** 남은 시간: 지금까지의 장당 평균으로 추정 (1초마다 갱신) */
function useTimeLeft(): string | null {
  const { running, startedAt, done, failed, total } = useGeneration()
  const [, tick] = useState(0)
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(t)
  }, [running])
  const settled = done + failed
  if (!running || settled === 0 || settled >= total) return null
  const elapsed = Date.now() - startedAt
  return formatLeft((elapsed / settled) * total - elapsed)
}

/** 지금 도는 배치와 대기 중인 배치 목록 */
function QueueSheet(props: { onClose: () => void }): ReactNode {
  const g = useGeneration()
  return (
    <Sheet
      title="생성 대기열"
      onClose={props.onClose}
      footer={
        g.queue.length > 0 && (
          <Button
            variant="danger"
            className="flex-1"
            onClick={() => {
              for (const b of g.queue) g.removeQueued(b.id)
            }}
          >
            대기 중인 배치 모두 취소
          </Button>
        )
      }
    >
      {g.running && (
        <div className="mb-3 rounded-lg border border-accent bg-accent/10 px-3 py-2.5">
          <div className="text-xs text-accent">지금 생성 중</div>
          <div className="truncate text-sm">{g.currentLabel}</div>
          <div className="text-xs text-dim">
            {g.done}/{g.total}장 완료
          </div>
        </div>
      )}
      {g.queue.length === 0 ? (
        <Empty>대기 중인 배치가 없습니다. 생성 중에 오른쪽 + 단추를 누르면 그 순간의 설정이 여기에 쌓입니다.</Empty>
      ) : (
        <ol className="flex flex-col gap-1.5">
          {g.queue.map((b, i) => (
            <li key={b.id} className="flex items-center gap-2 rounded-lg border border-line bg-field py-1 pl-3 pr-1">
              <span className="w-5 shrink-0 font-mono text-xs text-dim">{i + 1}</span>
              <span className="min-w-0 flex-1 truncate text-sm">{b.label}</span>
              <IconButton label={`${b.label} 취소`} onClick={() => g.removeQueued(b.id)}>
                <X size={17} />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      <p className={cx('mt-3 text-xs text-dim')}>
        대기열은 누른 순간의 프롬프트·설정·캐릭터·레퍼런스를 그대로 기억합니다. 씬은 그 순간의 예약 장수를 가져가고,
        취소하면 예약으로 돌려줍니다.
      </p>
    </Sheet>
  )
}

/** 시드를 고정해 두었으면 생성 단추 위에 보인다 — 잊고 같은 시드로 계속 뽑지 않게. ✕는 무작위로 (되돌리기 가능) */
function SeedChip(): ReactNode {
  const seed = usePrompt((s) => String(s.seed ?? '').trim())
  if (!seed) return null
  return (
    <div className="mb-1.5 flex">
      <span className="flex h-7 min-w-0 items-center gap-1 rounded-full border border-accent/40 bg-accent/10 pl-2.5 text-xs text-accent">
        <Lock size={12} className="shrink-0" />
        <span className="shrink-0">시드 고정</span>
        <span className="min-w-0 truncate font-mono tabular-nums">{seed}</span>
        <button
          type="button"
          aria-label="시드 고정 풀기"
          title="시드를 무작위로"
          onClick={() => {
            usePrompt.getState().set({ seed: '' })
            toast('시드를 무작위로 바꿨습니다', false, {
              label: '되돌리기',
              run: () => usePrompt.getState().set({ seed })
            })
          }}
          className="relative flex h-7 w-10 shrink-0 items-center justify-center rounded-full active:bg-accent/20 before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-['']"
        >
          {/* 보이는 칩은 그대로 두고 누르는 곳만 위아래로 넓힌다 (40×40) — 아래 장수 단추와는 칩 아래 틈만큼 떨어져 있다 */}
          <X size={14} />
        </button>
      </span>
    </div>
  )
}

/** 지난 실행에서 그림이 나오지 않은 장을 같은 설정·시드로 다시 (src/stores/retry.ts) */
function RetryRow(): ReactNode {
  const summary = useRetry((s) => s.summary)
  const running = useGeneration((s) => s.running)
  // "생성"을 눌러 보내기 전 확인(토큰 수) 중에는 누르지 않게 — 그 생성이 시작되면 이 줄은 닫힌다
  const preparing = useGeneration((s) => s.preparing)
  if (!summary || running) return null
  const label = retryLabel(summary)
  const enqueue = (batches: QueueBatch[]): Promise<boolean> => useGeneration.getState().enqueueBatches(batches)
  const retry = (): void => {
    if (summary.interrupted) {
      const all = window.confirm(
        `이 중 ${summary.interrupted}장은 생성 도중 연결이 끊겨 이미 Anlas가 빠졌을 수 있습니다. 그래도 함께 다시 생성할까요?`
      )
      if (!all) {
        // 끊기지 않은 장(실패가 확실해 과금되지 않은 장)만 다시 — 끊긴 장은 목록에서 뺀다
        const safe = safeRetryCount(summary)
        if (safe > 0 && window.confirm(`끊긴 ${summary.interrupted}장은 빼고 나머지 ${safe}장만 다시 생성할까요?`))
          void retryFailed(uid, enqueue, { skipInterrupted: true })
        return
      }
    }
    // 꺼내면서 비운다 — 두 번 눌러도 한 번만 돈다. 생성 쪽이 받지 않으면(토큰 없음·공간 경고 취소) 되돌려 놓아 다시 누를 수 있다
    void retryFailed(uid, enqueue)
  }
  return (
    <div className="mt-1.5 flex items-center gap-1">
      <button
        type="button"
        onClick={retry}
        disabled={preparing}
        className="relative flex h-9 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md bg-danger/15 text-xs font-medium text-danger active:bg-danger/25 disabled:opacity-40 before:absolute before:inset-x-0 before:-inset-y-0.5 before:content-['']"
      >
        <RotateCcw size={14} className="shrink-0" />
        <span className="truncate">{label}</span>
        {/* 무작위 시드로 보내지 못한 장은 새 시드로 보낸다 — 그때는 "같은 시드"라고 하지 않는다 */}
        <span className="shrink-0 text-[11px] font-normal opacity-80">· 같은 {summary.sameSeed ? '시드' : '설정'}</span>
      </button>
      <IconButton
        label="다시 생성 닫기"
        onClick={() => useRetry.getState().reset()}
        className="relative h-9 w-10 before:absolute before:inset-x-0 before:-inset-y-0.5 before:content-['']"
      >
        <X size={16} />
      </IconButton>
    </div>
  )
}

export function GenerateBar(props: {
  openParams: () => void
  /** 씬 탭에서는 장수 대신 예약분을 생성한다 */
  scene?: { ids: number[]; count: number; cost: number }
}): ReactNode {
  const g = useGeneration()
  const count = usePrompt((s) => s.count)
  const setPrompt = usePrompt((s) => s.set)
  const { delayMin, delayMax } = useSettings()
  const left = useTimeLeft()
  const settled = g.done + g.failed
  const pct = g.total ? Math.round((settled / g.total) * 100) : 0
  const progress = `${Math.min(settled + 1, g.total)}/${g.total}`
  const scene = props.scene
  const batch = scene ? scene.count : count
  // 쉬는 동안의 안내 (요청 횟수·지난 실패) — 없으면 줄을 그리지 않는다
  const idleHints = [batch > 1 && `1장씩 ${batch}번 요청`, g.failed > 0 && `실패 ${g.failed}장`].filter(Boolean).join(' · ')
  const [queueOpen, setQueueOpen] = useState(false)
  const tooSoon = (): boolean => tapTooSoon(runningSince, performance.now())

  return (
    <div className="border-t border-line bg-panel px-3 pb-2 pt-2">
      {g.error && (
        <p role="alert" className="mb-2 line-clamp-3 break-all rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          {g.error}
        </p>
      )}
      <UnsavedImages />
      <TokenHint />
      <SeedChip />
      <div className="flex items-center gap-2">
        <ParamsButton onClick={props.openParams} />
        {!scene && (
          <Stepper label="장수" value={count} min={1} max={999} onChange={(v) => setPrompt({ count: v })} />
        )}
        {g.running ? (
          <>
          <button
            type="button"
            aria-label={g.stopping ? `멈추는 중 — 받는 장을 바로 끊기 ${progress}` : `중지 — ${PHASE_LABEL[g.phase]} ${progress}`}
            onClick={() => {
              if (tooSoon()) return
              if (g.stopping) {
                // 보낸 장을 받는 중 — 끊으면 그림은 못 받고 Anlas는 이미 빠졌을 수 있다
                if (window.confirm('받는 중인 장을 끊고 바로 멈출까요? 이 장은 이미 Anlas가 빠졌을 수 있고, 끊으면 그림은 받지 못합니다.'))
                  g.stop()
                return
              }
              if (g.queue.length && !window.confirm(`지금 배치를 멈추고 대기 중인 ${g.queue.length}개도 취소할까요?`)) return
              g.requestStop()
            }}
            className="relative flex h-11 min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden rounded-lg bg-raised px-1.5 text-sm font-semibold"
          >
            <span
              className="absolute inset-y-0 left-0 bg-accent/30 transition-[width]"
              style={{ width: `${pct}%` }}
            />
            <Square size={14} className="relative shrink-0 fill-current" />
            {/* "중지 2/3" — 수가 앞이면 "2/3에서 멈춤"으로 읽힌다. 수는 가는 글씨로 나누고 잘리지 않게(좁으면 "중지"가 줄어든다).
                괄호는 360px에서 "중지"를 밀어내 넣지 않는다. 단계(생성 중·대기)는 아래 줄에 */}
            <span className="relative min-w-0 truncate">{g.stopping ? '멈추는 중' : '중지'}</span>
            <span className="relative shrink-0 font-mono font-normal tabular-nums">{progress}</span>
          </button>
          {/* 생성 중에 지금 화면의 설정으로 다음 배치를 예약한다 */}
          <button
            type="button"
            aria-label={scene ? '예약한 씬을 대기열에 추가' : '지금 설정을 대기열에 추가'}
            title="대기열에 추가"
            disabled={!!scene && scene.count === 0}
            onClick={() => {
              if (tooSoon()) return
              void g.start(scene ? { scenes: scene.ids } : undefined)
            }}
            className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg active:brightness-90 disabled:opacity-40"
          >
            <ListPlus size={19} />
          </button>
          </>
        ) : g.preparing ? (
          // 누른 생성이 보내기 전 확인(토큰 수·저장 공간) 중 — 눌린 것을 바로 보여 주고, 다시 눌러도 두 번 들어가지 않는다
          // (누를 것이 없는 단추. disabled는 흐리게 보여 "안 눌렸다"로 읽히므로 aria-disabled로)
          <button
            type="button"
            aria-disabled="true"
            aria-busy="true"
            className="flex h-11 min-w-0 flex-1 cursor-default items-center justify-center gap-1.5 rounded-lg bg-accent text-sm font-semibold text-accent-fg"
          >
            <LoaderCircle size={16} className="shrink-0 animate-spin" />
            확인 중…
          </button>
        ) : scene ? (
          <button
            type="button"
            disabled={scene.count === 0}
            onClick={() => void g.start({ scenes: scene.ids })}
            className="h-11 min-w-0 flex-1 rounded-lg bg-accent text-sm font-semibold text-accent-fg active:brightness-90"
          >
            {scene.count === 0
              ? '씬에 장수를 예약하세요'
              : `예약 ${scene.count}장 생성${scene.cost > 0 ? ` · ${scene.cost} Anlas` : ''}`}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void g.start()}
            className="h-11 min-w-0 flex-1 truncate rounded-lg bg-accent px-1.5 text-sm font-semibold text-accent-fg active:brightness-90"
          >
            생성
            <CostSuffix />
          </button>
        )}
      </div>
      {g.queue.length > 0 && (
        <button
          type="button"
          onClick={() => setQueueOpen(true)}
          className="mt-1.5 flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-accent/10 text-xs text-accent"
        >
          <ListPlus size={14} />
          대기 중 {g.queue.length}개 · {g.queue.reduce((n, b) => n + b.count, 0)}장 — 눌러서 보기
        </button>
      )}
      {queueOpen && <QueueSheet onClose={() => setQueueOpen(false)} />}
      <RetryRow />
      {/* 장 사이 간격은 생성 중에만 (지난 배치 장당 시간은 설정 화면에) — 쉬는 동안은 요청 횟수·실패 안내만, 없으면 줄도 없다
          (프롬프트 화면에 그 높이를 돌려준다) */}
      {g.running ? (
        <p className="mt-1.5 text-center text-[11px] text-dim">
          {g.stopping ? '이 장을 받은 뒤 멈춥니다 · 바로 끊으려면 한 번 더 · ' : PHASE_LABEL[g.phase] ? `${PHASE_LABEL[g.phase]} · ` : ''}
          {left ? `남은 시간 약 ${left} · ` : ''}
          장 사이 간격 {delayMin.toFixed(1)}~{delayMax.toFixed(1)}초
        </p>
      ) : (
        idleHints && <p className="mt-1.5 text-center text-[11px] text-dim">{idleHints}</p>
      )}
    </div>
  )
}
