/**
 * 히스토리 그림을 갤러리(Pictures/NAIP[/폴더])에 저장 — 저장 시트와 "바로 저장"이 함께 쓴다.
 * 이름은 saveNames.ts 규칙으로 정하고, 저장한 장은 히스토리에 "저장됨"으로 남긴다.
 */
import * as db from './db'
import type { HistoryMeta } from './db'
import { STRIP_CONCURRENCY } from './strip'
import { keepsOriginal, outputRule, prepareOutput } from './output'
import { cleanFileName, imageExt, isNative, saveToGallery, type GallerySaved } from './native'
import { cleanSaveFormat, cleanWebpQuality, webpOutputOf, type SaveFormat } from './saveFormat'
import { assignName, bumpCounters, startPlan, type NameOptions, type NamePlan } from './saveNames'
import { getStorage } from '../storage'
import { saveStoredToGallery } from '../storage/export'
import { originalPath } from '../storage/history-repo'
import { useHistory } from '../stores/history'
import { useSaver } from '../stores/saver'
import { useSettings } from '../stores/settings'
import { toast } from '../stores/toast'

export interface SaveOptions extends NameOptions {
  /** NAI 메타데이터(프롬프트 등)를 지우고 저장 */
  strip: boolean
  /** 파일 형식 (없으면 PNG = 원본 그대로) */
  format?: SaveFormat
  /** 압축 WebP 품질 (format이 webp일 때) */
  webpQuality?: number
}

/** 저장 설정의 출력 규칙 — 메타데이터 지우기와 파일 형식 */
function saveRule(opts: SaveOptions): ReturnType<typeof outputRule> {
  return outputRule(null, opts.strip, webpOutputOf(opts.format, opts.webpQuality))
}

/** 한 번에 읽는 장수 — 수천 장을 골라도 메타데이터를 한꺼번에 읽어 두지 않는다 */
const CHUNK = 60

/** 원본 파일이 없는 기록 (0.13.0 옮기기에서 건너뛴 장 등) — 다시 눌러도 저장할 수 없다 */
export class MissingOriginalError extends Error {
  constructor() {
    super('원본 파일이 없는 그림입니다')
  }
}

/**
 * 휴대폰의 파일 그대로 복사(NaipStoragePlugin.saveFileToGallery)는 원본 파일이 없으면 갤러리에 아무것도 만들지 않고
 * "save failed: 원본 파일이 없습니다"로 거절한다 — 다른 실패(저장 공간 등)와 달리 다시 해도 안 되니 건너뛸 수 있게 알아본다
 */
export function isMissingOriginalRejection(e: unknown): boolean {
  return e instanceof Error && e.message.includes('원본 파일이 없습니다')
}

/**
 * 한 장을 저장하고 Pictures/NAIP 아래 실제 경로를 돌려준다 — 같은 이름이 있으면 기기가 "이름 (1).png"처럼 바꾸므로
 * 기록·안내에는 바란 이름이 아니라 실제 이름을 쓴다 (웹의 내려받기는 실제 이름을 모르니 바란 이름)
 */
async function saveOne(m: HistoryMeta, name: string, opts: SaveOptions): Promise<GallerySaved> {
  let fileName: string
  let saved: GallerySaved | null | undefined
  const rule = saveRule(opts)
  if (isNative && keepsOriginal(rule)) {
    // 메타데이터를 남길 때는 원본 파일을 그대로 복사한다 (웹뷰로 읽어 오지 않는다)
    fileName = `${name}.${imageExt(m.mime)}`
    try {
      saved = await saveStoredToGallery(m.id, m.mime, fileName, opts.folder || undefined)
    } catch (e) {
      throw isMissingOriginalRejection(e) ? new MissingOriginalError() : e
    }
  } else {
    const original = await db.getBlob(m.id, m.mime)
    if (!original) throw new MissingOriginalError()
    const out = await prepareOutput(original, original.type, rule)
    fileName = `${name}.${out.ext}`
    saved = await saveToGallery(out.blob, fileName, opts.folder || undefined)
  }
  return saved ?? { name: fileName, path: `${opts.folder ? `${opts.folder}/` : ''}${fileName}`, renamed: false }
}

