/// <reference types="node" />
/**
 * 히스토리 그림을 갤러리에 저장할 때의 이름 — 긴 한글 이름이 파일 이름 한도(255바이트)를 넘지 않게 바이트로 자르고,
 * 같은 이름이 있어 기기(MediaStore)가 "이름 (1).png"로 바꿔 저장하면 그 실제 이름을 기록·안내에 쓴다.
 * 네이티브 플러그인은 가짜 (기기 없음)
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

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

/** 갤러리에 이미 있는 이름 (소문자) — 같은 이름이면 MediaStore처럼 " (1)"을 붙인다 */
const gallery = vi.hoisted(() => ({ taken: new Set<string>(), calls: [] as Record<string, unknown>[] }))

function mediaStoreName(folder: string, fileName: string): string {
  let name = fileName
  for (let k = 1; gallery.taken.has(`${folder}/${name}`.toLowerCase()); k++) name = fileName.replace(/(\.[^.]+)$/, ` (${k})$1`)
  gallery.taken.add(`${folder}/${name}`.toLowerCase())
  return name
}

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, convertFileSrc: (p: string) => p },
  registerPlugin: () =>
    new Proxy(
      {},
      {
        get: (_t, method: string) => async (opts: Record<string, unknown>) => {
          gallery.calls.push({ method, ...opts })
          const folder = String(opts.folder ?? '')
          const name = mediaStoreName(folder, String(opts.fileName))
          return { uri: 'content://x', name, path: `${folder ? `${folder}/` : ''}${name}`, overwritten: false, renamed: name !== opts.fileName }
        }
      }
    )
}))
vi.mock('../src/lib/image', async (orig) => ({ ...(await orig<typeof import('../src/lib/image')>()), blobToBase64: async () => 'AAAA' }))
// WebP로 저장할 때 다시 만드는 그림 (캔버스가 없어 가짜 — 실제 인코딩은 convert-harness.ts가 Chromium에서 본다)
vi.mock('../src/project/convert', async (orig) => {
  const real = await orig<typeof import('../src/project/convert')>()
  const webp = new Uint8Array([...'RIFF'].map((c) => c.charCodeAt(0)).concat([13, 0, 0, 0], [...'WEBPVP8L'].map((c) => c.charCodeAt(0)), [5, 0, 0, 0, 0x2f, 0, 0, 0, 0, 0]))
  return {
    ...real,
    convertInWorker: vi.fn(async () => ({ blob: new Blob([webp], { type: 'image/webp' }), format: 'webp', width: 1, height: 1, bytes: webp.length, scale: 1, encodes: 1, reachedTarget: null, warnings: [] }))
  }
})
vi.mock('../src/storage/export', async (orig) => {
  const native = await import('../src/lib/native')
  return {
    ...(await orig<typeof import('../src/storage/export')>()),
    // NaipStoragePlugin.saveFileToGallery — 원본 파일 그대로 복사, 실제로 붙은 이름을 돌려준다
    saveStoredToGallery: vi.fn(async (_id: number, _mime: string, fileName: string, folder?: string) => {
      const name = mediaStoreName(folder ?? '', fileName)
      return native.gallerySaved({ name, path: `${folder ? `${folder}/` : ''}${name}` }, fileName, folder ?? '')
    })
  }
})

import type { HistoryMeta } from '../src/lib/db'
import * as db from '../src/lib/db'
import { cleanFileName, saveToGallery } from '../src/lib/native'
import { quickSaveOrOpen, saveImages, type SaveOptions } from '../src/lib/save'
import { assignName, startPlan } from '../src/lib/saveNames'
import { setStorageForTests } from '../src/storage'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'
import { useHistory } from '../src/stores/history'
import { useSettings } from '../src/stores/settings'
import { useToast } from '../src/stores/toast'

const bytes = (s: string): number => new TextEncoder().encode(s).length

function meta(id: number): HistoryMeta {
  return { id, ts: id, thumb: '', width: 8, height: 8, seed: id, model: 'm', kind: 't2i', prompt: 'p', negative: '', mime: 'image/png', unsaved: 1 }
}

async function fresh(n: number): Promise<void> {
  const s = await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
  for (let i = 1; i <= n; i++) await s.history.add(meta(i), new Blob([new Uint8Array(4)], { type: 'image/png' }))
  useSettings.setState({ nameCounters: {}, historyLimit: 0 })
  await useHistory.getState().init()
}

