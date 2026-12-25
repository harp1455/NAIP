import { create } from 'zustand'
import { downloadUpdate, githubGet, openUpdate } from '../lib/native'
import { workBusyNow } from '../lib/workAwake'
import { useSettings } from './settings'

export interface UpdateInfo {
  build: number
  title: string
  notes: string
  /** 공개 저장소용 직접 다운로드 주소 */
  downloadUrl: string
  /** 비공개 저장소용 API 주소 (토큰 + octet-stream) */
  assetApiUrl: string
  size: number
  pageUrl: string
  /** 자산의 SHA-256 (GitHub digest "sha256:…") — 받은 파일이 같아야 설치한다. 릴리스가 주지 않으면 null (확인 못 함) */
  sha256: string | null
}

/**
 * older: 최신 릴리스가 번호는 크지만 이 앱보다 옛 버전 — 업데이트로 띄우지 않고 경고만
 * ready: 다 받았지만 설치 화면을 띄우지 않았다 (그 사이 앱을 벗어났거나 생성·올리기가 시작됨) — 다시 누르면 받은 파일로 바로 설치
 */
type Status = 'idle' | 'checking' | 'latest' | 'available' | 'older' | 'downloading' | 'ready' | 'error'

interface UpdateState {
  status: Status
  info: UpdateInfo | null
  error: string | null
  /** 0~1, 크기를 모르면 null */
  progress: number | null
  /** 이번 실행에서 배너를 닫았는지 */
  dismissed: boolean
  check: (silent?: boolean) => Promise<void>
  install: () => Promise<void>
  dismiss: () => void
}

/** 이 앱의 빌드 번호 (CI 빌드만 0보다 크다) */
export const CURRENT_BUILD = __BUILD__

interface ReleaseJson {
  tag_name?: string
  name?: string
  body?: string
  html_url?: string
  assets?: { name: string; size: number; url: string; browser_download_url: string; digest?: string | null }[]
}

/** 최신 릴리스(tag: build-번호)를 읽어 이 앱보다 새 빌드인지 판단한다 */
export function parseRelease(json: ReleaseJson): UpdateInfo | null {
  const build = Number(/^build-(\d+)$/.exec(json.tag_name ?? '')?.[1])
  const apk = json.assets?.find((a) => a.name.endsWith('.apk'))
  if (!Number.isFinite(build) || !apk) return null
  return {
    build,
    title: json.name ?? `build ${build}`,
    notes: (json.body ?? '').trim(),
    downloadUrl: apk.browser_download_url,
    assetApiUrl: apk.url,
    size: apk.size,
    pageUrl: json.html_url ?? '',
    sha256: /^sha256:([0-9a-f]{64})$/i.exec(apk.digest ?? '')?.[1]?.toLowerCase() ?? null
  }
}

/**
 * 저장소 이름이 바뀌었거나 옮겨졌으면 GitHub이 새 주소로 보내 주고(301), 받은 릴리스의 주소에 새 이름이 있다.
 * 설정의 이름과 다르면 새 이름 (같은 저장소다 — GitHub이 저장소 번호로 보낸다). 같거나 알아볼 수 없으면 null
 */
export function movedRepo(htmlUrl: string | undefined, repo: string): string | null {
  const now = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases(?:\/|$)/.exec(htmlUrl ?? '')?.[1]
  return now && now.toLowerCase() !== repo.toLowerCase() ? now : null
}

/** 네이티브 거절 코드(NaipNativePlugin httpGet·downloadUpdate·openUpdate) → 한국어. 모르는 코드면 원래 메시지 */
const UPDATE_TEXT: Record<string, string> = {
  NETWORK: '네트워크 연결이 끊겼습니다 — 연결을 확인하고 다시 시도해 주세요',
  TIMEOUT: '응답이 없어 시간이 다 됐습니다 — 다시 시도해 주세요',
  INCOMPLETE: '내려받다 끊겼습니다 — 다시 누르면 받던 데서 이어 받습니다',
  // 받는 사이 앱을 벗어나면 휴대폰이 앱을 멈춰 연결이 끊긴다 (받은 만큼은 남겨 둔다)
  LEFT_APP: '앱을 벗어난 사이 내려받기가 끊겼습니다 — 다시 누르면 받던 데서 이어 받습니다',
  DIGEST_MISMATCH: '받은 파일이 릴리스의 파일과 다릅니다 (SHA-256) — 설치하지 않았습니다',
  NOT_NAIP: '받은 파일이 NAIP 앱이 아닙니다 — 설치하지 않았습니다',
  NO_SPACE: '저장 공간이 부족해 내려받지 못했습니다',
  CACHE_DIR: '내려받을 곳을 만들지 못했습니다',
  UPDATE_FAILED: '설치 화면을 열지 못했습니다'
}

export function updateErrorText(e: unknown): string {
  const err = e as { code?: string; message?: string }
  if (err?.code === 'DOWNLOAD_HTTP') {
    const status = /\((\d{3})\)/.exec(err.message ?? '')?.[1]
    return `내려받기 응답 오류${status ? ` (${status})` : ''}`
  }
  return (err?.code ? UPDATE_TEXT[err.code] : undefined) ?? err?.message ?? String(e)
}

