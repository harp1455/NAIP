/// <reference types="node" />
/**
 * 생성 계획의 범위와 경고 —
 * - 행렬 거르기에 둔 값을 꺼도 그 축을 빼고 펼치지 않는다 (거르기는 켠 값만 남고, 고른 값이 없으면 조합 0개)
 * - 아래 줄 "생성 계획"은 지금 할 일에 맞는 계획으로 열리고, "전체"는 이미 그림이 있는 조합을 알린다
 * - 화풍 프롬프트가 비었거나 태그가 빈 값("기본 복장")이 든 조합을 알린다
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
})

import { createProject, estimateJobs, expandMatrix, planJobs, planWarnings, projectAxes, projectGuide, type Axis, type Project } from '../src/project'
import { addImage, emptyItem } from '../src/project/curation'
import { bottomPlan, liveFilter } from '../src/components/project/MatrixView'

/** 민지·하늘 × 표정(웃음·울음), 목표 1 · 장수 4 */
function sample(): Project {
  const p = createProject('봄', {}, 1000)
  p.id = 'P'
  p.stylePrompt = 'artist:foo'
  p.characters = [
    { id: 'A', libraryId: null, name: '민지', prompt: 'girl', vibeIds: [], refIds: [] },
    { id: 'B', libraryId: null, name: '하늘', prompt: 'boy', vibeIds: [], refIds: [] }
  ]
  const face: Axis = {
    id: 'e',
    kind: 'expression',
    name: '표정',
    target: 'character',
    values: [
      { id: 'smile', label: '웃음', prompt: 'smile' },
      { id: 'cry', label: '울음', prompt: 'crying' }
    ]
  }
  p.axes = [face]
  return p
}

const ctx = { isOpus: false, secondsPerImage: 1 }

describe('거르기에 둔 값을 끄면', () => {
  it('행렬의 거르기는 켠 값만 남긴다 (드롭다운의 "모든 표정"과 같게)', () => {
    const p = sample()
    p.axes[0].values[0].enabled = false
    const axes = projectAxes(p)
    expect(liveFilter({ e: 'smile' }, axes)).toEqual({})
    expect(liveFilter({ e: 'cry' }, axes)).toEqual({ e: 'cry' })
    // 지운 축·값도 뺀다
    expect(liveFilter({ gone: 'x', e: 'nope' }, axes)).toEqual({})
    p.characters[0].enabled = false
    expect(liveFilter({ character: 'A' }, projectAxes(p))).toEqual({})
  })

  it('고른 값이 모두 꺼졌으면 그 축을 빼지 않고 생성할 조합이 없다 (전에는 표정 없는 그림 8장)', () => {
    const p = sample()
    p.axes[0].values[0].enabled = false
    const plan = planJobs(p, 'all', { select: { values: { e: ['smile'] } } })
    expect(plan.jobs).toEqual([])
    const w = planWarnings(plan, estimateJobs(plan.jobs, ctx))
    expect(w[0]).toMatchObject({ code: 'emptyAxis', level: 'error' })
    expect(w[0].message).toContain('"표정" 축에서 고른 값이 꺼져 있거나 없어')
  })

  it('캐릭터 거르기도 같다 — 끈 캐릭터로 걸러도 캐릭터 없는 그림을 만들지 않는다', () => {
    const p = sample()
    p.characters[0].enabled = false
    const plan = planJobs(p, 'all', { select: { values: { character: ['A'] } } })
    expect(plan.jobs).toEqual([])
    expect(plan.jobs.some((j) => j.character === null)).toBe(false)
    // 거르지 않으면 켠 캐릭터만
    expect(planJobs(p, 'all').jobs.map((j) => j.character?.name)).toEqual(['하늘', '하늘'])
  })

  it('켠 값으로 거르면 그대로', () => {
    const p = sample()
    expect(expandMatrix(p, { values: { e: ['cry'] } }).combos.map((c) => c.label)).toEqual(['민지 · 울음', '하늘 · 울음'])
  })
})

