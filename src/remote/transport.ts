/**
 * HTTP 요청 한 번 — 휴대폰은 네이티브(NaipNative.httpRequest: 웹뷰 CORS와 무관), 브라우저 개발 빌드는 fetch
 * (브라우저에서 R2를 부르려면 버킷 CORS에 개발 주소를 넣어야 한다).
 * 응답 헤더 이름은 소문자. 연결 자체가 안 되면 NetworkError (상태 코드가 있는 응답은 그대로 돌려준다).
 */
import { isNative, nativeHttpRequest } from '../lib/native'

export type HttpMethod = 'GET' | 'HEAD' | 'PUT' | 'DELETE' | 'POST'

export interface HttpRequest {
  method: HttpMethod
  url: string
  headers: Record<string, string>
  body?: Uint8Array
  timeoutMs?: number
}

export interface HttpResponse {
  status: number
  headers: Record<string, string>
  body: string
}

export type Transport = (req: HttpRequest) => Promise<HttpResponse>

export class NetworkError extends Error {
  /** 원인 종류 (UnknownHostException 등 — 주소를 못 찾았는지 가리는 데 쓴다) */
  readonly cause_: string
  constructor(cause: string) {
    super(cause === 'UnknownHostException' ? '주소를 찾을 수 없습니다 (도메인 확인)' : cause === 'Timeout' ? '응답이 없어 시간이 다 됐습니다' : cause === 'InvalidUrl' ? 'https:// 주소만 쓸 수 있습니다' : '네트워크 연결이 끊겼습니다')
    this.name = 'NetworkError'
    this.cause_ = cause
  }
}

function lower(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v
  return out
}

export function bytesToBase64(bytes: Uint8Array): string {
  let s = ''
  const step = 0x8000
  for (let i = 0; i < bytes.length; i += step) s += String.fromCharCode(...bytes.subarray(i, i + step))
  return btoa(s)
}

/** 네이티브가 한도(2MB)를 넘은 본문을 잘라 돌려줬다 — 반쪽 응답(목록 XML 등)을 온전한 것으로 쓰지 않는다. 다시 해도 같다 */
export class ResponseTooLargeError extends Error {
  constructor() {
    super('응답이 너무 커서(2MB 넘음) 다 받지 못했습니다')
    this.name = 'ResponseTooLargeError'
  }
}

export const nativeTransport: Transport = async (req) => {
  try {
    const r = await nativeHttpRequest({
      method: req.method,
      url: req.url,
      headers: req.headers,
      ...(req.body ? { bodyBase64: bytesToBase64(req.body) } : {}),
      timeoutMs: req.timeoutMs ?? 60000
    })
    if ((r as { truncated?: boolean }).truncated) throw new ResponseTooLargeError()
    return { status: r.status, headers: lower(r.headers ?? {}), body: r.body ?? '' }
  } catch (e) {
    if (e instanceof ResponseTooLargeError) throw e
    const code = (e as { code?: string })?.code
    throw new NetworkError(code && code !== 'NETWORK' ? code : 'Network')
  }
}

export const fetchTransport: Transport = async (req) => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), req.timeoutMs ?? 60000)
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: req.headers,
      ...(req.body ? { body: req.body as BodyInit } : {}),
      signal: ctrl.signal,
      cache: 'no-store'
    })
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v))
    return { status: res.status, headers, body: req.method === 'HEAD' ? '' : await res.text() }
  } catch (e) {
    throw new NetworkError((e as Error)?.name === 'AbortError' ? 'Timeout' : 'Network')
  } finally {
    clearTimeout(timer)
  }
}

export function defaultTransport(): Transport {
  return isNative ? nativeTransport : fetchTransport
}
