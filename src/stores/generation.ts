import { create } from 'zustand'
import { BudgetStop, MCP_MAX_IMAGES, type McpOrder, type McpBudget } from '../mcpBudget'
import { MODELS } from '../nai/constants'
import { fetchSubscription, encodeVibe, generateImage, generateImageStream, NaiHttpError } from '../nai/client'
import { httpErrorMessage } from '../nai/http-errors'
import { StreamInterruptedError } from '../nai/stream'
import { estimateAnlas, type AnlasEstimate } from '../nai/anlas'
import {
  effectiveSteps,
  hiddenParamsFor,
  inpaintingModelFor,
  isV5Model,
  modelCapabilities,
  promptTokenLimit,
  sendsTransparentBackground,
  sentModelFor
} from '../nai/models'
import { clampReferenceStrength, referenceCaption, referencesForModel } from '../nai/reference'
import { removeComments } from '../nai/presets'
import { isOpusUsageDepleted } from '../nai/subscription'
import { buildGenerateImagePayload, sentCharacters } from '../nai/payload'
import type { BuildOptions, CharacterReferenceOptions, NaiImagePayload, VibeOptions } from '../nai/payload'
import type { CharacterPromptInput, GenerationRequest } from '../nai/types'
import {
  makeThumb,
  normalizeInpaintMask,
  processCharRefImage,
  processCharRefImageV5,
  resizeToPngBase64
} from '../lib/image'
import type { HistoryMeta, ImageKind, SettingsSnapshot } from '../lib/db'
import type { FragmentSource } from '../nai/fragments'
import { processWildcards, restoreSequentialCounters, sequentialCounterEntries } from '../nai/fragments'
import { cleanFileName, fileNameFor, job, setKeepAwake, wait } from '../lib/native'
import { saveHistoryImageToGallery } from '../storage/export'
import { outputFormat, outputRule } from '../lib/output'
import { webpOutputOf } from '../lib/saveFormat'
import { randomSeed, uid } from '../lib/util'
import { positionFor } from '../lib/position'
import { isRestoring, RESTORING_NOTE } from '../lib/restoring'
// ── 출연 슬롯·변형 뽑기
import {
  castSent,
  checkPeopleCount,
  cleanCursors,
  createDrawState,
  drawStateFor,
  fixedSlots,
  fixPeopleCount,
  resolveCast,
  type CastCursors,
  type CastPlan,
  type CastResolution,
  type CastSent,
  type DrawState
} from '../nai/cast'
import { cursorEpochOf, sequenceStart, snapshotCastPlan, useCharacters } from './characters'
import { fragmentLibrary, fragmentSourceFrom, type FragmentLibrary } from './fragments'
import { appendPrompt, useScenes } from './scenes'
import { primeImageUrl, useHistory } from './history'
import {
  cancelSavedProject,
  newRequestId,
  QueueRecordError,
  queueStore,
  resumeDrawFor,
  savedBatchCancelled,
  type DrawRecord,
  type ResumeEntry
} from './queue-persist'
import { lowSpaceWarning } from '../storage'
import { mergePromptParts, usePrompt } from './prompt'
import { countPromptTokens, type TokenCounts } from '../lib/tokens'
import { askTokenLimit, useTokenWarn } from './tokenWarn'
import { useRefs, vibeKey, type CharRef, type Vibe } from './refs'
import { onToastAction, toast } from './toast'
import { anlasOf, useSettings } from './settings'
import { useSource } from './source'
// 실패한 장 다시 생성 (src/stores/retry.ts) · 최근 가변 프롬프트 (src/stores/recentPrompts.ts)
import { failedItemsOf, useRetry, withBatchPicks, type FailedItem } from './retry'
import { rememberGeneratedAdditional } from './recentPrompts'
import { holdUnsaved, unsavedMessage } from './unsaved'
import { askPaid, PAID_ASK_ANLAS, usePaidAsk } from './paidAsk'
import { fragmentSeqStart, useFragmentSeq } from './fragmentSeq'
// ── 에셋 프로젝트 장의 진행을 프로젝트 조합에 알린다 (src/project/queue.ts)
import {
  projectItemFailed,
  projectItemLanded,
  projectItemRequest,
  projectItemStarted,
  projectItemsQueued,
  releaseProjectItems,
  type ProjectPlanItem
} from '../project/queue'

type Phase = 'idle' | 'preparing' | 'generating' | 'waiting' | 'retrying' | 'asking'

export interface BatchTiming {
  count: number
  /** 장당 전체 평균(ms) — 한 장을 요청하기 시작해서 다음 장을 요청하기 직전까지 */
  perImageMs: number
  /** 올려 보내기 + 서버가 그리는 시간 */
  waitMs: number
  /** 결과 내려받기 */
  downloadMs: number
  /** 썸네일 만들기·기기에 저장 */
  processMs: number
  /** 응답을 받은 뒤 다음 요청까지 실제로 쉰 시간 (설정한 간격보다 훨씬 길면 앱이 느려진 것) */
  gapMs: number
  sentBytes: number
  receivedBytes: number
}

interface GenerationState {
  running: boolean
  /**
   * 멈춰 있을 때 누른 "생성"(또는 프로젝트 생성)이 보내기 전 확인(토큰 수·저장 공간) 중 — 아직 running이 아니다.
   * V5는 처음 셀 때 토큰 사전을 읽느라 1초 가까이(느린 폰은 몇 초) 걸린다. 생성 단추가 "확인 중…"으로 바뀐다
   */
  preparing: boolean
  phase: Phase
  total: number
  done: number
  failed: number
  error: string | null
  /** 미리보기에 띄울 가장 최근 결과 */
  latestId: number | null
  /** 결과 탭에서 지난 그림을 골라 보는 중 — 새 그림이 나와도 그 그림을 그대로 둔다 */
  pinned: boolean
  /** 고른 뒤 나온 새 그림 수 ("새 그림 n장" 칩) */
  newSincePin: number
  /** 중지를 눌렀다 — 보낸 장을 받은 뒤 멈춘다 (requestStop. stop은 바로 끊는다) */
  stopping: boolean
  /** 배치 시작 시각 (남은 시간 추정용) */
  startedAt: number
  /** 지난 배치에서 장당 평균 어디에 시간이 들었는지 (느릴 때 원인을 보기 위한 측정) */
  lastBatch: BatchTiming | null
  /** 지금 도는 배치의 이름 (대기열 표시용) */
  currentLabel: string
  /** 스트리밍 중간 미리보기 — url은 화면이 꺼져 있으면 만들지 않는다 */
  preview: { seq: number; url: string | null; step: number; total: number } | null
  /** 지금 배치가 끝나면 이어서 돌 배치들 */
  queue: QueuedBatch[]
  /** 씬별로 지금 배치·대기열이 가져간(아직 안 뽑은) 장수 — 씬 카드에 "진행 중"으로 표시 */
  sceneClaims: Record<number, number>
  /**
   * scenes를 주면 그 씬들의 예약분을, regenerate를 주면 그 이미지를 같은 설정·새 시드로 한 장 더,
   * 아무것도 없으면 메인 프롬프트를 장수만큼 생성. 이미 생성 중이면 누른 시점의 설정으로 대기열에 넣는다
   */
  start: (opts?: { mcp?: McpOrder; scenes?: number[]; regenerate?: HistoryMeta; redraw?: boolean }) => Promise<void>
  /** 지금 배치를 바로 멈추고(보낸 장도 끊는다) 대기열도 비운다 */
  stop: () => void
  /**
   * 중지 단추·알림의 중지 — 대기열은 비우고, 보낸 장이 오는 중이면 끊지 않고 그 장을 받은 뒤 멈춘다 (끊어도 이미 Anlas가
   * 빠졌을 수 있고 그림은 받지 못한다). 보낸 장이 없으면 stop과 같다
   */
  requestStop: () => void
  removeQueued: (id: number) => void
  /** pinned: 사용자가 지난 그림을 골랐다 (가장 새 그림이 아니다) — 새 그림이 나와도 넘기지 않는다 */
  setLatest: (id: number | null, pinned?: boolean) => void
  /**
   * 지난 실행에서 끝나지 않은 배치를 이어서 돌린다 (보내지 않은 장만).
   * withUncertain이면 "확인 필요"(보냈는데 결과를 모르는) 장도 다시 보낸다 — 사용자가 고른 경우에만
   */
  resume: (entries: ResumeEntry[], withUncertain: boolean) => Promise<void>
  /**
   * 미리 만든 배치(에셋 프로젝트)를 넣는다 — 생성 중이면 대기열 뒤에, 아니면 바로 돌린다.
   * 받았으면 true (바로 돌렸으면 다 돈 뒤에), 토큰이 없거나 공간 경고에서 취소해 넣지 않았으면 false
   */
  enqueueBatches: (batches: Batch[]) => Promise<boolean>
  /**
   * 이 프로젝트의 장이 든 배치를 대기열에서 빼고, 지금 도는 배치가 그것이면 그 배치만 멈춘다
   * (다른 배치는 이어서 돈다). 지난 실행에서 남아 이어서 할지 아직 고르지 않은 그 프로젝트의 배치도 버린다.
   * 뺀 장수를 돌려준다
   */
  cancelProject: (projectId: string) => number
}

export interface QueuedBatch {
  id: number
  label: string
  count: number
}

const MAX_RETRIES = 3
/** 생성을 빠르게 다시 보내는 HTTP 상태 (NAIS3 RETRYABLE_STATUS) — 500·502·504는 예전처럼 빠른 재시도만 */
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504])
/**
 * 서버가 처리하지 않고 거절한 상태 — 요청을 다 받지 못했다(408), 바쁘다·다른 기기의 생성 잠금(429), 잠시 받지 않는다(503).
 * 다시 보내도 과금되지 않으므로 빠른 재시도(3·6·12초) 뒤에도 같은 장을 더 오래 기다렸다 다시 보내고(LONG_RETRY_MS),
 * 바이브 인코딩도 다시 보낸다. 500·502·504는 서버가 이미 처리했는지 알 수 없어 더 늘리지 않는다
 */
const REFUSED_STATUS = new Set([408, 429, 503])
/** 앱 배치는 다시 보내지만 MCP 주문은 다시 보내지 않는 상태 (승인한 금액을 넘지 않게) */
const MCP_UNSENT_STATUS = new Set([500, 502, 504])
/** 거절이 길어질 때(잠금·장애) 장마다 실패로 넘어가 배치가 "실패"로 채워지지 않게. 서버가 기다릴 시간(Retry-After)을 알려 주면 그것을 따른다 */
const LONG_RETRY_MS = [60_000, 120_000, 300_000]
/** 그림 없이 끝난 장이 연달아 이만큼이면 배치를 멈춘다 — 서버·통신이 계속 안 되는데 남은 장을 다 실패로 넘기지 않게 */
const MAX_FAIL_STREAK = 3

/**
 * 같은 요청을 다시 보내기 전에 기다릴 시간(ms), 다시 보내면 안 되면 null. refusedOnly: 거절(REFUSED_STATUS)만 다시 보낸다.
 * 상태 번호가 없는 오류(응답 전에 통신이 끊겼다)는 서버가 이미 받아 그렸을(과금했을) 수 있어 다시 보내지 않는다
 */
function retryDelay(e: unknown, attempt: number, refusedOnly = false): number | null {
  if (!(e instanceof NaiHttpError)) return null
  const refused = REFUSED_STATUS.has(e.status)
  if (!refused && (refusedOnly || !RETRYABLE_STATUS.has(e.status))) return null
  if (attempt < MAX_RETRIES) return Math.min(e.retryAfterMs ?? 3000 * 2 ** attempt, 60_000)
  const long = refused ? LONG_RETRY_MS[attempt - MAX_RETRIES] : undefined
  return long === undefined ? null : Math.min(e.retryAfterMs ?? long, long)
}

/**
 * 받은(과금한) 그림을 히스토리에 넣는다 — 넣지 못하면(저장 공간 등) 버리지 않고 메모리에 들고 있다가 생성 막대의 "다시 저장"으로
 * 넣는다 (unsaved.ts). 생성은 멈춘다: 그다음 장도 저장하지 못한다
 */
async function addReceived(meta: HistoryMeta, image: Blob, landed: () => void): Promise<void> {
  try {
    await useHistory.getState().add(meta, image)
  } catch (e) {
    holdUnsaved(meta, image, landed)
    throw new Error(unsavedMessage(e))
  }
}

/** 재시도를 기다리는 동안 막대에 띄울 말 */
function retryNote(e: NaiHttpError, attempt: number, ms: number): string {
  const when = ms >= 60_000 ? `${Math.round(ms / 60_000)}분 뒤 ` : ''
  const total = MAX_RETRIES + (REFUSED_STATUS.has(e.status) ? LONG_RETRY_MS.length : 0)
  return `${e.message} — ${when}재시도 ${attempt + 1}/${total}`
}

/** 기기가 인터넷에 연결돼 있지 않다 (모르면 연결된 것으로 본다) */
function offline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/** Anlas 부족(402)에 덧붙일 말 — 남은 Anlas(마지막으로 읽은 값)와 이 배치 1장 값 (무료 조건을 벗어났다고 보고 유료 값으로) */
function anlasNote(request: GenerationRequest, model: string, refs: { charRefs: number; vibes: number; strength: number }): string {
  const sub = useSettings.getState().subscription
  const cost = estimateAnlas({
    model,
    width: request.width,
    height: request.height,
    steps: request.steps,
    strength: refs.strength,
    charRefCount: refs.charRefs,
    isOpus: false,
    batchCount: 1,
    vibeCount: refs.vibes
  }).total
  const left = sub ? `남은 Anlas ${(sub.anlasFixed + sub.anlasPurchased).toLocaleString('ko-KR')} · ` : ''
  return `${left}1장당 약 ${cost.toLocaleString('ko-KR')}`
}

/** 중간 미리보기를 그리는 최소 간격 — 매 단계 디코딩하면 발열·배터리 소모가 크다 */
const PREVIEW_INTERVAL_MS = 250
let lastSaveWarning = 0

/**
 * 저장 공간(localStorage)이 꽉 차도 생성은 멈추지 않는다 — zustand persist는 저장 오류를 set() 자리에서 그대로 던져,
 * 그림을 받은 직후 순서 자리·잔액·씬 예약을 고치다 생성 루프가 멈추고 받은(과금된) 그림을 기록에 넣지 못했다.
 * 메모리의 상태는 이미 바뀌었다 — 저장하지 못했다고 가끔 알린다
 */
function keepGoing(fn: () => void): void {
  try {
    fn()
  } catch (e) {
    warnNotSaved(e)
  }
}

function warnNotSaved(e: unknown): void {
  const name = e instanceof Error || e instanceof DOMException ? e.name : typeof e
  console.warn('설정 저장 실패', name)
  const now = Date.now()
  if (now - lastSaveWarning < 60_000) return
  lastSaveWarning = now
  const full = name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
  toast(`${full ? '저장 공간이 가득 차 ' : ''}설정 일부를 저장하지 못했습니다 — 앱을 닫으면 최근 변경이 사라질 수 있습니다`, true)
}

