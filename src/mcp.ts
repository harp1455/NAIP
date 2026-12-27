import { makeLink, RequestError } from './mcpLink'
import { getBlob, getMeta } from './lib/db'
import { searchTags } from './lib/tags'
import { countPromptTokens } from './lib/tokens'
import { isRestoring } from './lib/restoring'
import { promptTokenLimit } from './nai/models'
import { NAI_MAX_GENERATION_PIXELS } from './nai/resolution'
import { estimateCurrent, promptTokenTexts, useGeneration } from './stores/generation'
import { usePrompt } from './stores/prompt'
import { useSettings } from './stores/settings'
import { useScenes } from './stores/scenes'
import { useFragments } from './stores/fragments'
import { useCharacters } from './stores/characters'
import { useSource } from './stores/source'
import { useRefs } from './stores/refs'

function check(ok: unknown, reason = '요청 값이나 앱 상태를 다시 확인하세요.'): asserts ok {
  if (!ok) throw new RequestError(reason)
}
function integer(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max
}

export const mcpPanel = makeLink(
  'naip',
  47832,
  'PC 브라우저 또는 USB 연결(adb reverse tcp:47832 tcp:47832)에서 사용합니다. 메인 프롬프트, 씬 이름과 생성 정보를 공유합니다.',
  async (key, a, ask) => {
    const p = usePrompt.getState()
    const g = useGeneration.getState()
    const { model, width, height, steps, cfgScale, sampler } = p.params
    function idle() {
      const now = useGeneration.getState()
      check(
        !isRestoring() && !now.preparing && !now.running && !now.queue.length && p === usePrompt.getState(),
        '생성·복원 중이거나 입력 내용이 바뀌었습니다.'
      )
    }
    switch (key) {
      case 'status':
        return {
          data: {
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
      case 'get_prompt':
        return {
          data: {
            base: p.base,
            additional: p.additional,
            detail: p.detail,
            negative: p.negative,
            count: p.count,
            model,
            width,
            height,
            steps,
            cfgScale,
            sampler
          }
        }
      case 'search_tags': {
        const { query, source, limit } = a
        check(
          typeof query === 'string' &&
            query.trim() &&
            query.length <= 100 &&
            integer(limit, 1, 25) &&
            (source === 'danbooru' || source === 'both' || source === 'e621')
        )
        const tags = await searchTags(query, source, { limit })
        return { data: tags.map(({ tag, category, counts, tier }) => ({ tag, category, counts, tier })) }
      }
      case 'list_scenes': {
        const { offset, limit } = a
        check(integer(offset, 0, Number.MAX_SAFE_INTEGER) && integer(limit, 1, 100))
        const list = useScenes.getState().scenes
        return {
          data: {
            total: list.length,
            items: list
              .slice(offset, offset + limit)
              .map(({ id, name, reserve, size }) => ({ id, name, reserve, size }))
          }
        }
      }
      case 'add_scene': {
        idle()
        const { name, prompt, negative = '' } = a
        check(
          typeof name === 'string' &&
            name.trim() &&
            name.length <= 100 &&
            typeof prompt === 'string' &&
            prompt.trim() &&
            prompt.length <= 8000 &&
            typeof negative === 'string' &&
            negative.length <= 8000
        )
        await ask('씬 만들기 · 예약 0장\n' + JSON.stringify({ name, prompt, negative }, null, 2))
        idle()
        useScenes.getState().saveScene({ name, prompt, negative, size: null, folderId: null })
        return { data: { created: name, reserve: 0 } }
      }
      case 'set_prompt': {
        idle()
        const patch: Partial<Pick<typeof p, 'base' | 'additional' | 'detail' | 'negative' | 'count' | 'params'>> =
          {}
        for (const k of ['base', 'additional', 'detail', 'negative'] as const) {
          const v = a[k]
          if (v === undefined) continue
          check(typeof v === 'string' && v.length <= 8000)
          patch[k] = v
        }
        if (a.count !== undefined) {
          check(integer(a.count, 1, 20))
          patch.count = a.count
        }
        if (a.width !== undefined || a.height !== undefined) {
          check(
            integer(a.width, 64, 8192) &&
              integer(a.height, 64, 8192) &&
              !(a.width % 64 || a.height % 64) &&
              a.width * a.height <= NAI_MAX_GENERATION_PIXELS,
            '가로·세로 모두 64 배수, 총 3 Mi 픽셀 이하로 지정하세요.'
          )
          patch.params = { ...p.params, width: a.width, height: a.height }
        }
        check(Object.keys(patch).length, '바꿀 항목을 입력하세요.')
        await ask('메인 입력 변경 · 빈 문자열은 지우기\n' + JSON.stringify(a, null, 2))
        idle()
        usePrompt.setState(patch)
        return { data: { applied: true, estimatedAnlas: estimateCurrent().total } }
      }
      case 'estimate': {
        const estimate = estimateCurrent()
        const parts = promptTokenTexts()
        const positive = parts && (await countPromptTokens(parts.model, parts.positive, true))
        const negative = parts && (await countPromptTokens(parts.model, parts.negative, true))
        return {
          data: {
            count: p.count,
            estimate,
            limit: promptTokenLimit(parts?.model ?? model),
            firstSample: { positive: positive?.total ?? null, negative: negative?.total ?? null }
          }
        }
      }
      case 'generate': {
        idle()
        check(
          useSettings.getState().token,
          '앱 설정에서 NovelAI 계정을 먼저 연결하세요. 채팅에 토큰을 입력하지 마세요.'
        )
        const cost = estimateCurrent().total
        check(
          integer(a.count, 1, 20) &&
            a.count === p.count &&
            typeof a.maxEstimatedAnlas === 'number' &&
            Number.isFinite(a.maxEstimatedAnlas) &&
            cost <= a.maxEstimatedAnlas,
          '장수 또는 예상 비용이 다릅니다. estimate로 확인하세요.'
        )
        const fragments = useFragments.getState(),
          account = useSettings.getState().token
        const source = useSource.getState(),
          refs = useRefs.getState(),
          cast = useCharacters.getState()
        await ask(
          'NovelAI 생성 · ' +
            p.count +
            '장 / 예상 ' +
            cost +
            ' Anlas\n실제 과금은 다를 수 있습니다. 현재 출연·참조·원본 설정도 사용합니다.\n' +
            model +
            ' · ' +
            width +
            '×' +
            height +
            ' · ' +
            steps +
            ' steps\n' +
            [p.base, p.additional, p.detail].join(', ') +
            '\n네거티브 · ' +
            p.negative,
          '생성 요청'
        )
        idle()
        check(
          account === useSettings.getState().token &&
            fragments === useFragments.getState() &&
            cost === estimateCurrent().total &&
            source === useSource.getState() &&
            refs === useRefs.getState() &&
            cast === useCharacters.getState(),
          '생성 조건이 변경됐습니다.'
        )
        // Preserve all existing token, paid-generation and storage prompts. Do not replay on timeout.
        void g.start().catch(() => useGeneration.setState({ error: '생성 요청 결과를 앱에서 확인하세요.' }))
        return { data: { requested: true, completed: false, check: 'naip_status', retry: false } }
      }
      case 'stop': {
        check(g.running, '현재 생성 중이 아닙니다.')
        await ask('진행 중인 생성과 대기열을 중지합니다. 이미 보낸 장은 과금될 수 있습니다.', '중지 요청')
        const now = useGeneration.getState()
        check(now.running && now.startedAt === g.startedAt)
        now.requestStop()
        return { data: { stopRequested: true } }
      }
      case 'preview': {
        const id = g.latestId
        check(id, '현재 표시할 결과가 없습니다.')
        await ask('결과 화면에 선택된 이미지 한 장을 AI에 전송합니다.', '이미지 전송')
        check(useGeneration.getState().latestId === id)
        const meta = await getMeta(id)
        const blob = meta && (await getBlob(id, meta.mime))
        check(blob, '결과 이미지를 읽을 수 없습니다.')
        const bmp = await createImageBitmap(blob)
        try {
          const cv = document.createElement('canvas')
          const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height))
          cv.width = Math.max(1, Math.round(bmp.width * k))
          cv.height = Math.max(1, Math.round(bmp.height * k))
          cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height)
          return { image: cv.toDataURL('image/jpeg', 0.88) }
        } finally {
          bmp.close()
        }
      }
      default:
        throw new RequestError('지원하지 않는 요청입니다.')
    }
  }
)
