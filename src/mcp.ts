import { McpBudget } from './mcpBudget'
import { makeLink, RequestError } from './mcpLink'
import { check, integer, requireIdle, type Handler } from './mcpCore'
import { promptHandlers } from './mcpPrompt'
import { castHandlers } from './mcpCast'
import { sceneHandlers } from './mcpScenes'
import { refHandlers } from './mcpRefs'
import { libraryHandlers } from './mcpLibrary'
import { resultHandlers } from './mcpResults'
import { searchTags } from './lib/tags'
import { countPromptTokens } from './lib/tokens'
import { promptTokenLimit } from './nai/models'
import { estimateCurrent, promptTokenTexts, useGeneration } from './stores/generation'
import { usePrompt } from './stores/prompt'
import { useSettings } from './stores/settings'

let lastBudget: McpBudget | undefined

const status: Handler = async (_a, { approver }) => {
  const g = useGeneration.getState()
  return {
    data: {
      remoteReady: approver.ready(),
      mcp: lastBudget ? { id: lastBudget.id, billing: lastBudget.state, estimatedAnlas: lastBudget.estimate } : null,
      running: g.running,
      preparing: g.preparing,
      stopping: g.stopping,
      phase: g.phase,
      total: g.total,
      done: g.done,
      failed: g.failed,
      queuedBatches: g.queue.length,
      hasError: !!g.error,
      hasResult: !!g.latestId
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

const estimate: Handler = async () => {
  const p = usePrompt.getState()
  const est = estimateCurrent()
  const parts = promptTokenTexts()
  const positive = parts && (await countPromptTokens(parts.model, parts.positive, true))
  const negative = parts && (await countPromptTokens(parts.model, parts.negative, true))
  return {
    data: {
      count: p.count,
      estimate: est,
      limit: promptTokenLimit(parts?.model ?? p.params.model),
      firstSample: { positive: positive?.total ?? null, negative: negative?.total ?? null }
    }
  }
}

const generate: Handler = async (a, { approver }) => {
  requireIdle()
  check(useSettings.getState().token, '앱 설정에서 NovelAI 계정을 먼저 연결하세요. 채팅에 토큰을 입력하지 마세요.')
  const cap = a.maxEstimatedAnlas ?? 100000
  check(
    integer(a.count, 1, 20) &&
      integer(cap, 0, 100000) &&
      (a.additional === undefined || (typeof a.additional === 'string' && a.additional.length <= 8000))
  )
  const g = useGeneration.getState()
  const account = useSettings.getState().token
  const budget = new McpBudget(approver, cap, () => useSettings.getState().token === account)
  lastBudget = budget
  await g
    .start({ mcp: { budget, count: a.count, additional: a.additional as string | undefined } })
    .catch(() => {
      useGeneration.setState({ error: '생성 요청 결과를 앱에서 확인하세요.' })
    })
    .finally(() => {
      if (budget.state === 'checking') budget.state = 'blocked'
    })
  const end = useGeneration.getState()
  return {
    data: {
      billing: budget.state,
      estimatedAnlas: budget.estimate,
      done: end.done,
      failed: end.failed,
      hasError: !!end.error,
      id: budget.id,
      completed: ['free', 'approved'].includes(budget.state) && !end.error && end.done === a.count && !end.failed,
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

export const mcpPanel = makeLink(
  'naip',
  47832,
  'PC 브라우저 또는 USB 연결(adb reverse tcp:47832 tcp:47832)에서 사용합니다. 메인 프롬프트·생성 설정, 캐릭터 라이브러리·출연 슬롯, 씬, 프리셋·조각, 레퍼런스 이름, 결과 기록(프롬프트·시드)을 공유합니다.',
  async (key, a, ask, approver) => {
    const run = Object.hasOwn(handlers, key) ? handlers[key] : undefined
    if (!run) throw new RequestError('지원하지 않는 요청입니다.')
    return run(a, { ask, approver })
  }
)