describe('아래 줄 "생성 계획"', () => {
  it('아직 아무것도 안 만들었으면 전체, 그림이 있으면 부족한 것만 (선별 단계에 다시 다 만들지 않게)', () => {
    const p = sample()
    expect(bottomPlan(projectGuide(p).actions)).toEqual({ plan: { mode: 'all' }, main: true })
    const key = expandMatrix(p).combos[0].key
    p.items[key] = addImage(emptyItem(key), { id: 1, ts: 1 }, { fromQueue: false })
    const g = projectGuide(p)
    expect(g.actions[0].kind).toBe('review')
    // 다음에 할 일이 선별이면 보조 모양
    expect(bottomPlan(g.actions)).toEqual({ plan: { mode: 'missing', fill: true }, main: false })
    expect(bottomPlan([{ kind: 'missing', combos: 3 }])).toEqual({ plan: { mode: 'missing', fill: true }, main: true })
    expect(bottomPlan([{ kind: 'redo', combos: 1 }])).toEqual({ plan: { mode: 'failed' }, main: true })
    expect(bottomPlan([{ kind: 'export', images: 2 }])).toEqual({ plan: { mode: 'missing', fill: true }, main: false })
  })

  it('"전체"는 이미 그림이 있는 조합도 다시 생성한다고 알린다 (시작할 때 묻는 경고)', () => {
    const p = sample()
    const key = expandMatrix(p).combos[0].key
    let it = emptyItem(key)
    for (const id of [1, 2, 3]) it = addImage(it, { id, ts: id }, { fromQueue: false })
    p.items[key] = it
    const plan = planJobs(p, 'all')
    expect(plan.existing).toEqual({ combos: 1, images: 3 })
    const w = planWarnings(plan, estimateJobs(plan.jobs, ctx)).find((x) => x.code === 'existing')
    expect(w).toMatchObject({ level: 'warn' })
    expect(w!.message).toBe('이미 그림이 있는 조합 1개(그림 3장)도 다시 생성합니다. 모자란 것만 만들려면 "부족한 것만"')
    // 부족한 것만은 알리지 않는다
    expect(planJobs(p, 'missing').existing).toBeUndefined()
  })
})

describe('빈 화풍 · 태그 없는 값', () => {
  it('화풍 프롬프트가 비었으면 노란 줄로 알린다 (주석만 있어도 빈 것)', () => {
    const p = { ...sample(), stylePrompt: '# 나중에\n' }
    const plan = planJobs(p, 'all')
    expect(plan.noStyle).toBe(true)
    expect(planWarnings(plan, estimateJobs(plan.jobs, ctx)).find((x) => x.code === 'style')).toMatchObject({ level: 'warn' })
    expect(planJobs(sample(), 'all').noStyle).toBeUndefined()
  })

  it('태그가 빈 값("기본 복장")이 든 조합 수와 그 값 이름을 알린다 — 캐릭터 전용 태그가 있으면 빈 것이 아니다', () => {
    const p = sample()
    p.axes.push({
      id: 'o',
      kind: 'outfit',
      name: '복장',
      target: 'character',
      values: [
        { id: 'suit', label: '정장', prompt: '', perCharacter: { A: 'suit' } },
        { id: 'base', label: '기본 복장', slug: 'default', prompt: '' }
      ]
    })
    const plan = planJobs(p, 'all')
    // 민지·정장 2개는 전용 태그가 있다. 하늘·정장 2 + 기본 복장 4 = 6
    expect(plan.tagless).toEqual({ combos: 6, labels: ['기본 복장', '정장'] })
    const w = planWarnings(plan, estimateJobs(plan.jobs, ctx)).find((x) => x.code === 'tagless')
    expect(w).toMatchObject({ level: 'info', message: '태그가 빈 값(기본 복장·정장)이 든 조합 6개는 그 축 태그 없이 그려집니다' })
    expect(planJobs(sample(), 'all').tagless).toBeUndefined()
  })
})
