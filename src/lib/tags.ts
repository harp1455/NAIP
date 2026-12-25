/** 단부루 / e621 태그 자동완성 — 검색은 tags.worker.ts 가 한다 (public/tags/*.tsv 를 처음 쓸 때 읽음) */
export type TagSource = 'danbooru' | 'e621'
export type TagSourceSetting = 'both' | TagSource | 'off'

/** g 일반, a 작가, c 캐릭터, s 작품, m 메타, p 종(e621), l 설정(e621) */
export type TagCategory = 'g' | 'a' | 'c' | 's' | 'm' | 'p' | 'l'

export interface TagHit {
  tag: string
  category: TagCategory
  /** 해당 사이트의 게시물 수 */
  counts: Partial<Record<TagSource, number>>
  /** 0 완전 일치, 1 앞부분 일치, 2 단어 시작 일치, 3 포함, 4 한국어 키워드 일치 */
  tier: number
  /** 한국어 키워드로 찾았을 때 그 키워드 */
  keyword?: string
  /** 내가 자동완성에서 고른 횟수 (자주 쓴 태그로 끌어올린 경우) */
  used?: number
}

/** 한동안 자동완성을 쓰지 않으면 워커를 내려 태그 표 메모리(수십 MB)를 돌려준다 (토큰 워커와 같이) */
export const TAG_WORKER_IDLE_MS = 5 * 60 * 1000

interface TagQuery {
  id: number
  base: string
  query: string
  setting: TagSourceSetting
  opts: { limit?: number; artistOnly?: boolean }
}

let worker: Worker | null = null
let idle: ReturnType<typeof setTimeout> | undefined
let nextId = 1
const pending = new Map<number, (hits: TagHit[]) => void>()
/** 워커가 지금 계산하는 검색 */
let running: number | null = null
/** 그동안 들어온 가장 새 검색 — 지난 검색은 워커에 보내지 않고 빈 결과로 끝낸다 (화면도 버리는 결과) */
let waiting: TagQuery | null = null

function tagWorker(): Worker {
  if (worker) return worker
  const created = new Worker(new URL('./tags.worker.ts', import.meta.url), { type: 'module' })
  created.onmessage = (e: MessageEvent<{ id: number; hits?: TagHit[] }>) => {
    pending.get(e.data.id)?.(e.data.hits ?? [])
    pending.delete(e.data.id)
    if (e.data.id === running) running = null
    sendNext()
  }
  created.onerror = () => {
    for (const resolve of pending.values()) resolve([])
    pending.clear()
    running = null
    waiting = null
    if (worker === created) worker = null
  }
  worker = created
  return created
}

/** 쉬고 있으면 기다리는 검색을 보내고, 할 일이 없으면 한동안 뒤에 워커를 내린다 */
function sendNext(): void {
  if (running !== null) return
  clearTimeout(idle)
  if (!waiting) {
    idle = setTimeout(() => {
      if (running !== null || waiting) return
      worker?.terminate()
      worker = null
    }, TAG_WORKER_IDLE_MS)
    return
  }
  const next = waiting
  waiting = null
  running = next.id
  try {
    tagWorker().postMessage(next)
  } catch {
    running = null
    pending.get(next.id)?.([])
    pending.delete(next.id)
  }
}

/**
 * 정확도 순 검색: 완전 일치 → 앞부분 일치 → 단어 시작 일치 → 포함 → 한국어 키워드,
 * 같은 단계 안에서는 게시물 수가 많은 순. 두 사이트에 다 있는 태그는 하나로 합친다.
 */
export function searchTags(
  query: string,
  setting: TagSourceSetting,
  opts: { limit?: number; artistOnly?: boolean } = {}
): Promise<TagHit[]> {
  if (setting === 'off' || !query.trim()) return Promise.resolve([])
  return new Promise((resolve) => {
    const id = nextId++
    pending.set(id, resolve)
    if (waiting) {
      pending.get(waiting.id)?.([])
      pending.delete(waiting.id)
    }
    waiting = { id, base: new URL('./tags/', document.baseURI).href, query, setting, opts }
    sendNext()
  })
}

export function formatCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`
  return String(n)
}
