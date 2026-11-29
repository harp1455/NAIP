/**
 * "확인 중…" 사이에 누른 알림의 되돌리기 (0.14 통합 검토 v014e). 생성을 누르면 배치는 그 순간의 화면(무작위 시드)으로 만들어지고,
 * V5는 토큰 수를 세느라 1초쯤(느린 휴대폰은 몇 초) 기다린 뒤에야 토큰 한도를 묻는다. 그 사이 되돌리기를 누르면 칩은
 * "시드 고정 12345"로 돌아갔지만 생성은 그대로 이어져, 물음이 뜨고 그래도 생성이 되돌리기 전 무작위 시드로 한 장을 그렸다
 * (물음이 넘지 않으면 말없이 보냈다). 이제 확인하는 동안의 되돌리기도 그 생성을 그만두고 알린다. 네트워크는 흉내 낸다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Call {
  request: { seed: number; prompt: string }
}
const calls: Call[] = []
/** 토큰 세기를 붙잡아 둔다 — 풀 때까지 "확인 중…" */
const gate = vi.hoisted(() => {
  const g = { wait: Promise.resolve(), open: () => {} }
  return {
    g,
    hold: () => {
      g.wait = new Promise<void>((r) => (g.open = r))
    }
  }
})
vi.mock('../src/nai/client', async () => {
  const actual = await vi.importActual<typeof import('../src/nai/client')>('../src/nai/client')
  const ok = (request: Call['request']) => ({
    image: new Blob([new Uint8Array(64)], { type: 'image/png' }),
    payload: { input: request.prompt, parameters: {} },
    stats: { waitMs: 1, downloadMs: 1, sentBytes: 1, receivedBytes: 1 }
  })
  return {
    ...actual,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(async (_t: string, request: Call['request']) => {
      calls.push({ request })
      return ok(request)
    }),
    generateImage: vi.fn(async (_t: string, request: Call['request']) => {
      calls.push({ request })
      return ok(request)
    })
  }
})
vi.mock('../src/lib/image', () => ({
  makeThumb: async () => 'data:image/jpeg;base64,AAAA',
  normalizeInpaintMask: async () => 'MASK',
  processCharRefImage: async () => 'LETTERBOX',
  processCharRefImageV5: async () => 'BUCKET',
  resizeToPngBase64: async () => 'SRC',
  blobToBase64: async () => '',
  toPngBase64: async () => ({ base64: '', width: 1, height: 1 }),
  pngDataUrl: (b: string) => `data:image/png;base64,${b}`,
  loadImage: async () => ({ naturalWidth: 1, naturalHeight: 1 }),
  scrubAlpha: () => {}
}))
// 토큰 수는 낱말 수로 흉내 낸다 — 600 낱말이면 한도(512)를 넘는다. 붙잡아 두면 풀 때까지 세는 중
vi.mock('../src/lib/tokens', () => ({
  countPromptTokens: vi.fn(async (_model: string, texts: readonly string[]) => {
    await gate.g.wait
    return { each: texts.map(() => 0), total: texts.join(' ').split(/[\s,]+/).filter(Boolean).length }
  }),
  useTokenCount: () => null
}))

import { setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { useGeneration } from '../src/stores/generation'
import { usePrompt, withParamDefaults } from '../src/stores/prompt'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { runToastAction, toast, useToast, type ToastAction } from '../src/stores/toast'
import { answerTokenWarn, registerTokenWarnHost, useTokenWarn } from '../src/stores/tokenWarn'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => boolean, tries = 500): Promise<void> => {
  for (let i = 0; i < tries && !cond(); i++) await sleep(5)
  expect(cond()).toBe(true)
}
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 500 && useGeneration.getState().running; i++) await sleep(10)
  expect(useGeneration.getState().running).toBe(false)
}

const long = Array.from({ length: 600 }, (_, i) => `tag${i}`).join(', ')
const CANCELLED = '생성을 취소했습니다 — 생성하려면 다시 눌러 주세요'

