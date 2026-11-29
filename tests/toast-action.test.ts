/**
 * 알림의 버튼(되돌리기 등)을 누르는 것 (0.14 수리 1, toast-dialogs) — 토큰 한도 물음이 열린 채 되돌리기를 누르면
 * 그 물음은 되돌리기 전 상태로 만든 배치를 들고 있다. 그래도 생성을 누르면 화면(고정 시드 12345)과 다른 무작위 시드로
 * 한 장을 그렸다. 이제 물음을 그만두고, 다시 생성하면 되돌린 상태로 새로 만든다. 네트워크는 흉내 낸다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface Call {
  request: { seed: number; prompt: string }
}
const calls: Call[] = []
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
// 토큰 수는 낱말 수로 흉내 낸다 — 600 낱말이면 한도(512)를 넘는다
vi.mock('../src/lib/tokens', () => ({
  countPromptTokens: vi.fn(async (_model: string, texts: readonly string[]) => ({
    each: texts.map(() => 0),
    total: texts.join(' ').split(/[\s,]+/).filter(Boolean).length
  })),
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
import { onToastAction, runToastAction, toast, useToast, type ToastAction } from '../src/stores/toast'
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

beforeEach(async () => {
  calls.length = 0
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

describe('runToastAction — a toast action while the token-limit dialog is asking', () => {
  it('되돌리기 cancels the question (nothing is sent); 생성 again builds from the restored seed', async () => {
    const unhost = registerTokenWarnHost()
    try {
      const undo = unlockSeed()
      const run = useGeneration.getState().start()
      await until(() => !!useTokenWarn.getState().pending)
      // 묻는 동안 알림의 되돌리기 — 예전에는 물음이 그대로 남아 그래도 생성이 무작위 시드 배치를 보냈다
      runToastAction(undo)
      await run
      expect(useTokenWarn.getState().pending).toBeNull()
      expect(usePrompt.getState().seed).toBe('12345')
      expect(calls).toHaveLength(0)
      // 물음이 말없이 사라지지 않게 알린다 (되돌리기 자체는 알림을 띄우지 않는다)
      expect(useToast.getState().text).toBe('토큰 한도 물음을 닫았습니다 — 생성하려면 다시 눌러 주세요')
      // 생성 내용을 바꾸지 않는 알림 단추(최근 목록 되돌리기 등)도 물음을 닫는다 — 내용이 바뀌었다고 하지 않는다
      expect(useToast.getState().text).not.toContain('바뀌어')
      expect(useToast.getState().action).toBeNull()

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

  it('no question open: just hides the toast and runs the action, with no extra notice', () => {
    const undo = unlockSeed()
    expect(useToast.getState().text).toBe('시드를 무작위로 바꿨습니다')
    runToastAction(undo)
    expect(usePrompt.getState().seed).toBe('12345')
    expect(useToast.getState().text).toBeNull()
  })

  it('an action that shows its own toast keeps it (the question is still cancelled)', async () => {
    const unhost = registerTokenWarnHost()
    try {
      usePrompt.getState().set({ seed: '' })
      const run = useGeneration.getState().start()
      await until(() => !!useTokenWarn.getState().pending)
      const redo: ToastAction = { label: '되돌리기 취소', run: () => toast('프롬프트를 되돌렸습니다', false, { label: '되돌리기 취소', run: () => {} }) }
      runToastAction(redo)
      await run
      expect(useTokenWarn.getState().pending).toBeNull()
      expect(calls).toHaveLength(0)
      expect(useToast.getState().text).toBe('프롬프트를 되돌렸습니다')
      expect(useToast.getState().action?.label).toBe('되돌리기 취소')
    } finally {
      unhost()
    }
  })

  it('listeners run before the action and can be removed', () => {
    const order: string[] = []
    const off = onToastAction(() => {
      order.push('listener')
      return null
    })
    runToastAction({ label: 'x', run: () => order.push('action') })
    off()
    runToastAction({ label: 'x', run: () => order.push('action') })
    expect(order).toEqual(['listener', 'action', 'action'])
  })
})
