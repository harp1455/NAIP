import { useEffect, useRef } from 'react'

/** 크게 보기에서 미리 읽어 둘 장 — 보고 있는 장의 다음(왼쪽으로 밀면 갈 장)·이전, 그리고 그다음 장 (가까운 것부터) */
export function neighborsToPreload<T>(items: readonly T[], index: number): T[] {
  if (index < 0) return []
  return [index + 1, index - 1, index + 2].flatMap((i) => (i >= 0 && i < items.length ? [items[i]] : []))
}

/**
 * 주어진 그림들의 원본을 미리 읽고 디코딩해 둔다 — 넘길 때 흐린 썸네일·빈 화면 없이 바로 보이게.
 * 목록에서 빠진 장은 놓는다 (원본 PNG는 장당 수 MB라 가까운 몇 장만). url은 원본 주소를 구하는 함수 (없으면 null)
 */
export function usePreloadImages(
  wanted: readonly { id: number; mime: string }[],
  url: (id: number, mime: string) => Promise<string | null>
): void {
  const held = useRef(new Map<number, HTMLImageElement>())
  const key = wanted.map((m) => m.id).join(',')
  useEffect(() => {
    if (typeof Image === 'undefined') return
    const keep = new Set(wanted.map((m) => m.id))
    for (const [id, img] of held.current) {
      if (keep.has(id)) continue
      img.removeAttribute('src')
      held.current.delete(id)
    }
    for (const m of wanted) {
      if (held.current.has(m.id)) continue
      const img = new Image()
      img.decoding = 'async'
      held.current.set(m.id, img)
      void url(m.id, m.mime)
        .then((u) => {
          // 그사이 멀어져 놓은 장이면 읽지 않는다
          if (!u || held.current.get(m.id) !== img) return
          img.src = u
          return img.decode()
        })
        .catch(() => {
          /* 원본이 없거나 깨졌으면 볼 때 그 화면이 알린다 */
        })
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  // 닫으면 모두 놓는다
  useEffect(() => {
    const map = held.current
    return () => {
      for (const img of map.values()) img.removeAttribute('src')
      map.clear()
    }
  }, [])
}
