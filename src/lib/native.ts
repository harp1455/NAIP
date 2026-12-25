import { Capacitor, registerPlugin, type Plugin } from '@capacitor/core'
import { blobToBase64 } from './image'
import { setJobHeld, whenJobAllowed } from './jobHold'
import { sleep } from './util'

/** android/app/src/main/java/.../NaipNativePlugin.java 와 짝 */
interface NaipNativePlugin extends Plugin {
  httpGet(opts: { url: string; token?: string }): Promise<{ status: number; body: string }>
  /** 외부 저장소(R2) 요청 — 헤더는 받은 그대로 보내고(서명은 JS에서), 응답 본문은 글자(최대 2MB) */
  httpRequest(opts: {
    method: string
    url: string
    headers: Record<string, string>
    bodyBase64?: string
    timeoutMs?: number
  }): Promise<{ status: number; headers: Record<string, string>; body: string }>
  /** 받아서 확인해 둔다 (끊기면 다음에 받던 데서 잇는다). sha256: 릴리스 자산의 digest — 주면 받은 파일이 같아야 한다 */
  downloadUpdate(opts: { url: string; token?: string; sha256?: string }): Promise<void>
  /** 받아 둔 업데이트의 설치 화면. launched=false: 앱이 뒤에 있어 알림으로 넘김 */
  openUpdate(): Promise<{ launched?: boolean }>
  notificationStatus(): Promise<{ state: NotifyState }>
  /** 물어볼 수 있으면 묻고, 물을 수 없으면(denied) openSettings일 때 앱 알림 설정 화면을 연다 */
  requestNotifications(opts: { openSettings?: boolean }): Promise<{ state: NotifyState }>
  saveToGallery(opts: {
    base64: string
    fileName: string
    mimeType: string
    folder?: string
    /** ── Phase 5: "a/b" 여러 단계 하위 폴더 (folder 대신) + 이 앱이 만든 같은 파일 덮어쓰기 */
    path?: string
    overwrite?: boolean
  }): Promise<{ uri: string } & Partial<NativeSaved>>
  // ── Phase 5: 내보내기 목록 파일(Download/NAIP/…)과 이미 저장한 파일 목록
  saveTextFile(opts: { text: string; fileName: string; mimeType: string; path?: string; overwrite?: boolean }): Promise<NativeSaved>
  listSaved(opts: { path?: string }): Promise<{ paths: string[] }>
  /** 이 앱이 Pictures/NAIP 아래에 저장한 파일 하나를 지운다 (이 앱 것이 아니면 deleted: false) */
  deleteSaved(opts: { path: string }): Promise<{ deleted: boolean }>
  setKeepAwake(opts: { on: boolean }): Promise<void>
  readClipboard(): Promise<{ text: string }>
  delay(opts: { ms: number }): Promise<void>
  copyImage(opts: { base64: string; mimeType: string }): Promise<void>
  haptic(): Promise<void>
  copyText(opts: { text: string; label?: string }): Promise<void>
  startJob(opts: { text: string }): Promise<void>
  updateJob(opts: { text: string; done: number; total: number }): Promise<void>
  stopJob(opts: { text?: string; vibrate: boolean }): Promise<void>
}

/** granted: 알림이 보인다 · prompt: 물어볼 수 있다 · denied: 앱 알림 설정에서만 켤 수 있다 */
export type NotifyState = 'granted' | 'prompt' | 'denied'

const NaipNative = registerPlugin<NaipNativePlugin>('NaipNative')
export const isNative = Capacitor.isNativePlatform()

/** 밖으로 내보낼 파일 이름의 확장자 — 내용 형식과 맞춘다 (분류로 가져온 JPEG은 jpg) */
export function imageExt(mime: string): 'png' | 'webp' | 'jpg' {
  return mime === 'image/webp' ? 'webp' : mime === 'image/jpeg' ? 'jpg' : 'png'
}

/**
 * 네이티브 거절 코드(NaipNativePlugin·NaipStoragePlugin의 call.reject code) → 한국어. 원래 메시지(영어·기기 언어)는
 * 화면에 내지 않고 detail에만 남긴다. 코드가 없거나 모르는 코드면 그대로 둔다
 */
