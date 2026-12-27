import { MCP_MAX_IMAGES, McpBudget } from './mcpBudget'
import { makeLink, RequestError } from './mcpLink'
import { check, id, integer, requireIdle, type Handler } from './mcpCore'
import { promptHandlers } from './mcpPrompt'
import { castHandlers } from './mcpCast'
import { sceneHandlers } from './mcpScenes'
import { refHandlers } from './mcpRefs'
import { libraryHandlers } from './mcpLibrary'
import { resultHandlers } from './mcpResults'
import { searchTags } from './lib/tags'
import { countPromptTokens } from './lib/tokens'
import { promptTokenLimit } from './nai/models'
import { isOpusUsageDepleted } from './nai/subscription'
import { getMeta, type HistoryMeta } from './lib/db'
import { regenerateAnlas } from './lib/regenerateCost'
import { estimateCurrent, estimateScenes, promptTokenTexts, useGeneration } from './stores/generation'
import { useScenes } from './stores/scenes'
import { useSource } from './stores/source'
import { usePrompt } from './stores/prompt'
import { useSettings } from './stores/settings'

let lastBudget: McpBudget | undefined

const status: Handler = async (_a, { approver }) => {
  const g = useGeneration.getState()
  return {
    data: {
      remoteReady: approver.ready(),
      mcp: lastBudget
        ? { id: lastBudget.id, billing: lastBudget.state, estimatedAnlas: lastBudget.estimate, imageIds: [...lastBudget.images] }
        : null,
      running: g.running,
      preparing: g.preparing,
      stopping: g.stopping,
      phase: g.phase,
      current: g.running ? g.currentLabel : null,
      total: g.total,
      done: g.done,
      failed: g.failed,
      queuedBatches: g.queue.length,
      queue: g.queue.map((q) => q.label),
      hasError: !!g.error,
      hasResult: !!g.latestId,
      latestResultId: g.latestId
    }
  }
}

/** 구독 등급·Anlas·V5 게이지 (토큰은 돌려주지 않는다) */
const account: Handler = async (a) => {
  check(a.refresh === undefined || typeof a.refresh === 'boolean', 'refresh는 true 또는 false입니다.')
  check(useSettings.getState().token, '앱 설정에서 NovelAI 계정을 먼저 연결하세요. 채팅에 토큰을 입력하지 마세요.')
  if (a.refresh === true) await useSettings.getState().refreshSubscription()
  const { subscription: sub, subscriptionAt, subscriptionError } = useSettings.getState()
  if (!sub) return { data: { read: false, note: subscriptionError ? '구독 정보를 읽지 못했습니다. 앱 설정에서 확인하세요.' : '아직 읽지 않았습니다. refresh=true로 읽으세요.' } }
  return {
    data: {
      read: true,
      readAt: subscriptionAt || null,
      tier: sub.tier,
      expired: !!sub.expired,
      anlas: { fixed: sub.anlasFixed, purchased: sub.anlasPurchased, total: sub.anlasFixed + sub.anlasPurchased },
      v5Gauge: sub.usage
        ? {
            percent: sub.usage.percent,
            purchasedPercent: sub.usage.purchasedPercent ?? 0,
            depleted: isOpusUsageDepleted(sub.usage),
            minutesUntilNextPercent: Math.round(sub.usage.timeUntilNextPercent / 60)
          }
        : null,
      note: 'Opus는 1024×1024 이하·28스텝 이하 한 장이 무료이고, V5는 게이지가 남아 있을 때만 그렇습니다 (레퍼런스·바이브 추가 비용은 따로). 정확한 판정은 naip_estimate와 생성 직전 확인을 따릅니다.'
    }
  }
}

const tags: Handler = async (a) => {
  const { query, source, limit } = a
  check(
    typeof query === 'string' &&
      query.trim() &&
      query.length <= 100 &&
      integer(limit, 1, 25) &&
      (source === 'danbooru' || source === 'both' || source === 'e621')
  )
  const found = await searchTags(query, source, { limit })
  return { data: found.map(({ tag, category, counts, tier }) => ({ tag, category, counts, tier })) }
}

/** 씬 id 목록 확인 — 있는 씬이고 예약 장수 합이 1~MCP_MAX_IMAGES (generate·estimate가 같이 쓴다) */
function reservedScenes(ids: unknown): { ids: number[]; count: number } {
  check(Array.isArray(ids) && ids.length >= 1 && ids.length <= 200 && ids.every(id), 'sceneIds는 씬 id 1~200개입니다.')
  const scenes = useScenes.getState().scenes
  const missing = ids.filter((x) => !scenes.some((sc) => sc.id === x))
  check(!missing.length, `없는 씬 id: ${missing.join(', ')}. naip_list_scenes로 확인하세요.`)
  const want = new Set(ids as number[])
  const count = scenes.filter((sc) => want.has(sc.id)).reduce((n, sc) => n + Math.max(0, sc.reserve), 0)
  check(count >= 1, '고른 씬에 예약된 장이 없습니다. naip_set_scene_reserves로 장수를 정하세요.')
  return { ids: ids as number[], count }
}

