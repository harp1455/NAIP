import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it, vi } from 'vitest'

type Search = typeof import('../src/lib/tags.worker').searchTags
let searchTags: Search

beforeAll(async () => {
  // 워커 파일은 불러올 때 onmessage를 단다 — 시험에서는 그 자리만 마련하고 검색 함수를 바로 부른다
  vi.stubGlobal('onmessage', null)
  vi.stubGlobal('fetch', async (url: string) => ({ ok: true, status: 200, text: async () => readFileSync(`public/tags/${url}`, 'utf-8') }))
  searchTags = (await import('../src/lib/tags.worker')).searchTags
})

describe('tag search', () => {
  it('ranks Korean hits with the post counts of both sites', async () => {
    const hits = await searchTags('근육', 'both')
    const top = hits.slice(0, 3).map((h) => h.tag)
    expect(top).toEqual(['muscular', 'muscular male', 'muscular anthro'])
    // 한국어 키워드가 단부루에만 있어도 e621 게시물 수를 함께 보인다
    expect(hits[0].counts).toEqual({ danbooru: 196299, e621: 622243 })
  })

  it('keeps one site only when only one is chosen', async () => {
    const hits = await searchTags('근육', 'danbooru')
    expect(hits[0].tag).toBe('muscular')
    expect(hits[0].counts).toEqual({ danbooru: 196299 })
    expect(hits.some((h) => h.tag === 'muscular anthro')).toBe(false)
  })
})
