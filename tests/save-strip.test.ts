/**
 * 갤러리 자동 저장이 "갤러리에 저장할 때 메타데이터 지우기"를 따르는지 — 지우면 다시 만든 PNG를 저장하고
 * 원본 파일을 그대로 복사하지 않는다 (휴대폰에서도).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ gallery: [] as { blob: Blob; name: string; folder?: string }[], stored: [] as unknown[], stripped: [] as Blob[] }))
vi.mock('../src/lib/native', () => ({
  isNative: true,
  cleanFileName: (s: string) => s,
  saveToGallery: vi.fn(async (blob: Blob, name: string, folder?: string) => void calls.gallery.push({ blob, name, folder }))
}))
vi.mock('../src/storage/native', () => ({ NaipStorage: { saveFileToGallery: vi.fn(async (a: unknown) => void calls.stored.push(a)) } }))
vi.mock('../src/storage/index', () => ({ getStorage: async () => ({}) }))
vi.mock('../src/lib/strip', () => ({
  stripMetadata: vi.fn(async (b: Blob) => {
    calls.stripped.push(b)
    return new Blob(['clean'], { type: 'image/png' })
  })
}))

import { outputRule } from '../src/lib/output'
import { saveHistoryImageToGallery } from '../src/storage/export'

beforeEach(() => {
  calls.gallery.length = 0
  calls.stored.length = 0
  calls.stripped.length = 0
})

describe('saveHistoryImageToGallery', () => {
  it('지우기를 켜면 다시 만든 PNG를 저장하고 원본 복사를 쓰지 않는다 (WebP 이름도 .png로)', async () => {
    const img = new Blob(['orig'], { type: 'image/webp' })
    await saveHistoryImageToGallery(7, img, 'NAIP_7_123.webp', '씬', outputRule(null, true))
    expect(calls.stripped).toEqual([img])
    expect(calls.stored).toHaveLength(0)
    expect(calls.gallery).toHaveLength(1)
    expect(calls.gallery[0].name).toBe('NAIP_7_123.png')
    expect(await calls.gallery[0].blob.text()).toBe('clean')
    expect(calls.gallery[0].folder).toBe('씬')
  })

  it('지우기를 끄면 휴대폰에서는 원본 파일을 그대로 복사한다', async () => {
    await saveHistoryImageToGallery(8, new Blob(['orig'], { type: 'image/png' }), 'NAIP_8_1.png')
    await saveHistoryImageToGallery(9, new Blob(['orig'], { type: 'image/png' }), 'NAIP_9_1.png', undefined, outputRule(null, false))
    expect(calls.stripped).toHaveLength(0)
    expect(calls.gallery).toHaveLength(0)
    expect(calls.stored).toHaveLength(2)
  })
})