/** 이 장들 중 이 프로젝트의 장이 있는지 */
const hasProject = (plan: readonly PlanItem[], projectId: string): boolean =>
  plan.some((item) => item.project?.tag.projectId === projectId)

/** 생성 계획 한 칸 = 서버 요청 1번 = 이미지 1장 */
export interface PlanItem {
  /** 배치 계획에서의 원래 위치 — 진행 기록(queue_items)의 열쇠. 이어서 돌릴 때만 들어 있다 (없으면 순서) */
  key?: number
  /** reserved: 씬 예약에서 가져온 장이라, 못 뽑으면 예약으로 돌려준다 (다시 생성은 씬 표시만 물려받는다) */
  scene?: { id: number; name: string; prompt: string; negative: string; reserved: boolean }
  /** 씬에 따로 정한 출연 캐릭터(고정 슬롯으로 바꾼 것) — 있으면 화면의 출연 슬롯 대신 쓴다 */
  cast?: CastPlan
  size?: { width: number; height: number }
  /** 고정 시드일 때 더할 오프셋 (씬마다 0부터) */
  offset: number
  /** 에셋 프로젝트 장 — 이 장의 프롬프트(화면 프롬프트 대신)·캐릭터·분류 표시 */
  project?: ProjectPlanItem
}

/**
 * 생성 버튼을 누른 순간의 설정 묶음 — 대기 중에 화면을 고쳐도 이 내용대로 돈다.
 * 대기열 저장(queue-persist)이 JSON으로 통째로 저장하므로 필드는 JSON으로 옮겨지는 값으로 둔다 (fragments만 예외)
 */
export interface Batch {
  id: number
  label: string
  base: GenerationRequest
  snap: SettingsSnapshot
  fixedSeed: number | null
  source: { image: string | null; mask: string | null; strength: number; noise: number; originId: number | null }
  vibes: Vibe[]
  charRefs: CharRef[]
  /** 조각 치환 함수 — fragmentLib에서 만든다 (저장할 때는 빼고, 되살릴 때 다시 만든다) */
  fragments: FragmentSource
  fragmentLib: FragmentLibrary
  plan: PlanItem[]
  /** 다시 생성: 이미 치환이 끝난 문장을 그대로 보낸다 */
  verbatim: boolean
  /**
   * 출연 슬롯 스냅샷 — 장마다 여기서 캐릭터·변형을 뽑는다. 누른 순간의 라이브러리 내용을 복사해 두어
   * 대기 중에 캐릭터를 고쳐도 영향받지 않는다. null = base.characterPrompts를 그대로 (다시 생성)
   */
  cast: CastPlan | null
  /** 다시 생성: 원본의 뽑기 결과 기록을 그대로 물려준다 */
  castSent?: CastSent
  /** 이어서 생성: 앱이 죽기 전의 뽑기 상태에서 이어 간다 (없으면 처음부터) */
  resumeDraw?: DrawSnapshot
  /**
   * "배치에 한 번" 순차 슬롯·변형을 배치를 넘어 이어 간다 — 저장된 순서 자리에서 뽑고, 그림이 나오면 다음 차례로 넘긴다.
   * 화면 설정으로 누른 배치만 (다시 생성·재추첨은 지난 그림을 다시 그리는 것이라 순서를 쓰지도 넘기지도 않는다)
   */
  continueSequence?: boolean
  /**
   * 누른(대기열에 넣은) 순간의 구독 조건 — 그때 무료였던 장이 생성 도중 유료가 되면(V5 게이지를 다 썼다 등) 보내기 전에 멈추고
   * 묻는다. 없으면(이 칸이 생기기 전에 저장한 배치) 받을 때 채운다
   */
  pressedSub?: FreeBasis
}

/** 무료인지 가르는 구독 조건 — Opus인지, V5 게이지를 다 썼는지 (모르면 없음 = V5는 유료로 본다) */
export interface FreeBasis {
  opus: boolean
  exhausted?: boolean
}

/** 지금 읽어 둔 구독 정보의 무료 조건 */
export function freeBasisNow(): FreeBasis {
  const sub = useSettings.getState().subscription
  return { opus: sub?.tier === 'opus', ...(sub?.usage ? { exhausted: isOpusUsageDepleted(sub.usage) } : {}) }
}

/** 배치의 한 장 예상 Anlas (basis 조건으로) — 실제로 보낼 모델·크기·스텝·강도·레퍼런스로. 바이브 인코딩은 빼고 */
export function itemAnlas(batch: Batch, item: PlanItem, basis: FreeBasis): AnlasEstimate {
  const model = batchSentModel(batch)
  const inpaint = !!(batch.source.image && batch.source.mask)
  const size = item.size ?? batch.base
  return estimateAnlas({
    model,
    width: size.width,
    height: size.height,
    steps: batch.base.steps,
    strength: batch.source.image ? batch.source.strength : 1,
    charRefCount: referencesForModel(batch.charRefs, model, inpaint).length,
    isOpus: basis.opus,
    batchCount: 1,
    vibeCount: modelCapabilities(batch.base.model).vibes ? batch.vibes.length : 0,
    ...(basis.exhausted !== undefined ? { opusUsageExhausted: basis.exhausted } : {})
  })
}

/** 배치 전체의 예상 Anlas (지금 구독 기준, 아직 인코딩하지 않은 바이브 포함) */
export function batchAnlas(batch: Batch, basis: FreeBasis = freeBasisNow()): number {
  let total = 0
  for (const item of batch.plan) total += itemAnlas(batch, item, basis).total
  const unencoded = batch.vibes.filter((v) => !v.encodings[vibeKey(batch.base.model, v.infoExtracted)]).length
  return total + unencoded * 2
}

/** 배치의 뽑기 상태 — 조각 순차 카운터와 출연 슬롯·변형 뽑기 상태 (순수 JSON, 이어서 생성용으로 장마다 저장한다) */
export interface DrawSnapshot {
  counters: [string, number][]
  states: [string, DrawState][]
  /** 이 배치가 시작할 때의 순서 자리 (continueSequence 배치만) — 이어서 생성은 그사이 넘어간 자리가 아니라 이것으로 뽑는다 */
  cursors?: CastCursors
  /**
   * 이 배치가 시작할 때의 되돌리기 세대 (characters 스토어 cursorEpoch, cursors와 함께만) — 앱이 죽은 뒤 되돌렸으면
   * 이어서 생성한 장이 되돌린 자리를 넘기지 않는다. 없으면(이 칸이 생기기 전 기록) 0
   */
  epoch?: number
}

function drawSnapshot(states: Map<string, DrawState>, sequence?: { cursors: CastCursors; epoch: number }): DrawSnapshot {
  return JSON.parse(
    JSON.stringify({
      counters: sequentialCounterEntries(),
      states: [...states],
      ...(sequence ? { cursors: sequence.cursors, epoch: sequence.epoch } : {})
    })
  ) as DrawSnapshot
}

// ── 프로젝트 배치를 밖(src/project/run.ts)에서 만들 수 있게 모양만 내보낸다
export type { Batch as QueueBatch, PlanItem as QueuePlanItem }

/** mcp: MCP 주문이 승인·연결·한도로 멈췄다 — 그 배치만 그만두고 대기열(앱에서 누른 배치)은 이어서 돈다 */
type BatchOutcome = 'done' | 'stopped' | 'fatal' | 'mcp'

type I2iBase = Omit<NonNullable<BuildOptions['i2i']>, 'extraNoiseSeed'>

/** 배치마다 한 번 준비하는 것 — 실제로 보낼 모델(인페인트면 인페인트 모델)과 종류, 바이브 인코딩, i2i 소스, 정밀 레퍼런스 */
interface BatchInputs {
  model: string
  kind: ImageKind
  vibes: VibeOptions[]
  i2iBase: I2iBase | null
  characterReferences: CharacterReferenceOptions[]
}

function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError'
}

/**
 * 히스토리에 남길 설정 스냅샷 — 씬이면 씬 프롬프트 원문과, 메인 해상도와 다른 크기로 보냈으면 그 크기(씬 해상도)를 scene에 따로 남긴다.
 * params는 메인 설정 그대로 둔다 ("설정 적용"이 메인만·씬까지 고르게).
 * 다시 생성은 원본 스냅샷을 물려받으므로 씬 원문이 비어 있으면(보낸 문장에 이미 들어 있다) 원본 것을 그대로 둔다
 */
export function recordedSnap(
  snap: SettingsSnapshot,
  request: Pick<GenerationRequest, 'width' | 'height'>,
  scene?: { name: string; prompt: string; negative: string }
): SettingsSnapshot {
  if (!scene) return snap
  const text = scene.prompt.trim() !== '' || scene.negative.trim() !== ''
  const main = snap.params as { width?: unknown; height?: unknown }
  const sized = request.width !== main.width || request.height !== main.height
  if (!text && (snap.scene || !sized)) return snap
  return {
    ...snap,
    scene: {
      name: scene.name,
      prompt: scene.prompt,
      negative: scene.negative,
      ...(sized ? { size: { width: request.width, height: request.height } } : {})
    }
  }
}

/** 뽑기 결과 → payload용 캐릭터 프롬프트 (text로 조각 치환, 위치는 이 모델이 받는 형태로) */
export function resolvedPrompts(
  res: CastResolution,
  model: string,
  text: (s: string) => string = (s) => s
): CharacterPromptInput[] {
  return res.chars.map((c) => ({
    prompt: text(c.prompt),
    negativePrompt: text(c.negative),
    enabled: true,
    name: c.name,
    ...(c.center ? { center: positionFor(c.center, model) } : {})
  }))
}

/** 출연 슬롯 → payload용 캐릭터 프롬프트 (한 번 뽑아 본 결과 — 실제 생성은 장마다 runBatch에서 다시 뽑는다) */
export function castPrompts(rng: () => number = Math.random): CharacterPromptInput[] {
  const model = usePrompt.getState().params.model
  const res = resolveCast(snapshotCastPlan(), createDrawState(), rng, modelCapabilities(model).maxCharacters)
  return resolvedPrompts(res, model)
}

export function buildRequest(seed: number): GenerationRequest {
  const p = usePrompt.getState()
  // 위치는 지금 모델이 받는 형태로 (V5 자유 위치 0.1%, V4·V4.5는 5×5 격자로 맞춤)
  const chars = castPrompts()
  return {
    ...p.params,
    prompt: mergePromptParts(p),
    negativePrompt: p.negative,
    seed,
    characterPrompts: chars,
    // 수동 위치가 하나라도 지정되면 좌표 사용 (payload가 2명 미만이면 자동으로 끈다)
    useCoords: chars.some((c) => c.enabled && c.center)
  }
}

/** 한 장을 뽑을 때 쓰는 것 — 실제 생성은 배치가 이어 쓰는 상태를, "보낼 문장 보기"·토큰 경고는 새 상태를 준다 */
export interface ItemDraw {
  /** 슬롯·변형·조각 무작위 뽑기 */
  rng: () => number
  /** true면 순차 조각(<*이름>)의 차례를 넘기지 않는다 (지금은 미리보기도 false — 같은 조각을 두 번 쓰면 보내는 것과 같게) */
  peek: boolean
  drawStates: Map<string, DrawState>
  /** "배치에 한 번" 순차가 이 배치에서 시작할 자리 */
  cursors?: CastCursors
}

/** 한 장의 요청 — 보낼 모델·문장·캐릭터가 모두 정해진 것 */
export interface ComposedItem {
  request: GenerationRequest
  /** 기록에 남길 설정 (원문 — 주석 포함) */
  snap: SettingsSnapshot
  castPlan: CastPlan | null
  castRes: CastResolution | null
  countFix?: CastSent['countFix']
  /** 이 장에서 알릴 참고 문구 (뽑기·인원 태그) */
  notes: string[]
}

/**
 * 배치의 한 장을 요청으로 만든다 — 실제 생성(runBatch)과 "보낼 문장 보기"·토큰 한도 경고가 같이 쓴다.
 * - model: 실제로 보낼 모델 (인페인트면 인페인트 모델) — 캐릭터 수 한도·위치 형식도 이 모델 기준
 * - 주석(#) 줄은 칸마다 먼저 뺀다: 앞 칸의 마지막 줄이 주석이면 뒤에 붙는 씬 프롬프트가 함께 지워지고,
 *   주석 속 순차 조각이 차례를 넘기기 때문이다 (NAIS3 preprocessRequest와 같은 순서: 주석 → 조각)
 * - 화면이 이 모델에서 감추는 설정(Variety+·노이즈 스케줄)은 기본값으로 (hiddenParamsFor)
 */
export function composeItem(batch: Batch, item: PlanItem, model: string, seed: number, draw: ItemDraw): ComposedItem {
  // 프로젝트 장은 그 조합의 프롬프트·캐릭터로 (화면 프롬프트를 통째로 대신) — 아래 base·snap은 이 장의 것
  const { base, snap } = item.project ? projectItemRequest(batch, item.project, item.size) : batch
  const caps = modelCapabilities(model)
  // 조각(와일드카드)은 장마다 새로 뽑는다. 다시 생성은 이미 치환이 끝난 문장을 그대로 보낸다
  const wild = (text: string): string => {
    const clean = removeComments(text)
    return batch.verbatim ? clean : processWildcards(clean, batch.fragments, draw.rng, draw.peek)
  }
  // 출연 슬롯·변형을 장마다 뽑는다 (캡션을 합친 뒤 조각 치환). 씬 출연은 그 씬의 고정 슬롯
  const castPlan = item.cast ?? batch.cast
  const castRes: CastResolution | null = castPlan
    ? resolveCast(castPlan, drawStateFor(draw.drawStates, castPlan.options, item.scene?.id, draw.cursors), draw.rng, caps.maxCharacters)
    : null
  const characterPrompts = castRes
    ? resolvedPrompts(castRes, model, wild)
    : base.characterPrompts.map((c) => ({ ...c, prompt: wild(c.prompt), negativePrompt: wild(c.negativePrompt) }))
  let mainPrompt = wild(appendPrompt(removeComments(base.prompt), removeComments(item.scene?.prompt ?? '')))
  let countFix: CastSent['countFix']
  const notes: string[] = []
  if (castRes && castPlan) {
    // 인원 태그(2girls 등)가 실제 캐릭터 수와 다르면 고쳐 보내거나(설정) 알린다
    const fix = castPlan.options.autoCountTags ? fixPeopleCount(mainPrompt, characterPrompts) : null
    if (fix) {
      mainPrompt = fix.prompt
      countFix = { from: fix.from, to: fix.to }
    }
    const check = fix ? null : checkPeopleCount(mainPrompt, characterPrompts.length)
    notes.push(
      ...castRes.notes,
      ...(check?.conflict ? [`인원 태그(${check.tags.join(', ')})와 캐릭터 ${check.actual}명이 맞지 않습니다`] : [])
    )
  }
  const request: GenerationRequest = {
    ...base,
    ...(item.size ?? {}),
    ...hiddenParamsFor(base.model),
    model,
    seed,
    prompt: mainPrompt,
    negativePrompt: wild(appendPrompt(removeComments(base.negativePrompt), removeComments(item.scene?.negative ?? ''))),
    characterPrompts,
    // 위치를 하나라도 정했으면 좌표 사용 (씬 출연은 그 씬에 정한 위치, 정하지 않았으면 AI 선택)
    useCoords: characterPrompts.some((c) => c.enabled && c.center)
  }
  return { request, snap, castPlan: castPlan ?? null, castRes, ...(countFix ? { countFix } : {}), notes }
}

