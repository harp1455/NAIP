/**
 * 내보내기 화면 아래 줄 — 올리기 작업이 없으면 올리기 단추(action), 있으면 진행·속도·일시정지·취소·실패만 다시.
 * 작업은 화면 밖(useUploads)에서 돌아 다른 탭에 가도 계속된다. 앱이 꺼졌다 켜지면 멈춘 상태로 다시 보인다.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react'
import { formatBytes } from '../../project/convert'
import { jobCounts, jobSpeed, useUploads, type JobView } from '../../remote/uploader'
import { cx } from '../../lib/util'
import { Button } from '../ui'

export function describeJob(j: JobView, now = Date.now()): string {
  const c = jobCounts(j)
  const handled = c.done + c.skipped + c.failed + c.cancelled
  if (j.running) {
    const speed = jobSpeed(j, now)
    return `${j.paused ? '멈추는 중' : '올리는 중'} ${handled}/${c.total}${speed ? ` · ${formatBytes(speed)}/s` : ''}`
  }
  if (j.cancelled) return `취소함 · 올림 ${c.done}${c.skipped ? ` · 건너뜀 ${c.skipped}` : ''}`
  if (j.finished) return `${c.done}장 올림${c.skipped ? ` · 건너뜀 ${c.skipped}` : ''}`
  if (c.pending) return `멈춤 ${handled}/${c.total}${c.failed ? ` · 실패 ${c.failed}` : ''}`
  return `${c.total}장 중 실패 ${c.failed}${c.done ? ` · 올림 ${c.done}` : ''}`
}

export function UploadBar(props: { projectId: string; action: ReactNode }): ReactNode {
  const job = useUploads((s) => s.job)
  const [now, setNow] = useState(() => Date.now())
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!job?.running) return
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [job?.running])

  if (!job) return <div className="shrink-0 border-t border-line bg-panel p-3">{props.action}</div>

  const u = useUploads.getState()
  const c = jobCounts(job)
  const handled = c.done + c.skipped + c.failed + c.cancelled
  const current = job.items.find((x) => x.state === 'uploading')
  const failed = job.items.filter((x) => x.state === 'failed')
  const other = job.projectId !== props.projectId
  const problems = failed.length + job.checks.length

  return (
    <div className="shrink-0 border-t border-line bg-panel p-3" data-testid="upload-bar">
      {(job.error || problems > 0) && (
        <div className="mb-2">
          {job.error && (
            <p role="alert" className="mb-1 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
              {job.error}
            </p>
          )}
          {problems > 0 && (
            <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-1.5 text-left text-xs text-danger">
              <AlertTriangle size={14} className="shrink-0" />
              <span className="flex-1">
                {[failed.length ? `실패 ${failed.length}장` : '', job.checks.length ? `공개 주소 확인 실패 ${job.checks.length}장` : ''].filter(Boolean).join(' · ')}
              </span>
              {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          )}
          {open && (
            <ul className="scroll-thin mt-1 max-h-40 overflow-y-auto text-[11px]">
              {failed.map((x) => (
                <li key={`f${x.idx}`} className="py-0.5">
                  <span className="break-all font-mono text-fg">{x.key}</span>
                  <span className="block text-danger">{x.error}</span>
                </li>
              ))}
              {job.checks.map((x) => (
                <li key={`c${x.url}`} className="py-0.5">
                  <span className="break-all font-mono text-fg">{x.url}</span>
                  <span className="block text-danger">{x.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs" aria-live="polite">
            {other ? `"${job.label}" ` : ''}
            {describeJob(job, now)}
            {current && job.running ? ` · ${current.label}` : ''}
          </div>
          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-raised">
            <div
              className={cx('h-full transition-[width]', c.failed ? 'bg-danger' : 'bg-accent')}
              style={{ width: `${c.total ? (handled / c.total) * 100 : 0}%` }}
            />
          </div>
        </div>
        {job.running ? (
          <>
            {job.paused ? (
              <Button onClick={() => void u.resume()}>계속</Button>
            ) : (
              <Button onClick={() => u.pause()}>일시정지</Button>
            )}
            <Button variant="danger" onClick={() => void u.cancel()}>
              취소
            </Button>
          </>
        ) : job.finished ? (
          <Button onClick={() => void u.dismiss()}>닫기</Button>
        ) : c.pending > 0 ? (
          <>
            <Button variant="primary" onClick={() => void u.resume()}>
              이어 올리기
            </Button>
            <Button
              variant="danger"
              onClick={() => window.confirm(`남은 ${c.pending}장을 올리지 않고 끝낼까요? 이미 올린 파일은 그대로입니다.`) && void u.cancel()}
            >
              취소
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" onClick={() => void u.retryFailed()}>
              실패만 다시
            </Button>
            <Button onClick={() => void u.dismiss()}>닫기</Button>
          </>
        )}
      </div>
    </div>
  )
}
