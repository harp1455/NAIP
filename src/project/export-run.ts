/**
 * 진행 중인 내보내기 — 내보내기 화면(components/project/ExportView)과 화면 켜 두기·작업 멈추기 확인이 같이 본다.
 * 화면 코드와 떼어 둔다: 첫 화면이 이 스토어를 읽어도 따로 읽는 프로젝트 화면을 끌어오지 않게 (lib/lazyView)
 */
import { create } from 'zustand'
import type { ExportSummary } from './save'

export interface RunningExport {
  projectId: string
  projectName: string
  controller: AbortController
  progress: { done: number; total: number; label: string }
}

export const useExportRun = create<{ running: RunningExport | null; summaries: Record<string, ExportSummary> }>()(() => ({
  running: null,
  summaries: {}
}))