/** 받은 그림 — 보낸 요청의 결과, 미리보기 번호, 마지막으로 "보냄"을 남긴 요청 id */
interface Received {
  result: Awaited<ReturnType<typeof generateImage>>
  seq: number
  reqId: string
}

/**
 * 받은 그림의 히스토리 기록 — 보낸 그대로의 문장·캐릭터(sent)와, "설정 적용"·"재추첨 생성"이 되살릴 원문(snap).
 * 이번 장에 뽑힌 캐릭터(조각 치환 전)로 기록해야 "설정 적용"이 같은 출연을 되살린다.
 * 슬롯 설정·캐릭터 원문(씬이면 씬 프롬프트 원문)도 남겨 "재추첨 생성"이 같은 조건으로 다시 뽑게 한다.
 * 해상도는 실제로 보낸 것(씬 해상도 등)으로, 씬 프롬프트 원문도 남겨 "설정 적용"이 그 장대로 되살린다
 */
function receivedRecord(
  batch: Batch,
  item: PlanItem,
  c: ComposedItem,
  x: { id: number; ts: number; thumb: string; seed: number; model: string; kind: ImageKind; got: Received }
): HistoryMeta {
  const { request, snap, castPlan, castRes, countFix } = c
  const { image, payload } = x.got.result
  const source = batch.source
  return {
    id: x.id,
    ts: x.ts,
    thumb: x.thumb,
    width: request.width,
    height: request.height,
    seed: x.seed,
    model: x.model,
    kind: x.kind,
    prompt: payload.input,
    negative: String(payload.parameters.negative_prompt ?? ''),
    mime: image.type,
    snap: recordedSnap(
      castRes && castPlan
        ? {
            ...snap,
            chars: castRes.chars.map((ch) => ({
              name: ch.name,
              prompt: ch.prompt,
              negative: ch.negative,
              ...(ch.center ? { center: ch.center } : {})
            })),
            cast: {
              plan: castPlan,
              ...(item.scene ? { scene: { prompt: item.scene.prompt, negative: item.scene.negative } } : {})
            }
          }
        : snap,
      request,
      item.scene
    ),
    sent: {
      prompt: request.prompt,
      negative: request.negativePrompt,
      chars: request.characterPrompts
        .filter((ch) => ch.enabled)
        .map((ch) => ({
          name: ch.name ?? '',
          prompt: ch.prompt,
          negative: ch.negativePrompt,
          ...(ch.center ? { center: ch.center } : {})
        })),
      ...(castRes ? { cast: castSent(castRes, countFix) } : batch.castSent ? { cast: batch.castSent } : {})
    },
    ...(item.scene ? { sceneId: item.scene.id, sceneName: item.scene.name } : {}),
    ...(item.project ? { project: item.project.tag } : {}), // 프로젝트 분류 표시
    ...(x.kind !== 't2i' && source.originId !== null ? { parentId: source.originId } : {}),
    requestId: x.got.reqId
  }
}

/**
 * 조각 라이브러리가 그대로면(같은 배열 — 스토어는 바꿀 때마다 새 배열) 치환 소스를 다시 만들지 않는다.
 * 프롬프트 칸 토큰 표시가 글자를 고칠 때마다 배치를 만들어 보므로, 큰 라이브러리를 매번 줄로 나누지 않게 한다
 */
let fragmentSourceMemo: { lib: FragmentLibrary; source: FragmentSource } | null = null
export function fragmentSourceFor(lib: FragmentLibrary): FragmentSource {
  const m = fragmentSourceMemo
  if (m && m.lib.fragments === lib.fragments && m.lib.folders === lib.folders) return m.source
  const source = fragmentSourceFrom(lib)
  fragmentSourceMemo = { lib, source }
  return source
}

/** 순차 조각 카운터를 새 배치가 시작할 때처럼 맞춘 채로 fn을 돌리고 되돌린다 (미리보기 — 동기 함수만) */
function withFreshCounters<T>(start: readonly (readonly [string, number])[], fn: () => T): T {
  const saved = sequentialCounterEntries()
  restoreSequentialCounters(start)
  try {
    return fn()
  } finally {
    restoreSequentialCounters(saved)
  }
}

/** 배치를 보낼 모델 (인페인트 마스크가 있으면 인페인트 모델) — 마스크가 비어 있으면 실제로는 i2i로 간다 */
function batchSentModel(batch: Pick<Batch, 'base' | 'source'>): string {
  return sentModelFor(batch.base.model, !!(batch.source.image && batch.source.mask))
}

/**
 * 이 배치가 처음 시작할 때의 순서 자리 (화면 설정으로 누른 배치만) — 저장된 자리, 그리고 배치의 출연 설정에는 있는데
 * 그사이 출연 설정에서 빠진 슬롯(세트를 바꾸기 전에 넣은 배치)은 앞 배치들이 넘긴 그 슬롯의 자리 (sequenceStart)
 */
function startCursors(batch: Batch): CastCursors | undefined {
  return batch.continueSequence && !batch.verbatim ? sequenceStart(batch.cast) : undefined
}

/** 이 배치가 처음 시작할 때의 순차 조각 카운터 — 화면 설정으로 누른 배치는 앞 배치들이 넘긴 줄에서 (fragmentSeq), 그 밖에는 첫 줄부터 */
function startFragments(batch: Batch): [string, number][] {
  return batch.continueSequence && !batch.verbatim ? fragmentSeqStart() : []
}

/**
 * 한 장을 표본으로 뽑아 본다 — 순차 조각은 새 배치가 시작할 차례(앞 배치들이 넘긴 줄), 무작위는 rng로 (아무 상태도 바꾸지 않는다).
 * 순차 조각은 실제 생성처럼 차례를 넘기며 뽑는다 (peek 아님) — 한 장에 같은 <*이름>이 두 번 있으면 두 번째는 다음 줄로 나간다.
 * 넘긴 차례는 withFreshCounters가 되돌린다 (도는 배치·다음 배치에 새지 않는다)
 */
export function sampleItem(batch: Batch, item: PlanItem, rng: () => number): ComposedItem {
  const cursors = startCursors(batch)
  return withFreshCounters(startFragments(batch), () =>
    composeItem(batch, item, batchSentModel(batch), 0, { rng, peek: false, drawStates: new Map(), ...(cursors ? { cursors } : {}) })
  )
}

/** 보낼 문장 중 토큰 한도와 비교하는 것 — 메인 프롬프트와 캐릭터 프롬프트들 (보낼 payload에서 꺼낸다) */
export function promptTextsOf(payload: NaiImagePayload): string[] {
  const v4 = payload.parameters.v4_prompt as { caption: { char_captions: { char_caption: string }[] } }
  return [payload.input, ...v4.caption.char_captions.map((c) => c.char_caption)]
}

/** "보낼 문장 보기" — 다음 한 장(메인 프롬프트)을 실제 생성과 같은 함수로 만들어 본다 */
export interface SendPreview {
  /** 실제로 보낼 모델 */
  model: string
  inpaint: boolean
  payload: NaiImagePayload
  /** payload의 캐릭터 캡션과 같은 순서 (이름 표시용) */
  chars: CharacterPromptInput[]
  notes: string[]
}

/** 화면 설정으로 메인 프롬프트 배치를 만든다 — 스토어가 만들어질 때 buildBatch로 채운다 */
let mainBatchBuilder: () => Batch | string = () => '준비 중입니다'

export function previewNextSend(rng: () => number = Math.random): SendPreview | string {
  const batch = mainBatchBuilder()
  if (typeof batch === 'string') return batch
  const composed = sampleItem(batch, batch.plan[0], rng)
  return {
    model: composed.request.model,
    inpaint: !!(batch.source.image && batch.source.mask),
    payload: buildGenerateImagePayload(composed.request),
    chars: sentCharacters(composed.request),
    notes: composed.notes
  }
}

/**
 * 프롬프트 칸의 토큰 표시가 셀 문장 — 생성 전 토큰 경고(tokenOverflow)와 같은 첫 장(무작위는 첫 후보)을 보낼 그대로:
 * 퀄리티 태그·배경 투명 태그·V5 자동 문구·UC 프리셋까지 붙인 것. 만들 수 없으면 null
 */
export function promptTokenTexts(): { model: string; positive: string[]; negative: string[] } | null {
  const p = previewNextSend(() => 0)
  if (typeof p === 'string') return null
  const neg = p.payload.parameters.v4_negative_prompt as { caption?: { char_captions?: { char_caption: string }[] } } | undefined
  return {
    model: p.model,
    positive: promptTextsOf(p.payload),
    negative: [String(p.payload.parameters.negative_prompt ?? ''), ...(neg?.caption?.char_captions ?? []).map((c) => c.char_caption)]
  }
}

/** 토큰 한도를 넘는 프롬프트 (생성 전 경고용) */
export interface TokenOverflow {
  count: number
  limit: number
  /** 씬 배치면 넘은 씬 이름 */
  scene?: string
}

/** 한 배치에서 토큰 한도를 확인할 장 — 씬마다 첫 장 (프롬프트가 씬마다 다르다), 그 밖은 첫 장 */
function itemsToCheck(plan: readonly PlanItem[]): PlanItem[] {
  const seen = new Set<number | undefined>()
  const out: PlanItem[] = []
  for (const item of plan) {
    const key = item.scene?.id
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
    if (out.length >= 20) break
  }
  return out
}

/**
 * 이 배치의 보낼 문장이 모델의 토큰 한도를 넘는지 — 프롬프트 칸의 토큰 표시와 같이 메인 + 캐릭터 프롬프트의 합으로,
 * 무작위 조각·슬롯은 첫 후보로 센다. 넘지 않거나 셀 수 없으면 null
 */
export async function tokenOverflow(
  batch: Batch,
  count: (model: string, texts: string[]) => Promise<TokenCounts | null> = (model, texts) => countPromptTokens(model, texts, true)
): Promise<TokenOverflow | null> {
  if (batch.verbatim) return null
  const model = batchSentModel(batch)
  const limit = promptTokenLimit(model)
  for (const item of itemsToCheck(batch.plan)) {
    const { request } = sampleItem(batch, item, () => 0)
    const counted = await count(model, promptTextsOf(buildGenerateImagePayload(request)))
    if (counted && counted.total > limit) return { count: counted.total, limit, ...(item.scene ? { scene: item.scene.name } : {}) }
  }
  return null
}

/** 토큰 수를 세는 데 이보다 오래 걸리면(사전·워커를 못 읽음) 묻지 않고 생성한다 */
const TOKEN_CHECK_MS = 5000
/** MCP 주문은 셀 때까지 더 기다리고, 끝내 못 세면 보내지 않는다 (앞부분이 잘린 문장을 묻지 않고 보내지 않게) */
const MCP_TOKEN_CHECK_MS = 30000

/** MCP 주문용 토큰 확인 — 넘으면 그 내용, 한 장이라도 셀 수 없으면 'unknown', 넘지 않으면 null */
async function mcpTokenOverflow(batch: Batch): Promise<TokenOverflow | 'unknown' | null> {
  let unknown = false
  const over = await tokenOverflow(batch, async (model, texts) => {
    const counted = await countPromptTokens(model, texts, true).catch(() => null)
    if (!counted) unknown = true
    return counted
  })
  return over ?? (unknown ? 'unknown' : null)
}

/**
 * 누른 "생성"이 보내기 전 확인(토큰 수 세기·토큰 한도 물음·저장 공간)을 기다리는 중 — 배치는 누른 순간의 화면으로 이미 만들었다.
 * asking: 토큰 한도 물음 창이 떠 있다 (그 창을 닫는 일과 알림은 tokenWarn 이 한다)
 */
interface PressCheck {
  cancelled: boolean
  asking: boolean
}
const pressChecks = new Set<PressCheck>()

/**
 * 확인하는 동안(V5는 토큰 수를 세느라 1초쯤, 느린 휴대폰은 몇 초 — 버튼이 "확인 중…") 알림의 되돌리기 등을 누르면 그 생성을 그만둔다.
 * 물음 창이 열린 뒤에만 그만두던 때는, 창이 뜨기 전에 누른 되돌리기가 칩만 되돌리고 그래도 생성은 되돌리기 전 시드로 한 장을 그렸다.
 * 다시 생성을 누르면 바뀐 상태로 새로 만든다
 */
onToastAction(() => {
  let note = false
  for (const check of pressChecks) {
    check.cancelled = true
    if (!check.asking) note = true
  }
  return note ? '생성을 취소했습니다 — 생성하려면 다시 눌러 주세요' : null
})

/** 시간 안에 끝나지 않거나 실패하면 null */
function withTimeout<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ms)
    p.then(
      (v) => {
        clearTimeout(t)
        resolve(v)
      },
      () => {
        clearTimeout(t)
        resolve(null)
      }
    )
  })
}

const NO_RESERVED_SCENE = '예약된 씬이 없습니다. 씬 카드에서 장수를 정해 주세요'
const NO_TOKEN = 'API 토큰을 먼저 설정해 주세요 (설정 탭)'

/** 저장 공간이 모자랄 것 같으면 물을 말 (알아보지 못하면 묻지 않는다) — 생성·프로젝트 배치가 보내기 전에 */
async function spaceWarning(images: number): Promise<string | null> {
  try {
    return await lowSpaceWarning(images)
  } catch {
    return null
  }
}

/** 씬 배치 이름 — 씬 하나면 그 이름, 여럿이면 개수 */
function sceneBatchLabel(plan: readonly PlanItem[]): string {
  const names = new Map<number, string>()
  for (const item of plan) if (item.scene) names.set(item.scene.id, item.scene.name)
  const [only] = names.values()
  return names.size === 1 ? `씬 ${only} · ${plan.length}장` : `씬 ${names.size}개 · ${plan.length}장`
}

/** 토큰 경고 문구 */
export function tokenOverflowMessage(o: TokenOverflow): string {
  return `프롬프트가 토큰 한도(${o.limit})를 넘어 뒷부분이 잘립니다${o.scene ? ` (씬 ${o.scene}: ${o.count})` : ` (지금 ${o.count})`}. 그래도 생성할까요?`
}

