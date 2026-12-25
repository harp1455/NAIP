/**
 * 첫 화면에 쓰지 않는 화면은 따로 읽는다 (프로젝트·설정 탭, 크게 보기) — 앱을 열 때 읽고 해석할 코드를 줄인다.
 * 앱을 연 뒤 한가할 때 미리 읽어 두고(preloadWhenIdle), 다 읽은 뒤에는 기다림 없이 바로 그린다.
 * 그 전에 열면 빈 자리로 두었다가 읽는 대로 그린다. React.lazy(Suspense)는 쓰지 않는다 — 빈 자리 뒤 내용 보이기를
 * React가 300ms까지 늦추고, 못 읽으면 앱 전체가 빈 화면이 된다.
 */
import { useEffect, useState, type ComponentType, type ReactNode } from 'react'

export type LazyView<P extends object> = ((props: P) => ReactNode) & {
  /** 화면 코드를 읽어 둔다 (이미 읽었으면 바로 끝난다) */
  preload: () => Promise<void>
}

export function lazyView<P extends object>(load: () => Promise<ComponentType<P>>): LazyView<P> {
  let ready: ComponentType<P> | null = null
  let pending: Promise<ComponentType<P>> | null = null
  const get = (): Promise<ComponentType<P>> =>
    (pending ??= load().then(
      (c) => (ready = c),
      (e: unknown) => {
        // 못 읽었으면 다음에 다시 읽는다
        pending = null
        throw e
      }
    ))
  function View(props: P): ReactNode {
    const [Ready, setReady] = useState(() => ready)
    useEffect(() => {
      if (Ready) return
      let live = true
      // 못 읽으면 빈 자리로 둔다 (다음에 열 때 다시 읽는다)
      get().then(
        (c) => live && setReady(() => c),
        () => {}
      )
      return () => {
        live = false
      }
    }, [Ready])
    return Ready ? <Ready {...props} /> : null
  }
  return Object.assign(View, { preload: () => get().then(() => undefined) })
}

/**
 * 앱을 열고 잠시 뒤(저장소 열기·히스토리 불러오기와 겹치지 않게) 한가할 때 화면 코드를 미리 읽는다.
 * 그만두는 함수를 돌려준다
 */
export function preloadWhenIdle(views: readonly { preload: () => Promise<void> }[], afterMs = 1500): () => void {
  let idle: number | null = null
  const run = (): void => {
    for (const v of views) v.preload().catch(() => {})
  }
  const t = setTimeout(() => {
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(run, { timeout: 2000 })
    else run()
  }, afterMs)
  return () => {
    clearTimeout(t)
    if (idle !== null) cancelIdleCallback(idle)
  }
}
