/**
 * 화면 밖에서 오래 도는 일 — 생성, R2 올리기, 프로젝트 내보내기 (백업은 BackupSheet가 직접 화면을 켜 둔다).
 * - 올리기·내보내기 동안 화면을 켜 둔다 ("생성 중 화면 켜 두기" 설정을 따른다): 화면이 꺼지면 CPU가 잠들고 시간이 지나면
 *   Doze가 네트워크를 막아, 올리기가 멈추거나 시간 초과로 "실패 N장"이 된다.
 *   앱을 벗어나도 이어 주는 포그라운드 서비스는 생성에만 있다 (다른 앱으로 가면 올리기는 멈출 수 있다).
 * - 이런 일이 도는 동안은 앱 업데이트 설치를 막는다 (설치하면 앱이 다시 시작돼 그 일이 끊긴다).
 */
import { useExportRun } from '../components/project/ExportView'
import { useUploads } from '../remote/uploader'
import { useGeneration } from '../stores/generation'
import { useSettings } from '../stores/settings'
import { setKeepAwake } from './native'

function sync(): void {
  const on = useSettings.getState().keepAwake
  setKeepAwake(on && !!useUploads.getState().job?.running, 'upload')
  setKeepAwake(on && !!useExportRun.getState().running, 'export')
}

/** 올리기·내보내기가 도는 동안 화면을 켜 둔다. 끄는 함수를 돌려준다 */
export function watchWorkAwake(): () => void {
  const subs = [useUploads.subscribe(sync), useExportRun.subscribe(sync), useSettings.subscribe(sync)]
  sync()
  return () => {
    for (const unsubscribe of subs) unsubscribe()
    setKeepAwake(false, 'upload')
    setKeepAwake(false, 'export')
  }
}

function busyLabel(generating: boolean, uploading: boolean, exporting: boolean): string | null {
  return generating ? '생성' : uploading ? 'R2 올리기' : exporting ? '내보내기' : null
}

/** 지금 도는 일 ("생성", "R2 올리기", "내보내기") — 없으면 null */
export function useWorkBusy(): string | null {
  const generating = useGeneration((s) => s.running)
  const uploading = useUploads((s) => !!s.job?.running)
  const exporting = useExportRun((s) => s.running !== null)
  return busyLabel(generating, uploading, exporting)
}

/** useWorkBusy와 같되 화면 밖에서 — 업데이트를 다 받은 뒤 설치 화면을 띄우기 직전에 다시 본다 (받는 사이 시작된 일) */
export function workBusyNow(): string | null {
  return busyLabel(useGeneration.getState().running, !!useUploads.getState().job?.running, useExportRun.getState().running !== null)
}