export const useGeneration = create<GenerationState>()((set, get) => {
  // ── 생성 엔진의 실행 상태 — 이 스토어(생성 엔진 하나)가 가진다. 화면에 보일 것만 zustand 상태로 낸다
  let controller: AbortController | null = null
  /** 이 세션에서 스트리밍 엔드포인트가 지원되지 않는다고 확인되면 zip 방식으로만 요청한다 */
  let streamUnsupported = false
  let previewSeq = 0
  let lastPreviewAt = 0
  /** 대기열에 들어간 배치의 실제 내용 (상태에는 표시용 요약만 둔다) */
  const pendingBatches: Batch[] = []
  /** 멈춰 있을 때 누른 "생성"이 공간 확인을 기다리는 중 (두 번 눌림 방지) — 화면에는 상태의 preparing으로 보인다 */
  let preparingFresh = false
  /** 지금 도는 배치 */
  let current: Batch | null = null
  /** 보낸 요청(생성·바이브 인코딩)의 응답을 기다리는 중 — 이때 누른 중지는 끊지 않고 받은 뒤 멈춘다 */
  let inFlight = false
  /** 마지막으로 서버 응답(성공·실패)을 받은 시각 (performance.now, 0 = 아직 없음) — 배치가 바뀌어도 요청 간격을 지킨다 */
  let lastResponseAt = 0
  /** 마지막으로 다시 읽기 시작한 잔액 — 다음 장의 무료 여부를 이것이 들어온 뒤에 본다 */
  let balanceReading: Promise<void> | null = null
  // 한 번의 실행(대기열이 빌 때까지)이나 한 배치에만 쓰는 것 — runQueue가 실행·배치를 시작할 때 되돌린다
  /** 중지를 눌렀다 — 지금 장을 받은 뒤 다음 장을 보내지 않는다 */
  let stopAfterCurrent = false
  const mcpBudgets = new WeakMap<Batch, McpBudget>()
  // Authorize the exact snapshot immediately before each billable request. Never share a budget with another batch.
  const beforeMcpSend = async (batch: Batch, token: string, signal: AbortSignal, index: number, encoding?: number) => {
    const budget = mcpBudgets.get(batch)
    if (!budget) return
    const model = batchSentModel(batch)
    const item = batch.plan[index]
    const { width, height } = item?.size ?? batch.base
    const rest = batch.plan.slice(index)
    const count = rest.length
    const encodingCost =
      encoding === undefined
        ? 0
        : batch.vibes.slice(encoding).filter((v) => !v.encodings[vibeKey(batch.base.model, v.infoExtracted)]).length * 2
    const steps = effectiveSteps(model, batch.base.steps)
    const phase = get().phase
    try {
      await budget.check(
        encoding === undefined ? 'image' + index : 'vibe' + encoding,
        signal,
        () => fetchSubscription(token, AbortSignal.any([signal, AbortSignal.timeout(12000)])),
        (basis) => {
          // A source image does not get an unattended Opus free pass.
          const free = batch.source.image ? { opus: false } : basis
          const each = itemAnlas(batch, item, free).total
          // 씬 배치는 장마다 해상도가 다를 수 있다 — 남은 장을 하나씩 더한다
          const cost = rest.reduce((sum, x) => sum + itemAnlas(batch, x, free).total, 0) + encodingCost
          if (cost > 0) set({ phase: 'asking' })
          return { model, width, height, steps, count, cost, next: encoding === undefined ? each : 2 }
        }
      )
      untilStopped()
    } finally {
      if (get().phase === 'asking') set({ phase })
    }
  }
  /** 이번 실행에서 무료였던 장을 유료로 보내도 된다고 답했다 */
  let paidApproved = false
  /** 유료가 돼 멈추기로 했다 (끝난 알림의 말) */
  let paidStopped = false
  /** 지금 배치만 멈추고 대기열은 이어서 돌린다 (프로젝트 삭제로 그 프로젝트 배치만 취소할 때) */
  let skipCurrent = false
  /**
   * 그림 없이 끝난 장이 연달아 몇 장인지 (MAX_FAIL_STREAK) — 배치를 넘어 센다: +로 한두 장씩 넣은 배치가 이어져도 멈추게.
   * 그림을 받거나 새 실행이 시작되면 0
   */
  let failStreak = 0

  /** 잔액을 다시 읽는다 — 읽은 값을 저장하지 못해도(저장 공간) 처리되지 않은 오류로 남기지 않는다 */
  const refreshBalance = (): void => {
    balanceReading = useSettings
      .getState()
      .refreshSubscription()
      .catch((e: unknown) => warnNotSaved(e))
  }

  /** 중지를 눌렀으면(받던 장은 받았다) 다음 요청을 보내지 않고 멈춘다 */
  const untilStopped = (): void => {
    if (stopAfterCurrent) throw new DOMException('중지', 'AbortError')
  }

  /** 씬 예약을 배치가 가져가거나(+) 돌려줄 때(−) 진행 중 표시를 맞춘다 */
  const claim = (sceneId: number, delta: number): void =>
    set((s) => {
      const next = { ...s.sceneClaims, [sceneId]: Math.max(0, (s.sceneClaims[sceneId] ?? 0) + delta) }
      if (!next[sceneId]) delete next[sceneId]
      return { sceneClaims: next }
    })

  /** 못 뽑은 씬 장을 예약으로 돌려준다 */
  const release = (items: PlanItem[]): void => {
    releaseProjectItems(items) // 못 뽑은 프로젝트 장의 대기·생성 중 장수를 돌려준다
    for (const item of items) {
      if (!item.scene?.reserved) continue
      const id = item.scene.id
      keepGoing(() => useScenes.getState().bumpReserve([id], 1))
      claim(id, -1)
    }
  }

  /** 중간 단계 미리보기 — 너무 자주 그리지 않고, 화면이 꺼져 있으면 단계 번호만 갱신한다 */
  const showPreview = (seq: number, step: number, total: number, frame?: Uint8Array): void => {
    const now = performance.now()
    const prev = get().preview
    const visible = typeof document === 'undefined' || document.visibilityState === 'visible'
    const draw = !!frame && visible && (now - lastPreviewAt >= PREVIEW_INTERVAL_MS || prev?.seq !== seq)
    if (!draw) {
      if (!prev || prev.seq !== seq || prev.step !== step) set({ preview: { seq, url: prev?.seq === seq ? prev.url : null, step, total } })
      return
    }
    lastPreviewAt = now
    const url = URL.createObjectURL(new Blob([frame as BlobPart]))
    if (prev?.url) URL.revokeObjectURL(prev.url)
    set({ preview: { seq, url, step, total } })
  }

  /** 미리보기를 거두고 그림 메모리를 돌려준다. seq를 주면 그 장의 미리보기일 때만 */
  const clearPreview = (seq?: number): void => {
    const prev = get().preview
    if (!prev || (seq !== undefined && prev.seq !== seq)) return
    if (prev.url) URL.revokeObjectURL(prev.url)
    set({ preview: null })
  }

  /**
   * 앞 요청의 응답을 받은 뒤 설정한 간격([delayMin, delayMax]초에서 무작위)이 아직 지나지 않았으면 남은 만큼 기다린다.
   * 배치 안의 장 사이는 아래 루프가 기다리고, 이것은 배치의 첫 요청(바이브 인코딩 포함) 앞에서 — 대기열의 다음 배치나
   * 이어서 생성한 배치가 앞 배치의 마지막 응답 직후에 바로 보내지 않게 한다
   */
  const pace = async (signal: AbortSignal): Promise<void> => {
    if (!lastResponseAt) return
    const { delayMin, delayMax } = useSettings.getState()
    const left = lastResponseAt + Math.round((delayMin + Math.random() * (delayMax - delayMin)) * 1000) - performance.now()
    if (left <= 0) return
    set({ phase: 'waiting' })
    await wait(Math.round(left), signal)
  }

  /** 누를 때 무료였던 장이고 이번 실행에서 "유료로 계속"을 고르지 않았다 — 도중에 유료가 되면 묻는다 (paidOk) */
  const freeAtPress = (batch: Batch, item: PlanItem): boolean =>
    !paidApproved && !!batch.pressedSub && itemAnlas(batch, item, batch.pressedSub).generation === 0

  /**
   * 누를 때 무료였던 이 장이 지금 Anlas가 들면(V5 게이지를 다 썼다·구독이 끝났다) 보내기 전에 묻는다 — 보내도 되면 true.
   * 장마다 다시 읽는 잔액(V5 게이지)이 들어온 뒤에 본다 (늦으면 5초까지 기다린다). 누를 때 이미 유료였던 장(값을 보고 눌렀다)과,
   * 이번 실행에서 "유료로 계속"을 고른 뒤에는 묻지 않는다
   */
  const paidOk = async (batch: Batch, item: PlanItem, i: number, count: number, signal: AbortSignal): Promise<boolean> => {
    if (mcpBudgets.has(batch) || !freeAtPress(batch, item)) return true
    if (balanceReading) await withTimeout(balanceReading.then(() => true), 5000)
    const basis = freeBasisNow()
    const now = itemAnlas(batch, item, basis)
    if (now.generation === 0) return true
    const phase = get().phase
    set({ phase: 'asking' })
    if (useSettings.getState().background) job.update('유료로 바뀌어 멈춤 — 앱에서 계속할지 골라 주세요', i, count)
    const left = count - i
    const gauge = isV5Model(batch.base.model) && basis.opus && basis.exhausted === true
    const go = await askPaid(
      {
        kind: 'guard',
        title: gauge ? 'V5 게이지를 다 썼습니다' : '무료로 생성할 수 없게 됐습니다',
        message:
          `이 장부터 장당 약 ${now.total.toLocaleString('ko-KR')} Anlas — 남은 ${left}장이면 약 ${(now.total * left).toLocaleString('ko-KR')} Anlas입니다. ` +
          '계속하면 이번 생성(대기열 포함)이 끝날 때까지 다시 묻지 않습니다. 멈추면 남은 장은 보내지 않고 다시 생성 목록에 남깁니다.',
        ok: '유료로 계속',
        cancel: '멈춤'
      },
      signal
    )
    // 묻는 동안 중지를 눌렀다
    if (signal.aborted) throw new DOMException('중지', 'AbortError')
    set({ phase })
    if (go) {
      paidApproved = true
      if (useSettings.getState().background) job.update(`${i + 1}/${count}장 생성 중`, i, count)
    }
    return go
  }

  /** 기기가 오프라인이면 연결될 때까지 보내지 않고 기다린다 — 보내기 전이라 과금 걱정 없이 미룬다 (끊긴 채 보내면 실패한 장이 된다) */
  const untilOnline = async (signal: AbortSignal): Promise<void> => {
    if (!offline()) return
    set({ phase: 'waiting', error: '인터넷 연결을 기다리는 중 — 연결되면 이어서 보냅니다' })
    while (offline()) await wait(3000, signal)
    set({ error: null })
  }

  /** 보내기 전 확인 중 표시 (preparingFresh와 같이 바꾼다) */
  const setPreparing = (on: boolean): void => {
    preparingFresh = on
    if (get().preparing !== on) set({ preparing: on })
  }

  const syncQueue = (): void =>
    set({ queue: pendingBatches.map((b) => ({ id: b.id, label: b.label, count: b.plan.length })) })

  /**
   * 생성을 받을 수 있는지 — 생성·이어서 하기·프로젝트 배치가 같이 쓴다. 토큰이 없으면 막대에, 복원 중이면 알림으로 알리고 null
   * (refuse를 먼저 부른다 — 받지 않은 장을 돌려주기). 받을 수 있으면 토큰.
   * restoringFirst: 복원 중인지를 먼저 본다 (프로젝트 배치 — 토큰도 없으면 복원 중이라고 알린다)
   */
  const preflight = (refuse?: () => void, restoringFirst = false): string | null => {
    const token = useSettings.getState().token
    const why = restoringFirst && isRestoring() ? 'restoring' : !token ? 'token' : isRestoring() ? 'restoring' : null
    if (!why) return token
    refuse?.()
    if (why === 'token') set({ error: NO_TOKEN })
    else toast(RESTORING_NOTE, true)
    return null
  }

  /** 배치를 대기열 뒤에 넣는다 (화면의 대기열 표시도) */
  const enqueue = (...batches: Batch[]): void => {
    pendingBatches.push(...batches)
    syncQueue()
  }

  /** 아무것도 돌지 않으면(누른 생성의 확인 중도 아니면) 대기열의 첫 배치부터 돌린다 (다 돈 뒤에 끝난다) */
  const runIfIdle = async (token: string): Promise<void> => {
    if (get().running || preparingFresh) return
    const next = pendingBatches.shift()
    if (next) await runQueue(next, token)
  }

  /** 중지 — 대기 중인 배치를 모두 취소하고 씬 예약을 돌려준다 */
  const dropQueue = (): void => {
    for (const rest of pendingBatches.splice(0)) {
      release(rest.plan)
      void queueStore.drop(rest.id)
    }
    syncQueue()
    skipCurrent = false
  }

  /**
   * 씬 배치가 예약을 가져간다 — 묻는 창(토큰 한도·저장 공간)을 닫고 보내기로 한 뒤에, 대기열 저장 바로 앞에서.
   * 창이 떠 있는 동안 앱이 죽으면 예약이 그대로 남는다. 그 사이 다른 배치가 같은 씬의 예약을 가져갔으면
   * 남은 만큼만 뽑는다 (같은 장을 두 번 뽑지 않게). 하나도 남지 않았으면 이유
   */
  const takeReserves = (batch: Batch): Batch | string => {
    const want = new Map<number, number>()
    for (const item of batch.plan) if (item.scene?.reserved) want.set(item.scene.id, (want.get(item.scene.id) ?? 0) + 1)
    if (!want.size) return batch
    const scenes = useScenes.getState().scenes
    const take = new Map<number, number>()
    for (const [id, n] of want) take.set(id, Math.max(0, Math.min(n, scenes.find((x) => x.id === id)?.reserve ?? 0)))
    const used = new Map<number, number>()
    const plan = batch.plan.filter((item) => {
      if (!item.scene?.reserved) return true
      const k = used.get(item.scene.id) ?? 0
      if (k >= (take.get(item.scene.id) ?? 0)) return false
      used.set(item.scene.id, k + 1)
      return true
    })
    if (!plan.length) return NO_RESERVED_SCENE
    for (const [id, n] of take) {
      if (!n) continue
      claim(id, n)
      keepGoing(() => useScenes.getState().bumpReserve([id], -n))
    }
    return plan.length === batch.plan.length ? batch : { ...batch, plan, label: sceneBatchLabel(plan) }
  }

  /** 지금 화면의 설정으로 배치를 만든다 (씬 예약은 아직 가져가지 않는다 — takeReserves). 만들 수 없으면 이유 */
  const buildBatch = (opts?: { scenes?: number[]; regenerate?: HistoryMeta; redraw?: boolean }): Batch | string => {
    const sceneIds = opts?.scenes
    const regen = opts?.regenerate
    // 재추첨 생성: 그 이미지의 슬롯·변형 원본으로 다시 뽑는다 (조각도 새로)
    const redraw = opts?.redraw ? regen?.snap?.cast : undefined
    if (opts?.redraw && !redraw) return '이 이미지에는 재추첨에 필요한 출연 슬롯 정보가 없습니다'
    const prompt = usePrompt.getState()
    let fixedSeed = prompt.seed.trim() === '' ? null : Number(prompt.seed)
    let base = buildRequest(0)
    const live = useSource.getState()
    let source = { image: live.image, mask: live.mask, strength: live.strength, noise: live.noise, originId: live.originId }
    let snap: SettingsSnapshot = {
      base: prompt.base,
      additional: prompt.additional,
      detail: prompt.detail,
      negative: prompt.negative,
      params: { ...prompt.params },
      chars: base.characterPrompts
        .filter((c) => c.enabled)
        .map((c) => ({
          name: c.name ?? '',
          prompt: c.prompt,
          negative: c.negativePrompt,
          ...(c.center ? { center: c.center } : {})
        }))
    }
    if (regen) {
      // 다시 생성: 화면의 프롬프트·설정·i2i 소스·레퍼런스는 쓰지 않고, 그 이미지를 만들 때의 내용만 쓴다
      if (!regen.snap) return '이 이미지에는 다시 생성에 필요한 정보가 없습니다'
      snap = regen.snap
      const chars = regen.sent?.chars ?? regen.snap.chars
      base = {
        ...base,
        ...(regen.snap.params as Partial<GenerationRequest>),
        // 이 칸이 생기기 전의 기록에는 없다 — 지금 화면의 배경 투명이 섞이지 않게 그 그림대로(없으면 끔)
        transparentBackground: regen.snap.params?.transparentBackground === true,
        prompt: regen.sent?.prompt ?? mergePromptParts(regen.snap),
        negativePrompt: regen.sent?.negative ?? regen.snap.negative,
        characterPrompts: chars.map((c) => ({
          prompt: c.prompt,
          negativePrompt: c.negative,
          enabled: true,
          name: c.name,
          ...(c.center ? { center: c.center } : {})
        })),
        useCoords: chars.some((c) => c.center)
      }
      fixedSeed = null
      source = { image: null, mask: null, strength: 0.7, noise: 0, originId: null }
      if (redraw) {
        base = { ...base, prompt: mergePromptParts(regen.snap), negativePrompt: regen.snap.negative, characterPrompts: [] }
      }
    }

    const plan: PlanItem[] = []
    let label: string
    if (regen) {
      plan.push({
        offset: 0,
        size: { width: regen.width, height: regen.height },
        ...(regen.sceneId !== undefined
          ? {
              scene: {
                id: regen.sceneId,
                name: regen.sceneName ?? '',
                // 재추첨은 씬 프롬프트 원본을 다시 붙인다 (다시 생성은 보낸 문장에 이미 들어 있다)
                prompt: redraw?.scene?.prompt ?? '',
                negative: redraw?.scene?.negative ?? '',
                reserved: false
              }
            }
          : {})
      })
      label = `${redraw ? '재추첨 생성' : '다시 생성'} · seed ${regen.seed}`
    } else if (sceneIds) {
      const want = new Set(sceneIds)
      // 씬별 출연: 고정 슬롯으로 바꿔 같은 뽑기 엔진을 거친다 (변형도 적용). 라이브러리에서 지워진 캐릭터는 건너뛴다
      const library = useCharacters.getState().characters
      const picked = useScenes.getState().scenes.filter((sc) => want.has(sc.id) && sc.reserve > 0)
      for (const sc of picked) {
        const cast = sc.cast
          ? snapshotCastPlan({
              slots: fixedSlots(
                sc.cast.filter((id) => library.some((c) => c.id === id)),
                sc.castCenters
              )
            })
          : undefined
        for (let i = 0; i < sc.reserve; i++) {
          plan.push({
            scene: { id: sc.id, name: sc.name, prompt: sc.prompt, negative: sc.negative, reserved: true },
            ...(cast ? { cast } : {}),
            // i2i 소스가 있으면 소스에 맞춘 메인 해상도를 유지한다
            ...(sc.size && !source.image ? { size: sc.size } : {}),
            offset: i
          })
        }
      }
      if (!plan.length) return NO_RESERVED_SCENE
      // 예약은 아직 가져가지 않는다 — 묻는 창을 닫은 뒤 takeReserves가 (창이 떠 있는 동안 앱이 죽어도 예약이 남게)
      label = sceneBatchLabel(plan)
    } else {
      const count = Math.max(1, Math.floor(prompt.count))
      for (let i = 0; i < count; i++) plan.push({ offset: i })
      const presetName = prompt.presets.find((x) => x.id === prompt.activePresetId)?.name
      label = `${presetName ?? '메인 프롬프트'} · ${count}장`
    }

    const caps = modelCapabilities(base.model)
    const refs = useRefs.getState()
    const fragmentLib = fragmentLibrary()
    return {
      id: uid(),
      label,
      base,
      snap,
      fixedSeed,
      source,
      // 다시 생성은 지금 켜 둔 바이브·레퍼런스를 섞지 않는다 (원래 요청에 없던 것이 들어가면 다른 그림이 된다)
      vibes: caps.vibes && !regen ? refs.vibes.filter((v) => v.enabled) : [],
      charRefs: regen ? [] : refs.charRefs.filter((r) => r.enabled),
      fragmentLib,
      fragments: fragmentSourceFor(fragmentLib),
      plan,
      verbatim: !!regen?.sent && !redraw,
      cast: regen ? (redraw?.plan ?? null) : snapshotCastPlan(),
      ...(regen ? {} : { continueSequence: true }),
      ...(regen?.sent?.cast && !redraw ? { castSent: regen.sent.cast } : {}),
      pressedSub: freeBasisNow()
    }
  }

  // "보낼 문장 보기"가 메인 프롬프트 배치를 같은 함수로 만들어 본다 (만들기만 해서는 씬 예약을 가져가지 않는다)
  mainBatchBuilder = () => buildBatch()

  /**
   * 배치마다 한 번 보내기 전에 준비한다 — 바이브 인코딩, i2i·인페인트 소스, 정밀 레퍼런스. 실제로 보낼 모델(인페인트면 인페인트 모델)도 정한다
   */
  const prepareInputs = async (batch: Batch, token: string, signal: AbortSignal): Promise<BatchInputs> => {
    const { base, source } = batch
    // ── 레퍼런스 준비 (배치당 1회). 바이브 인코딩은 앞 배치가 저장했을 수 있어 최신 값을 다시 본다
    const vibes: VibeOptions[] = []
    for (const [vibeIndex, snapshotVibe] of batch.vibes.entries()) {
      const v = useRefs.getState().vibes.find((x) => x.id === snapshotVibe.id) ?? snapshotVibe
      const key = vibeKey(base.model, snapshotVibe.infoExtracted)
      // 지금 바이브에서 오래된 인코딩을 정리했어도 이 배치를 넣을 때의 것이 있으면 그대로 쓴다 (다시 인코딩하지 않는다)
      let encoded = v.encodings[key] ?? snapshotVibe.encodings?.[key]
      if (!encoded) {
        const image = v.image
        if (!image) throw new Error(`"${v.name}" 바이브에 ${base.model} 인코딩이 없습니다`)
        // 서버가 처리하지 않고 거절했으면(408·429·503) 생성처럼 기다렸다 다시 보낸다 — 거절한 요청은 과금되지 않았다.
        // 처리했는지 모르는 오류(통신 끊김·500·502·504)와 그 밖의 4xx는 예전처럼 배치를 멈춘다
        let attempt = 0
        while (!encoded) {
          await pace(signal)
          untilStopped()
          if (mcpBudgets.has(batch)) await beforeMcpSend(batch, token, signal, 0, vibeIndex)
          try {
            inFlight = true
            encoded = await encodeVibe(token, image, snapshotVibe.infoExtracted, base.model, signal).finally(() => {
              inFlight = false
            })
            lastResponseAt = performance.now()
          } catch (e) {
            lastResponseAt = performance.now()
            const delay = isAbort(e) ? null : retryDelay(e, attempt, true)
            if (delay === null) throw e
            // 받는 중에 중지를 눌렀다 — 기다렸다 다시 보내지 않고 바로 멈춘다
            untilStopped()
            set({ phase: 'retrying', error: retryNote(e as NaiHttpError, attempt, delay) })
            await wait(delay, signal)
            attempt++
          }
        }
        if (attempt) set({ phase: 'preparing', error: null })
        const done = encoded
        keepGoing(() => useRefs.getState().setVibeEncoding(v.id, key, done))
      }
      vibes.push({ strength: snapshotVibe.strength, encodedVibeBase64: encoded })
    }
    // ── i2i / 인페인트 소스 준비
    let i2iBase: I2iBase | null = null
    let model = base.model
    if (source.image) {
      // 배경 투명으로 보내지 않으면 소스의 투명한 곳은 흰색 위에 합쳐 보낸다 (그대로 두면 검게 들어갈 수 있다)
      const keepAlpha = !!base.transparentBackground && sendsTransparentBackground(base.model, !!source.mask)
      const imageBase64 = await resizeToPngBase64(source.image, base.width, base.height, { opaque: !keepAlpha })
      const maskBase64 = source.mask
        ? await normalizeInpaintMask(source.mask, base.width, base.height)
        : null
      // 칠한 곳이 8px 블록 기준에 못 미쳐 마스크가 비면 — 말없이 그림 전체 i2i로 보내지 않고 보내기 전에 멈춘다
      if (source.mask && !maskBase64) throw new Error('칠한 부분이 너무 작아 인페인트할 곳이 없습니다 — 마스크를 조금 더 크게 칠해 주세요')
      if (maskBase64) model = inpaintingModelFor(model)
      i2iBase = {
        strength: source.strength,
        noise: source.noise,
        colorCorrect: false,
        imageBase64,
        ...(maskBase64 ? { maskBase64 } : {})
      }
    }
    const kind: ImageKind = i2iBase ? (i2iBase.maskBase64 ? 'inpaint' : 'i2i') : 't2i'

    // ── 정밀 레퍼런스 준비 (배치당 1회). 실제로 보낼 모델(인페인트면 인페인트 모델)이 받는 종류만, 그 모델에 맞는
    // 크기·강도로 보낸다 — V5 Curated 인페인트는 V4.5 Curated 인페인트 모델이라 V4.5 규칙으로 (NAIS3 referenceModel)
    const sentCaps = modelCapabilities(model)
    const characterReferences: CharacterReferenceOptions[] = []
    for (const r of referencesForModel(batch.charRefs, model, kind === 'inpaint')) {
      characterReferences.push({
        referenceType: referenceCaption(r.type, r.sameOutfit, sentCaps)!,
        strength: clampReferenceStrength(r.strength, sentCaps),
        // Fidelity가 없는 모델(V5)은 secondary strength가 0이 되도록 1로 보낸다
        fidelity: sentCaps.referenceFidelity ? r.fidelity : 1,
        imageBase64:
          sentCaps.referencePreprocess === 'bucket'
            ? await processCharRefImageV5(r.image)
            : await processCharRefImage(r.image)
      })
    }
    return { vibes, i2iBase, model, kind, characterReferences }
  }

  /**
   * 받은(과금한) 그림을 남긴다 — 히스토리에 넣고(넣지 못하면 들고 있다가 "다시 저장" — addReceived가 거절해 생성은 멈춘다),
   * 진행 기록을 "끝남"으로, 결과 화면·자동 저장·잔액을 고친다. 다음 장을 기다리는 간격과 겹쳐서 돈다
   */
  const keepReceived = async (
    batch: Batch,
    item: PlanItem,
    x: {
      key: number
      i: number
      seed: number
      composed: ComposedItem
      inputs: BatchInputs
      got: Received
      /** 장마다 걸린 시간 — 처리(썸네일·저장)에 든 시간을 더한다 */
      timing: { processMs: number }
      received: number
    }
  ): Promise<void> => {
    const { key, i, seed, composed, inputs, got, timing, received } = x
    const { image } = got.result
    const { request } = composed
    const id = uid()
    // 배치가 끝나면 mcpBudgets에서 빠진다 — 저장이 늦게 끝나도 MCP 요청이 받은 그림 id를 알게 지금 잡아 둔다
    const budget = mcpBudgets.get(batch)
    // 히스토리에 들어간 뒤 — 결과 화면 주소를 미리 만들고, 그림을 프로젝트 조합에 넣는다.
    // 저장하지 못해 들고 있던 그림을 나중에 "다시 저장"으로 넣었을 때도 (unsaved.ts)
    const landed = (): void => {
      primeImageUrl(id, image)
      projectItemLanded(item, { id, ts: Date.now(), seed, width: request.width, height: request.height, mime: image.type })
    }
    const ts = Date.now()
    // 썸네일을 못 만들어도(그림을 읽지 못했다·메모리) 받은 그림은 넣는다 — 빈 썸네일은 목록이 원본으로 다시 만든다
    const thumb = await makeThumb(image).catch(() => '')
    await addReceived(receivedRecord(batch, item, composed, { id, ts, thumb, seed, model: inputs.model, kind: inputs.kind, got }), image, landed)
    queueStore.done(batch.id, key, got.reqId, id)
    budget?.images.push(id)
    landed()
    set((s) => {
      // 결과 탭에서 지난 그림을 골라 보는 중이면 그 그림을 그대로 둔다 (고른 그림이 지워졌으면 새 그림으로)
      const keep = s.pinned && useHistory.getState().recent.some((m) => m.id === s.latestId)
      return keep
        ? { done: s.done + 1, error: null, newSincePin: s.newSincePin + 1 }
        : { done: s.done + 1, error: null, latestId: id, pinned: false, newSincePin: 0 }
    })
    // 완성본이 결과 화면에 올라간 뒤에 미리보기를 거둔다 (그 사이 다음 장 미리보기가 왔으면 그대로 둔다)
    clearPreview(got.seq)
    // 자동 저장·씬 폴더·메타데이터 지우기·파일 형식은 장마다 지금 설정으로 (생성 중에 꺼도 다음 장부터 따른다)
    const live = useSettings.getState()
    if (live.autoSave) {
      const folder = live.sceneFolders ? item.scene?.name || undefined : undefined
      const rule = outputRule(null, live.stripMeta, webpOutputOf(live.saveFormat, live.webpQuality))
      // 메타데이터를 지우면 PNG로 다시 만든다 (WebP 원본이어도). WebP로 저장하면 .webp (기기가 못 만들면 실제 형식으로 바뀐다)
      const fileName = fileNameFor(id, seed, outputFormat(rule, image.type).mime)
      void saveHistoryImageToGallery(id, image, fileName, folder, rule)
        .then((saved) => useHistory.getState().markSaved(id, saved?.path ?? `${folder ? `${cleanFileName(folder)}/` : ''}${fileName}`))
        .catch((e: Error) => set({ error: `갤러리 저장 실패: ${e.message}` }))
    }
    // V5는 할당량 게이지가 장마다 줄어드는 것이 보이도록 매번, 그 밖에는 10장마다 잔액을 새로 읽는다
    if (isV5Model(inputs.model) || (i + 1) % 10 === 0) refreshBalance()
    timing.processMs += performance.now() - received
  }

  /**
   * 한 장을 보낸다 — 받은 그림(got), 또는 그림 없이 끝났으면 null. fatal: 배치를 멈춘다 (영구 오류·무료가 끝나 다시 보내지 않음).
   * 중지와 "보냄"을 남기지 못함(QueueRecordError)은 던진다. 과금 안전 규칙:
   * - 보낼 때마다(다시 보낼 때도) 새 요청 id로 "보냄"을 먼저 남긴다 — 응답 전에 앱이 죽으면 이어서 하기가 다시 보내지 않고 묻는다
   * - 다시 보내는 것은 서버가 상태 번호로 답한 408·429·5xx뿐 (retryDelay). 응답이 시작된 뒤 끊겼거나 응답 전에 통신이 끊긴 장은
   *   서버가 이미 그렸을(과금했을) 수 있어 다시 보내지 않는다. 받는 중에 중지를 눌렀으면 거절된 장도 다시 보내지 않는다
   * - 누를 때 무료였던 장은 다시 보내기 전에 유료가 됐는지 다시 본다 (paidOk)
   */
  const sendItem = async (
    batch: Batch,
    item: PlanItem,
    x: {
      i: number
      count: number
      key: number
      seed: number
      request: GenerationRequest
      buildOpts: BuildOptions
      inputs: BatchInputs
      /** "보냄"과 함께 남길 이 장의 뽑기 전·후 상태 (이어서 생성이 같은 자리에서 이어 뽑게) */
      draw: DrawRecord | undefined
      /** 실패하면 "다시 생성"이 이어 뽑을 상태 */
      retryDraw: DrawSnapshot | null
      /** 실패한 장을 여기에 남긴다 (계획 위치 → 그때의 시드·뽑기 상태) */
      failedAt: Map<number, Omit<FailedItem, 'item' | 'sent'>>
      /** 보낸 장을 중지로 끊었다 (이미 Anlas가 빠졌을 수 있다) */
      onCutOff: () => void
    },
    token: string,
    signal: AbortSignal
  ): Promise<{ got: Received | null; fatal: boolean }> => {
    const { i, count, key, seed, request, buildOpts, retryDraw, failedAt } = x
    const { model, characterReferences, vibes, i2iBase } = x.inputs
    let reqId = ''
    /** 이 장의 요청을 실제로 보냈다 (끊으면 과금됐을 수 있다) */
    let out = false
    for (let attempt = 0; ; attempt++) {
      await untilOnline(signal)
      if (mcpBudgets.has(batch)) await beforeMcpSend(batch, token, signal, i)
      set({ phase: attempt === 0 ? 'generating' : 'retrying' })
      try {
        // 보내기 전에 "보냄"을 먼저 남긴다 — 응답 전에 앱이 죽으면 이 장은 다시 보내지 않고 확인을 받는다
        reqId = newRequestId()
        await queueStore.sending(batch.id, key, reqId, seed, x.draw)
        mcpBudgets.get(batch)?.valid(signal)
        const useStream = useSettings.getState().streaming && !streamUnsupported
        const seq = ++previewSeq
        const totalSteps = effectiveSteps(request.model, request.steps)
        // 이제 보낸다 — 이 동안 누른 중지는 끊지 않고 이 장을 받은 뒤 멈춘다 (requestStop)
        out = !signal.aborted
        inFlight = true
        let result: Received['result']
        try {
          result = useStream
            ? await generateImageStream(
                token,
                request,
                buildOpts,
                (step, frame) => showPreview(seq, step + 1, totalSteps, frame),
                signal
              ).catch(async (e) => {
                // 스트리밍 자체를 받지 않는 경우에만(헤더 단계 404·405·501 — 생성 시작 전) 이번부터 zip으로
                if (e instanceof NaiHttpError && [404, 405, 501].includes(e.status)) {
                  streamUnsupported = true
                  if (mcpBudgets.has(batch)) await beforeMcpSend(batch, token, signal, i)
                  return generateImage(token, request, buildOpts, signal)
                }
                throw e
              })
            : await generateImage(token, request, buildOpts, signal)
        } finally {
          inFlight = false
        }
        lastResponseAt = performance.now()
        return { got: { result, seq, reqId }, fatal: false }
      } catch (e) {
        lastResponseAt = performance.now()
        // "보냄"을 남기지 못했으면 보내지 않았다 — 기록 없이 보내지 않고 배치를 멈춘다 (이 장은 보내지 못한 장으로 남는다)
        if (e instanceof BudgetStop) {
          queueStore.failed(batch.id, key, reqId)
          throw e
        }
        if (isAbort(e) || e instanceof QueueRecordError) {
          // 보낸 장을 끊었다 (멈추는 중에 중지를 한 번 더 등) — 이미 Anlas가 빠졌을 수 있어 알린다
          if (isAbort(e) && out && !skipCurrent) x.onCutOff()
          throw e
        }
        if (e instanceof StreamInterruptedError || !(e instanceof NaiHttpError)) {
          // 생성이 시작된 뒤 끊겼거나(스트림) 응답을 받기 전에 통신이 끊겼다 — 서버가 이미 그렸을(과금했을) 수 있어
          // 같은 장을 다시 요청하지 않는다 (zip 방식은 서버가 다 그린 뒤에야 응답 헤더를 보낸다)
          queueStore.failed(batch.id, key, reqId)
          failedAt.set(i, { seed, draw: retryDraw, interrupted: true })
          // fetch는 통신 오류를 TypeError로 던진다 — 그 밖의 알 수 없는 오류도 보냈는지 모르니 다시 보내지 않는다
          const what =
            e instanceof StreamInterruptedError
              ? e.message
              : `${e instanceof TypeError ? '통신이 끊겼습니다' : '생성 실패'} (${e instanceof Error ? e.message : String(e)})`
          set((s) => ({
            failed: s.failed + 1,
            error: `${what} — 이미 과금됐을 수 있어 이 장은 다시 요청하지 않았습니다`
          }))
          clearPreview(previewSeq)
          projectItemFailed(item)
          return { got: null, fatal: false }
        }
        const status = e.status
        // 408·429·5xx는 기다렸다 같은 장을 다시 보낸다 (retryDelay — 거절이 이어지면 더 오래). 그 밖의 4xx는 영구 오류.
        // 보낸 장을 받는 중에 중지를 눌렀으면 다시 보내지 않는다 — 이 장은 실패로 두고 멈춘다 (500·502·504는 다시 보내면 또 과금될 수 있다).
        // MCP 주문은 거절(408·429·503)만 다시 보낸다 — 500·502·504를 다시 보내면 승인한 금액·한도를 넘을 수 있다
        const retryIn = retryDelay(e, attempt, mcpBudgets.has(batch))
        const delay = stopAfterCurrent ? null : retryIn
        /** 기다리는 사이 무료가 끝나 다시 보내지 않기로 했다 */
        let paidNo = false
        if (delay !== null) {
          // 서버가 알려 준 대기(Retry-After)가 짧아도(0, 지난 시각) 설정한 요청 간격보다 빨리 다시 보내지 않는다
          const { delayMin, delayMax } = useSettings.getState()
          const gap = Math.round((delayMin + Math.random() * (delayMax - delayMin)) * 1000)
          set({ phase: 'retrying', error: retryNote(e, attempt, delay) })
          await wait(Math.max(delay, gap), signal)
          // 기다리는 사이 V5 게이지가 바닥났을 수 있다 (잠금 429는 같은 계정의 다른 기기가 생성 중이다) — 잔액을 다시 읽고,
          // 누를 때 무료였던 장이 유료가 됐으면 다시 보내기 전에 묻는다
          if (freeAtPress(batch, item)) refreshBalance()
          if (await paidOk(batch, item, i, count, signal)) continue
          paidNo = true
        }
        const short =
          status === 402
            ? anlasNote(request, model, { charRefs: characterReferences.length, vibes: vibes.length, strength: i2iBase ? batch.source.strength : 1 })
            : null
        set((s) => ({ failed: s.failed + 1, error: short ? httpErrorMessage('생성 실패', status, e.detail, short) : e.message }))
        queueStore.failed(batch.id, key, reqId)
        failedAt.set(i, { seed, draw: retryDraw, status })
        projectItemFailed(item)
        if (paidNo) {
          paidStopped = true
          const rest = count - i - 1
          set({ error: `무료로 생성할 수 없게 돼 멈췄습니다 — 이 장은 다시 보내지 않았${rest ? `고 남은 ${rest}장도 보내지 않았` : ''}습니다` })
          return { got: null, fatal: true }
        }
        // 영구 오류(토큰·Anlas 부족·잘못된 요청)는 남은 장과 대기열도 같은 이유로 실패하므로 모두 멈춘다
        if (status < 500 && !RETRYABLE_STATUS.has(status)) return { got: null, fatal: true }
        if (stopAfterCurrent) {
          if (retryIn !== null) set({ error: `${e.message} — 중지해 다시 보내지 않았습니다` })
          throw new DOMException('중지', 'AbortError')
        }
        return { got: null, fatal: false }
      }
    }
  }

  /** 배치 하나를 끝까지(또는 멈출 때까지) 돌린다 */
  const runBatch = async (batch: Batch, token: string, signal: AbortSignal): Promise<BatchOutcome> => {
    const settings = useSettings.getState()
    const { fixedSeed, plan } = batch // snap은 장마다 정한다 (아래 루프)
    const count = plan.length
    const generated = new Set<number>()
    /** 실패한 장 (계획 위치 → 그때의 시드·뽑기 상태) — 끝난 뒤 "실패 N장 다시 생성"에 남긴다 */
    const failedAt = new Map<number, Omit<FailedItem, 'item' | 'sent'>>()
    /** 지금 뽑는 장과 그 장을 뽑기 전 상태 — 오류로 멈추면 보내지 못한 첫 장이 어디서 뽑을지 (retry.ts) */
    let drawing: { pos: number; draw: DrawSnapshot | null } | null = null
    set({ phase: 'preparing', total: count, done: 0, failed: 0, error: null, startedAt: Date.now(), currentLabel: batch.label })
    if (settings.background) job.update(`${batch.label} · 준비 중`, 0, count)
    const timing = { count: 0, gaps: 0, waitMs: 0, downloadMs: 0, processMs: 0, gapMs: 0, sentBytes: 0, receivedBytes: 0 }
    // 배치(씬마다 따로 뽑기면 씬)마다 이어지는 뽑기 상태와, 이 배치에서 이미 알린 참고 문구.
    // 이어서 생성한 배치는 앱이 죽기 전의 상태에서 이어 간다 (처음부터 뽑으면 순차 조각·슬롯이 앞 장을 되풀이한다)
    const resumeDraw = batch.resumeDraw
    // 순차 조각은 화면 설정으로 누른 배치면 앞 배치들이 넘긴 줄에서 이어 간다 (순차 슬롯·변형처럼 — 그림이 나온 장만 넘긴다)
    const fragEpoch = batch.continueSequence && !batch.verbatim ? useFragmentSeq.getState().epoch : null
    if (resumeDraw) restoreSequentialCounters(resumeDraw.counters)
    else restoreSequentialCounters(startFragments(batch))
    const drawStates = new Map<string, DrawState>(
      resumeDraw ? (JSON.parse(JSON.stringify(resumeDraw.states)) as [string, DrawState][]) : []
    )
    // "배치에 한 번" 순차가 이 배치에서 시작할 자리 — 지금 저장된 자리 (앞 배치들이 넘겨 놓았다).
    // 이어서 생성은 처음 돌 때 읽은 자리 그대로 (그사이 이 배치의 첫 그림이 자리를 넘겼어도 같은 후보로)
    // 되돌리기 세대도 함께 — 그사이 자리를 처음으로 되돌렸거나 백업으로 바꿨으면 이 배치의 그림으로는 넘기지 않는다
    const sequence: { cursors: CastCursors; epoch: number } | undefined =
      batch.continueSequence && !batch.verbatim
        ? resumeDraw
          ? { cursors: cleanCursors(resumeDraw.cursors), epoch: cursorEpochOf({ cursorEpoch: resumeDraw.epoch }) }
          : { cursors: startCursors(batch) ?? {}, epoch: cursorEpochOf() }
        : undefined
    const cursors = sequence?.cursors
    const castNotes = new Set<string>()
    let loopStarted = 0
    let outcome: BatchOutcome = 'done'
    /** MCP 주문이 다시 보내지 않은 실패가 이어져 이 배치만 멈췄다 (남은 장은 오류로 멈춘 것처럼 다시 생성에 남긴다) */
    let streakStop = false
    /** 보낸 장을 중지로 끊었다 */
    let cutOff = false

    try {
      // 휴대폰에서 생성 서비스 없이 뒤에 있어 멈췄으면(시간 한도 등) 앱을 열 때까지 기다린다 — 대기열은 그대로 (lib/jobHold.ts)
      await job.ready(signal)
      const inputs = await prepareInputs(batch, token, signal)
      const { vibes, i2iBase, model, characterReferences } = inputs

      // ── 1장씩 count번 요청 (요청당 n_samples: 1)
      loopStarted = performance.now()
      for (let i = 0; i < count; i++) {
        untilStopped()
        const item = plan[i]
        // 진행 기록의 열쇠 (이어서 돌리는 배치는 원래 위치)
        const key = item.key ?? i
        // 이 장을 뽑기 전 뽑기 상태 — "보냄"과 함께 남겨, 앱이 죽어도 이어서 생성이 같은 자리에서 이어 뽑는다
        const drawBefore = batch.verbatim ? null : drawSnapshot(drawStates, sequence)
        drawing = { pos: i, draw: drawBefore }
        const seed =
          fixedSeed === null || !Number.isFinite(fixedSeed)
            ? randomSeed()
            : (fixedSeed + item.offset) % 4294967296
        // 이 장의 요청 — 프롬프트·조각·출연 뽑기는 composeItem (보낼 문장 보기와 같은 함수)
        const composed = composeItem(batch, item, model, seed, {
          rng: Math.random,
          peek: false,
          drawStates,
          ...(cursors ? { cursors } : {})
        })
        const { request, snap, castRes, notes } = composed
        // 이 장을 뽑은 뒤 상태 — "보냄" 기록과, 실패하면 다시 생성이 이 장의 "배치에 한 번" 결과를 그대로 쓰게 (retry.ts withBatchPicks)
        const drawAfter = drawBefore ? drawSnapshot(drawStates, sequence) : null
        const retryDraw = drawBefore && drawAfter ? withBatchPicks(drawBefore, drawAfter) : drawBefore
        // 같은 문구는 배치에 한 번만 (알림이 한 줄이라 이번 장의 새 문구를 합쳐 띄운다)
        const fresh = notes.filter((n) => !castNotes.has(n) && castNotes.size < 8 && castNotes.add(n))
        if (fresh.length) toast(fresh.join(' · '), true)
        const buildOpts: BuildOptions = {
          ...(vibes.length ? { vibes } : {}),
          ...(characterReferences.length ? { characterReferences } : {}),
          ...(i2iBase ? { i2i: { ...i2iBase, extraNoiseSeed: Math.max(0, seed - 1) } } : {})
        }
        const label = item.scene?.name ? ` · ${item.scene.name}` : ''
        const queued = pendingBatches.length ? ` (대기 ${pendingBatches.length})` : ''
        if (settings.background) job.update(`${i + 1}/${count}장 생성 중${label}${queued}`, i, count)

        // 배치의 첫 장도 앞 배치(대기열·이어서 생성)의 마지막 응답 뒤 간격을 둔다 (그다음 장은 아래에서 기다린다)
        if (i === 0) await pace(signal)
        // 멈춘 동안은 다음 장을 보내지 않는다 ("보냄" 기록 전이라 앱이 닫혀도 이 장은 확인 필요로 남지 않는다)
        await job.ready(signal)
        // 누를 때 무료였던 장이 유료가 됐으면(V5 게이지를 다 썼다 등) 보내기 전에 멈추고 묻는다 — 말없이 Anlas로 보내지 않는다.
        // 멈추면 이 장부터는 보내지 않은 장이라 "못 만든 N장 다시 생성"에 남는다
        if (!(await paidOk(batch, item, i, count, signal))) {
          paidStopped = true
          set({ error: `무료로 생성할 수 없게 돼 멈췄습니다 — 남은 ${count - i}장은 보내지 않았습니다` })
          outcome = 'fatal'
          return outcome
        }
        // 재시도 대상은 네트워크 요청뿐 — 응답을 받은 뒤의 저장 오류로 다시 요청(이중 과금)하지 않는다
        projectItemStarted(item)
        const { got, fatal } = await sendItem(
          batch,
          item,
          {
            i,
            count,
            key,
            seed,
            request,
            buildOpts,
            inputs,
            draw: drawBefore && drawAfter ? { idx: key, before: drawBefore, after: drawAfter } : undefined,
            retryDraw,
            failedAt,
            onCutOff: () => {
              cutOff = true
            }
          },
          token,
          signal
        )
        if (fatal) {
          outcome = 'fatal'
          return outcome
        }
        // 그림 없이 끝난 장이 연달아 이어지면(서버·통신이 계속 안 된다) 남은 장·대기열을 다 실패로 넘기지 않고 멈춘다 (앞 배치에서 이어 센다)
        if (got) failStreak = 0
        else if (++failStreak >= MAX_FAIL_STREAK && (i < count - 1 || pendingBatches.length > 0)) {
          set((s) => ({ error: `${MAX_FAIL_STREAK}장 연달아 실패해 멈췄습니다 — ${s.error ?? '생성 실패'}` }))
          // MCP 주문은 500·502·504를 다시 보내지 않아 금방 이어 실패한다 — 그것으로 멈췄고 뒤에 앱 배치가 있으면 이 배치만 멈추고
          // 대기열은 돌린다 (앱 배치는 스스로 다시 보낸다). 통신이 끊긴 것 등 앱 배치도 다시 보내지 않는 실패는 예전처럼 모두 멈춘다
          // MCP 주문은 늘 실행의 첫 배치라(failStreak 0에서 시작) 이어진 실패는 모두 이 배치의 앞 장들이다 — 모두 그런 상태여야 한다
          const unsentOnly = Array.from({ length: MAX_FAIL_STREAK }, (_, k) => failedAt.get(i - k)?.status).every(
            (status) => status !== undefined && MCP_UNSENT_STATUS.has(status)
          )
          if (mcpBudgets.has(batch) && pendingBatches.length > 0 && unsentOnly) {
            // 보내지 못한 남은 장은 오류로 멈춘 것처럼 "못 만든 N장 다시 생성"에 남긴다
            streakStop = true
            outcome = 'mcp'
            return outcome
          }
          outcome = 'fatal'
          return outcome
        }

        // 결과 저장은 다음 장을 기다리는 간격과 겹쳐서 한다 — 저장이 끝난 뒤에야 간격을 세면 그만큼 느려진다
        const received = performance.now()
        let post: Promise<void> = Promise.resolve()
        if (got) {
          const { result } = got
          generated.add(i)
          // 아래의 저장(최근 가변 프롬프트·순서 자리)이 저장 공간 때문에 실패해도 받은 그림은 기록에 넣는다 (keepGoing)
          if (!item.project) keepGoing(() => rememberGeneratedAdditional(snap.additional))
          // 그림이 나왔다 — 이 장이 쓴 "배치에 한 번" 순차를 다음 배치는 다음 차례부터 (그림이 하나도 안 나온 배치는 넘기지 않는다).
          // 넘길 순서가 없으면 쓰지 않는다 (순차를 쓰지 않는 배치는 캐릭터 저장소에 아무것도 쓰지 않게)
          if (sequence && castRes && Object.keys(castRes.advance).length) {
            const advance = castRes.advance
            keepGoing(() => useCharacters.getState().commitCursors(advance, sequence.epoch))
          }
          // 순차 조각도 이 장이 쓴 줄의 다음으로 (다음 배치가 그 줄부터)
          if (fragEpoch !== null && drawAfter?.counters.length) {
            const after = drawAfter.counters
            keepGoing(() => useFragmentSeq.getState().commit(after, fragEpoch))
          }
          if (item.scene?.reserved) claim(item.scene.id, -1)
          timing.count++
          timing.waitMs += result.stats.waitMs
          timing.downloadMs += result.stats.downloadMs
          timing.sentBytes += result.stats.sentBytes
          timing.receivedBytes += result.stats.receivedBytes
          post = keepReceived(batch, item, { key, i, seed, composed, inputs, got, timing, received })
          // 중지로 기다림이 먼저 끝난 뒤 저장이 실패해도 처리되지 않은 오류로 남지 않게 한다
          post.catch(() => projectItemFailed(item)) // 저장 실패면 그 장은 실패 (그 밖에는 그대로 무시)
        }

        // 중지를 눌렀으면 간격을 기다리지 않는다 (받은 장을 저장한 뒤 다음 차례에서 멈춘다)
        if (i < count - 1 && !stopAfterCurrent) {
          // 장 사이 간격: 응답을 받은 시점부터 [delayMin, delayMax]초에서 매번 무작위
          const { delayMin, delayMax } = useSettings.getState()
          set({ phase: 'waiting' })
          await Promise.all([
            post,
            wait(Math.round((delayMin + Math.random() * (delayMax - delayMin)) * 1000), signal)
          ])
          if (got) {
            timing.gapMs += performance.now() - received
            timing.gaps++
          }
        } else {
          await post
        }
      }
    } catch (e) {
      if (isAbort(e)) {
        outcome = 'stopped'
        if (cutOff) set({ error: '중지 — 보내던 1장은 끊어 받지 못했습니다 (이미 Anlas가 빠졌을 수 있습니다)' })
      } else if (e instanceof BudgetStop) {
        // MCP 승인을 받지 못했거나 연결·계정이 바뀌었다 — 이 배치만 멈춘다 (앱에서 넣은 대기열은 취소하지 않는다)
        set({ error: e.message })
        outcome = 'mcp'
      } else {
        set({ error: (e as Error).message })
        outcome = 'fatal'
      }
    } finally {
      clearPreview()
      // 못 뽑은 씬 장(중지·실패)은 예약으로 돌려준다
      release(plan.filter((_, i) => !generated.has(i)))
      // 실패한 장(오류로 멈췄으면 보내지 못한 장도)을 "다시 생성"할 수 있게 남긴다 — 중지한 뒤의 장은 넣지 않는다.
      // 보내지 못한 첫 장은 멈춘 그 장을 뽑기 전(끝내지 못했다) 또는 지금(다음 장을 뽑을) 상태에서 이어 뽑는다
      const stoppedAt = drawing && !generated.has(drawing.pos) && !failedAt.has(drawing.pos) ? drawing : null
      const errorStop = outcome === 'fatal' || streakStop
      const unsentDraw = !errorStop
        ? undefined
        : (stoppedAt ?? { pos: (drawing?.pos ?? -1) + 1, draw: batch.verbatim ? null : drawSnapshot(drawStates, sequence) })
      useRetry.getState().note({ batch, items: failedItemsOf(plan, generated, failedAt, errorStop, unsentDraw) })
      if (timing.count > 0 && loopStarted) {
        const n = timing.count
        set({
          lastBatch: {
            count: n,
            perImageMs: (performance.now() - loopStarted) / n,
            waitMs: timing.waitMs / n,
            downloadMs: timing.downloadMs / n,
            processMs: timing.processMs / n,
            gapMs: timing.gaps ? timing.gapMs / timing.gaps : 0,
            sentBytes: timing.sentBytes / n,
            receivedBytes: timing.receivedBytes / n
          }
        })
      }
    }
    return outcome
  }

  /** 첫 배치를 돌리고, 대기열에 쌓인 배치를 차례로 이어서 돌린다 */
  const runQueue = async (first: Batch, token: string): Promise<void> => {
    const settings = useSettings.getState()
    // 결과 탭에서 지난 그림을 골라 둔 것은 그 실행까지 — 새로 누른 생성은 새 그림을 따라간다 (씬 탭이 넘겨 주는 결과 탭·끌어내린 결과)
    set(get().pinned ? { running: true, latestId: null, pinned: false, newSincePin: 0 } : { running: true })
    if (settings.keepAwake) setKeepAwake(true)
    if (settings.background) job.start(`${first.label} · 준비 중`)
    let totalDone = 0
    let totalFailed = 0
    let batches = 0
    let last: BatchOutcome = 'done'
    skipCurrent = false
    paidApproved = false
    paidStopped = false
    failStreak = 0
    // 지난 실행의 "실패 N장 다시 생성"은 새 실행이 시작되면 닫는다 (다시 생성 자체도 새 실행이다)
    useRetry.getState().reset()
    for (let batch: Batch | undefined = first; batch; batch = pendingBatches.shift()) {
      syncQueue()
      // 중지는 그때 돌던 배치까지 — 그 뒤에 넣은 배치(멈추는 중에 누른 대기열 추가)는 돈다
      stopAfterCurrent = false
      if (get().stopping) set({ stopping: false })
      controller = new AbortController()
      current = batch
      last = await runBatch(batch, token, controller.signal)
      // MCP 요청은 자기 배치가 끝나면 답한다 — 뒤에 이어 도는 대기열을 기다리지 않고, 그 배치의 장수로
      const s = get()
      const mcpBudget = mcpBudgets.get(batch)
      if (mcpBudget) {
        mcpBudget.finish({ done: s.done, failed: s.failed, error: !!s.error })
        // MCP 주문이 다시 보내지 않은 실패를 뒤의 앱 배치가 이어 세지 않게 (앱 배치끼리처럼 새로 센다)
        failStreak = 0
      }
      mcpBudgets.delete(batch)
      current = null
      // 끝났거나 멈춘 배치는 기록에서 지운다 (못 뽑은 씬 장은 runBatch가 예약으로 돌려줬다)
      void queueStore.drop(batch.id)
      batches++
      totalDone += get().done
      totalFailed += get().failed
      // 이 배치만 취소한 경우(프로젝트 삭제) 대기열은 이어서 돈다
      const skipped = last === 'stopped' && skipCurrent
      skipCurrent = false
      if (skipped) {
        last = 'done'
        continue
      }
      // MCP 주문만 멈췄다 — 뒤의 배치는 돌리고, 뒤가 없으면 멈춘 것으로 끝낸다 (끝난 알림·진동 없이)
      if (last === 'mcp') {
        last = pendingBatches.length ? 'done' : 'stopped'
        continue
      }
      // 중지(stop)는 그때까지의 대기열을 이미 비웠다 — 남은 배치는 멈춘 배치가 끝나기를 기다리는 사이에 넣은 것이다
      // (아직 "생성 중"으로 보여 대기열 추가를 눌렀다). 취소하면 "대기열에 추가했습니다"라고 한 배치가 말없이 사라진다
      if (last === 'stopped' && pendingBatches.length) continue
      if (last !== 'done') break
    }
    controller = null
    skipCurrent = false
    stopAfterCurrent = false
    // 멈췄거나 막혔으면 남은 대기열은 취소하고 씬 예약을 돌려준다
    for (const rest of pendingBatches.splice(0)) {
      release(rest.plan)
      void queueStore.drop(rest.id)
      // 오류로 멈춰 돌지 못한 배치도 "못 만든 N장 다시 생성"에 남긴다 (나뉜 다시 생성 배치도 여기서 이어진다)
      if (last === 'fatal') useRetry.getState().note({ batch: rest, items: failedItemsOf(rest.plan, new Set(), new Map(), true) })
    }
    syncQueue()
    set({ running: false, phase: 'idle', currentLabel: '', stopping: false })
    setKeepAwake(false)
    const stopped = last === 'stopped'
    // 멈췄는지는 결과로만 정한다 — 마지막 장만 실패했거나 늦게 온 갤러리 저장 오류가 막대에 남아 있어도 끝까지 돌았다
    const summary =
      last === 'fatal'
        ? `${paidStopped ? '무료 생성이 끝나 멈춤' : '오류로 중단'} — ${totalDone}장 완료${totalFailed ? ` · 실패 ${totalFailed}장` : ''}`
        : `${totalDone}장 생성 완료${batches > 1 ? ` (배치 ${batches}개)` : ''}${totalFailed ? ` · 실패 ${totalFailed}장` : ''}`
    job.stop(stopped ? undefined : summary, settings.vibrate && !stopped && totalDone + totalFailed > 1)
    refreshBalance()
  }

  return {
    running: false,
    preparing: false,
    phase: 'idle',
    total: 0,
    done: 0,
    failed: 0,
    error: null,
    latestId: null,
    pinned: false,
    newSincePin: 0,
    stopping: false,
    startedAt: 0,
    lastBatch: null,
    currentLabel: '',
    preview: null,
    queue: [],
    sceneClaims: {},
    setLatest: (id, pinned = false) => set({ latestId: id, pinned: pinned && id !== null, newSincePin: 0 }),
    stop: () => {
      dropQueue()
      controller?.abort()
    },
    requestStop: () => {
      // 보낸 장이 오는 중이면 끊지 않고 받은 뒤 멈춘다 — 끊어도 이미 Anlas가 빠졌을 수 있고, 그림은 받지 못한다
      if (!inFlight || !controller || controller.signal.aborted) return get().stop()
      dropQueue()
      stopAfterCurrent = true
      if (!get().stopping) set({ stopping: true })
    },
    removeQueued: (id) => {
      const i = pendingBatches.findIndex((b) => b.id === id)
      if (i < 0) return
      const [removed] = pendingBatches.splice(i, 1)
      release(removed.plan)
      void queueStore.drop(removed.id)
      syncQueue()
    },
    cancelProject: (projectId) => {
      let n = 0
      for (let i = pendingBatches.length - 1; i >= 0; i--) {
        const b = pendingBatches[i]
        if (!hasProject(b.plan, projectId)) continue
        pendingBatches.splice(i, 1)
        n += b.plan.length
        release(b.plan)
        void queueStore.drop(b.id)
      }
      syncQueue()
      if (current && controller && hasProject(current.plan, projectId)) {
        n += Math.max(0, get().total - get().done - get().failed)
        skipCurrent = true
        controller.abort()
      }
      // 앱을 열 때 대기로 센 저장된 대기열의 장 — 그대로 두면 다음 실행에서 또 묻고, 이어서 생성하면 지운 프로젝트의 그림을 보낸다
      n += cancelSavedProject(projectId)
      return n
    },
    // 미리 만든 배치(프로젝트) — buildBatch 대신 받은 배치를 그대로 runQueue/대기열에 (간격·중지·대기열 취소는 같다)
    enqueueBatches: async (batches) => {
      if (!batches.length) return false
      const token = preflight(() => {
        for (const b of batches) release(b.plan)
      }, true)
      if (!token) return false
      // 배치는 id로 찾고(취소·대기열 저장) 지운다 — 대기·실행 중인 배치와 겹치면 새 id를 준다 (아직 저장 전이라 바꿔도 된다)
      const taken = new Set([...pendingBatches.map((b) => b.id), ...(current ? [current.id] : [])])
      for (const b of batches) {
        if (taken.has(b.id)) b.id = uid()
        taken.add(b.id)
      }
      // 누를 때의 무료 조건 (다시 생성은 원래 배치의 것을 물려받는다)
      for (const b of batches) b.pressedSub ??= freeBasisNow()
      const images = batches.reduce((n, b) => n + b.plan.length, 0)
      // start와 같이: 저장 공간을 묻고, 앱이 죽어도 이어서 할 수 있게 배치를 저장한다.
      // 공간 확인을 기다리는 사이 다른 "생성"이 시작될 수 있어, 대기열에 넣은 뒤 아무도 돌리지 않을 때만 직접 돌린다
      const fresh = !get().running && !preparingFresh
      if (fresh) setPreparing(true)
      const warning = await spaceWarning(images)
      const declined = !!warning && !window.confirm(warning)
      if (fresh) setPreparing(false)
      if (declined) for (const b of batches) release(b.plan)
      else {
        for (const b of batches) void queueStore.save(b)
        enqueue(...batches)
      }
      if (get().running || preparingFresh) {
        if (!declined) toast(`대기열에 추가했습니다 — 배치 ${batches.length}개 · ${images}장`)
        return !declined
      }
      await runIfIdle(token)
      return !declined
    },
    start: async (opts) => {
      const token = preflight()
      if (!token) return
      // 공간 확인을 기다리는 동안은 아직 running이 아니라 버튼이 "생성" 그대로다 — 그 사이 두 번 눌려도
      // 배치가 두 번(두 배 비용) 들어가지 않게 막는다. 생성 중 대기열 추가는 누를 때마다 넣는 게 맞다
      const fresh = !get().running
      if (fresh && preparingFresh) return
      const fail = (why: string): void => {
        // MCP 요청에는 앱이 만든 이유만 돌려준다 (서버 오류 내용은 앱에서만). 보내지 않기로 했으니 바로 답하게 끝낸다 —
        // 확인하는 사이 앱에서 넣은 배치(runWaiting)를 기다리지 않게
        if (opts?.mcp) {
          opts.mcp.budget.reason = why
          opts.mcp.budget.finish({ done: 0, failed: 0, error: true })
        }
        if (get().running) toast(why, true)
        else set({ error: why })
      }
      const built = buildBatch(opts)
      if (typeof built === 'string') return fail(built)
      const order = opts?.mcp
      if (order) {
        // 씬 예약·다시 생성은 앱이 만든 계획 그대로 (장수·가변 칸은 바꾸지 않는다), 메인은 요청한 장수로
        const planned = !!(opts?.scenes || opts?.regenerate)
        const countOk = planned
          ? order.count === undefined && order.additional === undefined && built.plan.length <= MCP_MAX_IMAGES
          : order.count !== undefined && Number.isInteger(order.count) && order.count >= 1 && order.count <= MCP_MAX_IMAGES
        if (!fresh || !countOk || !MODELS.some((m) => m.value === built.base.model)) {
          return fail('MCP 생성 조건을 확인하세요.')
        }
        if (!planned && order.additional !== undefined) {
          built.snap.additional = order.additional
          built.base.prompt = mergePromptParts(built.snap)
        }
        if (!planned) built.plan = Array.from({ length: order.count! }, (_, offset) => ({ offset }))
        built.label = planned ? `MCP #${order.budget.id} · ${built.label}` : `MCP #${order.budget.id} · ${order.count}장`
      }
      // 확인하는 사이 들어온 배치(실패한 장 다시 생성·프로젝트 생성)는 "대기열에 추가했습니다"라고 했다 — 이 생성을 그만둬도
      // 그것은 돌린다 (그대로 두면 아무도 돌리지 않고, 다음 생성이 새 배치부터 보낸 뒤에야 돈다)
      const runWaiting = async (): Promise<void> => {
        if (fresh) await runIfIdle(token)
      }
      // 저장 공간이 모자랄 것 같으면 묻는다 (설정은 이미 누른 순간의 것으로 묶였다).
      // 묻는 동안은 씬 예약을 가져가지 않는다 — 그만두면 돌려줄 것이 없고, 앱이 죽어도 예약이 남는다
      if (fresh) setPreparing(true)
      let warning: string | null = null
      let cancelled = false
      // 화면으로 만든 배치는 확인하는 동안 알림의 되돌리기 등을 누르면 그만둔다 (pressChecks).
      // 다시 생성은 그 그림의 내용으로 만들어 화면을 되돌려도 그대로다
      // MCP 주문은 앱 화면을 누른 것이 아니라, 그사이 누른 알림 단추로 말없이 그만두지 않는다
      const check: PressCheck | null = opts?.regenerate || order ? null : { cancelled: false, asking: false }
      if (check) pressChecks.add(check)
      try {
        // 프롬프트가 토큰 한도를 넘으면 뒷부분이 잘린다 — 누른 순간에만 묻는다 (이미 대기열에 들어간 배치·이어서 생성·
        // 프로젝트 배치는 묻지 않는다). 다시 생성은 이미 한 번 보낸 문장이라 묻지 않는다
        if (order) {
          // MCP: "다시 묻지 않기"와 상관없이 세고, 넘거나 셀 수 없으면 보내지 않는다 (재추첨 다시 생성도 새로 뽑은 문장이라 센다)
          const counted = await withTimeout(
            mcpTokenOverflow(built).then((v) => ({ v })),
            MCP_TOKEN_CHECK_MS
          )
          if (!counted || counted.v === 'unknown') {
            cancelled = true
            fail('토큰 수를 확인하지 못해 보내지 않았습니다. 잠시 뒤 다시 요청하세요.')
          } else if (counted.v) {
            const o = counted.v
            cancelled = true
            // MCP에는 묻지 않는다 — 잘린 문장을 보내지 않고 이유만 돌려준다
            fail(`프롬프트가 토큰 한도(${o.limit})를 넘어 보내지 않았습니다${o.scene ? ` (씬 ${o.scene}: ${o.count})` : ` (지금 ${o.count})`}. 줄인 뒤 다시 요청하세요.`)
          }
        } else if (!opts?.regenerate && !useTokenWarn.getState().off) {
          const overflow = await withTimeout(tokenOverflow(built), TOKEN_CHECK_MS)
          if (check?.cancelled) cancelled = true
          else if (overflow) {
            if (check) check.asking = true
            if (!(await askTokenLimit(tokenOverflowMessage(overflow)))) cancelled = true
            if (check) check.asking = false
          }
        }
        // 큰 유료 배치는 한 번 묻는다 — 장수·해상도를 잘못 골라 Anlas가 크게 빠지지 않게 ("다시 묻지 않기"는 이 기기만).
        // 다시 생성은 한 장이라 묻지 않는다
        if (check?.cancelled) cancelled = true
        if (!order && !cancelled && !opts?.regenerate && !usePaidAsk.getState().off) {
          const cost = batchAnlas(built)
          if (cost > PAID_ASK_ANLAS) {
            const have = anlasOf(useSettings.getState().subscription)
            if (check) check.asking = true
            const go = await askPaid({
              kind: 'press',
              title: 'Anlas가 듭니다',
              message: `${built.plan.length}장에 약 ${cost.toLocaleString('ko-KR')} Anlas가 듭니다${have !== null ? ` (보유 ${have.toLocaleString('ko-KR')})` : ''}. 생성할까요?`,
              ok: '생성',
              cancel: '취소'
            })
            if (check) check.asking = false
            if (!go || check?.cancelled) cancelled = true
          }
        }
        if (!cancelled) warning = await spaceWarning(built.plan.length)
        if (check?.cancelled) cancelled = true
      } catch {
        warning = null
        if (check?.cancelled) cancelled = true
      } finally {
        if (check) pressChecks.delete(check)
        if (fresh) setPreparing(false)
      }
      if (order && warning) {
        fail(warning)
        return runWaiting()
      }
      if (cancelled || (warning && !window.confirm(warning))) return runWaiting()
      // MCP 주문은 확인하는 사이 다른 생성(이어서 생성 등)이 시작됐으면 대기열에 넣지 않는다 — 요청이 남의 배치를 기다리게 된다
      if (order && get().running) return fail('앱에서 다른 생성이 시작돼 보내지 않았습니다. 끝난 뒤 다시 요청하세요.')
      // 보내기로 했다 — 이제 씬 예약을 가져가고, 바로 이어서 배치를 저장한다
      const batch = takeReserves(built)
      if (typeof batch === 'string') {
        fail(batch)
        return runWaiting()
      }
      if (order) mcpBudgets.set(batch, order.budget)
      // 앱이 죽어도 이어서 할 수 있게 배치를 저장한다 (첫 장의 "보냄" 기록보다 먼저 쓰인다)
      void queueStore.save(batch)
      if (get().running) {
        enqueue(batch)
        toast(`대기열에 추가했습니다 — ${pendingBatches.length}번째 (${batch.label})`)
        return
      }
      await runQueue(batch, token)
    },
    resume: async (entries, withUncertain) => {
      const token = preflight()
      if (!token) return
      const batches: Batch[] = []
      for (const e of entries) {
        // 이미 돌거나 대기 중인 배치는 다시 넣지 않는다 (같은 장을 두 번 보내게 된다).
        // 프로젝트를 지우며 취소한 배치도 — 그 전에 읽어 둔 목록으로 눌렀을 수 있다
        if (current?.id === e.batch.id || pendingBatches.some((b) => b.id === e.batch.id) || savedBatchCancelled(e.batch.id)) continue
        const extra = withUncertain ? e.uncertain.map((u) => u.item) : []
        // 다시 보내지 않기로 한 "확인 필요" 장은 다음에 또 묻지 않게 표시해 둔다
        if (!withUncertain && e.uncertain.length) await queueStore.skip(e.batch.id, e.uncertain.map((u) => u.key))
        const plan = [...e.remaining, ...extra].sort((a, b) => (a.key ?? 0) - (b.key ?? 0))
        if (!plan.length) {
          void queueStore.drop(e.batch.id)
          continue
        }
        queueStore.resumed(e.batch.id)
        // 이어서 뽑을 씬 장은 다시 이 배치가 가져간 것으로 표시한다 (예약은 처음 누를 때 이미 0으로 줄었다)
        for (const item of plan) if (item.scene?.reserved) claim(item.scene.id, 1)
        projectItemsQueued(plan) // 다시 돌릴 프로젝트 장만 대기로 센다 (다시 보내지 않는 "확인 필요" 장은 빼고)
        const resumeDraw = resumeDrawFor(e.draw, plan)
        batches.push({
          ...e.batch,
          label: `${e.batch.label} · 이어서`,
          plan,
          ...(resumeDraw ? { resumeDraw } : {}),
          // 이 칸이 생기기 전에 저장한 배치는 지금 조건으로
          pressedSub: e.batch.pressedSub ?? freeBasisNow()
        })
      }
      if (!batches.length) return
      if (get().running) {
        enqueue(...batches)
        toast(`이어서 할 배치 ${batches.length}개를 대기열에 넣었습니다`)
        return
      }
      const [first, ...rest] = batches
      pendingBatches.push(...rest)
      await runQueue(first, token)
    }
  }
})