/** 다시 생성할 결과 기록 — 앱의 "다시 생성"·"재추첨 생성"이 받는 것과 같은 조건 */
async function regenerateTarget(rid: unknown, redraw: boolean): Promise<HistoryMeta> {
  check(id(rid), 'regenerateId는 naip_list_results의 정수 id입니다.')
  const meta = await getMeta(rid)
  check(meta, '그 id의 결과 기록이 없습니다. naip_list_results로 확인하세요.')
  check(meta.kind === 't2i' && meta.snap, '텍스트로 만든 그림(t2i)이고 생성 설정이 남은 기록만 다시 생성할 수 있습니다.')
  check(!redraw || meta.snap.cast, '이 기록에는 재추첨에 필요한 출연 슬롯 정보가 없습니다. redraw 없이 다시 생성하세요.')
  return meta
}

const estimate: Handler = async (a) => {
  check(a.sceneIds === undefined || a.regenerateId === undefined, 'sceneIds와 regenerateId는 함께 줄 수 없습니다.')
  const p = usePrompt.getState()
  if (a.sceneIds !== undefined) {
    const { ids } = reservedScenes(a.sceneIds)
    const est = estimateScenes(ids)
    return {
      data: {
        kind: 'scenes',
        count: est.count,
        estimatedAnlas: est.total,
        mcpEstimatedAnlas: est.mcpTotal,
        maxImages: MCP_MAX_IMAGES,
        note: 'mcpEstimatedAnlas는 naip_generate 기준입니다 (원본 이미지가 있으면 Opus 무료로 치지 않음). 보내기 직전에 최신 구독으로 다시 매깁니다.'
      }
    }
  }
  if (a.regenerateId !== undefined) {
    const meta = await regenerateTarget(a.regenerateId, false)
    return { data: { kind: 'regenerate', count: 1, estimatedAnlas: regenerateAnlas(meta), width: meta.width, height: meta.height } }
  }
  check(a.count === undefined || integer(a.count, 1, MCP_MAX_IMAGES), `count는 1~${MCP_MAX_IMAGES}입니다.`)
  const count = (a.count as number | undefined) ?? Math.max(1, p.count)
  const est = estimateCurrent({ width: p.params.width, height: p.params.height, batchCount: count })
  const parts = promptTokenTexts()
  const positive = parts && (await countPromptTokens(parts.model, parts.positive, true).catch(() => null))
  const negative = parts && (await countPromptTokens(parts.model, parts.negative, true).catch(() => null))
  const src = useSource.getState()
  // naip_generate는 원본(i2i·인페인트)이 있으면 Opus 무료로 치지 않는다
  const mcpPaid = src.image && est.generation === 0 ? est.perImage * count : 0
  return {
    data: {
      kind: src.image ? (src.mask ? 'inpaint' : 'i2i') : 't2i',
      count,
      estimate: est,
      mcpEstimatedAnlas: est.total + mcpPaid,
      limit: promptTokenLimit(parts?.model ?? p.params.model),
      firstSample: { positive: positive?.total ?? null, negative: negative?.total ?? null },
      note: '앱 화면의 구독 정보 기준입니다. MCP 생성은 보내기 직전에 최신 구독으로 다시 매기고, 원본 이미지가 있으면 Opus 무료로 치지 않습니다.'
    }
  }
}

/** 결과 보관 한도가 켜져 있으면 새 그림마다 오래된 기록(즐겨찾기·프로젝트 제외)이 지워질 수 있다 */
function pruneNote(received: number): string | null {
  const limit = useSettings.getState().historyLimit
  return received && limit > 0 ? `결과 보관 한도(${limit}장)가 켜져 있어 새 그림만큼 오래된 기록이 지워졌을 수 있습니다 (즐겨찾기 제외).` : null
}

