import * as db from './db'
import type { HistoryMeta } from './db'
import { generatedTransparent } from './alpha'
import { copyImageToClipboard, copyText, fileNameFor, haptic, isNative, shareImages } from './native'
import { copyStoredImage, shareStoredImages } from '../storage/export'
import { outputRule, prepareOutput } from './output'
import { useSettings } from '../stores/settings'
import { toast } from '../stores/toast'

/** 내보낼 이미지 — 설정에 따라 NAI 메타데이터(프롬프트 등)를 지운 사본 */
async function exportBlob(meta: HistoryMeta): Promise<Blob> {
  const blob = await db.getBlob(meta.id, meta.mime)
  if (!blob) throw new Error('원본을 찾을 수 없습니다')
  return (await prepareOutput(blob, blob.type, outputRule(null, useSettings.getState().shareStripMeta))).blob
}

/** 이미지 한 장을 클립보드로 — 결과·히스토리에서 꾹 누르거나 복사 버튼을 눌렀을 때 */
export async function copyImage(meta: HistoryMeta, opts: { haptic?: boolean } = {}): Promise<void> {
  if (opts.haptic) haptic()
  try {
    // 메타데이터를 그대로 둘 때는 휴대폰에서 원본 파일을 바로 복사한다 (그림을 웹뷰로 읽어 오지 않는다)
    if (isNative && !useSettings.getState().shareStripMeta) await copyStoredImage(meta.id, meta.mime)
    else await copyImageToClipboard(await exportBlob(meta))
    toast(
      useSettings.getState().shareStripMeta
        ? '클립보드에 복사했습니다 (메타데이터 지움)'
        : '클립보드에 복사했습니다 — 붙여 넣기로 보내세요'
    )
  } catch (e) {
    toast(`복사하지 못했습니다: ${(e as Error).message}`, true)
  }
}

/** 공유 창으로 보내기 (여러 장 가능) */
export async function shareHistoryImages(metas: HistoryMeta[]): Promise<void> {
  if (!metas.length) return
  try {
    if (isNative && !useSettings.getState().shareStripMeta) {
      await shareStoredImages(metas.map((m) => ({ id: m.id, mime: m.mime, fileName: fileNameFor(m.id, m.seed, m.mime) })))
      return
    }
    const files = []
    // 메타데이터를 지우면 PNG로 다시 만들어지므로 이름은 내보내는 그림의 형식으로 정한다
    for (const m of metas) {
      const blob = await exportBlob(m)
      files.push({ blob, fileName: fileNameFor(m.id, m.seed, blob.type || m.mime) })
    }
    await shareImages(files)
  } catch (e) {
    // 사용자가 공유 창을 그냥 닫은 경우는 알리지 않는다
    const message = (e as Error).message ?? ''
    if (!/cancel|abort/i.test(message)) toast(`공유하지 못했습니다: ${message}`, true)
  }
}

/** 글자 복사 + 알림 */
export async function copyTextWithToast(text: string, what: string): Promise<void> {
  try {
    await copyText(text, what)
    toast(`${what} 복사했습니다`)
  } catch (e) {
    toast(`복사하지 못했습니다: ${(e as Error).message}`, true)
  }
}

/** 이미지의 생성 정보를 한 덩어리 글로 (메신저에 붙여 넣기 좋게) */
export function describeImage(meta: HistoryMeta): string {
  const params = (meta.snap?.params ?? {}) as { steps?: number; cfgScale?: number; sampler?: string }
  const lines = [`프롬프트: ${meta.prompt}`]
  if (meta.negative) lines.push(`네거티브: ${meta.negative}`)
  for (const [i, c] of (meta.sent?.chars ?? []).entries()) {
    // 슬롯 뽑기로 고른 변형 (복장 교복, 표정 웃음 …)
    const vars = (meta.sent?.cast?.chars[i]?.variations ?? []).map((v) => `${v.group} ${v.label}`)
    const tag = [c.name, ...vars].filter(Boolean).join(' · ')
    lines.push(`캐릭터${i + 1}${tag ? ` (${tag})` : ''}: ${c.prompt}`)
    if (c.negative) lines.push(`캐릭터${i + 1} 네거티브: ${c.negative}`)
  }
  lines.push(
    [
      `시드 ${meta.seed}`,
      `${meta.width}×${meta.height}`,
      meta.model,
      params.steps !== undefined && `${params.steps}스텝`,
      params.cfgScale !== undefined && `CFG ${params.cfgScale}`,
      params.sampler,
      generatedTransparent(meta) && '배경 투명'
    ]
      .filter(Boolean)
      .join(' · ')
  )
  return lines.join('\n')
}
