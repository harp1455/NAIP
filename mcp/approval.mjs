import { ElicitResultSchema } from '@modelcontextprotocol/sdk/types.js'

export function supportsForm(server) {
  const cap = server.getClientCapabilities()?.elicitation
  // Older MCP clients advertise form support as an empty elicitation capability.
  return !!cap && (!!cap.form || Object.keys(cap).length === 0)
}

export async function requestApproval(server, requestId, signal, deadline, quote) {
  const timeout = Math.min(120000, deadline - Date.now())
  if (signal.aborted) return 'cancelled'
  if (!(timeout > 0)) return 'expired'
  if (!supportsForm(server)) return 'unavailable'
  let message = 'NAIP 승인 창 테스트 · 실제 이미지 생성과 Anlas 차감이 없습니다.'
  let accept = '테스트 승인'
  if (quote !== undefined) {
    const { batch, count, cost, model, width, height, steps } = quote
    if (
      !/^[a-f0-9]{8}$/.test(batch) ||
      !/^[\w.-]{1,80}$/.test(model) ||
      ![count, cost, width, height, steps].every((v) => Number.isSafeInteger(v) && v > 0) ||
      count > 20 ||
      cost > 100000
    )
      return 'unavailable'
    message = `NAIP 유료 생성 · 남은 ${count}장 예상 ${cost} Anlas\n${model} · ${width}×${height} · ${steps}스텝\n요청 ${batch} 한 건에만 적용됩니다. 실제 차감액은 달라질 수 있습니다.`
    accept = `승인 · ${cost} Anlas · ${batch}`
  }
  const params = {
    message,
    requestedSchema: {
      type: 'object',
      properties: {
        decision: {
          type: 'string',
          title: quote ? '이 요청의 Anlas 사용 허용' : '비용 없는 연결 테스트',
          enum: ['거절', accept]
        }
      },
      required: ['decision']
    }
  }
  if (server.getClientCapabilities().elicitation.form) params.mode = 'form'
  try {
    const answer = await server.request({ method: 'elicitation/create', params }, ElicitResultSchema, {
      relatedRequestId: requestId,
      signal,
      timeout
    })
    if (signal.aborted || answer.action === 'cancel') return 'cancelled'
    if (Date.now() >= deadline) return 'expired'
    if (answer.action === 'decline' || answer.content?.decision === '거절') return 'denied'
    return answer.action === 'accept' && answer.content?.decision === accept ? 'approved' : 'unavailable'
  } catch {
    return signal.aborted ? 'cancelled' : Date.now() >= deadline ? 'expired' : 'unavailable'
  }
}