beforeEach(() => {
  gallery.taken.clear()
  gallery.calls.length = 0
})

describe('long names for gallery saves', () => {
  it('cuts a long Korean name by bytes so the saved file name stays under the 255-byte limit', () => {
    const base = cleanFileName('민호교복차림웃는얼굴정면상반신'.repeat(8))
    // 이름 + 자동 번호 + 확장자 + 대기 중 파일 접두어(".pending-1700000000-")
    expect(bytes(`.pending-1700000000-${base}_01.png`)).toBeLessThanOrEqual(255)
    expect(bytes(base)).toBeLessThanOrEqual(200)
    expect(base.length).toBeGreaterThan(50)
    const plan = startPlan({ folder: '', mode: 'auto', base }, {}, 1)
    const name = assignName(meta(1), { folder: '', mode: 'auto', base }, plan)
    expect(bytes(`.pending-1700000000-${name}.png`)).toBeLessThanOrEqual(255)
  })

  it('keeps the 80-character rule for plain names and never splits an emoji', () => {
    expect(cleanFileName('a'.repeat(120))).toBe('a'.repeat(80))
    const emoji = cleanFileName('😀'.repeat(100))
    expect(emoji).toBe('😀'.repeat(50))
    expect(/[\ud800-\udbff]$/.test(emoji)).toBe(false)
    // 자른 끝에 점·공백이 남지 않는다
    expect(cleanFileName(`${'가'.repeat(66)}.끝`)).toBe('가'.repeat(66))
  })
})

describe('the name the phone actually gave the file', () => {
  it('returns the renamed file from a gallery save', async () => {
    gallery.taken.add('씬/a.png')
    const saved = await saveToGallery(new Blob([new Uint8Array(2)], { type: 'image/png' }), 'a.png', '씬')
    expect(saved).toEqual({ name: 'a (1).png', path: '씬/a (1).png', renamed: true })
  })

  it('records and reports the real name when a file with that name already exists', async () => {
    await fresh(2)
    // 다시 설치한 뒤 번호가 처음부터 다시 매겨져, 갤러리에 같은 이름이 이미 있다
    gallery.taken.add('/민호_01.png')
    const opts: SaveOptions = { folder: '', strip: false, mode: 'auto', base: '민호' }
    const done = new Map<number, string>()
    const renamed: [number, string][] = []
    const failure = await saveImages([1, 2], opts, startPlan(opts, {}, 2), done, {
      load: (ids) => db.getMetas(ids),
      onRenamed: (id, path) => renamed.push([id, path])
    })
    expect(failure).toBeNull()
    expect(done.get(1)).toBe('민호_01 (1).png')
    expect(done.get(2)).toBe('민호_02.png')
    expect(renamed).toEqual([[1, '민호_01 (1).png']])
    expect((await db.getMeta(1))!.saved).toBe('민호_01 (1).png')
    // 번호는 그대로 이어 간다 (같은 번호를 또 쓰지 않게)
    expect(useSettings.getState().nameCounters).toEqual({ '/민호': 2 })
  })

  it('saves as .webp through the re-made file when the save format is WebP (not the original-file copy)', async () => {
    await fresh(1)
    useSettings.setState({ saveBase: 'w', saveFolder: '', stripMeta: false, saveFormat: 'webp', webpQuality: 0.9 })
    await quickSaveOrOpen((await db.getMetas([1]))[0])
    expect((await db.getMeta(1))!.saved).toBe('w_01.webp')
    expect(gallery.calls.map((c) => [c.method, c.fileName])).toEqual([['saveToGallery', 'w_01.webp']])
    useSettings.setState({ saveFormat: 'png' })
  })

  it('tells the user about the new name after a quick save', async () => {
    await fresh(1)
    useSettings.setState({ saveBase: 'q', saveFolder: '', stripMeta: false, saveFormat: 'png' })
    gallery.taken.add('/q_01.png')
    await quickSaveOrOpen((await db.getMetas([1]))[0])
    expect(useToast.getState().text).toBe('같은 이름이 있어 이름을 바꿔 저장했습니다: q_01 (1).png')
    expect((await db.getMeta(1))!.saved).toBe('q_01 (1).png')
  })
})
