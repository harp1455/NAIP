/**
 * 원본 파일 그대로 저장(storage/export.ts)의 네이티브 거절도 한국어 문구로 — 프로젝트 내보내기(saveStoredImageAt)는
 * 덮어쓰기 거절만 따로 알아보고, 그 밖의 코드(저장 공간 부족 등)는 lib/native nativeError로 바꾼다.
 * 원본이 없는 장은 문구가 바뀌어도 건너뛸 수 있게 알아본다 (project/save.ts). 네이티브 플러그인은 가짜 (기기 없음)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/native')>()),
  isNative: true
}))
vi.mock('../src/storage/native', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/storage/native')>()),
  NaipStorage: {
    saveFileToGallery: vi.fn(async (o: Record<string, unknown>) => {
      const p = String(o.path)
      if (p.startsWith('images/507.')) throw Object.assign(new Error('save failed: ENOSPC (No space left on device)'), { code: 'NO_SPACE' })
      if (p.startsWith('images/404.')) throw Object.assign(new Error('save failed: 원본 파일이 없습니다'), { code: 'MISSING_ORIGINAL' })
      if (p.startsWith('images/409.')) throw Object.assign(new Error('cannot overwrite'), { code: 'OVERWRITE_DENIED' })
      return { uri: 'content://c', name: o.fileName }
    })
  }
}))

import { OverwriteDeniedError } from '../src/lib/native'
import { isMissingOriginalRejection } from '../src/lib/save'
import { setStorageForTests } from '../src/storage'
import { saveStoredImageAt, saveStoredToGallery } from '../src/storage/export'
import { memoryFileStore } from '../src/storage/files'
import { createSqlJsDriver } from '../src/storage/sqljs'

beforeEach(async () => {
  await setStorageForTests(await createSqlJsDriver(), memoryFileStore())
})

describe('원본 그대로 저장의 거절 문구', () => {
  it('프로젝트 내보내기: 저장 공간 부족은 한국어로, 덮어쓰기 거절은 그대로 알아본다', async () => {
    await expect(saveStoredImageAt(507, 'image/png', 'a', 'x.png')).rejects.toThrow('기기 저장 공간이 부족합니다')
    await expect(saveStoredImageAt(409, 'image/png', 'a', 'x.png', true)).rejects.toBeInstanceOf(OverwriteDeniedError)
    const missing = await saveStoredImageAt(404, 'image/png', 'a', 'x.png').catch((e: unknown) => e)
    expect(isMissingOriginalRejection(missing)).toBe(true)
  })
  it('히스토리 갤러리 저장도 같은 문구', async () => {
    await expect(saveStoredToGallery(507, 'image/png', 'x.png')).rejects.toThrow('기기 저장 공간이 부족합니다')
    expect((await saveStoredToGallery(1, 'image/png', 'x.png')).name).toBe('x.png')
  })
})
