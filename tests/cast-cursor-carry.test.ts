/// <reference types="node" />
/**
 * 순차 슬롯의 자리와 출연 설정 바꾸기 (0.14 통합 검토 v014e — 예전부터 있던 문제).
 * - 생성하는 동안이나 대기열에 배치가 남은 채 출연 세트를 불러오거나(설정 적용·슬롯 내리기도) 하면, 바뀌기 전 슬롯의 자리가
 *   버려져 그 슬롯으로 도는 대기열 배치는 첫 후보부터 다시 뽑았다 (같은 캐릭터를 또 그린다). 되돌리기도 그사이 나아간 자리를 잃었다.
 * - 설정 적용(같은 슬롯 id를 남김) 뒤 생성하고 프리셋 시트에서 되돌리면, 적어 둔 예전 자리로 덮어써 그사이 그린 캐릭터를 다시 그렸다.
 * 화면 설정으로 누른 배치를 실제 생성 스토어로 돌린다. 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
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

const calls: { chars: string[] }[] = []
let hold: (() => Promise<void>) | null = null
vi.mock('../src/nai/client', () => {
  class NaiHttpError extends Error {
    status = 0
  }
  return {
    NaiHttpError,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(),
    generateImage: vi.fn(async (_token: string, request: { prompt: string; characterPrompts: { prompt: string }[] }) => {
      calls.push({ chars: request.characterPrompts.map((c) => c.prompt) })
      if (hold) await hold()
      return {
        image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
        payload: { input: request.prompt, parameters: { negative_prompt: '' } },
        stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
      }
    })
  }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => null,
  processCharRefImage: async () => '',
  processCharRefImageV5: async () => '',
  resizeToPngBase64: async () => '',
  blobToBase64: async () => '',
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))

import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { applyImport, type Importable } from '../src/lib/apply'
import { DEFAULT_CAST_OPTIONS, type CastCharacter, type CastOptions, type CastSlot } from '../src/nai/cast'
import { useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { undoPromptReplace, usePrompt, usePromptUndo } from '../src/stores/prompt'
import { useSettings } from '../src/stores/settings'
import { forgetParkedCursorsForTests, useCharacters } from '../src/stores/characters'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !cond(); i++) await sleep(5)
  expect(cond()).toBe(true)
}
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 500 && useGeneration.getState().running; i++) await sleep(10)
  expect(useGeneration.getState().running).toBe(false)
  await sleep(20)
}

const char = (id: number, name: string): CastCharacter => ({
  id,
  name,
  folderId: null,
  base: name,
  additional: '',
  detail: '',
  negative: '',
  variations: []
})
/** 민지 · 하늘 · 유령 · 서연 */
const LIBRARY = [char(1, 'minji'), char(2, 'haneul'), char(3, 'yuryeong'), char(4, 'seoyeon')]
const SLOT = 77
const seqSlot = (): CastSlot => ({
  id: SLOT,
  enabled: true,
  mode: 'sequential',
  charId: null,
  candidates: [1, 2, 3, 4].map((id) => ({ kind: 'char' as const, id, weight: 1 })),
  chance: 100,
  wrap: true,
  center: null
})
const fixed = (id: number, charId: number): CastSlot => ({ ...seqSlot(), id, mode: 'fixed', charId, candidates: [] })
const st = () => useCharacters.getState()

function cast(slots: CastSlot[], options: Partial<CastOptions> = { scope: 'batch' }): void {
  useCharacters.setState({
    folders: [],
    characters: LIBRARY,
    slots,
    options: { ...DEFAULT_CAST_OPTIONS, ...options },
    cursors: {},
    castSets: [],
    cursorEpoch: 0,
    cursorResets: {}
  } as never)
}

/** 생성 버튼 한 번 = 배치 하나. 그 배치가 보낸 장마다 캐릭터 프롬프트 */
async function press(count = 1): Promise<string[][]> {
  const from = calls.length
  usePrompt.setState({ count })
  await useGeneration.getState().start()
  await idle()
  return calls.slice(from).map((c) => c.chars)
}

/** 첫 요청을 붙잡아 둔 채 배치 하나를 시작한다 — 돌려준 함수를 부르면 풀린다 */
async function startHeld(count = 1): Promise<{ release: () => Promise<void> }> {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  hold = () => opened
  usePrompt.setState({ count })
  const from = calls.length
  const run = useGeneration.getState().start()
  await until(() => calls.length === from + 1)
  return {
    release: async () => {
      hold = null
      open()
      await run
      await idle()
    }
  }
}

