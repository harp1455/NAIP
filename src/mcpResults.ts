import { check, type Handler } from './mcpCore'
import { getBlob, getMeta } from './lib/db'
import { useGeneration } from './stores/generation'

const preview: Handler = async (_a, { ask }) => {
  const id = useGeneration.getState().latestId
  check(id, '현재 표시할 결과가 없습니다.')
  await ask('결과 화면에 선택된 이미지 한 장을 AI에 전송합니다.', '이미지 전송')
  check(useGeneration.getState().latestId === id)
  const meta = await getMeta(id)
  const blob = meta && (await getBlob(id, meta.mime))
  check(blob, '결과 이미지를 읽을 수 없습니다.')
  const bmp = await createImageBitmap(blob)
  try {
    const cv = document.createElement('canvas')
    const k = Math.min(1, 1024 / Math.max(bmp.width, bmp.height))
    cv.width = Math.max(1, Math.round(bmp.width * k))
    cv.height = Math.max(1, Math.round(bmp.height * k))
    cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height)
    return { image: cv.toDataURL('image/jpeg', 0.88) }
  } finally {
    bmp.close()
  }
}

export const resultHandlers: Record<string, Handler> = {
  preview
}
