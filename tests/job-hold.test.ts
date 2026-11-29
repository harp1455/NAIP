/**
 * 백그라운드 생성의 "멈춤" (lib/jobHold.ts) — 휴대폰에서 생성 서비스 없이 뒤에 있을 때(Android 15+ 시간 한도 등) 네이티브가
 * jobHold 이벤트를 보내면, 생성은 보내던 장만 마저 받고 새 요청을 보내지 않는다. 대기열과 대기열 저장은 그대로다.
 * 풀리면(앱을 열면) 그 자리에서 이어서 한다. 네트워크는 흉내 낸다 — 실제 NovelAI API는 부르지 않는다.
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls: string[] = []
let hold: ((signal?: AbortSignal) => Promise<void>) | null = null
vi.mock('../src/nai/client', () => {
  class NaiHttpError extends Error {
    status = 0
    retryAfterMs?: number
  }
  return {
    NaiHttpError,
    fetchSubscription: vi.fn(async () => {
      throw new Error('offline')
    }),
    encodeVibe: vi.fn(),
    generateImageStream: vi.fn(),
    generateImage: vi.fn(async (_token: string, request: { prompt: string }, _opts: unknown, signal?: AbortSignal) => {
      calls.push(request.prompt)
      if (hold) await hold(signal)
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

import { isJobHeld, setJobHeld, whenJobAllowed } from '../src/lib/jobHold'
import { job, wait } from '../src/lib/native'
import { getStorage, setStorageForTests } from '../src/storage'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { memoryFileStore } from '../src/storage/files'
import { useGeneration } from '../src/stores/generation'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useCharacters } from '../src/stores/characters'
import { planJobs, useProjects, type Project } from '../src/project'
import { enqueueJobs } from '../src/project/run'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const until = async (cond: () => boolean): Promise<void> => {
  for (let i = 0; i < 500 && !cond(); i++) await sleep(5)
  expect(cond()).toBe(true)
}
const idle = async (): Promise<void> => {
  await sleep(0)
  for (let i = 0; i < 500 && useGeneration.getState().running; i++) await sleep(10)
  expect(useGeneration.getState().running).toBe(false)
}

function makeProject(name: string, style: string): string {
  const s = useProjects.getState()
  const id = s.create(name)
  s.patch(id, { stylePrompt: style, negative: 'lowres', defaults: { count: 1, target: 1 } })
  s.addCharacter(id, { name: '민지', libraryId: 501, prompt: 'solo' })
  const e = s.addAxis(id, 'expression')!
  s.addValue(id, e, { label: '웃음', prompt: 'smile' })
  s.addValue(id, e, { label: '울음', prompt: 'crying' })
  return id
}
const project = (id: string): Project => useProjects.getState().projects.find((p) => p.id === id)!

/** 첫 요청을 멈춰 두는 문 (열거나 중지로 풀린다) */
function gate(): { open: () => void } {
  let open!: () => void
  const opened = new Promise<void>((r) => (open = r))
  hold = (signal) =>
    new Promise<void>((resolve, reject) => {
      void opened.then(resolve)
      signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
    })
  return { open }
}

async function savedQueue(): Promise<{ batches: string[]; states: string[] }> {
  const { driver } = await getStorage()
  const batches = (await driver.query<{ label: string }>('SELECT label FROM queue_batches ORDER BY id')).map((r) => r.label)
  const states = (await driver.query<{ state: string }>('SELECT state FROM queue_items ORDER BY batch_id, idx')).map((r) => r.state)
  return { batches, states }
}

beforeEach(async () => {
  calls.length = 0
  hold = null
  setJobHeld(false)
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  useSettings.setState({ token: 'pst-test', autoSave: false, background: false, keepAwake: false, vibrate: false, streaming: false, historyLimit: 0, delayMin: 0, delayMax: 0 })
  useCharacters.setState({
    characters: [{ id: 501, name: '민지', folderId: null, base: 'girl, black hair', additional: '', detail: '', negative: '', variations: [] }]
  })
  useProjects.setState({ projects: [], activeId: null })
  await useHistory.getState().init()
})

