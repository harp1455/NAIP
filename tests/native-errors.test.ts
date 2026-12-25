/**
 * 네이티브 거절(코드)을 한국어 문구로 — "갤러리 저장 실패: save failed: MediaStore insert failed" 대신
 * "갤러리 저장 실패: 기기 저장 공간이 부족합니다". 원래 메시지는 detail에만 남는다.
 */
import { describe, expect, it } from 'vitest'
import { nativeError } from '../src/lib/native'
import { isMissingOriginalRejection } from '../src/lib/save'

const rejected = (code: string | undefined, message: string): Error => Object.assign(new Error(message), code ? { code } : {})

describe('네이티브 오류 문구', () => {
  it('저장 공간 부족', () => {
    const e = nativeError(rejected('NO_SPACE', 'save failed: write failed: ENOSPC (No space left on device)'))
    expect(e.message).toBe('기기 저장 공간이 부족합니다')
    expect((e as Error & { detail?: string }).detail).toContain('ENOSPC')
  })
  it('갤러리에 쓰지 못함·복사·공유·목록', () => {
    expect(nativeError(rejected('SAVE_FAILED', 'save failed: MediaStore insert failed')).message).toBe('기기 저장소에 쓰지 못했습니다')
    expect(nativeError(rejected('COPY_FAILED', 'copy failed: x')).message).toBe('클립보드에 복사하지 못했습니다')
    expect(nativeError(rejected('SHARE_FAILED', 'share failed: x')).message).toBe('공유할 파일을 준비하지 못했습니다')
    expect(nativeError(rejected('LIST_FAILED', 'list failed: x')).message).toBe('저장한 파일 목록을 읽지 못했습니다')
  })
  it('원본이 없는 장은 여전히 건너뛸 수 있게 알아본다 (lib/save.ts)', () => {
    const e = nativeError(rejected('MISSING_ORIGINAL', 'save failed: 원본 파일이 없습니다'))
    expect(e.message).toBe('원본 파일이 없습니다')
    expect(isMissingOriginalRejection(e)).toBe(true)
  })
  it('코드가 없거나 모르는 코드면 그대로 둔다 (예전 빌드·다른 플러그인)', () => {
    const plain = rejected(undefined, 'save failed: 원본 파일이 없습니다')
    expect(nativeError(plain)).toBe(plain)
    expect(isMissingOriginalRejection(nativeError(plain))).toBe(true)
    const other = rejected('OTHER', 'x')
    expect(nativeError(other)).toBe(other)
  })
})
