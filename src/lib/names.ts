/**
 * 파일·폴더 이름 한 단계를 정리하는 공통 규칙 — 갤러리 저장(lib/native.ts cleanFileName), 내보내기(cleanExportSegment·
 * cleanExportFileName), 프로젝트 이름 규칙(project/template.ts sanitizeName)이 모두 이것을 쓴다.
 * 휴대폰 쪽 NativeLogic.java(cleanSegment·cleanFileSegment)도 같은 규칙이어야 한다 (tests/native-logic.test.ts가 비교한다).
 *
 * - 쓸 수 없는 문자(\ / : * ? " < > | 와 제어 문자)는 _로
 * - 앞뒤 점·공백은 뺀다
 * - 길이는 UTF-8 바이트(와 고르면 글자 수) 한도까지 — 코드 포인트를 쪼개지 않는다 (이모지가 깨진 글자로 남지 않게)
 */

/**
 * 이름 한 단계의 한도 (UTF-8 바이트) — 안드로이드 파일 이름 한도 255바이트에서 확장자와 MediaStore가 대기 중 파일에 붙이는
 * ".pending-…-" 몫을 남긴 값. NativeLogic.java NAME_BYTES와 같아야 한다
 */
export const EXPORT_NAME_BYTES = 200

/** 파일·폴더 이름에 쓸 수 없는 문자 */
export const FORBIDDEN_NAME_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g
/** 앞뒤 점·공백 */
export const NAME_EDGES = /^[.\s]+|[.\s]+$/g

/** 앞에서부터 UTF-8 maxBytes(와 maxChars 글자) 안에 드는 만큼 — 코드 포인트를 쪼개지 않는다 */
export function utf8Prefix(s: string, maxBytes: number, maxChars = Infinity): string {
  let out = ''
  let bytes = 0
  let chars = 0
  for (const ch of s) {
    const c = ch.codePointAt(0)!
    const b = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4
    if (bytes + b > maxBytes || chars >= maxChars) break
    out += ch
    bytes += b
    chars++
  }
  return out
}

/** 이름 한 단계 — 쓸 수 없는 문자 → _, 앞뒤 점·공백 빼기, 한도까지 자르기 (자른 뒤 끝에 남은 점·공백도 뺀다) */
export function cleanNamePart(name: string, maxBytes = EXPORT_NAME_BYTES, maxChars = Infinity): string {
  const s = name.replace(FORBIDDEN_NAME_CHARS, '_').replace(NAME_EDGES, '')
  return utf8Prefix(s, maxBytes, maxChars).replace(NAME_EDGES, '')
}