/** 고정 서연 한 명짜리 출연 세트를 저장해 두고 그 id */
function saveSeoyeonSet(): number {
  const now = st().slots
  useCharacters.setState({ slots: [fixed(90, 4)] })
  const id = st().saveCastSet('서연만')
  useCharacters.setState({ slots: now })
  return id
}

beforeEach(async () => {
  calls.length = 0
  hold = null
  disk.clear()
  forgetParkedCursorsForTests()
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useSettings.setState({ token: 'pst-test', autoSave: false, background: false, keepAwake: false, vibrate: false, streaming: false, historyLimit: 0, delayMin: 0, delayMax: 0 })
  usePrompt.setState({ base: '1girl', additional: '', detail: '', negative: '', seed: '', count: 1, presets: [], activePresetId: null })
  usePromptUndo.setState({ snap: null })
  await useHistory.getState().init()
})

describe('a cast change while batches of the old cast run or wait keeps their sequence', () => {
  it('출연 세트 불러오기 while a batch runs: the batch queued before the load takes the next turn, not the first again', async () => {
    cast([seqSlot()])
    const setId = saveSeoyeonSet()
    const first = await startHeld()
    // 도는 사이 지금 설정을 대기열에 (하늘 차례여야 한다), 세트를 불러와 그 세트로 또 하나
    await useGeneration.getState().start()
    const loaded = st().loadCastSet(setId)!
    await useGeneration.getState().start()
    expect(useGeneration.getState().queue).toHaveLength(2)
    await first.release()
    // 예전: [minji], [minji], [seoyeon] — 세트를 불러올 때 슬롯 77의 자리가 버려져 대기열 배치가 첫 후보부터 다시 뽑았다
    expect(calls.map((c) => c.chars)).toEqual([['minji'], ['haneul'], ['seoyeon']])
    // 세트의 되돌리기: 슬롯 77은 그사이 두 배치가 쓴 다음 차례(유령)부터
    st().restoreSlotSetup(loaded.before)
    expect(st().cursors[`slot:${SLOT}`]).toBe(2)
    expect(await press()).toEqual([['yuryeong']])
  }, 20000)

  it('the load comes after the first image: a queued batch of the old cast still continues', async () => {
    cast([seqSlot()])
    const setId = saveSeoyeonSet()
    expect(await press()).toEqual([['minji']])
    const running = await startHeld()
    await useGeneration.getState().start()
    st().loadCastSet(setId)
    await running.release()
    expect(calls.map((c) => c.chars)).toEqual([['minji'], ['haneul'], ['yuryeong']])
  }, 20000)

  it('per-image sequences (the default scope) keep rotating through queued batches too', async () => {
    cast([seqSlot()], { scope: 'image' })
    const setId = saveSeoyeonSet()
    const first = await startHeld(2)
    await useGeneration.getState().start()
    st().loadCastSet(setId)
    await first.release()
    // 예전: minji, haneul, minji, haneul
    expect(calls.map((c) => c.chars[0])).toEqual(['minji', 'haneul', 'yuryeong', 'seoyeon'])
  }, 20000)

  it('되돌리기 after the image of a batch started before the load: the slot comes back at its next turn', async () => {
    cast([seqSlot()])
    const setId = saveSeoyeonSet()
    const running = await startHeld()
    const loaded = st().loadCastSet(setId)!
    await running.release()
    st().restoreSlotSetup(loaded.before)
    // 예전: 자리 없음 → 다음 생성이 민지를 또 그렸다
    expect(st().cursors[`slot:${SLOT}`]).toBe(1)
    expect(await press()).toEqual([['haneul']])
  }, 20000)

  it('슬롯 X and 되돌리기 across an image: the same', async () => {
    cast([seqSlot()])
    const running = await startHeld()
    const removed = st().takeSlots([SLOT])!
    await running.release()
    st().restoreSlots(removed)
    expect(await press()).toEqual([['haneul']])
  }, 20000)

  it('설정 적용 replacing the slots while a batch waits in the queue: that batch continues', async () => {
    cast([seqSlot()])
    const running = await startHeld()
    await useGeneration.getState().start()
    const IMAGE: Importable = { base: '1girl', additional: '', detail: '', negative: '', params: {}, chars: [{ name: 'seoyeon', prompt: 'seoyeon', negative: '' }] }
    expect(applyImport(IMAGE, new Set(['chars']), null).undoable).toBe(true)
    await running.release()
    expect(calls.map((c) => c.chars)).toEqual([['minji'], ['haneul']])
    // 설정 적용의 되돌리기도 그 다음 차례부터
    expect(undoPromptReplace()).toBe(true)
    expect(await press()).toEqual([['yuryeong']])
  }, 20000)

  it('처음부터 after the change still wins: no parked position is brought back', async () => {
    cast([seqSlot()])
    const setId = saveSeoyeonSet()
    const running = await startHeld()
    const loaded = st().loadCastSet(setId)!
    await running.release()
    st().resetCursors()
    st().restoreSlotSetup(loaded.before)
    expect(st().cursors[`slot:${SLOT}`]).toBeUndefined()
    expect(await press()).toEqual([['minji']])
  }, 20000)
})

