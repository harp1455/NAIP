import { keepsOriginal, prepareOutput, withExt, type OutputRule } from '../lib/output'
import {
  cleanExportFileName,
  cleanFileName,
  cleanFolderPath,
  isNative,
  nativeError,
  OverwriteDeniedError,
  saveToGallery,
  type GallerySaved,
  type NativeSaved
} from '../lib/native'
import { getStorage } from './index'
import { originalPath } from './history-repo'
import { NaipStorage } from './native'

/**
 * 히스토리 원본을 밖으로 내보내기 — 휴대폰은 앱 전용 폴더의 파일에서 바로 복사한다 (base64로 웹뷰를 거치지 않는다).
 * 메타데이터를 지워야 할 때는 그림을 다시 만들어야 하므로 부르는 쪽이 예전처럼 Blob으로 처리한다.
 */

/**
 * 갤러리(Pictures/NAIP[/폴더])에 저장하고 실제 이름·경로를 돌려준다 (웹은 null). image는 다시 만들 때의 원본과 웹에서의 대체 경로,
 * MIME에 쓴다. rule은 출력 규칙 (메타데이터 지우기·WebP) — 없으면 원본 그대로
 */
export async function saveHistoryImageToGallery(
  id: number,
  image: Blob,
  fileName: string,
  folder?: string,
  rule?: OutputRule
): Promise<GallerySaved | null> {
  // 메타데이터를 지우거나 WebP로 저장할 때는 그림을 다시 만들어 저장한다 (원본 파일을 그대로 복사하면 프롬프트 등이 남는다)
  if (rule && !keepsOriginal(rule)) {
    const out = await prepareOutput(image, image.type, rule)
    return saveToGallery(out.blob, withExt(fileName, out.ext), folder)
  }
  if (!isNative) return saveToGallery(image, fileName, folder)
  return saveStoredToGallery(id, image.type || 'image/png', fileName, folder)
}

/** 원본 파일을 그대로 갤러리에 저장하고 실제 이름·경로를 돌려준다 (휴대폰 전용) */
export async function saveStoredToGallery(id: number, mime: string, fileName: string, folder?: string): Promise<GallerySaved> {
  await getStorage()
  const sub = folder ? cleanFileName(folder) : ''
  const r = await NaipStorage.saveFileToGallery({
    path: originalPath(id, mime),
    fileName,
    mimeType: mime,
    ...(sub ? { folder: sub } : {})
  }).catch((e: unknown) => {
    // 거절 코드를 한국어로 ("저장 공간이 부족합니다" 등). 원본이 없으면 "원본 파일이 없습니다" (lib/save.ts가 가린다)
    throw nativeError(e)
  })
  // 실제로 붙은 이름 (못 받으면 바란 이름으로 본다)
  const name = typeof r?.name === 'string' && r.name ? r.name : fileName
  return { name, path: typeof r?.path === 'string' && r.path ? r.path : `${sub ? `${sub}/` : ''}${name}`, renamed: name !== fileName }
}

/**
 * 원본 파일을 그대로 Pictures/NAIP/폴더…/이름 으로 (휴대폰 전용) — lib/native saveImageAt과 같은 이름·폴더 정리와 덮어쓰기,
 * 그림을 base64로 웹뷰를 거쳐 넘기지 않는다 (프로젝트 내보내기에서 변환·메타데이터 지우기가 없을 때). bytes = 복사한 크기
 */
export async function saveStoredImageAt(
  id: number,
  mime: string,
  folderPath: string,
  fileName: string,
  overwrite = false
): Promise<NativeSaved & { bytes?: number }> {
  if (!isNative) throw new Error('휴대폰 앱에서만 저장할 수 있습니다')
  await getStorage()
  const path = cleanFolderPath(folderPath)
  const name = cleanExportFileName(fileName)
  try {
    const r = await NaipStorage.saveFileToGallery({ path: originalPath(id, mime), fileName: name, mimeType: mime, folderPath: path, overwrite })
    return {
      uri: r.uri,
      name: r.name ?? name,
      path: r.path ?? `${path ? `${path}/` : ''}${r.name ?? name}`,
      overwritten: !!r.overwritten,
      renamed: !!r.renamed,
      ...(typeof r.bytes === 'number' ? { bytes: r.bytes } : {})
    }
  } catch (e) {
    const err = e as { code?: string; message?: string }
    if (err?.code === 'OVERWRITE_DENIED') throw new OverwriteDeniedError(err.message ?? 'overwrite denied')
    // 그 밖의 거절 코드는 한국어로 (lib/native nativeSaveError와 같게)
    throw nativeError(e)
  }
}

/** 원본 파일을 클립보드로 (휴대폰 전용) */
export async function copyStoredImage(id: number, mime: string): Promise<void> {
  await getStorage()
  await NaipStorage.copyImageFile({ path: originalPath(id, mime), mimeType: mime }).catch((e: unknown) => {
    throw nativeError(e)
  })
}

/** 원본 파일들을 공유 창으로 (휴대폰 전용) */
export async function shareStoredImages(items: { id: number; mime: string; fileName: string }[]): Promise<void> {
  await getStorage()
  const { uris } = await NaipStorage.prepareShare({
    items: items.map((i) => ({ path: originalPath(i.id, i.mime), name: i.fileName }))
  }).catch((e: unknown) => {
    throw nativeError(e)
  })
  const { Share } = await import('@capacitor/share')
  await Share.share({ files: uris })
}
