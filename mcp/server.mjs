import { requestApproval, supportsForm } from './approval.mjs'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { WebSocketServer, WebSocket } from 'ws'
import { app, port, tools } from './tools.mjs'

const server = new McpServer({ name: app, version: '1.3.0' })
const random = () => randomBytes(12).toString('hex')
const sign = (key, value) => createHmac('sha256', key).update(value).digest('hex')
const result = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] })
const failure = (message) => ({ ...result({ error: message }), isError: true })
let peer, pairing, pending, listener, expiry
const originAllowed = (origin) =>
  /^(?:https?:\/\/(?:127\.0\.0\.1|localhost|tauri\.localhost)(?::\d+)?|tauri:\/\/localhost|null)$/.test(origin)

function release() {
  clearTimeout(expiry)
  pairing = undefined
  const current = listener
  listener = undefined
  current
    ?.then((wss) => {
      for (const socket of wss.clients) socket.terminate()
      wss.close()
    })
    .catch(() => {})
}

async function listen() {
  if (listener) return listener
  listener = new Promise((resolve, reject) => {
    const wss = new WebSocketServer({
      host: '127.0.0.1',
      port,
      path: '/' + app,
      maxPayload: 3 * 1024 * 1024,
      perMessageDeflate: false,
      verifyClient: ({ origin, req }) =>
        !!pairing &&
        !peer &&
        Date.now() < pairing.until &&
        req.headers.host === '127.0.0.1:' + port &&
        originAllowed(origin)
    })
    wss.on('error', reject)
    wss.on('listening', () => resolve(wss))
    wss.on('connection', (socket) => {
      const challenge = random()
      const timer = setTimeout(() => socket.terminate(), 6000)
      socket.on('error', () => socket.terminate())
      socket.on('close', () => {
        clearTimeout(timer)
        if (peer !== socket) return
        peer = undefined
        if (listener && !pairing) release()
        pending?.finish(failure('연결이 끊겼습니다. 실행 여부를 앱에서 확인하고 자동 재시도하지 마세요.'))
      })
      socket.send(JSON.stringify({ challenge }))
      socket.on('message', (bytes) => {
        try {
          const msg = JSON.parse(bytes.toString())
          if (peer !== socket) {
            if (
              peer ||
              !pairing ||
              Date.now() >= pairing.until ||
              !/^[a-f0-9]{24}$/.test(msg.nonce) ||
              !/^[a-f0-9]{64}$/.test(msg.proof)
            )
              return socket.terminate()
            const body = app + ':' + challenge + ':' + msg.nonce
            const expected = sign(pairing.code, 'app:' + body)
            if (!timingSafeEqual(Buffer.from(expected), Buffer.from(msg.proof))) return socket.terminate()
            clearTimeout(timer)
            clearTimeout(expiry)
            peer = socket
            socket.send(
              JSON.stringify({
                remoteVersion: 2,
                form: supportsForm(server.server),
                proof: sign(pairing.code, 'server:' + body)
              })
            )
            pairing = undefined
            return
          }
          if (msg.ask) {
            const job = pending
            if (
              !job ||
              job.key !== 'generate' ||
              job.id !== msg.parent ||
              job.asking ||
              !msg.quote ||
              !/^[a-f0-9]{24}$/.test(msg.ask) ||
              !(Number.isSafeInteger(msg.ttl) || Number.isSafeInteger(msg.deadline))
            )
              return
            job.asking = true
            // 앱이 남은 시간(ttl)을 주면 PC 시계로 마감을 잡는다 (기기 시계가 달라도 승인 창이 짧아지지 않게)
            const until = Number.isSafeInteger(msg.ttl) ? Date.now() + Math.min(Math.max(msg.ttl, 0), 120000) : msg.deadline
            void requestApproval(server.server, job.requestId, job.abort.signal, Math.min(job.expires, until), msg.quote).then((value) => {
              job.asking = false
              if (pending === job && socket === peer && socket.readyState === WebSocket.OPEN)
                socket.send(JSON.stringify({ answer: msg.ask, value }))
            })
            return
          }
          if (!pending || msg.id !== pending.id) return
          if (typeof msg.error === 'string') return pending.finish(failure(msg.error.slice(0, 300)))
          if (msg.image) {
            if (typeof msg.image !== 'string' || !msg.image.startsWith('data:image/jpeg;base64,')) throw Error()
            return pending.finish({
              content: [{ type: 'image', mimeType: 'image/jpeg', data: msg.image.split(',')[1] }]
            })
          }
          pending.finish(result(msg.data))
        } catch {
          socket.terminate()
        }
      })
    })
  })
  try {
    return await listener
  } catch {
    listener = undefined
    throw Error('로컬 포트 ' + port + ' 사용 중. 다른 AI의 연결을 먼저 종료하세요.')
  }
}

