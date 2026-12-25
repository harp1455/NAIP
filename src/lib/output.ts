/**
 * 밖으로 내보내는 그림의 출력 규칙 하나 — 갤러리 자동 저장·저장 창·바로 저장·프로젝트 내보내기·정리 내보내기·R2 올리기가
 * 모두 이것으로 형식을 정하고 바이트를 만든다 (경로마다 따로 정하다가 메타데이터 지우기를 빠뜨린 적이 있다).
 *
 * - 변환 프리셋이 있으면 그것대로 다시 만든다 — 다시 인코딩하므로 메타데이터도 남지 않는다 (convert.ts가 scrubAlpha까지 한다).
 *   그래서 프리셋이 있으면 메타데이터 지우기는 따로 하지 않는다
 * - 없고 메타데이터 지우기면 글 청크·알파 채널의 숨은 정보를 지운 PNG로 다시 만든다 (원본 형식이 무엇이든)
 * - 둘 다 없으면 원본 바이트·형식 그대로 (휴대폰은 원본 파일을 그대로 복사할 수 있다 — keepsOriginal)
 */
import { stripMetadata } from './strip'
import { convertInWorker, FORMAT_EXT, FORMAT_MIME, formatOfMime, type ConvertResult } from '../project/convert'
import { presetToConvertOptions } from '../project/presets'
import type { PlatformPreset } from '../project/types'

export interface OutputRule {
  /** 변환 프리셋 (없으면 변환하지 않음) */
  convert: Omit<PlatformPreset, 'id'> | null
  /** 변환 없이 NAI 메타데이터만 지운 PNG로 */
  strip: boolean
}

/** 프리셋과 "메타데이터 지우기" 설정으로 규칙을 만든다 — 프리셋이 있으면 지우기는 하지 않는다 (변환이 이미 지운다) */
export function outputRule(convert: OutputRule['convert'], stripMeta: boolean | undefined): OutputRule {
  return { convert, strip: !convert && !!stripMeta }
}

/** 원본 바이트를 그대로 내보낸다 (변환도 메타데이터 지우기도 없다) */
export function keepsOriginal(rule: OutputRule): boolean {
  return !rule.convert && !rule.strip
}

/**
 * 이 규칙으로 나올 형식과 확장자 (계획·파일 이름용). 원본 그대로면 원본 형식 — PNG·WebP·JPEG 밖은 PNG로 본다 (imageExt와 같게).
 * 변환은 기기가 그 형식을 못 만들면 실제로는 다를 수 있다 (prepareOutput의 결과가 실제 형식)
 */
export function outputFormat(rule: OutputRule, sourceMime: string): { mime: string; ext: string } {
  const format = rule.convert ? rule.convert.format : rule.strip ? 'png' : (formatOfMime(sourceMime) ?? 'png')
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
  if (rule.strip) return { blob: await stripMetadata(original), mime: 'image/png', ext: 'png' }
  return { blob: original, mime: sourceMime, ext: outputFormat(rule, sourceMime).ext }
}

/** 파일 이름의 확장자를 바꾼다 (없으면 붙인다) */
export function withExt(fileName: string, ext: string): string {
  const dot = fileName.lastIndexOf('.')
  return `${dot > 0 ? fileName.slice(0, dot) : fileName}.${ext}`
}
