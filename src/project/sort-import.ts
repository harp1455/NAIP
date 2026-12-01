/**
 * "뽑아 둔 그림 정리" — 그림 넣기 (히스토리에서 고른 것 / 기기 파일).
 * 히스토리 그림은 id로 가리키기만 한다. 기기 파일은 디렉터 도구 결과처럼 히스토리에 한 장으로 넣고(원본 그대로) 그 id를 가리킨다 —
 * 그래서 백업·복원·썸네일·원본 읽기가 히스토리와 같은 길을 쓴다.
 */
import type { HistoryMeta } from '../lib/db'
import { crc32 } from '../backup/hash'
import { loadImage, makeThumb } from '../lib/image'
import { readImageSettings } from '../lib/metadata'
import { uid } from '../lib/util'
import { useHistory } from '../stores/history'
import type { NewPick } from './sort'
import { pickHashes } from './sort'
import { useProjects } from './store'

/** 받는 파일 형식 */
export const PICK_FILE_TYPES = ['image/png', 'image/jpeg', 'image/webp']
export const PICK_FILE_ACCEPT = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp'

/** 히스토리 meta의 NAIP 캐릭터 이름 (보낸 내용 우선, 첫 캐릭터) */
export function metaCharacterName(m: Pick<HistoryMeta, 'sent' | 'snap'>): string | undefined {
  const chars = m.sent?.chars?.length ? m.sent.chars : (m.snap?.chars ?? [])
  return chars.map((c) => c.name?.trim()).find((n) => !!n) || undefined
}

export function pickFromMeta(m: HistoryMeta): NewPick {
  const character = metaCharacterName(m)
  return { id: m.id, source: 'history', width: m.width, height: m.height, mime: m.mime, ...(character ? { character } : {}) }
}

/** 파일 확장자로 형식을 짐작 (브라우저가 형식을 비워 줄 때) */
export function fileMime(f: Pick<File, 'type' | 'name'>): string | null {
  if (PICK_FILE_TYPES.includes(f.type)) return f.type
  const ext = f.name.toLowerCase().split('.').pop()
  if (ext === 'png') return 'image/png'
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg'
  if (ext === 'webp') return 'image/webp'
  return null
}

async function contentHash(data: Uint8Array<ArrayBuffer>): Promise<string> {
  try {
    if (globalThis.crypto?.subtle) {
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', data))
      return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('')
    }
  } catch {
    // 아래로
  }
  return `crc-${crc32(data).toString(16)}-${data.length}`
}

export interface FileImportResult {
  added: number
  duplicates: number
  /** 형식이 맞지 않거나 읽지 못한 파일 */
  failed: string[]
}

/** 기기 파일을 히스토리에 넣고 프로젝트에 더한다 (한 장씩 — 같은 내용의 파일은 건너뛴다) */
export async function importPickFiles(projectId: string, files: readonly File[]): Promise<FileImportResult> {
  const out: FileImportResult = { added: 0, duplicates: 0, failed: [] }
  for (const f of files) {
    const mime = fileMime(f)
    if (!mime) {
      out.failed.push(`${f.name}: PNG·JPG·WebP만 넣을 수 있습니다`)
      continue
    }
    try {
      const data = new Uint8Array(await f.arrayBuffer())
      const hash = await contentHash(data)
      const project = useProjects.getState().projects.find((p) => p.id === projectId)
      if (!project) break
      if (pickHashes(project).has(hash)) {
        out.duplicates++
        continue
      }
      const blob = new Blob([data], { type: mime })
      const img = await loadImage(blob)
      const settings = mime === 'image/png' ? await readImageSettings(blob).catch(() => null) : null
      const meta: HistoryMeta = {
        id: uid(),
        ts: Date.now(),
        thumb: await makeThumb(blob),
        width: img.naturalWidth,
        height: img.naturalHeight,
        seed: settings?.seed ?? 0,
        model: settings?.model ?? 'file',
        kind: 't2i',
        prompt: settings?.prompt ?? '',
        negative: settings?.negative ?? '',
        mime
      }
      await useHistory.getState().add(meta, blob)
      const r = useProjects.getState().addPicks(projectId, [
        { id: meta.id, source: 'file', fileName: f.name, hash, width: meta.width, height: meta.height, mime }
      ])
      out.added += r.added
      out.duplicates += r.duplicates
    } catch (e) {
      out.failed.push(`${f.name}: ${(e as Error).message || '읽지 못했습니다'}`)
    }
  }
  return out
}

/** 넣은 결과 한 줄 */
export function describeAdded(r: { added: number; duplicates: number; failed?: readonly string[] }): string {
  const parts = [`${r.added}장 넣음`]
  if (r.duplicates) parts.push(`이미 있어 건너뜀 ${r.duplicates}`)
  if (r.failed?.length) parts.push(`못 넣음 ${r.failed.length}`)
  return parts.join(' · ')
}
