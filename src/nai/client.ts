import type JSZip from 'jszip'
import { ENDPOINTS } from './endpoints'
import { buildGenerateImagePayload, type BuildOptions } from './payload'
import { readImageStream, StreamInterruptedError } from './stream'
import { parseSubscriptionResponse, type NaiSubscriptionResponse } from './subscription'
import { httpErrorMessage } from './http-errors'
import type { GenerationRequest, SubscriptionInfo } from './types'

/**
 * NAI HTTP 클라이언트 (NAIS3 src/main/nai/client.ts 기반).
 * image.novelai.net 은 CORS(*)를 허용하므로 WebView의 fetch로 직접 호출한다.
 * 허용 헤더는 Authorization, Content-Type 뿐이라 그 외 커스텀 헤더는 보내지 않는다.
 */
export class NaiHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
    /** 서버가 보낸 문구 (영어) — 풀이를 덧붙여 다시 쓸 때 (httpErrorMessage) */
    readonly detail = ''
  ) {
    super(message)
    this.name = 'NaiHttpError'
  }
}

function parseRetryAfterMs(res: Response): number | undefined {
  const h = res.headers.get('retry-after')
  if (!h) return undefined
  const secs = Number(h)
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000)
  const at = Date.parse(h)
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now())
}

function headers(token: string, json = true): Record<string, string> {
  return {
    Authorization: `Bearer ${token.trim()}`,
    ...(json ? { 'Content-Type': 'application/json' } : {})
  }
}

async function fail(label: string, res: Response): Promise<never> {
  const text = await res.text().catch(() => '')
  let detail = text.slice(0, 300)
  try {
    const j = JSON.parse(text) as { message?: string }
    if (j.message) detail = j.message
  } catch {
    /* 본문이 JSON이 아니면 그대로 */
  }
  throw new NaiHttpError(httpErrorMessage(label, res.status, detail), res.status, parseRetryAfterMs(res), detail)
}

export async function fetchSubscription(token: string, signal?: AbortSignal): Promise<SubscriptionInfo> {
  const res = await fetch(ENDPOINTS.subscription, { headers: headers(token, false), ...(signal ? { signal, cache: 'no-store' as const } : {}) })
  if (res.status === 401) throw new NaiHttpError('토큰이 올바르지 않습니다', 401)
  if (!res.ok) await fail('구독 정보 조회 실패', res)
  const raw = (await res.json()) as NaiSubscriptionResponse
  if (signal && (!Number.isInteger(raw?.tier) || (raw.expiresAt != null && !Number.isFinite(raw.expiresAt)))) throw new Error('구독 정보 확인 실패')
  return parseSubscriptionResponse(raw)
}

/** 비스트리밍 생성 (zip 응답). 요청당 항상 1장(n_samples: 1). */
export async function generateImage(
  token: string,
  request: GenerationRequest,
  buildOpts: Omit<BuildOptions, 'stream'> = {},
  signal?: AbortSignal
): Promise<{
  image: Blob
  payload: ReturnType<typeof buildGenerateImagePayload>
  /** 어디서 시간이 걸렸는지 보기 위한 측정값 */
  stats: { sentBytes: number; receivedBytes: number; waitMs: number; downloadMs: number }
}> {
  const payload = buildGenerateImagePayload(request, buildOpts)
  const body = JSON.stringify(payload)
  // 보내기 전에 읽는다 — 못 읽으면 요청을 보내지 않는다 (과금된 뒤 풀지 못하는 일이 없게)
  const Zip = await loadZip()
  const t0 = performance.now()
  const res = await fetch(ENDPOINTS.generateImage, {
    method: 'POST',
    headers: headers(token),
    body,
    signal
  })
  if (!res.ok) await fail('생성 실패', res)
  // 여기까지가 "올려 보내기 + 서버가 그리는 시간", 이후가 결과 내려받기
  const t1 = performance.now()
  // 200 응답이 왔으면 서버는 이미 그렸다(과금했다) — 내려받기·압축 풀기가 실패해도 다시 요청하지 않게 한다
  const afterCharge = (what: string, e: unknown): unknown =>
    signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')
      ? e
      : new StreamInterruptedError(`${what} (${e instanceof Error ? e.message : String(e)})`)
  const buffer = await res.arrayBuffer().catch((e: unknown) => {
    throw afterCharge('결과를 내려받다 끊겼습니다', e)
  })
  const t2 = performance.now()
  let bytes: Uint8Array
  try {
    const zip = await Zip.loadAsync(buffer)
    const entryName = Object.keys(zip.files)[0]
    if (!entryName) throw new Error('응답 zip에 이미지가 없습니다')
    bytes = await zip.file(entryName)!.async('uint8array')
  } catch (e) {
    throw afterCharge('결과 zip을 읽지 못했습니다', e)
  }
  const type = (buildOpts.imageFormat ?? 'png') === 'webp' ? 'image/webp' : 'image/png'
  return {
    image: new Blob([bytes as BlobPart], { type }),
    payload,
    // base64·영문 JSON이라 글자 수가 곧 바이트 수에 가깝다
    stats: { sentBytes: body.length, receivedBytes: buffer.byteLength, waitMs: t1 - t0, downloadMs: t2 - t1 }
  }
}

/**
 * 스트리밍 생성 — 단계별 미리보기를 받으며 최종 이미지를 기다린다 (NAIS3 generateImageStream).
 * 응답 헤더가 온 뒤에는 서버가 생성을 시작한 것이므로, 그 뒤에 끊기면 StreamInterruptedError를 던지고
 * 호출하는 쪽은 자동 재시도하지 않는다 (중복 과금 방지).
 */
