/**
 * AWS Signature Version 4 (S3 호환 저장소 — Cloudflare R2 등) 헤더 서명.
 *
 * - WebCrypto(HMAC-SHA256, SHA-256)만 쓴다. AWS SDK는 쓰지 않는다 (크고, 웹뷰 CORS 문제는 어차피 네이티브 요청으로 푼다).
 * - S3 규칙: 경로는 우리가 이미 인코딩한 그대로(두 번 인코딩하지 않음), 쿼리는 키 순으로 정렬해 RFC 3986으로 인코딩.
 * - 서명할 헤더 = host + 넘긴 헤더 전부 + x-amz-date + x-amz-content-sha256 (모두 소문자). 그래서 보내는 쪽은
 *   돌려받은 헤더를 그대로, 빠짐없이 보내야 한다.
 * - 비밀 키는 돌려주는 값·오류에 넣지 않는다.
 */

const enc = new TextEncoder()

function hex(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += b.toString(16).padStart(2, '0')
  return s
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? enc.encode(data) : data
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource)))
}

async function hmac(key: Uint8Array, msg: string): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)))
}

/** RFC 3986 — 영문·숫자·-._~ 만 그대로, 나머지는 UTF-8 바이트를 %XX(대문자). keepSlash면 / 를 남긴다 */
export function uriEncode(s: string, keepSlash: boolean): string {
  let out = ''
  for (const b of enc.encode(s)) {
    const c = String.fromCharCode(b)
    if (/[A-Za-z0-9\-._~]/.test(c) || (keepSlash && c === '/')) out += c
    else out += `%${b.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}

function canonicalQuery(search: string): string {
  if (!search || search === '?') return ''
  const pairs = search
    .replace(/^\?/, '')
    .split('&')
    .filter(Boolean)
    .map((part) => {
      const i = part.indexOf('=')
      const k = decodeURIComponent((i < 0 ? part : part.slice(0, i)).replace(/\+/g, '%20'))
      const v = i < 0 ? '' : decodeURIComponent(part.slice(i + 1).replace(/\+/g, '%20'))
      return [uriEncode(k, false), uriEncode(v, false)] as const
    })
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
  return pairs.map(([k, v]) => `${k}=${v}`).join('&')
}

function amzDate(d: Date): { stamp: string; day: string } {
  const stamp = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return { stamp, day: stamp.slice(0, 8) }
}

export interface SignInput {
  method: string
  url: string
  headers: Record<string, string>
  /** 본문의 SHA-256 (16진수) — 본문이 없으면 빈 문자열의 해시 */
  payloadHash: string
}

export interface Credentials {
  accessKeyId: string
  secretAccessKey: string
}

export interface SignOptions {
  region: string
  service: string
  now: Date
}

/** 서명한 헤더 전체(소문자 이름)를 돌려준다 — 그대로 보내면 된다 */
export async function signRequest(req: SignInput, cred: Credentials, opts: SignOptions): Promise<Record<string, string>> {
  const url = new URL(req.url)
  const { stamp, day } = amzDate(opts.now)
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) headers[k.toLowerCase()] = String(v).trim().replace(/\s+/g, ' ')
  headers.host = url.host
  headers['x-amz-date'] = stamp
  headers['x-amz-content-sha256'] = req.payloadHash
  const names = Object.keys(headers).sort()
  const signedHeaders = names.join(';')
  const canonical = [
    req.method.toUpperCase(),
    url.pathname || '/',
    canonicalQuery(url.search),
    names.map((n) => `${n}:${headers[n]}\n`).join(''),
    signedHeaders,
    req.payloadHash
  ].join('\n')
  const scope = `${day}/${opts.region}/${opts.service}/aws4_request`
  const toSign = ['AWS4-HMAC-SHA256', stamp, scope, await sha256Hex(canonical)].join('\n')
  let key = await hmac(enc.encode(`AWS4${cred.secretAccessKey}`), day)
  key = await hmac(key, opts.region)
  key = await hmac(key, opts.service)
  key = await hmac(key, 'aws4_request')
  const signature = hex(await hmac(key, toSign))
  headers.authorization = `AWS4-HMAC-SHA256 Credential=${cred.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`
  return headers
}