/**
 * 원본 파일이 있는 장의 id — 이름(번호)을 매기기 전에 건너뛸 장을 알려고 (한 번에 크기만 묻는다).
 * 브라우저 저장소(IndexedDB)는 크기를 알려면 파일을 통째로 읽어야 해서 묻지 않고, 알아볼 수 없을 때도 모두 있는 것으로 친다
 * (그때는 저장하다가 알게 된다)
 */
async function withOriginal(metas: HistoryMeta[]): Promise<Set<number>> {
  const all = new Set(metas.map((m) => m.id))
  try {
    const { files } = await getStorage()
    if (files.kind === 'idb' || !metas.length) return all
    const sizes = await files.sizes(metas.map((m) => originalPath(m.id, m.mime)))
    return new Set(metas.filter((_, i) => !((sizes[i] ?? 0) < 0)).map((m) => m.id))
  } catch {
    return all
  }
}

export interface SaveHooks {
  /** id들의 메타데이터 (지워진 것은 빠져도 된다) */
  load: (ids: number[]) => Promise<HistoryMeta[]>
  onSaved?: (id: number, path: string) => void
  /** 같은 이름의 파일이 있어 기기가 이름을 바꿔 저장한 장 (path는 실제 경로) */
  onRenamed?: (id: number, path: string) => void
  /** 히스토리에서 지워져 저장할 수 없는 장 */
  onGone?: (id: number) => void
  /** 원본 파일이 없어 저장할 수 없는 장 — 주면 그 장만 건너뛰고 나머지를 이어서 저장한다 (안 주면 실패로 멈춘다) */
  onMissing?: (id: number) => void
}

/**
 * ids를 이 순서대로 저장한다 (여러 장 동시에). done에 있는 장은 건너뛰고, 저장한 장을 done에 넣는다 —
 * 일부가 실패한 뒤 다시 부르면 남은 장만 저장한다. 이름은 plan에 정해 둔 것을 그대로 쓴다 (새 장은 이어서 정한다).
 * 한 장이 실패하면 새 장은 시작하지 않고(이미 시작한 장은 마친다) 그 오류를 돌려준다. 다 저장했으면 null.
 * 원본 파일이 없는 장은 onMissing을 주면 건너뛰고 이어서 저장한다 (다시 해도 저장할 수 없으니 멈추지 않는다)
 */
export async function saveImages(
  ids: number[],
  opts: SaveOptions,
  plan: NamePlan,
  done: Map<number, string>,
  hooks: SaveHooks
): Promise<Error | null> {
  const todo = ids.filter((id) => !done.has(id))
  let failure: Error | null = null
  for (let at = 0; at < todo.length && !failure; at += CHUNK) {
    const part = todo.slice(at, at + CHUNK)
    let byId: Map<number, HistoryMeta>
    try {
      byId = new Map((await hooks.load(part)).map((m) => [m.id, m]))
    } catch (e) {
      // 메타데이터를 못 읽었다 — 여기서 멈추고 실패로 돌려준다 (다시 누르면 남은 장부터 이어서)
      failure = e instanceof Error ? e : new Error(String(e))
      break
    }
    // 원본 파일이 없는 장은 이름을 매기기 전에 건너뛴다 — 저장하지 못한 장이 번호를 차지해 번호가 비지 않게
    const present = hooks.onMissing ? await withOriginal([...byId.values()]) : null
    // 이름은 고른 순서대로 정한다 (동시에 저장해도 번호가 순서를 따르게)
    const jobs: { m: HistoryMeta; name: string }[] = []
    for (const id of part) {
      const m = byId.get(id)
      if (!m) hooks.onGone?.(id)
      else if (present && !present.has(id)) hooks.onMissing?.(id)
      else jobs.push({ m, name: assignName(m, opts, plan) })
    }
    let next = 0
    const lane = async (): Promise<void> => {
      while (!failure && next < jobs.length) {
        const { m, name } = jobs[next++]
        let saved: GallerySaved
        try {
          saved = await saveOne(m, name, opts)
        } catch (e) {
          if (e instanceof MissingOriginalError && hooks.onMissing) {
            hooks.onMissing(m.id)
            continue
          }
          failure ??= e instanceof Error ? e : new Error(String(e))
          return
        }
        // 파일은 저장됐다 — 아래 기록이 실패해도 다시 저장하지 않는다
        const path = saved.path
        done.set(m.id, path)
        const bumped = bumpCounters(useSettings.getState().nameCounters, plan.counters.get(m.id))
        if (bumped) useSettings.getState().patch({ nameCounters: bumped })
        if (saved.renamed) hooks.onRenamed?.(m.id, path)
        hooks.onSaved?.(m.id, path)
        try {
          await useHistory.getState().markSaved(m.id, path)
        } catch (e) {
          failure ??= new Error(`저장은 했지만 히스토리에 표시하지 못했습니다: ${(e as Error).message}`)
        }
      }
    }
    // 다시 만드는 저장(메타데이터 지우기·WebP)은 워커 수만큼, 원본 복사는 두 장씩
    await Promise.all(Array.from({ length: keepsOriginal(saveRule(opts)) ? 2 : STRIP_CONCURRENCY }, lane))
  }
  return failure
}

