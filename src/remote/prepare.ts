/**
 * 올릴 바이트 만들기 — 히스토리 원본을 읽어 프리셋대로 변환(convert.ts의 워커)하거나 메타데이터만 지운다.
 * 원본은 읽기만 한다 (비파괴). 같은 입력이면 같은 바이트가 나오므로 SHA-256으로 "이미 올린 것"을 알아본다.
 */
import * as db from '../lib/db'
import { stripMetadata } from '../lib/strip'
import { FORMAT_MIME, convertInWorker } from '../project/convert'
import { presetToConvertOptions } from '../project/presets'
import type { UploadEntry } from '../project/remote-plan'
import { sha256Hex } from './sigv4'

export interface PreparedUpload {
  bytes: Uint8Array
  /** 실제로 만든 형식 */
  mime: string
  sha256: string
  warnings: string[]
}

/** 다시 해도 소용없는 준비 실패 (원본 없음, 형식 다름) */
export class PrepareError extends Error {}

export async function prepareEntry(e: UploadEntry): Promise<PreparedUpload> {
  const original = await db.getBlob(e.imageId, e.sourceMime)
  if (!original) throw new PrepareError('원본을 찾을 수 없습니다 (히스토리에서 지워짐)')
  let blob: Blob = original
  let mime = e.sourceMime
  let warnings: string[] = []
  if (e.convert) {
    const out = await convertInWorker(original, presetToConvertOptions(e.convert))
    blob = out.blob
    mime = FORMAT_MIME[out.format]
    warnings = out.warnings
  } else if (e.strip) {
    blob = await stripMetadata(original)
    mime = 'image/png'
  }
  const bytes = new Uint8Array(await blob.arrayBuffer())
  return { bytes, mime, sha256: await sha256Hex(bytes), warnings }
}
