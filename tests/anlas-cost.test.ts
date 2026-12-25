import { describe, expect, it } from 'vitest'
import { directorCost, estimateAnlas } from '../src/nai/anlas'

const paid = { steps: 28, batchCount: 1, isOpus: false }

describe('Anlas 비용 — 크기별', () => {
  it('V4.5 28스텝 832×1216은 장당 20, V5는 1.5배인 30', () => {
    const r = { ...paid, width: 832, height: 1216 }
    expect(estimateAnlas({ ...r, model: 'nai-diffusion-4-5-full' }).perImage).toBe(20)
    expect(estimateAnlas({ ...r, model: 'nai-diffusion-5-full' }).perImage).toBe(30)
    expect(estimateAnlas({ ...r, model: 'nai-diffusion-5-full', steps: 23 }).perImage).toBe(26)
  })

  it('V5 Full Medium은 웹 가격식 (상수항 + 스텝항×23) / 1.75를 올림 없이 쓰고 ×1.5 뒤에만 올림', () => {
    const cases: [number, number, number][] = [
      [832, 1216, 15],
      [1216, 832, 15],
      [1024, 1024, 15],
      [512, 768, 6],
      [1024, 1536, 22],
      [1472, 1472, 31]
    ]
    for (const [width, height, want] of cases) {
      const r = estimateAnlas({ ...paid, model: 'nai-diffusion-5-full-medium', width, height })
      expect([width, height, r.perImage]).toEqual([width, height, want])
    }
  })

  it('V5 Full Medium은 스텝 값과 관계없이 같은 값이고, 장 수만큼 곱함', () => {
    const r = estimateAnlas({
      ...paid,
      model: 'nai-diffusion-5-full-medium',
      width: 1024,
      height: 1024,
      steps: 50,
      batchCount: 2
    })
    expect(r.perImage).toBe(15)
    expect(r.generation).toBe(30)
  })

  it('V5 Full Medium 인페인트·i2i는 strength를 곱한 뒤 올림', () => {
    const r = estimateAnlas({
      ...paid,
      model: 'nai-diffusion-5-full-medium-inpainting',
      width: 832,
      height: 1216,
      strength: 0.7
    })
    expect(r.perImage).toBe(10)
  })

  it('Opus 게이지가 남아 있으면 V5 Full Medium도 무료', () => {
    const r = estimateAnlas({
      model: 'nai-diffusion-5-full-medium',
      width: 832,
      height: 1216,
      steps: 40,
      batchCount: 4,
      isOpus: true,
      opusUsageExhausted: false
    })
    expect(r.total).toBe(0)
    expect(r.usesOpusUsage).toBe(true)
  })

  it('배경 제거는 1MP 28스텝 비용의 3배 + 5', () => {
    expect(directorCost('bg-removal', 1024, 1024, true)).toBe(65)
    expect(directorCost('bg-removal', 0, 0, true)).toBe(0)
  })
})