const generate: Handler = async (a, { approver }) => {
  requireIdle()
  check(useSettings.getState().token, '앱 설정에서 NovelAI 계정을 먼저 연결하세요. 채팅에 토큰을 입력하지 마세요.')
  const cap = a.maxEstimatedAnlas ?? 100000
  const modes = [a.count !== undefined, a.sceneIds !== undefined, a.regenerateId !== undefined].filter(Boolean).length
  check(modes === 1, 'count(메인 프롬프트), sceneIds(씬 예약분), regenerateId(다시 생성) 중 하나만 주세요.')
  check(integer(cap, 0, 100000), 'maxEstimatedAnlas는 0~100000 정수입니다.')
  check(a.redraw === undefined || (typeof a.redraw === 'boolean' && a.regenerateId !== undefined), 'redraw는 regenerateId와 함께만 씁니다.')
  check(
    a.additional === undefined || (a.count !== undefined && typeof a.additional === 'string' && a.additional.length <= 8000),
    'additional은 메인 생성(count)에서만, 8000자 이하입니다.'
  )
  check(a.count === undefined || integer(a.count, 1, MCP_MAX_IMAGES), `count는 1~${MCP_MAX_IMAGES}입니다.`)
  let want = a.count as number | undefined
  const opts: { scenes?: number[]; regenerate?: HistoryMeta; redraw?: boolean } = {}
  if (a.sceneIds !== undefined) {
    const { ids, count } = reservedScenes(a.sceneIds)
    check(count <= MCP_MAX_IMAGES, `고른 씬의 예약 장수 합(${count})이 ${MCP_MAX_IMAGES}장을 넘습니다. 씬을 나누거나 예약을 줄이세요.`)
    opts.scenes = ids
    want = count
  }
  if (a.regenerateId !== undefined) {
    opts.regenerate = await regenerateTarget(a.regenerateId, a.redraw === true)
    if (a.redraw === true) opts.redraw = true
    want = 1
  }
  requireIdle()
  const g = useGeneration.getState()
  const account = useSettings.getState().token
  const budget = new McpBudget(approver, cap, () => useSettings.getState().token === account)
  lastBudget = budget
  const order = a.count !== undefined ? { budget, count: a.count as number, additional: a.additional as string | undefined } : { budget }
  const run = g.start({ ...opts, mcp: order }).catch(() => {
    useGeneration.setState({ error: '생성 요청 결과를 앱에서 확인하세요.' })
  })
  // 이 주문의 배치가 끝나면 답한다 — 그사이 앱에서 대기열에 넣은 배치까지 기다리지 않는다.
  // 배치를 돌리지 않고 끝났으면(조건·토큰·저장 공간) start가 먼저 끝난다
  await Promise.race([budget.finished, run])
  if (budget.state === 'checking') budget.state = 'blocked'
  const end = budget.result ?? { done: 0, failed: 0, error: !!budget.reason || !!useGeneration.getState().error }
  return {
    data: {
      billing: budget.state,
      estimatedAnlas: budget.estimate,
      requested: want,
      done: end.done,
      failed: end.failed,
      hasError: end.error,
      id: budget.id,
      imageIds: [...budget.images],
      // 받은 그림 수로 판정한다 (자동 저장 실패 같은 뒤늦은 알림이 error를 남겨도 그림은 받았다)
      completed: ['free', 'approved'].includes(budget.state) && budget.images.length === want,
      ...(budget.reason ? { reason: budget.reason } : {}),
      ...(pruneNote(budget.images.length) ? { notes: [pruneNote(budget.images.length)] } : {}),
      remoteReady: approver.ready(),
      check: 'naip_status',
      retry: false
    }
  }
}

const stop: Handler = async (_a, { ask }) => {
  const g = useGeneration.getState()
  check(g.running, '현재 생성 중이 아닙니다.')
  await ask('진행 중인 생성과 대기열을 중지합니다. 이미 보낸 장은 과금될 수 있습니다.', '중지 요청')
  const now = useGeneration.getState()
  check(now.running && now.startedAt === g.startedAt)
  now.requestStop()
  return { data: { stopRequested: true } }
}

const handlers: Record<string, Handler> = {
  status,
  get_account: account,
  search_tags: tags,
  estimate,
  generate,
  stop,
  ...promptHandlers,
  ...castHandlers,
  ...sceneHandlers,
  ...refHandlers,
  ...libraryHandlers,
  ...resultHandlers
}

/** 처리기 이름 목록 (시험이 MCP 서버의 도구 목록과 맞는지 본다) */
export const MCP_KEYS = Object.keys(handlers)
/** 시험용 — 앱 연결 없이 처리기를 부른다 */
export const mcpHandlersForTests: Readonly<Record<string, Handler>> = handlers

export const mcpPanel = makeLink(
  'naip',
  47832,
  'PC 브라우저 또는 USB 연결(adb reverse tcp:47832 tcp:47832)에서 사용합니다. 메인 프롬프트·생성 설정, 캐릭터 라이브러리·출연 슬롯, 씬, 프리셋·조각·최근 가변 프롬프트, 레퍼런스 이름·설정, 결과 기록(프롬프트·시드), 구독 등급·Anlas를 AI와 공유합니다. 토큰은 보내지 않고, 이미지는 승인한 한 장만 보냅니다.',
  async (key, a, ask, approver) => {
    const run = Object.hasOwn(handlers, key) ? handlers[key] : undefined
    if (!run) throw new RequestError('지원하지 않는 요청입니다.')
    return run(a, { ask, approver })
  }
)