describe('jobHold', () => {
  it('풀려 있으면 바로, 멈춰 있으면 풀릴 때까지 기다린다', async () => {
    await expect(whenJobAllowed()).resolves.toBeUndefined()
    setJobHeld(true)
    let passed = false
    const p = whenJobAllowed().then(() => (passed = true))
    await sleep(20)
    expect(passed).toBe(false)
    setJobHeld(false)
    await p
    expect(passed).toBe(true)
  })

  it('멈춘 동안 중지하면 AbortError로 끝난다 (이미 중지했으면 바로)', async () => {
    setJobHeld(true)
    const c = new AbortController()
    const p = whenJobAllowed(c.signal)
    c.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    await expect(whenJobAllowed(c.signal)).rejects.toMatchObject({ name: 'AbortError' })
    setJobHeld(false)
  })

  it('장 사이·재시도 간격(wait)도 다 기다린 뒤 멈춰 있으면 풀릴 때까지 더 기다린다', async () => {
    setJobHeld(true)
    let passed = false
    const p = wait(1).then(() => (passed = true))
    await sleep(30)
    expect(passed).toBe(false)
    setJobHeld(false)
    await p
    expect(passed).toBe(true)
  })

  it('생성을 새로 시작하거나 끝내면 지난 멈춤은 풀린다', () => {
    setJobHeld(true)
    job.start('준비 중')
    expect(isJobHeld()).toBe(false)
    setJobHeld(true)
    job.stop(undefined, false)
    expect(isJobHeld()).toBe(false)
  })
})

describe('생성 중 멈춤 (시간 한도로 서비스가 내려간 뒤)', () => {
  it('보내던 장은 마저 받고, 다음 장은 풀릴 때까지 보내지 않는다 — 대기열 저장은 그대로, "보냄"으로 남은 장 없음', async () => {
    const a = makeProject('A', 'artist:a')
    const g = gate()
    enqueueJobs(project(a), planJobs(project(a), 'all').jobs)
    await until(() => calls.length === 1)
    setJobHeld(true) // 네이티브: onTimeout → jobHold
    g.open()
    await sleep(150)
    expect(calls).toEqual(['artist:a'])
    expect(useGeneration.getState().running).toBe(true)
    // 앱이 여기서 닫혀도: 배치는 저장돼 있고, 받은 장은 끝남, 다음 장은 보내지 않았다 (확인 필요로 남지 않는다)
    const saved = await savedQueue()
    expect(saved.batches).toHaveLength(1)
    expect(saved.states).toEqual(['done'])
    // 앱을 열었다 → 이어서
    setJobHeld(false)
    await idle()
    expect(calls).toEqual(['artist:a', 'artist:a'])
    expect((await savedQueue()).batches).toEqual([])
  }, 20000)

  it('대기열의 다음 배치도 풀릴 때까지 시작하지 않는다 (배치 경계에서 간격 기다림이 없어도)', async () => {
    const a = makeProject('A', 'artist:a')
    const b = makeProject('B', 'artist:b')
    const g = gate()
    enqueueJobs(project(a), planJobs(project(a), 'all').jobs.slice(0, 1))
    await until(() => calls.length === 1)
    enqueueJobs(project(b), planJobs(project(b), 'all').jobs.slice(0, 1))
    await until(() => useGeneration.getState().queue.length === 1)
    setJobHeld(true)
    g.open()
    await sleep(150)
    expect(calls).toEqual(['artist:a'])
    expect(useGeneration.getState().running).toBe(true)
    expect((await savedQueue()).batches).toEqual([expect.stringContaining('B ·')])
    setJobHeld(false)
    await idle()
    expect(calls).toEqual(['artist:a', 'artist:b'])
  }, 20000)

  it('멈춘 동안 중지하면 더 보내지 않고 끝난다', async () => {
    const a = makeProject('A', 'artist:a')
    const g = gate()
    enqueueJobs(project(a), planJobs(project(a), 'all').jobs)
    await until(() => calls.length === 1)
    setJobHeld(true)
    g.open()
    await sleep(100)
    useGeneration.getState().stop()
    await idle()
    expect(calls).toEqual(['artist:a'])
  }, 20000)
})
