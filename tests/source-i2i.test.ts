/**
 * i2i·인페인트 소스 — 소스에 맞춘 해상도(Opus 무료 범위)와 빼면 되돌리기, 인페인트 강도 기본값, 마스크를 이어 쓰는 계보,
 * 비율이 달라 늘어나는지, 칠한 곳이 너무 작은 마스크
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => {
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
  return m
})

// 그림은 읽지 않는다 — 넣은 그림의 크기만 흉내 낸다
const picture = vi.hoisted(() => ({ width: 832, height: 1216, normalized: 'MASK' as string | null }))
vi.mock('../src/lib/image', () => ({
  toSourceImage: async () => ({ base64: 'IMG', width: picture.width, height: picture.height }),
  normalizeInpaintMask: async () => picture.normalized,
  makeThumb: async () => '',
  pngDataUrl: (b: string) => `data:image/png;base64,${b}`,
  pickImageFiles: async () => []
}))

import { OPUS_FREE_PIXELS, snapNaiResolution, sourceGenerationSize, stretchesSource } from '../src/nai/resolution'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useSettings } from '../src/stores/settings'
import { restoreSizeAfterRestart, useSource } from '../src/stores/source'
import { useToast } from '../src/stores/toast'
import { sourceSizeState, tinyMaskProblem, TINY_MASK_NOTE } from '../src/components/SourceSheet'
import type { SubscriptionInfo } from '../src/nai/types'

const opus = { tier: 'opus', anlasFixed: 0, anlasPurchased: 0 } as SubscriptionInfo
const scroll = { tier: 'scroll', anlasFixed: 0, anlasPurchased: 0 } as SubscriptionInfo

const size = (): { width: number; height: number } => {
  const { width, height } = usePrompt.getState().params
  return { width, height }
}
const put = async (w: number, h: number, opts?: Parameters<ReturnType<typeof useSource.getState>['setImage']>[1]): Promise<void> => {
  picture.width = w
  picture.height = h
  await useSource.getState().setImage(new Blob([]), opts)
}

beforeEach(() => {
  disk.clear()
  picture.normalized = 'MASK'
  useSettings.setState({ subscription: opus })
  usePrompt.setState({ params: withParamDefaults({ width: 832, height: 1216 }) })
  useSource.setState({
    image: null,
    width: 0,
    height: 0,
    mask: null,
    strength: 0.7,
    noise: 0,
    other: { strength: 1, noise: 0 },
    originId: null,
    maskBaseId: null,
    sizeRestore: null
  })
  useToast.setState({ text: null, action: null })
})

describe('size fitted to the source stays in the Opus free range', () => {
  it('scales big sources to at most 1024² in 64 steps, close to the source ratio', () => {
    for (const [w, h] of [
      [2048, 2048],
      [1664, 2432],
      [3024, 4032],
      [740, 1416],
      [4096, 1024],
      [1000, 1040]
    ]) {
      const s = sourceGenerationSize(w, h, true)
      expect(s.width % 64).toBe(0)
      expect(s.height % 64).toBe(0)
      expect(s.width * s.height).toBeLessThanOrEqual(OPUS_FREE_PIXELS)
    }
    expect(sourceGenerationSize(2048, 2048, true)).toEqual({ width: 1024, height: 1024 })
    // 업스케일한 그림 — 고치기 전: 1024×1472 (1.51MP, 장마다 유료)
    expect(sourceGenerationSize(1664, 2432, true)).toEqual({ width: 832, height: 1216 })
    // 반올림하면 넘는 크기는 내림한 것 중 비율이 가까운 것
    expect(sourceGenerationSize(740, 1416, true)).toEqual({ width: 704, height: 1408 })
    // 작은 그림은 그대로 (64 배수로만)
    expect(sourceGenerationSize(832, 1216, true)).toEqual({ width: 832, height: 1216 })
    // Opus가 아니면 예전(NAIS3)과 같다
    expect(sourceGenerationSize(1664, 2432, false)).toEqual(snapNaiResolution(1664, 2432))
  })

  it('putting a big source does not switch to a paid size for Opus', async () => {
    await put(2048, 2048)
    // 고치기 전: 1216×1216 (Opus 무료를 넘음)
    expect(size()).toEqual({ width: 1024, height: 1024 })
    useSettings.setState({ subscription: scroll })
    await put(2048, 2048)
    expect(size()).toEqual({ width: 1216, height: 1216 })
  })
})

describe('removing the source restores the size from before it', () => {
  it('clear goes back to the size picked before the first source', async () => {
    await put(3024, 4032)
    expect(size()).not.toEqual({ width: 832, height: 1216 })
    // 그림을 바꿔도 되돌릴 크기는 맨 처음 것
    await put(2048, 2048)
    useSource.getState().clear()
    // 고치기 전: 지운 뒤에도 소스에 맞춘 크기가 남았다
    expect(size()).toEqual({ width: 832, height: 1216 })
    expect(useToast.getState().text).toContain('832×1216')
    expect(disk.has('naip-source-size')).toBe(false)
  })

  it('keeps a size the user picked while the source was in', async () => {
    await put(2048, 2048)
    usePrompt.getState().patchParams({ width: 1216, height: 832 })
    useSource.getState().clear()
    expect(size()).toEqual({ width: 1216, height: 832 })
    expect(useToast.getState().text).toBeNull()
  })

  it('restores after a restart that dropped the source (the source is not saved)', async () => {
    await put(2048, 2048)
    expect(disk.has('naip-source-size')).toBe(true)
    // 앱이 죽어 소스는 사라지고 해상도(저장됨)만 남은 다음 실행
    useSource.setState({ image: null, sizeRestore: null })
    restoreSizeAfterRestart()
    expect(size()).toEqual({ width: 832, height: 1216 })
    expect(disk.has('naip-source-size')).toBe(false)
    // 그사이 해상도를 바꿨으면 건드리지 않는다
    await put(2048, 2048)
    usePrompt.getState().patchParams({ width: 896, height: 1152 })
    useSource.setState({ image: null, sizeRestore: null })
    restoreSizeAfterRestart()
    expect(size()).toEqual({ width: 896, height: 1152 })
  })
})

describe('inpaint strength starts at 1.0 (NAIS3 · NAI web), i2i keeps its own', () => {
  it('painting a mask switches to the inpaint values, removing it switches back', async () => {
    await put(832, 1216)
    expect(useSource.getState().strength).toBe(0.7)
    useSource.getState().patch({ noise: 0.1 })
    useSource.getState().setMask('data:image/png;base64,M')
    // 고치기 전: 0.7 그대로 인페인트
    expect(useSource.getState()).toMatchObject({ strength: 1, noise: 0 })
    // 다시 칠해도 맞춰 둔 값은 그대로
    useSource.getState().patch({ strength: 0.9 })
    useSource.getState().setMask('data:image/png;base64,M2')
    expect(useSource.getState().strength).toBe(0.9)
    useSource.getState().setMask(null)
    expect(useSource.getState()).toMatchObject({ strength: 0.7, noise: 0.1 })
    useSource.getState().setMask('data:image/png;base64,M')
    expect(useSource.getState().strength).toBe(0.9)
    // 소스를 빼면 i2i 값으로 — 다음 i2i가 1.0(그림 전체를 새로)으로 가지 않게
    useSource.getState().clear()
    expect(useSource.getState()).toMatchObject({ strength: 0.7, noise: 0.1 })
  })
})

describe('the mask carries over only within the same picture lineage', () => {
  const paint = (): void => useSource.getState().setMask('data:image/png;base64,M')

  it('drops the mask for an unrelated picture of the same size', async () => {
    await put(832, 1216, { originId: 1 })
    paint()
    await put(832, 1216, { originId: 99, keepMask: true })
    // 고치기 전: 크기만 같으면 앞 그림의 마스크가 남았다
    expect(useSource.getState().mask).toBeNull()
    expect(useSource.getState().strength).toBe(0.7)
  })

  it('keeps it for the inpaint result, its siblings and the original', async () => {
    await put(832, 1216, { originId: 1 })
    paint()
    // 1을 인페인트한 결과 2
    await put(832, 1216, { originId: 2, parentId: 1, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).not.toBeNull()
    expect(useSource.getState().strength).toBe(1)
    // 같은 배치의 형제 3 (원본도 1)
    await put(832, 1216, { originId: 3, parentId: 1, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).not.toBeNull()
    // 지금 소스 3을 다시 인페인트한 결과 5, 그 형제 6
    await put(832, 1216, { originId: 5, parentId: 3, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).not.toBeNull()
    await put(832, 1216, { originId: 6, parentId: 1, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).not.toBeNull()
    // 원본 1로 돌아가도
    await put(832, 1216, { originId: 1, keepMask: true })
    expect(useSource.getState().mask).not.toBeNull()
    // 크기가 다르면 빠진다
    await put(1216, 832, { originId: 4, parentId: 1, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).toBeNull()
  })

  it('drops it for a sibling that only shares the parent with the painted picture', async () => {
    // 10·11은 같은 그림 5를 i2i로 바꾼 형제 — 구도가 다를 수 있다
    await put(832, 1216, { originId: 10, parentId: 5 })
    paint()
    await put(832, 1216, { originId: 11, parentId: 5, keepMask: true })
    // 고치기 전: 부모가 같다고 10에 칠한 마스크가 11에 붙었다
    expect(useSource.getState().mask).toBeNull()
    expect(useSource.getState().strength).toBe(0.7)
  })

  it('drops it for an i2i result of the painted picture', async () => {
    // 1을 i2i로 바꾼 2 (마스크를 칠하기 전에 만든 것) — 구도가 바뀌었을 수 있다
    await put(832, 1216, { originId: 1 })
    paint()
    await put(832, 1216, { originId: 2, parentId: 1, inpainted: false, keepMask: true })
    expect(useSource.getState().mask).toBeNull()
    // 마스크를 다시 칠하면 2가 기준이 되고, 앞 기준 1의 인페인트 결과는 빠진다
    paint()
    await put(832, 1216, { originId: 7, parentId: 1, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).toBeNull()
  })

  it('a mask painted on a picture outside the history is never carried', async () => {
    await put(832, 1216)
    paint()
    await put(832, 1216, { originId: 3, parentId: 1, inpainted: true, keepMask: true })
    expect(useSource.getState().mask).toBeNull()
  })

  it('a file picked from the phone never takes the old mask', async () => {
    await put(832, 1216, { originId: 1 })
    paint()
    await put(832, 1216)
    expect(useSource.getState().mask).toBeNull()
  })
})

describe('a size with another ratio stretches the source', () => {
  it('warns only when the ratio is off by more than the fitted size is', () => {
    const square = { width: 2048, height: 2048 }
    const fit = sourceGenerationSize(2048, 2048, true)
    expect(stretchesSource(square, { width: 832, height: 1216 }, fit)).toBe(true)
    expect(stretchesSource(square, fit, fit)).toBe(false)
    // 같은 비율로 키운 것은 늘어나지 않는다
    expect(stretchesSource(square, { width: 1472, height: 1472 }, fit)).toBe(false)
    // 64 배수로 맞춘 크기(3.7% 어긋남)는 더 맞출 수 없어 알리지 않는다
    const photo = { width: 3024, height: 4032 }
    const photoFit = sourceGenerationSize(3024, 4032, true)
    expect(stretchesSource(photo, photoFit, photoFit)).toBe(false)
    expect(stretchesSource(photo, { width: 832, height: 1216 }, photoFit)).toBe(true)
  })

  it('the source sheet state says stretched / over the free range and offers the fitted size', () => {
    const st = sourceSizeState({ width: 2048, height: 2048 }, { width: 1216, height: 1216 }, true)
    expect(st).toEqual({ fit: { width: 1024, height: 1024 }, stretched: false, overFree: true })
    expect(sourceSizeState({ width: 2048, height: 2048 }, { width: 832, height: 1216 }, true)).toMatchObject({
      stretched: true,
      overFree: false
    })
    // Opus가 아니면 무료 범위를 말하지 않는다
    useSettings.setState({ subscription: scroll })
    expect(sourceSizeState({ width: 2048, height: 2048 }, { width: 1216, height: 1216 }, false).overFree).toBe(false)
  })
})

describe('a mask too small for NovelAI is not applied', () => {
  it('tinyMaskProblem says so when the normalized mask is empty', async () => {
    picture.normalized = null
    expect(await tinyMaskProblem('data:image/png;base64,M', 832, 1216)).toBe(TINY_MASK_NOTE)
    picture.normalized = 'MASK'
    expect(await tinyMaskProblem('data:image/png;base64,M', 832, 1216)).toBeNull()
  })
})
