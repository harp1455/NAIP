/**
 * 내보내기 화면 아래 줄 — 올리는 중이거나 남은 장이 있는 작업이면 진행·속도·일시정지·취소·이어 올리기,
 * 아니면 올리기 단추(action) — 끝났거나 실패만 남은 작업은 그 위에 한 줄로 (실패만 다시·닫기).
 * 실패·건너뛴 이유·공개 주소 문제는 펼쳐 본다. 작업은 화면 밖(useUploads)에서 돌아 다른 탭에 가도 계속된다.
 * 앱이 꺼졌다 켜지면 멈춘 상태로 다시 보인다.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronDown, ChevronUp, X } from 'lucide-react'
import { formatBytes } from '../../project/convert'
import { jobCounts, jobSpeed, useUploads, warnSkip, type JobView } from '../../remote/uploader'
import { cx } from '../../lib/util'
import { Button, IconButton } from '../ui'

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

export function UploadBar(props: {
  projectId: string
  action: ReactNode
  /** 멈춘 작업의 남은 장 중 그사이 목록이 바뀐 수 */
  stale?: number
  /** 남은 장을 취소하고 지금 목록으로 다시 올리기 */
  onRestart?: () => void
}): ReactNode {
  const job = useUploads((s) => s.job)
  // 새 올리기를 만들거나 실패한 장을 되돌리는 중 — 그사이 다른 단추로 작업이 둘 돌지 않게 끈다
  const starting = useUploads((s) => s.starting)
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
  const skipped = job.items.filter((x) => x.state === 'skipped')
  const warned = skipped.filter(warnSkip)
  const other = job.projectId !== props.projectId
  const problems = failed.length + warned.length + job.checks.length
  // 남은 장이 있어야 새 올리기를 막는다 — 끝났거나 실패만 남았으면 올리기 단추를 같이 보인다
  const active = job.running || (!job.finished && c.pending > 0)

  return (
    <div className="shrink-0 border-t border-line bg-panel p-3" data-testid="upload-bar">
      {(job.error || problems > 0 || skipped.length > 0) && (
        <div className="mb-2">
          {job.error && (
            <p role="alert" className="mb-1 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
              {job.error}
            </p>
          )}
          {(problems > 0 || skipped.length > 0) && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => setOpen(!open)}
              className={cx('flex w-full items-center gap-1.5 text-left text-xs', failed.length || job.checks.length ? 'text-danger' : warned.length ? 'text-tag-meta' : 'text-dim')}
            >
              {problems > 0 && <AlertTriangle size={14} className="shrink-0" />}
              <span className="flex-1">
                {[
                  failed.length ? `실패 ${failed.length}장` : '',
                  warned.length ? `건너뜀 ${skipped.length}장 (원격에 다른 그림 ${warned.length})` : skipped.length ? `같은 파일이라 건너뜀 ${skipped.length}장` : '',
                  job.checks.length ? `공개 주소 확인 실패 ${job.checks.length}장` : ''
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          )}
          {open && (
            <ul className="scroll-thin mt-1 max-h-40 overflow-y-auto text-[11px]" aria-label="실패·건너뛴 그림">
              {failed.map((x) => (
                <li key={`f${x.idx}`} className="py-0.5">
                  <span className="break-all font-mono text-fg">{x.key}</span>
                  <span className="block text-danger">{x.error}</span>
                </li>
              ))}
              {[...warned, ...skipped.filter((x) => !warnSkip(x))].map((x) => (
                <li key={`s${x.idx}`} className="py-0.5">
                  <span className="break-all font-mono text-fg">{x.key}</span>
                  <span className={cx('block', warnSkip(x) ? 'text-tag-meta' : 'text-dim')}>{x.note ?? '건너뜀'}</span>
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
      {!active ? (
        <>
          <div className="mb-2 flex items-center gap-1">
            <div className="min-w-0 flex-1 truncate text-xs text-dim" aria-live="polite">
              {other ? `"${job.label}" ` : ''}
              {describeJob(job, now)}
            </div>
            {c.failed > 0 && (
              <Button className="h-9 px-3" disabled={starting} onClick={() => void u.retryFailed()}>
                실패만 다시
              </Button>
            )}
            <IconButton label="올리기 결과 닫기" className="h-9 w-9" disabled={starting} onClick={() => void u.dismiss()}>
              <X size={15} />
            </IconButton>
          </div>
          {props.action}
        </>
      ) : (
        <>
          {other && <p className="mb-1.5 text-[11px] text-dim">다른 프로젝트의 올리기가 끝나거나 취소하면 이 프로젝트를 올릴 수 있습니다</p>}
          {!job.running && !!props.stale && (
            <p className="mb-1.5 text-[11px] text-tag-meta">멈춘 사이 올릴 목록이 바뀐 장 {props.stale} — 이어 올리기에서 지금 목록으로 다시 만들 수 있습니다</p>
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
            ) : (
              <>
                <Button
                  variant="primary"
                  onClick={() => {
                    // 옛 목록대로 올리면 바뀐 코드 주소에 뺀 그림이 올라간다 — 지금 목록으로 다시 만들기를 먼저 권한다
                    if (
                      props.stale &&
                      props.onRestart &&
                      window.confirm(
                        `멈춘 사이 올릴 목록이 바뀌었습니다 (${props.stale}장).\n남은 장을 취소하고 지금 목록으로 다시 올릴까요?\n'취소'를 누르면 이어 올리되 바뀐 장은 건너뜁니다.`
                      )
                    )
                      props.onRestart()
                    else void u.resume()
                  }}
                >
                  이어 올리기
                </Button>
                <Button
                  variant="danger"
                  onClick={() => window.confirm(`남은 ${c.pending}장을 올리지 않고 끝낼까요? 이미 올린 파일은 그대로입니다.`) && void u.cancel()}
                >
                  취소
                </Button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
