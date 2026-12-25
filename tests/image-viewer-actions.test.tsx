/// <reference types="node" />
/**
 * 크게 보기 — 아래 줄은 자주 쓰는 단추만 한 화면에(삭제가 밀지 않아도 보인다), 나머지는 더보기,
 * 다시 생성은 Anlas가 들면 묻는다, 머리 줄의 몇 번째 장, 앞뒤 장 미리 읽기. 결과 화면 단추가 그림 위쪽을 가리지 않는다.
 */
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { ImageViewer } from '../src/components/ImageViewer'
import { PreviewPane } from '../src/components/Panes'
import { neighborsToPreload } from '../src/lib/preload'
import { regenerateAnlas, regenerateCostLabel, regenerateQuestion } from '../src/lib/regenerateCost'
import { useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import type { HistoryMeta } from '../src/lib/db'

const meta = (id: number, patch: Partial<HistoryMeta> = {}): HistoryMeta => ({
  id,
  ts: id,
  thumb: 'data:image/jpeg;base64,AA',
  width: 832,
  height: 1216,
  seed: id,
  model: 'nai-diffusion-4-5-full',
  kind: 't2i',
  prompt: '1girl',
  negative: '',
  mime: 'image/png',
  snap: { base: '1girl', additional: '', detail: '', negative: '', params: { model: 'nai-diffusion-4-5-full', steps: 28 }, chars: [] },
  ...patch
})

/** 서버 렌더는 스토어의 처음 상태를 읽는다 — 시험 동안 지금 상태를 거기에 둔다 */
function withStores<T>(run: () => T): T {
  const stores = [useHistory, useGeneration] as const
  const kept = stores.map((s) => ({ ...s.getInitialState() }))
  stores.forEach((s) => Object.assign(s.getInitialState(), s.getState()))
  try {
    return run()
  } finally {
    stores.forEach((s, i) => Object.assign(s.getInitialState(), kept[i]))
  }
}

/** 버튼의 보이는 이름들 (Action의 <span>이름</span>) */
function footerLabels(html: string): string[] {
  const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'))
  return [...footer.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1])
}

describe('크게 보기 아래 줄', () => {
  it('즐겨찾기·저장·프로젝트에·삭제·더보기 다섯 개만 — 가로로 밀지 않는다', () => {
    useHistory.setState({ recent: [meta(3), meta(2), meta(1)], total: 3, viewing: 2, viewFrom: 'recent' })
    const html = withStores(() => renderToString(createElement(ImageViewer, { onUseSource: () => {} })))
    expect(footerLabels(html)).toEqual(['즐겨찾기', '저장', '프로젝트에', '삭제', '더보기'])
    expect(html).not.toContain('overflow-x-auto')
    // 생성·편집 단추는 더보기 안에 (닫혀 있으면 보이지 않는다)
    expect(html).not.toContain('다시 생성')
    expect(html).not.toContain('i2i·인페인트')
    // 머리 줄에 몇 번째 장인지
    expect(html).toContain('2/3')
  })
})

describe('다시 생성의 예상 Anlas', () => {
  const opus = { tier: 'opus' as const, anlasFixed: 0, anlasPurchased: 0 }
  it('Opus 무료 크기(1MP·28스텝)면 무료 — 묻지 않는다', () => {
    const cost = regenerateAnlas(meta(1), opus)
    expect(cost).toBe(0)
    expect(regenerateCostLabel(cost)).toBe('무료')
    expect(regenerateQuestion(false, cost)).toBeNull()
  })
  it('무료가 아니면(구독을 모름, 큰 크기) 값을 적고 한 번 묻는다', () => {
    const unknown = regenerateAnlas(meta(1), null)
    expect(unknown).toBeGreaterThan(0)
    const big = regenerateAnlas(meta(1, { width: 1216, height: 1600 }), opus)
    expect(big).toBeGreaterThan(0)
    expect(regenerateCostLabel(big)).toBe(`${big} Anlas`)
    expect(regenerateQuestion(false, big)).toContain(`${big} Anlas`)
    expect(regenerateQuestion(true, big)).toContain('다시 뽑아')
  })
  it('기록한 스텝으로 센다', () => {
    const more = regenerateAnlas(meta(1, { snap: { ...meta(1).snap!, params: { model: 'nai-diffusion-4-5-full', steps: 50 } } }), null)
    expect(more).toBeGreaterThan(regenerateAnlas(meta(1), null))
  })
})

describe('앞뒤 장 미리 읽기', () => {
  it('다음·이전·그다음 장 (목록 끝은 넘지 않는다)', () => {
    const xs = [10, 11, 12, 13, 14]
    expect(neighborsToPreload(xs, 2)).toEqual([13, 11, 14])
    expect(neighborsToPreload(xs, 0)).toEqual([11, 12])
    expect(neighborsToPreload(xs, 4)).toEqual([13])
    expect(neighborsToPreload(xs, -1)).toEqual([])
  })
})

describe('결과 화면의 단추', () => {
  it('그림 오른쪽 아래 끝에 세로로 — 위쪽(머리 부분)을 가리지 않는다', () => {
    useHistory.setState({ recent: [meta(3), meta(2)], total: 2, viewing: null })
    const html = withStores(() => renderToString(createElement(PreviewPane)))
    const at = html.indexOf('data-testid="result-actions"')
    expect(at).toBeGreaterThan(0)
    const tag = html.slice(html.lastIndexOf('<div', at), at)
    expect(tag).toContain('bottom-2')
    expect(tag).toContain('flex-col')
    expect(tag).not.toContain('top-2')
  })
})