const NATIVE_TEXT: Record<string, string> = {
  NO_SPACE: '기기 저장 공간이 부족합니다',
  SAVE_FAILED: '기기 저장소에 쓰지 못했습니다',
  MISSING_ORIGINAL: '원본 파일이 없습니다',
  COPY_FAILED: '클립보드에 복사하지 못했습니다',
  CLIPBOARD: '클립보드를 쓸 수 없습니다',
  SHARE_FAILED: '공유할 파일을 준비하지 못했습니다',
  LIST_FAILED: '저장한 파일 목록을 읽지 못했습니다'
}

export function nativeError(e: unknown): Error {
  const err = e as { code?: string; message?: string }
  const text = err?.code ? NATIVE_TEXT[err.code] : undefined
  if (!text) return e instanceof Error ? e : new Error(String(err?.message ?? e))
  return Object.assign(new Error(text), { code: err.code, detail: err.message ?? '' })
}

export function fileNameFor(id: number, seed: number, mime: string): string {
  const d = new Date(id)
  const p = (n: number, l = 2): string => String(n).padStart(l, '0')
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`
  return `NAIP_${stamp}_${seed}.${imageExt(mime)}`
}

/**
 * 파일·폴더 이름에 쓸 수 없는 문자를 걷어 낸다. 길이는 80글자이면서 UTF-8 200바이트까지 (글자를 반으로 쪼개지 않는다) —
 * 한글은 한 글자가 3바이트라 80자면 240바이트가 되고, 뒤에 붙는 _번호·확장자와 대기 중 파일의 ".pending-…-"까지 더하면
 * 안드로이드 파일 이름 한도(255바이트)를 넘어 저장이 실패한다. 바이트 한도는 내보내기(EXPORT_NAME_BYTES)와 같다
 */
export function cleanFileName(name: string): string {
  const s = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^[.\s]+|[.\s]+$/g, '')
  return utf8Prefix(s, EXPORT_NAME_BYTES, 80).replace(/^[.\s]+|[.\s]+$/g, '')
}

/** 히스토리 그림을 갤러리에 저장한 결과 — 같은 이름이 있으면 기기(MediaStore)가 "이름 (1).png"처럼 바꾼다 */
export interface GallerySaved {
  /** 실제로 붙은 파일 이름 */
  name: string
  /** Pictures/NAIP 아래의 실제 경로 */
  path: string
  /** 바란 이름과 다르게 저장됐다 */
  renamed: boolean
}

/** 네이티브가 돌려준 실제 이름·경로 (없으면 바란 이름으로 본다) */
export function gallerySaved(r: { name?: unknown; path?: unknown } | null | undefined, fileName: string, folder: string): GallerySaved {
  const name = typeof r?.name === 'string' && r.name ? r.name : fileName
  const path = typeof r?.path === 'string' && r.path ? r.path : `${folder ? `${folder}/` : ''}${name}`
  return { name, path, renamed: name !== fileName }
}

/** 갤러리(Pictures/NAIP)에 저장하고 실제 이름·경로를 돌려준다. 웹에서는 다운로드로 대체 (null) */
export async function saveToGallery(blob: Blob, fileName: string, folder?: string): Promise<GallerySaved | null> {
  if (isNative) {
    const sub = folder ? cleanFileName(folder) : ''
    const base64 = await blobToBase64(blob)
    const r = await NaipNative.saveToGallery({
      base64,
      fileName,
      mimeType: blob.type || 'image/png',
      ...(sub ? { folder: sub } : {})
    }).catch((e: unknown) => {
      throw nativeError(e)
    })
    return gallerySaved(r, fileName, sub)
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
  return null
}

export async function shareImage(blob: Blob, fileName: string): Promise<void> {
  if (isNative) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const res = await Filesystem.writeFile({
      path: `share/${fileName}`,
      data: await blobToBase64(blob),
      directory: Directory.Cache,
      recursive: true
    })
    await Share.share({ files: [res.uri] })
    return
  }
  const file = new File([blob], fileName, { type: blob.type })
  if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] })
  else await saveToGallery(blob, fileName)
}

/** 화면을 켜 두기를 바라는 일 (생성·저장소 옮기기·R2 올리기·내보내기·백업) — 하나라도 남아 있으면 켜 둔다 */
const awake = new Set<string>()

/** 화면 꺼짐 막기. 일마다 key를 달리 준다 — 생성이 끝나 끄더라도 아직 도는 올리기의 화면은 켜 둔 채로 */
export function setKeepAwake(on: boolean, key = 'generation'): void {
  const before = awake.size > 0
  if (on) awake.add(key)
  else awake.delete(key)
  const after = awake.size > 0
  if (isNative && before !== after) void NaipNative.setKeepAwake({ on: after }).catch(() => {})
}

/** 시험용: 지금 화면을 켜 두기를 바라는 일 */
export function keepAwakeKeys(): string[] {
  return [...awake]
}

let holdWired = false
/**
 * 네이티브의 "멈춤"(jobHold)을 받는다 — 생성 서비스 없이 뒤에 있는 동안 생성이 새 요청을 보내지 않게 (lib/jobHold.ts).
 * 앱 화면이 다시 보이면 풀어 둔다: "이어서" 이벤트를 놓쳐도 앱을 연 채로 멈춰 있지 않게
 */
function wireHold(): void {
  if (holdWired || !isNative) return
  holdWired = true
  void NaipNative.addListener('jobHold', (e: { held?: boolean }) => setJobHeld(e?.held === true)).catch(() => {
    holdWired = false
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setJobHeld(false)
  })
}

/**
 * 백그라운드 생성용 포그라운드 서비스 + 진행 알림 (웹에서는 아무것도 하지 않음).
 * 서비스가 언제 뜨고 내리는지는 네이티브(GenerationJob.java)가 정한다 — 띄우지 못하면(앱이 이미 뒤에 있음 등) 앱을 연 동안은
 * 그대로 이어지고, 뒤로 가면 멈췄다가(알림으로 알림) 앱을 열 때 다시 띄운다. 운영체제가 끝까지 이어 가 주는 것은 아니다
 */
export const job = {
  start(text: string): void {
    setJobHeld(false)
    if (!isNative) return
    wireHold()
    askNotificationsOnce()
    void NaipNative.startJob({ text }).catch(() => {})
  },
  update(text: string, done: number, total: number): void {
    if (isNative) void NaipNative.updateJob({ text, done, total }).catch(() => {})
  },
  /** text를 주면 앱이 뒤에 있을 때 완료 알림을 남긴다 */
  stop(text: string | undefined, vibrate: boolean): void {
    setJobHeld(false)
    if (isNative) void NaipNative.stopJob({ ...(text ? { text } : {}), vibrate }).catch(() => {})
    else if (vibrate) navigator.vibrate?.(200)
  },
  /**
   * 다음 요청을 보내기 전에 — 서비스 없이 뒤에 있어 멈춘 동안(시간 한도 등)은 앱을 열 때까지 기다린다. 중지하면 AbortError.
   * 멈추지 않았으면 바로 끝난다 (웹은 늘 그렇다)
   */
  ready(signal?: AbortSignal): Promise<void> {
    return whenJobAllowed(signal)
  }
}

const NOTIFY_ASKED = 'naip.notifyAsked'

/**
 * 첫 백그라운드 생성 때 한 번만 알림 권한을 묻는다 (진행 알림·"중지" 단추·멈춤 알림이 보이게). 그 뒤로는 묻지 않는다 —
 * 꺼져 있으면 설정 → 대량 생성에 알림 줄이 나와 거기서 켠다 (components/NotifyRow.tsx)
 */
function askNotificationsOnce(): void {
  try {
    if (localStorage.getItem(NOTIFY_ASKED)) return
    localStorage.setItem(NOTIFY_ASKED, '1')
  } catch {
    return
  }
  void NaipNative.requestNotifications({ openSettings: false }).catch(() => {})
}

/** 알림 권한 상태 (웹은 늘 granted — 알림을 쓰지 않는다) */
export async function notificationStatus(): Promise<NotifyState> {
  if (!isNative) return 'granted'
  return (await NaipNative.notificationStatus()).state
}

/** 알림 켜기 — 물어볼 수 있으면 묻고, 아니면(openSettings) 앱 알림 설정 화면을 연다. 그 뒤 상태 */
export async function requestNotifications(openSettings: boolean): Promise<NotifyState> {
  if (!isNative) return 'granted'
  return (await NaipNative.requestNotifications({ openSettings })).state
}

/** 클립보드의 텍스트. 웹뷰는 clipboard-read 권한이 없어 네이티브로 읽는다 */
export async function readClipboard(): Promise<string> {
  if (isNative) return (await NaipNative.readClipboard()).text
  return navigator.clipboard.readText()
}

/** GitHub API GET — 네이티브에서는 CORS와 무관하게 플러그인으로 요청한다 */
export async function githubGet(url: string, token?: string): Promise<{ status: number; body: string }> {
  if (isNative) return NaipNative.httpGet({ url, ...(token ? { token } : {}) })
  const res = await fetch(url, {
    headers: {
      Accept: 'application/vnd.github+json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  })
  return { status: res.status, body: await res.text() }
}

/** 외부 저장소(R2) 요청 — 네이티브에서만 (웹뷰 CORS와 무관). 연결이 안 되면 reject(code: 예외 종류) */
export function nativeHttpRequest(opts: {
  method: string
  url: string
  headers: Record<string, string>
  bodyBase64?: string
  timeoutMs?: number
}): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return NaipNative.httpRequest(opts)
}

/**
 * APK를 내려받아 확인해 둔다 — 설치 화면은 openUpdate (그 사이 시작된 생성·올리기를 끊지 않게 따로 띄운다).
 * sha256을 주면 받은 파일이 같아야 한다. 받다 끊기면 받은 만큼 남겨 두어 다시 부르면 받던 데서 잇고, 이미 받아 둔 같은
 * 파일이면 바로 끝난다. 웹에서는 다운로드 주소를 열고 false (받아 둔 것이 없다)
 */
export async function downloadUpdate(
  url: string,
  token: string | undefined,
  onProgress: (received: number, total: number) => void,
  fallbackUrl: string,
  sha256?: string | null
): Promise<boolean> {
  if (!isNative) {
    window.open(fallbackUrl, '_blank')
    return false
  }
  const handle = await NaipNative.addListener('updateProgress', (p: { received: number; total: number }) =>
    onProgress(p.received, p.total)
  )
  try {
    await NaipNative.downloadUpdate({ url, ...(token ? { token } : {}), ...(sha256 ? { sha256 } : {}) })
    return true
  } finally {
    void handle.remove()
  }
}

/** 받아 둔 업데이트의 설치 화면을 띄운다. false: 앱이 뒤에 있어 띄우지 못했다 ("업데이트 준비됨" 알림 — 앱에서 다시 누르면 바로 설치) */
export async function openUpdate(): Promise<boolean> {
  const r = await NaipNative.openUpdate()
  return r?.launched !== false
}

/**
 * ms 만큼 기다린다. 앱이 화면에 없을 때 웹뷰는 JS 타이머를 크게 늦추기 때문에(몇 초~1분 단위),
 * 휴대폰에서는 네이티브 타이머로 기다려 백그라운드 생성의 장 사이 간격이 늘어지지 않게 한다.
 */
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  // 생성의 장 사이·재시도 간격 — 다 기다린 뒤 멈춤(서비스 없이 뒤에 있음)이면 앱을 열 때까지 더 기다린다 (job.ready)
  return delay(ms, signal).then(() => whenJobAllowed(signal))
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (!isNative) return sleep(ms, signal)
  return new Promise((resolve, reject) => {
    const aborted = (): void => reject(new DOMException('Aborted', 'AbortError'))
    if (signal?.aborted) return aborted()
    signal?.addEventListener('abort', aborted, { once: true })
    NaipNative.delay({ ms }).then(
      () => {
        signal?.removeEventListener('abort', aborted)
        resolve()
      },
      // 플러그인 호출이 실패하면 JS 타이머로 기다린다
      () => {
        signal?.removeEventListener('abort', aborted)
        sleep(ms, signal).then(resolve, reject)
      }
    )
  })
}

/**
 * 이미지를 클립보드에 복사한다. 휴대폰에서는 앱 캐시에 파일을 만들고 그 주소(content://)를
 * 클립보드에 올린다 — 메신저 입력창이나 키보드의 클립보드에서 붙여 넣을 수 있다.
 */
export async function copyImageToClipboard(blob: Blob): Promise<void> {
  if (isNative) {
    const base64 = await blobToBase64(blob)
    await NaipNative.copyImage({ base64, mimeType: blob.type || 'image/png' }).catch((e: unknown) => {
      throw nativeError(e)
    })
    return
  }
  // 브라우저 클립보드는 PNG만 받는다
  const png = blob.type === 'image/png' ? blob : await toPng(blob)
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
}

async function toPng(blob: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(blob)
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 변환 실패'))), 'image/png')
  )
}

/** 꾹 눌렀을 때의 짧은 진동 */
export function haptic(): void {
  if (isNative) void NaipNative.haptic().catch(() => {})
  else navigator.vibrate?.(15)
}

/** 여러 장을 한 번에 공유 (공유 창에서 앱을 고른다) */
export async function shareImages(files: { blob: Blob; fileName: string }[]): Promise<void> {
  if (files.length === 1) return shareImage(files[0].blob, files[0].fileName)
  if (isNative) {
    const { Filesystem, Directory } = await import('@capacitor/filesystem')
    const { Share } = await import('@capacitor/share')
    const uris: string[] = []
    for (const f of files) {
      const res = await Filesystem.writeFile({
        path: `share/${f.fileName}`,
        data: await blobToBase64(f.blob),
        directory: Directory.Cache,
        recursive: true
      })
      uris.push(res.uri)
    }
    await Share.share({ files: uris })
    return
  }
  const list = files.map((f) => new File([f.blob], f.fileName, { type: f.blob.type }))
  if (navigator.canShare?.({ files: list })) await navigator.share({ files: list })
  else throw new Error('이 브라우저는 여러 장 공유를 지원하지 않습니다')
}

/** 진행 알림의 "중지" 단추를 눌렀을 때 */
export function onStopRequested(handler: () => void): () => void {
  if (!isNative) return () => {}
  const handle = NaipNative.addListener('stopRequested', handler)
  return () => void handle.then((h) => h.remove())
}

/** 글자를 클립보드에 복사 */
export async function copyText(text: string, label = 'NAIP'): Promise<void> {
  if (isNative) await NaipNative.copyText({ text, label })
  else await navigator.clipboard.writeText(text)
}

// ── Phase 5: 에셋 내보내기 — 여러 단계 하위 폴더(Pictures/NAIP/a/b)·덮어쓰기·목록 파일(Download/NAIP/…) ──────

/** 네이티브 저장 결과 — path는 Pictures/NAIP(또는 Download/NAIP) 아래의 실제 경로 */
export interface NativeSaved {
  uri: string
  name: string
  path: string
  /** 이 앱이 만든 같은 파일을 새로 썼다 */
  overwritten: boolean
  /** 같은 이름(이 앱 것이 아닌 파일)이 있어 기기가 이름을 바꿨다 ("이름 (1).png") */
  renamed: boolean
}

/** 덮어쓰기를 바랐지만 같은 이름의 파일이 다른 앱(또는 앱을 다시 설치하기 전) 것이라 덮어쓸 수 없음 */
export class OverwriteDeniedError extends Error {}

/**
 * 내보내기 이름 한 단계의 한도 (UTF-8 바이트) — project/template.ts sanitizeName의 기본 한도와 같아서
 * 계획한 이름은 여기서 잘리지 않는다. 안드로이드 파일 이름 한도 255바이트에서 확장자와 MediaStore가
 * 대기 중 파일에 붙이는 ".pending-…-" 몫을 남긴 값. NaipNativePlugin.java NAME_BYTES와 같아야 한다
 */
const EXPORT_NAME_BYTES = 200

/** 앞에서부터 UTF-8 maxBytes(와 maxChars 글자) 안에 드는 만큼 — 코드 포인트를 쪼개지 않는다 */
function utf8Prefix(s: string, maxBytes: number, maxChars = Infinity): string {
  let out = ''
  let bytes = 0
  let chars = 0
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    const b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
    if (bytes + b > maxBytes || chars >= maxChars) break
    out += ch
    bytes += b
    chars++
  }
  return out
}

const FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f]/g
const EDGES = /^[.\s]+|[.\s]+$/g

/** 내보내기 폴더 한 단계 — cleanFileName과 같은 글자 정리, 길이는 바이트 한도로 */
export function cleanExportSegment(name: string): string {
  const s = name.replace(FORBIDDEN, '_').replace(EDGES, '')
  return utf8Prefix(s, EXPORT_NAME_BYTES).replace(EDGES, '')
}

/**
 * 내보내기 파일 이름 — 너무 길면 확장자는 남기고 앞부분만 줄인다. (예전에는 확장자까지 80자에서 잘라
 * "…_01.p"가 되고, 기기가 확장자를 다시 붙인 이름이 바란 이름과 달라 덮어쓰기가 늘 실패했다)
 */
export function cleanExportFileName(name: string): string {
  const s = name.replace(FORBIDDEN, '_').replace(EDGES, '')
  const ext = /\.[A-Za-z0-9]{1,6}$/.exec(s)
  if (!ext || ext.index === 0) return utf8Prefix(s, EXPORT_NAME_BYTES).replace(EDGES, '')
  return `${utf8Prefix(s.slice(0, ext.index), EXPORT_NAME_BYTES).replace(EDGES, '')}${ext[0]}`
}

/** "a/b" 하위 폴더를 단계마다 정리 (빈 단계·..는 뺀다) */
export function cleanFolderPath(path: string): string {
  return path
    .split('/')
    .map(cleanExportSegment)
    .filter(Boolean)
    .join('/')
}

function nativeSaveError(e: unknown): Error {
  const err = e as { code?: string; message?: string }
  if (err?.code === 'OVERWRITE_DENIED') return new OverwriteDeniedError(err.message ?? 'overwrite denied')
  return nativeError(e)
}

/** 이미지를 Pictures/NAIP/폴더/이름 으로 (휴대폰 전용 — 웹은 내보내기에서 zip으로 받는다) */
export async function saveImageAt(blob: Blob, folderPath: string, fileName: string, overwrite = false): Promise<NativeSaved> {
  if (!isNative) throw new Error('휴대폰 앱에서만 저장할 수 있습니다')
  const path = cleanFolderPath(folderPath)
  const name = cleanExportFileName(fileName)
  try {
    const r = await NaipNative.saveToGallery({
      base64: await blobToBase64(blob),
      fileName: name,
      mimeType: blob.type || 'image/png',
      path,
      overwrite
    })
    return {
      uri: r.uri,
      name: r.name ?? name,
      path: r.path ?? `${path ? `${path}/` : ''}${name}`,
      overwritten: !!r.overwritten,
      renamed: !!r.renamed
    }
  } catch (e) {
    throw nativeSaveError(e)
  }
}

/** 글 파일을 Download/NAIP/폴더/이름 으로 (안드로이드는 사진 폴더에 글 파일을 넣지 못하게 한다) */
export async function saveTextAt(text: string, mimeType: string, folderPath: string, fileName: string, overwrite = false): Promise<NativeSaved> {
  if (!isNative) throw new Error('휴대폰 앱에서만 저장할 수 있습니다')
  try {
    return await NaipNative.saveTextFile({ text, fileName: cleanExportFileName(fileName), mimeType, path: cleanFolderPath(folderPath), overwrite })
  } catch (e) {
    throw nativeSaveError(e)
  }
}

/** 이 앱이 Pictures/NAIP 아래에 저장해 둔 파일 경로 (웹은 빈 목록) */
export async function listSavedImages(folderPath = ''): Promise<string[]> {
  if (!isNative) return []
  return (await NaipNative.listSaved({ path: cleanFolderPath(folderPath) })).paths
}

/** 이 앱이 Pictures/NAIP 아래에 저장한 파일 하나를 지운다 — path는 listSavedImages·저장 결과의 경로. 지웠으면 true (웹·남의 파일은 false) */
export async function deleteSavedImage(path: string): Promise<boolean> {
  if (!isNative) return false
  return !!(await NaipNative.deleteSaved({ path })).deleted
}
