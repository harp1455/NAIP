/**
 * 밖으로 내보내는 그림의 출력 규칙 하나 — 갤러리 자동 저장·저장 창·바로 저장·프로젝트 내보내기·정리 내보내기·R2 올리기가
 * 모두 이것으로 형식을 정하고 바이트를 만든다 (경로마다 따로 정하다가 메타데이터 지우기를 빠뜨린 적이 있다).
 *
 * - 변환 프리셋이 있으면 그것대로 다시 만든다 — 다시 인코딩하므로 메타데이터도 남지 않는다 (convert.ts가 scrubAlpha까지 한다).
 *   그래서 프리셋이 있으면 메타데이터 지우기는 따로 하지 않는다
 * - 없고 갤러리 저장 형식이 WebP면(webp) WebP로 다시 만든다 — 메타데이터를 남길 때는 알파의 숨은 정보를 그대로 두고
 *   생성 정보를 NovelAI가 만드는 WebP와 같은 EXIF 자리에 넣는다 (lib/webp.ts). 지울 때는 둘 다 없이
 * - 없고 메타데이터 지우기면 글 청크·알파 채널의 숨은 정보를 지운 PNG로 다시 만든다 (원본 형식이 무엇이든)
 * - 모두 없으면 원본 바이트·형식 그대로 (휴대폰은 원본 파일을 그대로 복사할 수 있다 — keepsOriginal)
 */
import { stripMetadata } from './strip'
import { pngTextChunks } from './png'
import type { WebpOutput } from './saveFormat'
import { novelaiExif, webpExif, withExif } from './webp'
import { convertInWorker, FORMAT_EXT, FORMAT_MIME, formatOfMime, type ConvertResult } from '../project/convert'
import { presetToConvertOptions } from '../project/presets'
import type { PlatformPreset } from '../project/types'

export interface OutputRule {
  /** 변환 프리셋 (없으면 변환하지 않음) */
  convert: Omit<PlatformPreset, 'id'> | null
  /** 변환 없이 NAI 메타데이터만 지운 PNG로 (webp가 있으면 지운 WebP로) */
  strip: boolean
  /** 갤러리 저장 형식이 WebP일 때 (프리셋 변환이 없을 때만) */
  webp?: WebpOutput
}

/**
 * 프리셋과 "메타데이터 지우기" 설정(과 갤러리 저장 형식의 WebP)으로 규칙을 만든다 —
 * 프리셋이 있으면 지우기·WebP는 하지 않는다 (변환이 이미 지우고 형식을 정한다)
 */
export function outputRule(convert: OutputRule['convert'], stripMeta: boolean | undefined, webp?: WebpOutput): OutputRule {
  return { convert, strip: !convert && !!stripMeta, ...(!convert && webp ? { webp } : {}) }
}

/** 원본 바이트를 그대로 내보낸다 (변환도 메타데이터 지우기도 WebP로 바꾸기도 없다) */
export function keepsOriginal(rule: OutputRule): boolean {
  return !rule.convert && !rule.strip && !rule.webp
}

/**
 * 이 규칙으로 나올 형식과 확장자 (계획·파일 이름용). 원본 그대로면 원본 형식 — PNG·WebP·JPEG 밖은 PNG로 본다 (imageExt와 같게).
 * 변환은 기기가 그 형식을 못 만들면 실제로는 다를 수 있다 (prepareOutput의 결과가 실제 형식)
 */
export function outputFormat(rule: OutputRule, sourceMime: string): { mime: string; ext: string } {
  const format = rule.convert ? rule.convert.format : rule.webp ? 'webp' : rule.strip ? 'png' : (formatOfMime(sourceMime) ?? 'png')
  return { mime: FORMAT_MIME[format], ext: FORMAT_EXT[format] }
}

export interface PreparedOutput {
  blob: Blob
  /** 실제로 만든 형식 — 원본 그대로면 sourceMime */
  mime: string
  /** 실제 형식의 확장자 */
  ext: string
  /** 변환했으면 그 결과 (실제 형식·크기·경고) */
  converted?: ConvertResult
}

/** 원본을 규칙대로 내보낼 바이트로 만든다 — 원본은 읽기만 한다 (같은 입력이면 같은 바이트: R2가 SHA-256으로 이미 올린 것을 안다) */
export async function prepareOutput(original: Blob, sourceMime: string, rule: OutputRule): Promise<PreparedOutput> {
  if (rule.convert) {
    const out = await convertInWorker(original, presetToConvertOptions(rule.convert))
    return { blob: out.blob, mime: FORMAT_MIME[out.format], ext: FORMAT_EXT[out.format], converted: out }
  }
  if (rule.webp) return toWebp(original, sourceMime, rule.webp, rule.strip)
  if (rule.strip) return { blob: await stripMetadata(original), mime: 'image/png', ext: 'png' }
  return { blob: original, mime: sourceMime, ext: outputFormat(rule, sourceMime).ext }
}

/** 원본의 NAI 생성 정보를 WebP의 EXIF로 — PNG는 글 청크로 만들고, WebP 원본은 그 EXIF를 그대로. 없으면 null */
async function sourceExif(original: Blob): Promise<Uint8Array | null> {
  const bytes = new Uint8Array(await original.arrayBuffer())
  return webpExif(bytes) ?? novelaiExif(pngTextChunks(bytes))
}

/**
 * 갤러리 저장용 WebP — 무손실은 품질 1(웹뷰는 그때 무손실 WebP를 만든다), 압축은 고른 품질.
 * 메타데이터를 남기면 알파의 숨은 정보를 지우지 않고 EXIF에 생성 정보를 넣는다. 지우면 알파를 정리하고 EXIF 없이
 */
async function toWebp(original: Blob, sourceMime: string, webp: WebpOutput, strip: boolean): Promise<PreparedOutput> {
  // 이미 WebP인 원본(NAIS3에서 가져온 NovelAI WebP 등)을 무손실로 — 다시 만들 것 없이 그대로
  if (!strip && webp.lossless && sourceMime === 'image/webp') return { blob: original, mime: 'image/webp', ext: 'webp' }
  const out = await convertInWorker(original, { format: 'webp', quality: webp.lossless ? 1 : webp.quality, scrubAlpha: strip })
  if (out.format !== 'webp') {
    // 이 기기가 WebP를 만들지 못한다 — 지우기면 지운 PNG(변환 결과), 남기기면 정보를 잃지 않게 원본 그대로
    if (strip) return { blob: out.blob, mime: FORMAT_MIME[out.format], ext: FORMAT_EXT[out.format], converted: out }
    return { blob: original, mime: sourceMime, ext: outputFormat({ convert: null, strip: false }, sourceMime).ext, converted: out }
  }
  const exif = strip ? null : await sourceExif(original)
  if (!exif) return { blob: out.blob, mime: 'image/webp', ext: 'webp', converted: out }
  const bytes = withExif(new Uint8Array(await out.blob.arrayBuffer()), exif)
  return { blob: new Blob([bytes as BlobPart], { type: 'image/webp' }), mime: 'image/webp', ext: 'webp', converted: out }
}

/** 파일 이름의 확장자를 바꾼다 (없으면 붙인다) */
export function withExt(fileName: string, ext: string): string {
  const dot = fileName.lastIndexOf('.')
  return `${dot > 0 ? fileName.slice(0, dot) : fileName}.${ext}`
}
