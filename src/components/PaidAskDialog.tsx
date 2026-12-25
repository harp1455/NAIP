import { useEffect, useState, type ReactNode } from 'react'
import { useBackClose } from '../lib/back'
import { answerPaidAsk, registerPaidAskHost, usePaidAsk, type PaidAsk } from '../stores/paidAsk'
import { Button } from './ui'

function PaidAskBox(props: { ask: PaidAsk }): ReactNode {
  const [dontAsk, setDontAsk] = useState(false)
  const cancel = (): void => answerPaidAsk(false, false)
  useBackClose(cancel)
  const press = props.ask.kind === 'press'
  return (
    <div
      className="sheet-overlay fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-3 sm:items-center"
      // 생성 도중의 물음은 바깥을 눌러 닫지 않는다 (답할 때까지 보내지 않는다 — 실수로 멈추지 않게)
      onClick={(e) => press && e.target === e.currentTarget && cancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="paid-ask-title"
        aria-describedby="paid-ask-text"
        className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4"
      >
        <h2 id="paid-ask-title" className="text-base font-semibold">
          {props.ask.title}
        </h2>
        <p id="paid-ask-text" className="mt-1.5 text-sm leading-relaxed">
          {props.ask.message}
        </p>
        {press && (
          <label className="mt-2 flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              className="h-5 w-5 shrink-0 accent-[var(--color-accent)]"
              checked={dontAsk}
              onChange={(e) => setDontAsk(e.target.checked)}
            />
            다시 묻지 않기
          </label>
        )}
        <div className="mt-3 flex gap-2">
          <Button className="flex-1" onClick={cancel}>
            {props.ask.cancel}
          </Button>
          <Button variant="primary" className="flex-1" onClick={() => answerPaidAsk(true, dontAsk)}>
            {props.ask.ok}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** Anlas가 드는 생성을 묻는 창 — 앱에 하나 둔다 (없으면 window.confirm으로 묻는다) */
export function PaidAskDialog(): ReactNode {
  const pending = usePaidAsk((s) => s.pending)
  useEffect(() => registerPaidAskHost(), [])
  if (!pending) return null
  return <PaidAskBox key={`${pending.kind}:${pending.message}`} ask={pending} />
}