beforeEach(async () => {
  calls.length = 0
  gate.g.open()
  gate.g.wait = Promise.resolve()
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useSettings.setState({
    token: 'pst-test',
    autoSave: false,
    background: false,
    keepAwake: false,
    vibrate: false,
    streaming: false,
    historyLimit: 0,
    delayMin: 0,
    delayMax: 0,
    subscription: null
  })
  usePrompt.setState({
    base: long,
    additional: '',
    detail: '',
    negative: '',
    seed: '12345',
    count: 1,
    params: withParamDefaults({ model: 'nai-diffusion-4-5-full' }),
    presets: [],
    activePresetId: null
  })
  useCharacters.setState({ characters: [], slots: [], cursors: {} })
  useTokenWarn.setState({ off: false, pending: null })
  useToast.setState({ text: null, action: null, error: false })
  await useHistory.getState().init()
})

/** 생성 막대의 시드 칩 ✕ 와 같은 일 — 무작위로 바꾸고 되돌리기를 단 알림 */
function unlockSeed(): ToastAction {
  const seed = usePrompt.getState().seed
  usePrompt.getState().set({ seed: '' })
  toast('시드를 무작위로 바꿨습니다', false, { label: '되돌리기', run: () => usePrompt.getState().set({ seed }) })
  return useToast.getState().action!
}

describe('a toast action while 생성 is still checking (확인 중…, before the token-limit question)', () => {
  it('cancels that 생성 with a notice: no question, nothing sent; 생성 again uses the restored seed', async () => {
    const unhost = registerTokenWarnHost()
    try {
      const undo = unlockSeed()
      gate.hold()
      const run = useGeneration.getState().start()
      await until(() => useGeneration.getState().preparing)
      // 물음은 아직 없다 — 예전에는 여기서 누른 되돌리기가 아무것도 그만두지 않았다
      expect(useTokenWarn.getState().pending).toBeNull()
      runToastAction(undo)
      expect(usePrompt.getState().seed).toBe('12345')
      expect(useToast.getState().text).toBe(CANCELLED)
      gate.g.open()
      await run
      await idle()
      // 예전: 물음이 뜨고, 그래도 생성이 되돌리기 전 무작위 시드로 한 장을 보냈다
      expect(useTokenWarn.getState().pending).toBeNull()
      expect(calls).toHaveLength(0)
      expect(useGeneration.getState().preparing).toBe(false)

      const again = useGeneration.getState().start()
      await until(() => !!useTokenWarn.getState().pending)
      answerTokenWarn(true, false)
      await again
      await idle()
      expect(calls).toHaveLength(1)
      expect(calls[0].request.seed).toBe(12345)
    } finally {
      unhost()
    }
  })

  it('a prompt under the limit: the batch built before the undo is not sent silently either', async () => {
    usePrompt.setState({ base: 'girl, solo' })
    const undo = unlockSeed()
    gate.hold()
    const run = useGeneration.getState().start()
    await until(() => useGeneration.getState().preparing)
    runToastAction(undo)
    gate.g.open()
    await run
    await idle()
    expect(calls).toHaveLength(0)
    expect(useToast.getState().text).toBe(CANCELLED)
  })

  it('the question already open: one notice, not two (the question closes as before)', async () => {
    const unhost = registerTokenWarnHost()
    try {
      const undo = unlockSeed()
      const run = useGeneration.getState().start()
      await until(() => !!useTokenWarn.getState().pending)
      runToastAction(undo)
      await run
      expect(useTokenWarn.getState().pending).toBeNull()
      expect(calls).toHaveLength(0)
      // 물음 창이 열려 있으면 그 창을 닫았다는 알림 하나만 (생성 쪽 알림은 겹쳐 띄우지 않는다)
      expect(useToast.getState().text).toBe('토큰 한도 물음을 닫았습니다 — 생성하려면 다시 눌러 주세요')
    } finally {
      unhost()
    }
  })

  it('a toast action when nothing is being checked leaves generation alone (no notice)', async () => {
    usePrompt.setState({ base: 'girl, solo' })
    const undo = unlockSeed()
    const run = useGeneration.getState().start()
    await run
    await idle()
    expect(calls).toHaveLength(1)
    runToastAction(undo)
    expect(useToast.getState().text).toBeNull()
    expect(usePrompt.getState().seed).toBe('12345')
  })
})