/** "1.2.3" 비교: a<b면 음수, 같으면 0, a>b면 양수 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/**
 * 이 앱에 견준 릴리스: newer 업데이트, older 번호만 크고 버전은 옛것(기능이 빠진 브랜치에서 올린 빌드 —
 * 깔면 저장소를 열지 못할 수 있어 업데이트로 띄우지 않는다), same 최신. 제목에 버전이 없으면 번호로만 본다
 */
export function releaseKind(
  info: Pick<UpdateInfo, 'build' | 'title'>,
  current: { build: number; version: string } = { build: CURRENT_BUILD, version: __APP_VERSION__ }
): 'newer' | 'older' | 'same' {
  if (info.build <= current.build) return 'same'
  const version = /\bNAIP\s+v?(\d+\.\d+\.\d+)\b/.exec(info.title)?.[1]
  return version && compareVersions(version, current.version) < 0 ? 'older' : 'newer'
}

export const useUpdate = create<UpdateState>()((set, get) => ({
  status: 'idle',
  info: null,
  error: null,
  progress: null,
  dismissed: false,
  dismiss: () => set({ dismissed: true }),
  check: async (silent = false) => {
    const busy = get().status
    if (busy === 'checking' || busy === 'downloading') return
    const { updateRepo, githubToken } = useSettings.getState()
    const repo = updateRepo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/+$/, '')
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
      if (!silent) set({ status: 'error', error: '저장소는 "소유자/이름" 형식으로 적어 주세요' })
      return
    }
    if (!silent) set({ status: 'checking', error: null })
    try {
      const res = await githubGet(`https://api.github.com/repos/${repo}/releases/latest`, githubToken || undefined)
      if (res.status === 401) throw new Error('GitHub 토큰이 올바르지 않거나 만료됐습니다')
      if (res.status === 404) {
        throw new Error(
          githubToken
            ? '릴리스를 찾지 못했습니다. 저장소 이름과 토큰의 권한(Contents 읽기)을 확인해 주세요'
            : '릴리스를 찾지 못했습니다. 저장소가 비공개라면 아래에 GitHub 토큰을 넣어 주세요'
        )
      }
      if (res.status === 403 || res.status === 429) throw new Error('GitHub 요청 한도를 넘었습니다. 잠시 뒤 다시 시도해 주세요')
      // GitHub API 밖으로 보내는 리다이렉트는 따라가지 않는다 (NaipNativePlugin.httpGet)
      if (res.status >= 300 && res.status < 400) throw new Error(`저장소가 옮겨진 것 같습니다 — 아래 저장소 이름을 확인해 주세요 (${res.status})`)
      if (res.status !== 200) throw new Error(`GitHub 응답 오류 (${res.status})`)
      const json = JSON.parse(res.body) as ReleaseJson
      const info = parseRelease(json)
      if (!info) throw new Error('최신 릴리스에 APK가 없습니다')
      const moved = movedRepo(json.html_url, repo)
      if (moved) useSettings.getState().patch({ updateRepo: moved })
      const kind = releaseKind(info)
      set({ info, status: kind === 'newer' ? 'available' : kind === 'older' ? 'older' : 'latest', error: null })
    } catch (e) {
      // 자동 확인은 조용히 실패한다 (오프라인 등) — 직접 눌렀을 때만 알린다
      if (!silent) set({ status: 'error', error: updateErrorText(e) })
    }
  },
  install: async () => {
    const { info, status } = get()
    if (!info || status === 'downloading' || releaseKind(info) !== 'newer') return
    const token = useSettings.getState().githubToken || undefined
    set({ status: 'downloading', progress: 0, error: null })
    try {
      const saved = await downloadUpdate(
        // 토큰이 있으면(비공개 저장소) API 주소로, 없으면 공개 다운로드 주소로 받는다
        token ? info.assetApiUrl : info.downloadUrl,
        token,
        (received, total) => set({ progress: total > 0 ? received / total : info.size ? received / info.size : null }),
        info.pageUrl || info.downloadUrl,
        info.sha256
      )
      // 웹: 다운로드 주소를 브라우저로 열었다
      if (!saved) {
        set({ status: 'available', progress: null })
        return
      }
      // 받는 사이 생성·R2 올리기·내보내기가 시작됐으면 설치 화면을 띄우지 않는다 (설치하면 앱이 다시 시작돼 그 일이 끊긴다).
      // 받아 둔 채로 두고, 끝난 뒤 "설치"를 누르면 받은 파일로 바로 연다
      if (workBusyNow()) {
        set({ status: 'ready', progress: null })
        return
      }
      const launched = await openUpdate()
      // 설치 화면이 떴다. 설치를 취소하고 돌아와도 다시 누를 수 있게 둔다 (받은 파일은 다시 받지 않는다).
      // 받는 사이 앱을 벗어났으면 설치 화면을 띄우지 못했다 — "설치"를 누르면 받은 파일로 바로 연다
      set({ status: launched ? 'available' : 'ready', progress: null })
    } catch (e) {
      set({ status: 'error', progress: null, error: `업데이트 실패: ${updateErrorText(e)}` })
    }
  }
}))
