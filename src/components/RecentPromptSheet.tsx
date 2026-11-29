import { useState, type ReactNode } from 'react'
import { History, X } from 'lucide-react'
import { cx } from '../lib/util'
import { usePrompt } from '../stores/prompt'
import { recentKey, useRecentPrompts, type RecentPrompt } from '../stores/recentPrompts'
import { toast } from '../stores/toast'
import { Button, Empty, IconButton, Sheet } from './ui'

function when(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const two = (n: number): string => String(n).padStart(2, '0')
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return sameDay ? `${two(d.getHours())}:${two(d.getMinutes())}` : `${two(d.getMonth() + 1)}-${two(d.getDate())}`
}

/** 가변 칸 머리의 "최근" 단추 — 최근에 생성한 가변 프롬프트를 골라 다시 넣는다 */
export function RecentAdditionalButton(): ReactNode {
  const count = useRecentPrompts((s) => s.additional.length)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        aria-label="최근 가변 프롬프트"
        title="최근에 생성한 가변 프롬프트"
        onClick={() => setOpen(true)}
        // 누르는 곳 40px — 위로만 8px 넓힌다 (바로 아래는 가변 입력 칸, 위는 앞 칸과의 틈 8px. PromptPanel)
        className="relative flex h-8 items-center gap-1 rounded-md px-2 text-xs text-dim active:bg-raised before:absolute before:inset-x-0 before:-top-2 before:bottom-0 before:content-['']"
      >
        <History size={13} />
        최근{count ? <span className="font-mono tabular-nums">{count}</span> : null}
      </button>
      {open && <RecentAdditionalSheet onClose={() => setOpen(false)} />}
    </>
  )
}

function RecentAdditionalSheet(props: { onClose: () => void }): ReactNode {
  const list = useRecentPrompts((s) => s.additional)
  const current = usePrompt((s) => s.additional)
  const currentKey = recentKey(current)

  const pick = (r: RecentPrompt): void => {
    const prev = usePrompt.getState().additional
    usePrompt.getState().set({ additional: r.text })
    props.onClose()
    // 쓰던 가변을 덮어썼으면 되돌릴 수 있게
    if (prev.trim() && recentKey(prev) !== recentKey(r.text)) {
      toast('가변 프롬프트를 바꿨습니다', false, { label: '되돌리기', run: () => usePrompt.getState().set({ additional: prev }) })
    }
  }
  const remove = (r: RecentPrompt): void => {
    const before = useRecentPrompts.getState().additional
    useRecentPrompts.getState().remove(r.text)
    toast('목록에서 뺐습니다', false, { label: '되돌리기', run: () => useRecentPrompts.getState().restore(before) })
  }
  const clearAll = (): void => {
    const before = useRecentPrompts.getState().additional
    if (!window.confirm(`최근 가변 프롬프트 ${before.length}개를 모두 지울까요? (프롬프트 칸은 그대로입니다)`)) return
    useRecentPrompts.getState().clear()
    toast('최근 목록을 비웠습니다', false, { label: '되돌리기', run: () => useRecentPrompts.getState().restore(before) })
  }

  return (
    <Sheet
      title="최근 가변 프롬프트"
      onClose={props.onClose}
      footer={
        list.length > 0 && (
          <Button variant="danger" className="flex-1" onClick={clearAll}>
            모두 지우기
          </Button>
        )
      }
    >
      {list.length === 0 ? (
        <Empty>
          그림이 나온 가변 프롬프트가 최근 것부터 20개까지 여기에 쌓입니다. 눌러서 가변 칸에 다시 넣을 수 있습니다. (이 기기에만
          저장되고 백업에는 들어가지 않습니다)
        </Empty>
      ) : (
        <>
          <p className="mb-2 text-xs text-dim">눌러서 가변 칸에 넣습니다. 지금 가변 칸의 내용은 바뀝니다 (되돌릴 수 있음).</p>
          <ul className="flex flex-col gap-1.5">
            {list.map((r) => {
              const now = recentKey(r.text) === currentKey
              return (
                <li
                  key={r.text}
                  className={cx(
                    'flex items-start gap-1 rounded-lg border bg-field py-1 pl-3 pr-1',
                    now ? 'border-accent/60' : 'border-line'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => pick(r)}
                    className="min-w-0 flex-1 py-1.5 text-left active:opacity-70"
                  >
                    <span className="line-clamp-3 whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed">
                      {r.text}
                    </span>
                    <span className="mt-0.5 block text-[11px] text-dim">
                      {now ? <span className="text-accent">지금 가변 칸 · </span> : null}
                      {when(r.ts)}
                    </span>
                  </button>
                  <IconButton label="목록에서 빼기" onClick={() => remove(r)}>
                    <X size={17} />
                  </IconButton>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </Sheet>
  )
}
