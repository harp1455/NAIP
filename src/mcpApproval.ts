export interface Quote {
  batch: string
  count: number
  cost: number
  model: string
  width: number
  height: number
  steps: number
}
export type Decision = 'approved' | 'denied' | 'expired' | 'unavailable' | 'cancelled'
export interface Approver {
  live: () => boolean
  ready: () => boolean
  ask: (quote: Quote, signal: AbortSignal) => Promise<Decision>
}
export const requestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('')

// The approval lives only for the originating MCP call and its authenticated socket.
export function approvalControl() {
  let pending: { id: string; finish: (value: Decision) => void } | undefined
  return {
    message(msg: Record<string, unknown>) {
      if (typeof msg.answer !== 'string') return false
      if (pending?.id === msg.answer) {
        const value = msg.value
        pending.finish(
          value === 'approved' || value === 'denied' || value === 'expired' || value === 'cancelled'
            ? value
            : 'unavailable'
        )
      }
      return true
    },
    session(ws: WebSocket, supported: boolean, parent: string, expires: number, call: AbortSignal): Approver {
      const live = () => !call.aborted && Date.now() < expires && ws.readyState === WebSocket.OPEN
      return {
        live,
        ready: () => supported && live(),
        ask(quote, signal) {
          if (!live() || signal.aborted) return Promise.resolve('cancelled')
          if (!supported || pending) return Promise.resolve('unavailable')
          const id = requestId()
          const deadline = Math.min(Date.now() + 120000, expires)
          return new Promise<Decision>((resolve) => {
            const cancel = () => finish('cancelled')
            const timer = setTimeout(() => finish('expired'), Math.max(0, deadline - Date.now()))
            function finish(value: Decision) {
              if (pending?.id !== id) return
              pending = undefined
              clearTimeout(timer)
              call.removeEventListener('abort', cancel)
              signal.removeEventListener('abort', cancel)
              resolve(!live() || signal.aborted ? 'cancelled' : Date.now() >= deadline ? 'expired' : value)
            }
            pending = { id, finish }
            call.addEventListener('abort', cancel, { once: true })
            signal.addEventListener('abort', cancel, { once: true })
            try {
              // ttl: 남은 ms — PC 서버는 자기 시계로 마감을 다시 잡는다 (deadline은 1.2 서버용)
              ws.send(JSON.stringify({ parent, ask: id, quote, deadline, ttl: Math.max(0, deadline - Date.now()) }))
            } catch {
              finish('unavailable')
            }
          })
        }
      }
    }
  }
}