server.registerTool(
  app + '_connect',
  {
    description:
      '연결 상태를 확인합니다. 미연결이면 사용자가 앱 설정 → AI 연결(MCP)에 직접 붙여넣을 일회용 코드를 표시하세요. 외부 전송 금지.',
    inputSchema: {}
  },
  async () => {
    try {
      await listen()
    } catch (e) {
      return failure(e.message)
    }
    if (peer) return result({ connected: true, approvalSupported: supportsForm(server.server) })
    if (!pairing || Date.now() >= pairing.until) {
      pairing = { code: random(), until: Date.now() + 180000 }
      clearTimeout(expiry)
      expiry = setTimeout(release, 180000)
    }
    return result({
      connected: false,
      approvalSupported: supportsForm(server.server),
      ...pairing,
      secondsLeft: Math.ceil((pairing.until - Date.now()) / 1000)
    })
  }
)
server.registerTool(
  app + '_disconnect',
  { description: '연결과 미사용 코드를 폐기합니다. 시작된 생성은 앱에서 중지하세요.', inputSchema: {} },
  async () => {
    release()
    peer?.terminate()
    return result({ disconnected: true })
  }
)

server.registerTool(
  app + '_check_approval',
  {
    description:
      '클라이언트의 유료 승인 창을 테스트합니다. NAIP 연결, 실제 생성, 차감 없이 사용자가 승인 창을 볼 수 있는지 확인합니다.',
    inputSchema: {}
  },
  async (_, { requestId, signal }) => {
    if (pending) return failure('진행 중인 요청이 끝난 뒤 테스트하세요.')
    const decision = await requestApproval(server.server, requestId, signal, Date.now() + 120000)
    return result({ testOnly: true, approvalSupported: supportsForm(server.server), decision })
  }
)

/** 새로 더하기만 하는 쓰기 도구 — 나머지 쓰기 도구는 있던 값을 바꾸거나 지울 수 있다 (MCP 기본값 destructiveHint: true) */
const ADDITIVE = new Set(['generate', 'add_scene', 'duplicate_scene', 'add_scene_folder'])

for (const [key, [description, inputSchema, write = false]] of Object.entries(tools)) {
  server.registerTool(
    app + '_' + key,
    {
      description,
      inputSchema,
      annotations: {
        readOnlyHint: !write,
        ...(write ? { destructiveHint: !ADDITIVE.has(key) } : {}),
        openWorldHint: key === 'generate'
      }
    },
    async (args, { signal, requestId }) => {
      if (!peer || peer.readyState !== WebSocket.OPEN) return failure(app + '_connect 후 앱에서 연결하세요.')
      if (pending) return failure('이전 요청이 끝나면 한 번에 하나씩 호출하세요.')
      if (signal.aborted) return failure('취소됨')
      const id = random()
      return new Promise((resolve) => {
        const cancel = () => {
          if (peer?.readyState === WebSocket.OPEN) peer.send(JSON.stringify({ cancel: id }))
          finish(failure('시간 초과 또는 취소. 앱에서 실행 여부를 확인하세요. 자동 재시도 금지.'))
        }
        const abort = new AbortController()
        const limit = key === 'generate' ? 600000 : 45000
        const expires = Date.now() + limit - 1000
        const timer = setTimeout(cancel, limit)
        const finish = (value) => {
          abort.abort()
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          pending = undefined
          resolve(value)
        }
        pending = { id, key, requestId, finish, expires, abort }
        signal.addEventListener('abort', cancel, { once: true })
        peer.send(JSON.stringify({ id, key, args, expires }))
      })
    }
  )
}
server.server.onclose = release
process.stdin.once('end', release)
// 맨 위 await 없이 — PC 패키지가 이 파일을 CommonJS 하나(bin/naip.cjs)로 묶는다
server.connect(new StdioServerTransport()).catch((e) => {
  console.error(e.message)
  process.exit(1)
})