/** 바로 저장에 쓸 지난 설정 — 폴더·이름·메타데이터·파일 형식 (저장 시트로 저장한 적이 없으면 null) */
export function quickSaveOptions(): SaveOptions | null {
  const s = useSettings.getState()
  // 백업에서 온 값이 글이 아닐 수도 있다 (복원은 설정을 다시 읽지 않고 바로 넣는다) — 그때는 저장 시트를 연다
  if (typeof s.saveBase !== 'string') return null
  return {
    folder: s.saveFolder,
    strip: s.stripMeta,
    format: cleanSaveFormat(s.saveFormat),
    webpQuality: cleanWebpQuality(s.webpQuality),
    mode: 'auto',
    base: cleanFileName(s.saveBase)
  }
}

/** 바로 저장은 한 번에 한 장씩 — 번호를 읽고 올리는 사이에 다른 장이 같은 번호를 쓰지 않게 */
let quickChain: Promise<unknown> = Promise.resolve()
const quickBusy = new Set<number>()

/**
 * 한 장을 지난 저장 설정(폴더·이름·메타데이터)으로 바로 저장하고 실제 경로를 돌려준다.
 * 이미 저장 중인 장이면 null (두 번 눌러도 한 번만 저장). 기기가 이름을 바꿨으면 onRenamed
 */
export function quickSave(meta: HistoryMeta, opts: SaveOptions, onRenamed?: (path: string) => void): Promise<string | null> {
  if (quickBusy.has(meta.id)) return Promise.resolve(null)
  quickBusy.add(meta.id)
  const run = quickChain.then(async () => {
    const plan = startPlan(opts, useSettings.getState().nameCounters, 1)
    const done = new Map<number, string>()
    const failure = await saveImages([meta.id], opts, plan, done, {
      load: async () => [meta],
      ...(onRenamed ? { onRenamed: (_id: number, path: string) => onRenamed(path) } : {})
    })
    if (failure && !done.has(meta.id)) throw failure
    return done.get(meta.id) ?? null
  })
  quickChain = run.catch(() => {})
  return run.finally(() => quickBusy.delete(meta.id))
}

/**
 * "바로 저장" 단추 — 저장 시트로 저장한 적이 없거나 이미 저장한 장이면(같은 그림을 또 저장하지 않게) 저장 시트를 연다.
 * 꾹 누르면(sheet) 늘 저장 시트를 연다
 */
export async function quickSaveOrOpen(meta: HistoryMeta, sheet = false): Promise<void> {
  const opts = quickSaveOptions()
  if (sheet || !opts || meta.saved) {
    useSaver.getState().open([meta])
    return
  }
  try {
    let renamed = false
    const path = await quickSave(meta, opts, () => (renamed = true))
    if (path) toast(renamed ? `같은 이름이 있어 이름을 바꿔 저장했습니다: ${path}` : `저장했습니다: ${path}`)
  } catch (e) {
    toast(`저장하지 못했습니다: ${(e as Error).message}`, true)
  }
}

/** 지난 설정으로 바로 저장할 수 있는지 (단추 이름 고르기용) */
export function useQuickSaveReady(): boolean {
  return useSettings((s) => typeof s.saveBase === 'string')
}
