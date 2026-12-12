/**
 * 공개 주소 검사 — "올리기 성공"과 "밖에서 실제로 열림"을 가른다.
 * HEAD로 상태·형식·크기를 보고, HEAD를 받지 않거나(405·501) 크기를 안 주면 1바이트만 GET(Range: bytes=0-0)한다.
 */
import { NetworkError, type Transport } from './transport'

export type UrlCheckKind = 'ok' | 'not-found' | 'forbidden' | 'wrong-type' | 'size-mismatch' | 'network' | 'error'

export interface UrlCheck {
  url: string
  ok: boolean
  status: number
  kind: UrlCheckKind
  contentType?: string
  size?: number
  message: string
}

const baseType = (t: string | undefined): string => (t ?? '').split(';')[0].trim().toLowerCase()

function sizeOf(status: number, headers: Record<string, string>): number | undefined {
  const range = /\/(\d+)\s*$/.exec(headers['content-range'] ?? '')
  if (range) return Number(range[1])
  if (status === 200 && headers['content-length'] !== undefined) return Number(headers['content-length'])
  return undefined
}

export async function checkPublicUrl(url: string, expect: { size?: number; contentType?: string }, transport: Transport): Promise<UrlCheck> {
  const result = (kind: UrlCheckKind, status: number, message: string, extra: Partial<UrlCheck> = {}): UrlCheck => ({
    url,
    ok: kind === 'ok',
    status,
    kind,
    message,
    ...extra
  })
  try {
    let res = await transport({ method: 'HEAD', url, headers: {}, timeoutMs: 20000 })
    if (res.status === 405 || res.status === 501 || (res.status === 200 && res.headers['content-length'] === undefined)) {
      res = await transport({ method: 'GET', url, headers: { range: 'bytes=0-0' }, timeoutMs: 20000 })
    }
    const status = res.status
    if (status === 404) return result('not-found', status, '공개 주소에서 찾을 수 없습니다 — 경로나 공개 주소(도메인)가 이 버킷 것인지 확인하세요')
    if (status === 401 || status === 403)
      return result('forbidden', status, '올리기는 됐지만 공개 주소로는 열리지 않습니다 — 버킷의 공개 접근(사용자 도메인 또는 r2.dev)이 켜져 있는지 확인하세요')
    if (status >= 300 && status < 400) return result('error', status, `다른 주소로 넘깁니다 (${status}) — 공개 주소를 확인하세요`)
    if (status !== 200 && status !== 206) return result('error', status, `공개 주소가 ${status} 오류를 돌려줍니다`)
    const contentType = baseType(res.headers['content-type'])
    const size = sizeOf(status, res.headers)
    const extra = { contentType, ...(size !== undefined ? { size } : {}) }
    if (expect.contentType && contentType && contentType !== baseType(expect.contentType)) {
      return result(
        'wrong-type',
        status,
        contentType === 'text/html'
          ? '그림이 아니라 웹 페이지가 옵니다 — 공개 주소가 이 버킷 것이 맞는지 확인하세요'
          : `형식이 다릅니다 (${contentType}, 올린 것은 ${baseType(expect.contentType)})`,
        extra
      )
    }
    if (expect.size !== undefined && size !== undefined && size !== expect.size) {
      return result('size-mismatch', status, `크기가 다릅니다 (${size}바이트, 올린 것은 ${expect.size}바이트) — 캐시에 남은 옛 파일일 수 있습니다`, extra)
    }
    return result('ok', status, '열림', extra)
  } catch (e) {
    if (e instanceof NetworkError) return result('network', 0, e.message)
    return result('error', 0, (e as Error)?.message ?? String(e))
  }
}
