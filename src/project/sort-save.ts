/**
 * "뽑아 둔 그림 정리" 내보내기 실행 — sort.ts의 계획대로 원본을 읽어 "캐릭터이름_상황.png"로 저장한다.
 * 저장할 곳과 방식은 save.ts(생성해서 고르기의 내보내기)와 같다: 휴대폰 갤러리 Pictures/NAIP/폴더, 또는 ZIP 하나.
 * PNG는 원본 바이트 그대로(메타데이터 유지), 다른 형식은 PNG로 바꾼다. "NAI 메타데이터 지우기"(exportStripMeta)를 켜면
 * 모두 메타데이터를 지운 PNG로 다시 만든다. 원본(히스토리)은 읽기만 한다.
 */
import * as db from '../lib/db'
import { OverwriteDeniedError, saveImageAt } from '../lib/native'
import { createFile } from '../backup/files'
import { BufferedSink } from '../backup/io'
import { writeZip, type ZipEntryInput } from '../backup/zip/writer'
import { stripMetadata } from '../lib/strip'
import { convertInWorker } from './convert'
import { existingPaths, type ExportSummary, type ExportTarget } from './save'
import { planSortExport, type SortExportEntry, type SortExportPlan } from './sort'
import { useProjects } from './store'
import type { Project } from './types'

/** 계획에서 빠진 그림을 결과에 적을 말 */
export function skippedNotes(plan: SortExportPlan): string[] {
  const out: string[] = []
  if (plan.skipped.missing) out.push(`이름이 빠진 남김 ${plan.skipped.missing}장은 건너뜀 (캐릭터 이름·상황을 모두 적어야 내보냅니다)`)
  if (plan.skipped.unreviewed) out.push(`아직 고르지 않은 ${plan.skipped.unreviewed}장은 건너뜀`)
  if (plan.skipped.dropped) out.push(`뺌 ${plan.skipped.dropped}장은 건너뜀`)
  return out
}

export async function buildSortPlan(project: Project, folder: string, target: ExportTarget): Promise<SortExportPlan> {
  return planSortExport(project, { folder, existing: await existingPaths(target) })
}

export async function runSortExport(
  project: Project,
  s: { target: ExportTarget; folder: string },
  o: { signal: AbortSignal; onProgress: (done: number, total: number, label: string) => void }
): Promise<ExportSummary> {
  const plan = await buildSortPlan(project, s.folder, s.target)
  const notes = skippedNotes(plan)
  const summary: ExportSummary = {
    saved: 0,
    skipped: plan.skipped.missing + plan.skipped.unreviewed + plan.skipped.dropped,
    failed: 0,
    where: '',
    manifestPath: null,
    warnings: [...notes],
    errors: [],
    cancelled: false
  }
  const todo = plan.entries
  if (!todo.length) {
    summary.errors.push('내보낼 그림이 없습니다 — 남김으로 고르고 캐릭터 이름·상황을 적어 주세요')
    return summary
  }
  const renamed = todo.filter((e) => e.renamed).length
  if (renamed) summary.warnings.push(`같은 이름이 있어 ${renamed}장에 _2, _3 …을 붙였습니다`)
  const total = todo.length
  const done: { id: number; path: string; bytes?: number }[] = []
  const strip = !!project.exportStripMeta

  /** 원본 → PNG (PNG는 그대로). 원본이 없으면 null */
  const prepare = async (e: SortExportEntry): Promise<Blob | null> => {
    const original = await db.getBlob(e.pick.id, e.pick.mime ?? 'image/png')
    if (!original) {
      summary.failed++
      summary.errors.push(`${e.fileName}: 원본을 찾을 수 없습니다 (히스토리에서 지워짐)`)
      return null
    }
    // 메타데이터 지우기: 글 청크와 알파 채널의 숨은 정보를 지운 PNG로 다시 만든다 (형식이 무엇이든)
    if (strip) return stripMetadata(original)
    // PNG는 바이트 그대로 (프롬프트 등 메타데이터 유지)
    if (!e.convert) return original.type === 'image/png' ? original : new Blob([original], { type: 'image/png' })
    return (await convertInWorker(original, { format: 'png' })).blob
  }

  if (s.target === 'gallery') {
    summary.where = `Pictures/NAIP/${plan.folder}`
    let n = 0
    for (const e of todo) {
      if (o.signal.aborted) {
        summary.cancelled = true
        break
      }
      o.onProgress(n, total, e.fileName)
      try {
        const blob = await prepare(e)
        if (blob) {
          const saved = await saveImageAt(blob, plan.folder, e.fileName, e.own)
          if (saved.renamed) summary.warnings.push(`${e.fileName}: 같은 이름의 다른 파일이 있어 기기가 "${saved.name}"(으)로 저장했습니다`)
          done.push({ id: e.pick.id, path: saved.path, bytes: blob.size })
          summary.saved++
          // 한 장마다 기록 — 도중에 꺼져도 다음 내보내기가 이 파일을 자기 것으로 알아 _2를 만들지 않게
          useProjects.getState().markPicksExported(project.id, done.slice(-1))
        }
      } catch (err) {
        summary.failed++
        summary.errors.push(
          err instanceof OverwriteDeniedError
            ? `${e.fileName}: 덮어쓸 수 없습니다 — 같은 이름의 파일이 다른 앱의 것입니다`
            : `${e.fileName}: ${(err as Error).message}`
        )
      }
      o.onProgress(++n, total, e.fileName)
    }
    return summary
  }

  const file = await createFile(`${plan.folder}.zip`, 'application/zip')
  if (!file) {
    summary.cancelled = true
    summary.skipped = 0
    summary.warnings = []
    return summary
  }
  summary.where = file.name
  let n = 0
  async function* entries(): AsyncGenerator<ZipEntryInput> {
    for (const e of todo) {
      if (o.signal.aborted) throw new DOMException('Aborted', 'AbortError')
      o.onProgress(n, total, e.fileName)
      try {
        const blob = await prepare(e)
        if (blob) {
          const data = new Uint8Array(await blob.arrayBuffer())
          done.push({ id: e.pick.id, path: e.path, bytes: blob.size })
          summary.saved++
          yield { path: e.path, data, compress: false }
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err
        summary.failed++
        summary.errors.push(`${e.fileName}: ${(err as Error).message}`)
      }
      o.onProgress(++n, total, e.fileName)
    }
  }
  try {
    await writeZip(entries(), new BufferedSink(file), { signal: o.signal })
    if (done.length) useProjects.getState().markPicksExported(project.id, done.map((d) => ({ ...d, zip: true })))
  } catch (err) {
    // ZIP은 쓰다 만 파일을 지운다 — 아무것도 내보내지 않은 것으로
    summary.cancelled = (err as Error)?.name === 'AbortError' || o.signal.aborted
    if (!summary.cancelled) summary.errors.push(`ZIP 쓰기 실패: ${(err as Error).message}`)
    summary.saved = 0
  }
  return summary
}
