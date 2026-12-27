import { approvalControl, type Approver } from './mcpApproval'
// Only a user-initiated session. No code, approval or app data is persisted here.
type Reply = { data: unknown } | { image: string }
type Ask = (summary: string, action?: string) => Promise<void>
type Run = (key: string, args: Record<string, unknown>, ask: Ask, approver: Approver) => Promise<Reply>
const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (n) => n.toString(16).padStart(2, '0')).join('')
const encode = (text: string) => new TextEncoder().encode(text)
const disconnected = '연결 안 됨'
export class RequestError extends Error {}

export function makeLink(app: string, port: number, notice: string, run: Run) {
  let socket: WebSocket | undefined
  let status = disconnected
  let update = () => {}
  const remote = approvalControl()
  let task: { id: string; controller: AbortController } | undefined
  const set = (s: string) => {
    status = s
    update()
  }
  function disconnect() {
    task?.controller.abort()
    socket?.close()
    socket = undefined
    set(disconnected)
  }
  globalThis.addEventListener?.('pagehide', disconnect)

  function connect(code: string) {
    if (socket) return
    if (!/^[0-9a-f]{24}$/.test(code)) return set('일회용 코드 24자를 확인해 주세요.')
    if (!crypto.subtle) return set('로컬 파일 또는 127.0.0.1에서 열어 주세요.')
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/' + app)
    socket = ws
    set('연결 확인 중…')
    let ready = false,
      supported = false
    let expected = ''
    const timer = setTimeout(() => ws.close(), 8000)
    ws.onclose = () => {
      clearTimeout(timer)
      if (socket !== ws) return
      disconnect()
      if (!ready) set('연결 실패 · PC 서버 1.2 이상에서 ' + app + '_connect를 호출하고 코드를 확인해 주세요.')
    }
    ws.onmessage = async (e) => {
      if (socket !== ws) return
      try {
        const msg = JSON.parse(e.data)
        if (!ready) {
          if (!expected && /^[0-9a-f]{24}$/.test(msg.challenge)) {
            const nonce = hex(crypto.getRandomValues(new Uint8Array(12)).buffer)
            const body = app + ':' + msg.challenge + ':' + nonce
            const key = await crypto.subtle.importKey(
              'raw',
              encode(code),
              { name: 'HMAC', hash: 'SHA-256' },
              false,
              ['sign']
            )
            code = ''
            const sign = async (role: string) =>
              hex(await crypto.subtle.sign('HMAC', key, encode(role + ':' + body)))
            expected = await sign('server')
            ws.send(JSON.stringify({ nonce, proof: await sign('app') }))
            return
          }
          if (!expected || msg.proof !== expected || msg.remoteVersion !== 2) return ws.close()
          clearTimeout(timer)
          ready = true
          supported = msg.form === true
          set('연결됨 · ' + app.toUpperCase() + (supported ? ' · AI 승인 창 지원' : ' · 무료 생성만 가능'))
          return
        }
        if (remote.message(msg)) return
        if (msg.cancel) {
          if (task?.id === msg.cancel) task?.controller.abort()
          return
        }
        const { id, key, args, expires } = msg
        if (task || !id || !Number.isFinite(expires) || Date.now() >= expires) {
          const error = task
            ? '앱이 앞 요청을 처리하는 중입니다. 끝난 뒤 하나씩 다시 요청하세요.'
            : '요청이 만료됐습니다. PC와 기기의 시간을 맞춰 주세요.'
          ws.send(JSON.stringify({ id, error }))
          return
        }
        const controller = new AbortController()
        task = { id, controller }
        const limit = setTimeout(
          () => controller.abort(),
          Math.min(key === 'generate' ? 600000 : 44000, expires - Date.now())
        )
        const ask: Ask = async (summary, action = '적용') => {
          if (
            controller.signal.aborted ||
            !(await approve(app, summary, action, controller.signal)) ||
            socket !== ws ||
            ws.readyState !== WebSocket.OPEN ||
            controller.signal.aborted ||
            Date.now() >= expires
          )
            throw new RequestError('승인되지 않았거나 만료되었습니다.')
        }
        try {
          const reply = await run(key, args, ask, remote.session(ws, supported, id, expires, controller.signal))
          if (!controller.signal.aborted) ws.send(JSON.stringify({ id, ...reply }))
        } catch (error) {
          if (!controller.signal.aborted)
            ws.send(
              JSON.stringify({
                id,
                error:
                  error instanceof RequestError
                    ? error.message
                    : '앱에서 작업을 마치지 못했습니다. 앱을 확인하세요.'
              })
            )
        } finally {
          controller.abort()
          clearTimeout(limit)
          task = undefined
        }
      } catch {
        ws.close()
      }
    }
  }

  return function panel() {
    const box = document.createElement('div')
    const note = document.createElement('p')
    note.textContent =
      'AI에서 ' +
      app +
      '_connect를 호출한 뒤 3분 안에 연결하세요. ' +
      notice +
      ' 작업 내용은 AI 서비스로 전송될 수 있습니다. 연결하면 무료로 판정된 생성은 별도 확인 없이 실행됩니다. 유료 생성은 연결한 AI의 확인 창에서 승인하세요. naip_check_approval로 창을 시험할 수 있습니다. 저장된 프롬프트 변경과 결과 이미지 전송은 앱에서 확인합니다. 이 설정에서 연결을 끊을 수 있습니다.'
    note.style.cssText = 'font-size:13px;line-height:1.6;margin-bottom:10px;white-space:normal'
    const input = document.createElement('input')
    input.placeholder = '일회용 코드 24자'
    input.type = 'password'
    input.autocomplete = 'off'
    input.setAttribute('aria-label', 'MCP 일회용 코드')
    input.style.cssText =
      'width:min(235px,100%);border:1px solid #8888;border-radius:6px;padding:7px;margin-right:8px;background:#8881;color:inherit'
    const button = document.createElement('button')
    button.type = 'button'
    button.style.cssText =
      'background:#166354;color:white;font-weight:600;padding:7px 13px;border-radius:6px;cursor:pointer'
    const line = document.createElement('p')
    line.setAttribute('role', 'status')
    line.style.cssText = 'margin-top:8px;font-size:13px'
    update = () => {
      if (!box.isConnected && line.textContent) {
        update = () => {}
        return
      }
      button.textContent = socket ? 'MCP 연결 끊기' : 'MCP 연결'
      input.hidden = !!socket
      line.textContent = status
    }
    button.onclick = () => {
      if (socket) return disconnect()
      const value = input.value.trim().toLowerCase()
      input.value = ''
      try {
        connect(value)
      } catch {
        set('연결할 수 없습니다. 기기와 로컬 서버를 확인하세요.')
      }
    }
    box.append(note, input, button, line)
    update()
    return box
  }
}