/**
 * 뷰어의 "다시 생성"·"재추첨 생성"을 지금 받을 수 없으면 그 까닭 (받을 수 있으면 null). 생성 단추처럼 대기열에 넣지 않는다 —
 * 생성 중이거나, 누른 생성이 보내기 전 확인(토큰 수·저장 공간) 중이면 start가 받지 않으니 (생성 단추는 그동안 "확인 중…")
 * 눌린 것이 말없이 사라지지 않게 알린다
 */
export function regenerateBusyNote(s: Pick<GenerationState, 'running' | 'preparing'> = useGeneration.getState()): string | null {
  if (s.running) return '생성이 끝난 뒤에 다시 눌러 주세요'
  if (s.preparing) return '생성 확인 중입니다 — 끝난 뒤에 다시 눌러 주세요'
  return null
}

/** 현재 설정 기준 예상 Anlas (상단 표시용) */
export function estimateCurrent(
  override?: { width: number; height: number; batchCount: number }
): AnlasEstimate {
  const p = usePrompt.getState()
  // 바이브는 화면 모델 기준으로 싣는다 (생성 배치와 같이)
  const caps = modelCapabilities(p.params.model)
  const source = useSource.getState()
  const inpaint = !!(source.image && source.mask)
  const refs = useRefs.getState()
  const vibes = caps.vibes ? refs.vibes.filter((v) => v.enabled) : []
  const sub = useSettings.getState().subscription
  return estimateAnlas({
    // 값은 실제로 보낼 모델로 매긴다 — V5 Curated 인페인트는 V4.5 인페인트 모델 값 (NAIS3 estimateModel)
    model: sentModelFor(p.params.model, inpaint),
    width: override?.width ?? p.params.width,
    height: override?.height ?? p.params.height,
    steps: p.params.steps,
    strength: source.image ? source.strength : 1,
    charRefCount: referencesForModel(refs.charRefs, p.params.model, inpaint).length,
    isOpus: sub?.tier === 'opus',
    batchCount: override?.batchCount ?? Math.max(1, p.count),
    unencodedVibes: vibes.filter((v) => !v.encodings[vibeKey(p.params.model, v.infoExtracted)]).length,
    vibeCount: vibes.length,
    // 0%여도 소진이다 (부스트가 남았으면 아님) — isNegative만 보면 0%인데도 "V5 게이지"(무료)로 보였다
    opusUsageExhausted: sub?.usage ? isOpusUsageDepleted(sub.usage) : undefined
  })
}

/** 씬 예약분 전체의 예상 Anlas (씬마다 해상도가 다를 수 있어 따로 더한다) */
/** 씬 예약분 예상 — mcpTotal: MCP 생성은 원본 이미지가 있으면 Opus 무료로 치지 않는다 (beforeMcpSend와 같은 규칙) */
export function estimateScenes(sceneIds: number[]): { count: number; total: number; mcpTotal: number } {
  const p = usePrompt.getState().params
  const hasSource = !!useSource.getState().image
  const want = new Set(sceneIds)
  let count = 0
  let total = 0
  let mcpTotal = 0
  let first = true
  for (const sc of useScenes.getState().scenes) {
    if (!want.has(sc.id) || sc.reserve <= 0) continue
    const size = sc.size && !hasSource ? sc.size : { width: p.width, height: p.height }
    const est = estimateCurrent({ ...size, batchCount: sc.reserve })
    // 바이브 인코딩 비용은 배치당 한 번만
    const each = est.total - (first ? 0 : est.vibeEncoding)
    total += each
    mcpTotal += each + (hasSource && est.generation === 0 ? est.perImage * sc.reserve : 0)
    count += sc.reserve
    first = false
  }
  return { count, total, mcpTotal }
}
