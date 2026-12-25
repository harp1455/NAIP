/**
 * "뽑아 둔 그림 정리" 내보내기 실행 — sort.ts의 계획대로 원본을 읽어 "캐릭터이름_상황.확장자"로 저장한다.
 * 저장할 곳과 방식은 save.ts(생성해서 고르기의 내보내기)와 같다: 휴대폰 갤러리 Pictures/NAIP/폴더, 또는 ZIP 하나.
 * 갤러리·ZIP의 변환 프리셋(sortExportPresetId — R2 올리기의 convertPresetId와 따로)을 고르면 그 형식·크기로 바꾸고,
 * 없으면 원본 바이트·형식 그대로(PNG 메타데이터 유지).
 * 프리셋 없이 "NAI 메타데이터 지우기"(exportStripMeta)를 켜면 모두 메타데이터를 지운 PNG로 다시 만든다. 원본(히스토리)은 읽기만 한다.
 * 이름을 고치거나 형식이 바뀌어 갤러리 경로가 달라진 그림은, 고르면(removePrevious) 새 파일을 쓴 뒤 이 앱이 쓴 지난 파일을 지운다.
 */
import * as db from '../lib/db'
import { deleteSavedImage, OverwriteDeniedError, saveImageAt } from '../lib/native'
import { createFile } from '../backup/files'
import { BufferedSink } from '../backup/io'
import { writeZip, type ZipEntryInput } from '../backup/zip/writer'
import { stripMetadata } from '../lib/strip'
import { convertInWorker, FORMAT_EXT } from './convert'
import { presetToConvertOptions } from './presets'
import { existingPaths, exportExt, type ExportSummary, type ExportTarget } from './save'
import { planSortExport, type SortExportEntry, type SortExportPlan } from './sort'
import { pathKey } from './template'
import { useProjects } from './store'
import type { PlatformPreset, Project } from './types'

const EXT_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' }

function withExt(fileName: string, ext: string): string {
  const dot = fileName.lastIndexOf('.')
  return `${dot > 0 ? fileName.slice(0, dot) : fileName}.${ext}`
}

/** 계획에서 빠진 그림을 결과에 적을 말 */
export function skippedNotes(plan: SortExportPlan): string[] {
  const out: string[] = []
  if (plan.skipped.missing) out.push(`이름이 빠진 남김 ${plan.skipped.missing}장은 건너뜀 (캐릭터 이름·상황을 모두 적어야 내보냅니다)`)
  if (plan.skipped.unreviewed) out.push(`아직 고르지 않은 ${plan.skipped.unreviewed}장은 건너뜀`)
  if (plan.skipped.dropped) out.push(`뺌 ${plan.skipped.dropped}장은 건너뜀`)
  return out
}

/**
 * 갤러리·ZIP 내보내기의 변환 프리셋 (고르지 않았거나 지워졌으면 null = 원본 형식).
 * R2 올리기의 프리셋(convertPresetId)은 쓰지 않는다 — 채팅용 WebP를 올리면서 갤러리에는 원본을 둘 수 있게
 */
export function sortExportPreset(project: Pick<Project, 'sortExportPresetId'>, presets: readonly PlatformPreset[]): PlatformPreset | null {
  const id = project.sortExportPresetId
  return id ? (presets.find((p) => p.id === id) ?? null) : null
}

/** 계획에 넘길 확장자 — 프리셋 형식, 메타데이터 지우기면 png, 아니면 그림마다 원본 형식 */
export function sortExportExt(project: Project, presets: readonly PlatformPreset[]): { ext?: string } {
  const ext = exportExt(project, sortExportPreset(project, presets))
  return ext ? { ext } : {}
}

export async function buildSortPlan(
  project: Project,
  folder: string,
  target: ExportTarget,
  presets: readonly PlatformPreset[] = useProjects.getState().presets
): Promise<SortExportPlan> {
  return planSortExport(project, { folder, existing: await existingPaths(target), ...sortExportExt(project, presets) })
}