function approve(app: string, summary: string, action: string, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog')
    dialog.style.cssText =
      'margin:auto;color:#fff;background:#202632;padding:22px;border:1px solid #667085;border-radius:14px;width:min(420px,93vw);max-height:85vh;overflow:auto'
    const title = document.createElement('strong')
    title.textContent = app.toUpperCase() + ' · AI 요청 확인'
    const body = document.createElement('pre')
    body.style.cssText =
      'max-height:45vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.6 sans-serif;margin:16px 0'
    body.textContent = summary
    const finish = (ok: boolean) => {
      signal.removeEventListener('abort', cancel)
      dialog.close()
      dialog.remove()
      resolve(ok)
    }
    const cancel = () => finish(false)
    dialog.addEventListener('keydown', (e) => e.stopPropagation())
    dialog.oncancel = (e) => {
      e.preventDefault()
      cancel()
    }
    signal.addEventListener('abort', cancel, { once: true })
    dialog.append(title, body)
    for (const ok of [false, true]) {
      const b = document.createElement('button')
      b.style.cssText =
        'padding:8px 12px;color:white;cursor:pointer;border-radius:6px;margin:4px;background:' +
        (ok ? '#166354' : '#475467')
      b.textContent = ok ? action : '거절'
      b.onclick = (e) => {
        if (e.isTrusted) finish(ok)
      }
      dialog.append(b)
    }
    document.body.append(dialog)
    dialog.showModal()
  })
}
