import { useEffect, useRef, useState } from 'react'
import { processWildcards } from '../nai/fragments'
import { isV5Model } from '../nai/models'
import { removeComments } from '../nai/presets'
import { fragmentSource } from '../stores/fragments'

/** 한동안 안 쓰면 토큰 워커를 내려 사전 메모리를 돌려준다 */
const TOKEN_WORKER_IDLE_MS = 5 * 60 * 1000

/**
 * 토크나이저 워커로 세는 함수 — 처음 셀 때 워커를 만들고, 한동안 안 쓰면 내린다.
 * 워커 스크립트는 assets/ 아래에 있어서 사전 위치(dir)는 페이지 기준 주소로 넘긴다. 텍스트마다 센 값을 돌려준다
 */
function workerCounter(create: () => Worker, dir: string): (texts: string[]) => Promise<number[]> {
  let worker: Worker | null = null
  let idle: ReturnType<typeof setTimeout> | undefined
  let nextId = 1
  const pending = new Map<number, { resolve: (counts: number[]) => void; reject: (e: Error) => void }>()
  const get = (): Worker => {
    if (worker) return worker
    const created = create()
    created.onmessage = (e: MessageEvent<{ id: number; counts?: number[]; error?: string }>) => {
      const request = pending.get(e.data.id)
      if (!request) return
      pending.delete(e.data.id)
      if (e.data.counts) request.resolve(e.data.counts)
      else request.reject(new Error(e.data.error ?? 'tokenizer failed'))
    }
    created.onerror = (e) => {
      for (const request of pending.values()) request.reject(new Error(e.message || 'tokenizer failed'))
      pending.clear()
      if (worker === created) worker = null
    }
    worker = created
    return created
  }
  const sleep = (): void => {
    clearTimeout(idle)
    idle = setTimeout(() => {
      if (pending.size > 0) return sleep()
      worker?.terminate()
      worker = null
    }, TOKEN_WORKER_IDLE_MS)
  }
  return (texts) =>
    new Promise((resolve, reject) => {
      const w = get()
      sleep()
      const id = nextId++
      pending.set(id, { resolve, reject })
      w.postMessage({ id, base: new URL(dir, document.baseURI).href, texts })
    })
}

/** V5(Qwen) 토큰 수 — 텍스트마다 따로 센 값 */
const countQwen = workerCounter(() => new Worker(new URL('./qwen.worker.ts', import.meta.url), { type: 'module' }), './qwen35/')
/** V4·V4.5(T5) 토큰 수 — 텍스트마다 EOS(1)를 더해 센 값. 사전 읽기·표 만들기가 화면을 멈추지 않게 워커에서 센다 */
const countT5 = workerCounter(() => new Worker(new URL('./t5.worker.ts', import.meta.url), { type: 'module' }), './')

/** 텍스트마다 센 토큰 수와, 한도와 비교하는 합계 */
export interface TokenCounts {
  each: number[]
  total: number
}

/**
 * 토큰 수 — 프롬프트 칸의 표시와 생성 전 한도 경고가 같이 쓴다.
 * resolved가 아니면 주석 줄은 빼고 조각(<이름>)은 첫 줄로 치환해서 센다 (NAIS3와 같은 규칙. 순차 조각의 카운터는
 * 건드리지 않는다). resolved면 이미 보낼 문장이라 그대로 센다.
 * V4/V4.5는 T5, V5는 Qwen 토크나이저. 셀 수 없으면 null
 */
export async function countPromptTokens(model: string, texts: readonly string[], resolved = false): Promise<TokenCounts | null> {
  const source = resolved ? null : fragmentSource()
  const parts = texts.map((s) => (source ? processWildcards(removeComments(s), source, () => 0, true) : s))
  const each = parts.map(() => 0)
  const live = parts.map((text, i) => ({ text, i })).filter((x) => x.text.trim())
  if (live.length === 0) return { each, total: 0 }
  try {
    if (isV5Model(model)) {
      const counts = await countQwen(live.map((x) => x.text))
      live.forEach((x, k) => (each[x.i] = counts[k] ?? 0))
      return { each, total: counts.reduce((a, b) => a + b, 0) }
    }
    const counts = await countT5(live.map((x) => x.text))
    // T5는 텍스트마다 EOS(1)가 붙는데, 전체에서 한 번만 센다
    live.forEach((x, k) => (each[x.i] = (counts[k] ?? 1) - 1))
    return { each, total: each.reduce((a, b) => a + b, 1) }
  } catch {
    return null
  }
}

/** 셀 문장 — 모델과, 합계를 따로 낼 목록들 (예: 프롬프트, 네거티브) */
export interface TokenLists {
  model: string
  lists: readonly (readonly string[])[]
}

/**
 * 토큰 수를 세어 show로 넘기는 장치 (useDeferredTokenCounts). 같은 문장은 다시 세지 않고(세는 중이면 그 결과를 기다린다),
 * 늦게 끝난 옛 계산이 새 결과를 덮지 않는다. 목록마다 합계 하나, 셀 수 없으면 null
 */
export function latestTokenCounter(
  count: (model: string, texts: readonly string[]) => Promise<TokenCounts | null>,
  show: (counts: (number | null)[]) => void
): (made: TokenLists | null) => void {
  let want: string | null = null
  return (made) => {
    const key = made ? [made.model, ...made.lists.map((l) => l.join('\u0000'))].join('\u0001') : ''
    if (key === want) return
    want = key
    if (!made) return show([])
    void Promise.all(made.lists.map((texts) => count(made.model, texts))).then(
      (rs) => want === key && show(rs.map((r) => (r ? r.total : null))),
      () => want === key && show(made.lists.map(() => null))
    )
  }
}

/**
 * 토큰 수 표시 — deps가 바뀐 뒤 250ms 동안 그대로면 그때 make()로 셀 문장을 만들어 센다.
 * 보낼 문장을 만드는 일(조각 치환·배치 만들기)을 글자를 칠 때마다 하지 않는다.
 * make()가 주는 목록마다 합계 하나 (이미 보낼 문장이라 그대로 센다). 아직 계산 전이거나 셀 수 없으면 null
 */
export function useDeferredTokenCounts(make: () => TokenLists | null, deps: readonly unknown[]): (number | null)[] {
  const [counts, setCounts] = useState<(number | null)[]>([])
  const counter = useRef<((made: TokenLists | null) => void) | null>(null)
  counter.current ??= latestTokenCounter((model, texts) => countPromptTokens(model, texts, true), setCounts)
  useEffect(() => {
    const t = setTimeout(() => counter.current?.(make()), 250)
    return () => clearTimeout(t)
  }, deps) // eslint-disable-line react-hooks/exhaustive-deps
  return counts
}
