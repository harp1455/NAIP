/**
 * 지우기 전에 뒤에서 도는 R2 올리기·내보내기를 묻는다 — 히스토리를 비우면 남은 장은 원본이 없어 모두 실패하고,
 * 프로젝트를 지우면 그 프로젝트의 그림이 보관 한도 보호 없이 계속 올라간다.
 */
import { jobCounts, useUploads } from '../../remote/uploader'
import { useExportRun } from '../../project/export-run'

/** 끝나지 않은 작업 (projectId가 null이면 모든 프로젝트) — 화면에 보일 줄 */
export function busyWork(projectId: string | null): string[] {
  const lines: string[] = []
  const job = useUploads.getState().job
  if (job && !job.finished && (projectId === null || job.projectId === projectId)) {
    const left = jobCounts(job).pending + jobCounts(job).uploading
    if (left) lines.push(`R2 올리기 "${job.label}" — 남은 ${left}장${job.running ? '' : ' (멈춤)'}`)
  }
  const run = useExportRun.getState().running
  if (run && (projectId === null || run.projectId === projectId)) lines.push(`내보내기 "${run.projectName}" — ${run.progress.done}/${run.progress.total}`)
  return lines
}

/** 멈출 것이 없으면 true. 있으면 묻고, 멈추기로 하면 올리기는 남은 장을 취소하고 내보내기는 중단한 뒤 true */
export function confirmStopWork(projectId: string | null): boolean {
  const lines = busyWork(projectId)
  if (!lines.length) return true
  if (!window.confirm(`끝나지 않은 작업이 있습니다.\n${lines.map((l) => `· ${l}`).join('\n')}\n멈추고 지울까요? (취소하면 지우지 않습니다)`)) return false
  const job = useUploads.getState().job
  if (job && !job.finished && (projectId === null || job.projectId === projectId)) void useUploads.getState().cancel()
  const run = useExportRun.getState().running
  if (run && (projectId === null || run.projectId === projectId)) run.controller.abort()
  return true
}