export async function generateImageStream(
  token: string,
  request: GenerationRequest,
  buildOpts: Omit<BuildOptions, 'stream'> = {},
  onProgress?: (stepIx: number, image?: Uint8Array) => void,
  signal?: AbortSignal
): Promise<{
  image: Blob
  payload: ReturnType<typeof buildGenerateImagePayload>
  stats: { sentBytes: number; receivedBytes: number; waitMs: number; downloadMs: number }
}> {
  const payload = buildGenerateImagePayload(request, { ...buildOpts, stream: 'msgpack' })
  const body = JSON.stringify(payload)
  const t0 = performance.now()
  const res = await fetch(ENDPOINTS.generateImageStream, {
    method: 'POST',
    headers: { ...headers(token), Accept: 'application/x-msgpack' },
    body,
    signal
  })
  if (!res.ok) await fail('생성 실패', res)
  // 200이 온 뒤라 생성이 시작됐을 수 있다 — 다시 요청하지 않는 오류로
  if (!res.body) throw new StreamInterruptedError('스트리밍 응답 본문이 없습니다')
  const t1 = performance.now()
  let received = 0
  // 받은 바이트 수를 세기 위해 한 번 거친다 (속도 보고용)
  const counted = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        received += chunk.length
        controller.enqueue(chunk)
      }
    })
  )
  const bytes = await readImageStream(counted, { onProgress, signal })
  const t2 = performance.now()
  const type = (buildOpts.imageFormat ?? 'png') === 'webp' ? 'image/webp' : 'image/png'
  return {
    image: new Blob([bytes as BlobPart], { type }),
    payload,
    // 스트리밍은 그리는 동안 받으므로 "서버 시간"에 단계 수신까지 포함한다
    stats: { sentBytes: body.length, receivedBytes: received, waitMs: t1 - t0 + (t2 - t1), downloadMs: 0 }
  }
}

/** 바이브 인코딩 (1회 2 Anlas). 인코딩된 바이브를 base64로 돌려준다. */
export async function encodeVibe(
  token: string,
  imageBase64: string,
  informationExtracted: number,
  model: string,
  signal?: AbortSignal
): Promise<string> {
  const res = await fetch(ENDPOINTS.encodeVibe, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify({ image: imageBase64, information_extracted: informationExtracted, model }),
    signal
  })
  if (!res.ok) await fail('바이브 인코딩 실패', res)
  const bytes = new Uint8Array(await res.arrayBuffer())
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(bin)
}

/** JSZip은 zip 응답(스트리밍을 끈 생성·디렉터 툴·업스케일)에만 쓰니 그때 읽는다 — 첫 화면 번들에 넣지 않는다 */
function loadZip(): Promise<typeof JSZip> {
  return import('jszip').then((m) => m.default)
}

async function lastZipImage(Zip: typeof JSZip, res: Response, pick?: RegExp): Promise<Blob> {
  const zip = await Zip.loadAsync(await res.arrayBuffer())
  const names = Object.keys(zip.files)
  const entry = pick ? names.find((n) => pick.test(n)) : names[names.length - 1]
  if (!entry) throw new Error('응답 zip에 이미지가 없습니다')
  const bytes = await zip.file(entry)!.async('uint8array')
  return new Blob([bytes as BlobPart], { type: 'image/png' })
}

export type DirectorMethod =
  | 'bg-removal'
  | 'lineart'
  | 'sketch'
  | 'colorize'
  | 'emotion'
  | 'declutter'
  | 'declutter-keep-bubbles'

/** 디렉터 툴 (augment-image). colorize/emotion만 prompt·defry를 보낸다. zip의 마지막 항목이 결과 */
export async function augmentImage(
  token: string,
  opts: {
    method: DirectorMethod
    imageBase64: string
    width: number
    height: number
    prompt?: string
    defry?: number
  },
  signal?: AbortSignal
): Promise<Blob> {
  const body: Record<string, unknown> = {
    req_type: opts.method,
    image: opts.imageBase64,
    width: opts.width,
    height: opts.height
  }
  if (opts.prompt !== undefined) body.prompt = opts.prompt
  if (opts.defry !== undefined) body.defry = opts.defry
  const Zip = await loadZip()
  const res = await fetch(ENDPOINTS.augmentImage, {
    method: 'POST',
    headers: headers(token),
    body: JSON.stringify(body),
    signal
  })
  if (!res.ok) await fail('디렉터 툴 실패', res)
  return lastZipImage(Zip, res)
}

export const UPSCALE_MODEL = 'nai-diffusion-5-curated'

/** V5 Curated 2x 업스케일 (고정 1 Anlas). multipart: image 파트 + request(JSON) 파트 */
export async function upscaleImage(token: string, image: Blob, signal?: AbortSignal): Promise<Blob> {
  const body = new FormData()
  body.append('image', image)
  body.append(
    'request',
    new Blob([JSON.stringify({ image: 'image', model: UPSCALE_MODEL, declared_blur_sigma: 0 })], {
      type: 'application/json'
    })
  )
  const Zip = await loadZip()
  const res = await fetch(ENDPOINTS.upscale, {
    method: 'POST',
    headers: headers(token, false),
    body,
    signal
  })
  if (!res.ok) await fail('업스케일 실패', res)
  return lastZipImage(Zip, res, /^image.*\.png$/i)
}