export async function runSortExport(
  project: Project,
  s: { target: ExportTarget; folder: string; /** 이름이 바뀐 그림의 지난 갤러리 파일을 새 파일을 쓴 뒤 지운다 */ removePrevious?: boolean },
  o: { signal: AbortSignal; onProgress: (done: number, total: number, label: string) => void }
): Promise<ExportSummary> {
  const presets = useProjects.getState().presets
  const preset = sortExportPreset(project, presets)
  const plan = await buildSortPlan(project, s.folder, s.target, presets)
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
  const strip = !preset && !!project.exportStripMeta
  const warn = new Set<string>()

  /** 원본 → 변환 프리셋 / 메타데이터 지운 PNG / 원본 그대로. 원본이 없으면 null */
  const prepare = async (e: SortExportEntry): Promise<{ blob: Blob; fileName: string } | null> => {
    const original = await db.getBlob(e.pick.id, e.pick.mime ?? 'image/png')
    if (!original) {
      summary.failed++
      summary.errors.push(`${e.fileName}: 원본을 찾을 수 없습니다 (히스토리에서 지워짐)`)
      return null
    }
    if (preset) {
      const out = await convertInWorker(original, presetToConvertOptions(preset))
      for (const w of out.warnings) warn.add(out.reachedTarget === false ? `${e.fileName}: ${w}` : w)
      // 기기가 그 형식을 못 만들면 실제 형식의 확장자로
      return { blob: out.blob, fileName: out.format !== preset.format ? withExt(e.fileName, FORMAT_EXT[out.format]) : e.fileName }
    }
    // 메타데이터 지우기: 글 청크와 알파 채널의 숨은 정보를 지운 PNG로 다시 만든다 (형식이 무엇이든)
    if (strip) return { blob: await stripMetadata(original), fileName: e.fileName }
    // 원본 바이트·형식 그대로 (PNG는 프롬프트 등 메타데이터 유지)
    const mime = EXT_MIME[e.ext] ?? 'image/png'
    return { blob: original.type === mime ? original : new Blob([original], { type: mime }), fileName: e.fileName }
  }

  if (s.target === 'gallery') {
    summary.where = `Pictures/NAIP/${plan.folder}`
    let n = 0
    let removed = 0
    const left: string[] = []
    for (const e of todo) {
      if (o.signal.aborted) {
        summary.cancelled = true
        break
      }
      o.onProgress(n, total, e.fileName)
      try {
        const out = await prepare(e)
        if (out) {
          const saved = await saveImageAt(out.blob, plan.folder, out.fileName, e.own && out.fileName === e.fileName)
          if (saved.renamed) summary.warnings.push(`${e.fileName}: 같은 이름의 다른 파일이 있어 기기가 "${saved.name}"(으)로 저장했습니다`)
          done.push({ id: e.pick.id, path: saved.path, bytes: out.blob.size })
          summary.saved++
          // 한 장마다 기록 — 도중에 꺼져도 다음 내보내기가 이 파일을 자기 것으로 알아 _2를 만들지 않게
          useProjects.getState().markPicksExported(project.id, done.slice(-1))
          // 이름이 바뀐 그림의 지난 파일 — 새 파일을 다 쓴 뒤에만 지운다 (이 앱이 쓴 파일만, 못 지우면 알린다)
          if (e.previous && pathKey(e.previous) !== pathKey(saved.path)) {
            if (!s.removePrevious) left.push(e.previous)
            else if (await deleteSavedImage(e.previous).catch(() => false)) removed++
            else summary.warnings.push(`${e.previous}: 지난 파일을 지우지 못했습니다 — 갤러리에서 직접 지워 주세요`)
          }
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
    if (removed) summary.warnings.push(`이름·형식이 바뀐 ${removed}장의 지난 파일을 지웠습니다`)
    if (left.length) summary.warnings.push(`이름·형식이 바뀐 ${left.length}장의 지난 파일이 갤러리에 남아 있습니다 (예: ${left[0]})`)
    summary.warnings.push(...warn)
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
        const out = await prepare(e)
        if (out) {
          const data = new Uint8Array(await out.blob.arrayBuffer())
          const path = out.fileName === e.fileName ? e.path : `${plan.folder}/${out.fileName}`
          done.push({ id: e.pick.id, path, bytes: out.blob.size })
          summary.saved++
          yield { path, data, compress: false }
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
    summary.warnings.push(...warn)
  } catch (err) {
    // ZIP은 쓰다 만 파일을 지운다 — 아무것도 내보내지 않은 것으로
    summary.cancelled = (err as Error)?.name === 'AbortError' || o.signal.aborted
    if (!summary.cancelled) summary.errors.push(`ZIP 쓰기 실패: ${(err as Error).message}`)
    summary.saved = 0
  }
  return summary
}