describe('설정 적용 되돌리기 never moves a live sequential slot backwards', () => {
  it('apply keeps slot 77, an image is generated, then 되돌리기: the rotation goes on from 서연, 유령 is not drawn again', async () => {
    cast([seqSlot()])
    expect(await press()).toEqual([['minji']])
    expect(await press()).toEqual([['haneul']])
    // 슬롯을 바꾼다 (라이브러리에서 서연 누르기 → 고정 슬롯)
    st().toggleFixed(4)
    expect(st().slots).toHaveLength(2)
    // 그 그림의 출연 설정(그때 출연 설정)으로 — 슬롯 77이 같은 id로 돌아오고 자리(2)는 그대로
    const plan = { slots: [seqSlot()], options: { ...DEFAULT_CAST_OPTIONS, scope: 'batch' as const }, characters: [] }
    const IMAGE: Importable = { base: '1girl', additional: '', detail: '', negative: '', params: {}, chars: [{ name: 'haneul', prompt: 'haneul', negative: '' }], cast: plan }
    expect(applyImport(IMAGE, new Set(['chars']), null, { castFrom: 'plan' }).undoable).toBe(true)
    expect(st().slots.map((x) => x.id)).toEqual([SLOT])
    expect(st().cursors[`slot:${SLOT}`]).toBe(2)
    expect(await press()).toEqual([['yuryeong']])
    expect(st().cursors[`slot:${SLOT}`]).toBe(3)
    // 프롬프트 프리셋의 "바뀌기 전 프롬프트·출연 슬롯으로 되돌리기"
    expect(undoPromptReplace()).toBe(true)
    expect(st().slots).toHaveLength(2)
    // 예전: 적어 둔 자리(2)로 덮어써 유령을 또 그렸다 — [yuryeong, seoyeon] (돈을 낸 같은 차례 한 장, 그 뒤로 한 칸씩 밀림)
    expect(st().cursors[`slot:${SLOT}`]).toBe(3)
    // 서연 차례지만 고정 슬롯에 서연이 있어 겹치지 않게 다음 후보(민지)로
    expect(await press()).toEqual([['minji', 'seoyeon']])
  }, 20000)
})

describe('처음부터 on a parked slot is not undone by a later unrelated reset', () => {
  it('slot X + 되돌리기, 처음부터 on that slot, slot X again, another key reset, 되돌리기: the slot starts over', async () => {
    cast([seqSlot()])
    expect(await press()).toEqual([['minji']])
    expect(await press()).toEqual([['haneul']])
    // 앞서 슬롯 X → 되돌리기를 한 번 해 기억해 둔 자리가 남는다
    const r1 = st().takeSlots([SLOT])!
    st().restoreSlots(r1)
    expect(await press()).toEqual([['yuryeong']])
    // 그 슬롯을 처음부터로
    st().resetCursors([`slot:${SLOT}`])
    const r2 = st().takeSlots([SLOT])!
    // 슬롯이 빠진 동안 상관없는 다른 순서를 처음부터로 — 빠진 슬롯의 처음부터 기록이 버려진다
    st().resetCursors(['var:1:1'])
    st().restoreSlots(r2)
    // 예전: 버린 기록 때문에 기억해 둔 예전 자리(2)가 되살아나 유령부터 그렸다
    expect(await press()).toEqual([['minji']])
  }, 20000)

  it('the same through a cast set load, a mode change in the loaded set (pruneDead) and the set undo', async () => {
    cast([seqSlot()])
    const setId = (() => {
      const now = st().slots
      useCharacters.setState({ slots: [{ ...seqSlot(), id: 91 }] })
      const id = st().saveCastSet('seq')
      useCharacters.setState({ slots: now })
      return id
    })()
    expect(await press()).toEqual([['minji']])
    expect(await press()).toEqual([['haneul']])
    const l1 = st().loadCastSet(setId)!
    st().restoreSlotSetup(l1.before)
    expect(await press()).toEqual([['yuryeong']])
    st().resetCursors([`slot:${SLOT}`])
    const l2 = st().loadCastSet(setId)!
    await press()
    st().patchSlot(st().slots[0].id, { mode: 'random' })
    st().restoreSlotSetup(l2.before)
    expect(await press()).toEqual([['minji']])
  }, 20000)
})
