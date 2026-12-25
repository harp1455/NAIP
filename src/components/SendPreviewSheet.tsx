import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Copy, Dices } from 'lucide-react'
import { useBackClose } from '../lib/back'
import { copyTextWithToast } from '../lib/share'
import { countPromptTokens, type TokenCounts } from '../lib/tokens'
import { cx } from '../lib/util'
import { MODELS } from '../nai/constants'
import { unresolvedFragments } from '../nai/fragments'
import { isMediumEffortModel, promptTokenLimit } from '../nai/models'
import { useCharacters } from '../stores/characters'
import { useFragments } from '../stores/fragments'
import { previewNextSend, promptTextsOf, useGeneration } from '../stores/generation'
import { useFragmentSeq } from '../stores/fragmentSeq'
import { usePrompt } from '../stores/prompt'
import { useSource } from '../stores/source'
import { answerTokenWarn, registerTokenWarnHost, useTokenWarn } from '../stores/tokenWarn'
import { Button, IconButton, Sheet } from './ui'

/** 요청 모델 id → 화면 이름 (인페인트 모델은 "… 인페인트") */
export function sentModelLabel(model: string): string {
  const inpaint = model.endsWith('-inpainting')
  const base = inpaint ? model.slice(0, -'-inpainting'.length) : model
  const label = MODELS.find((m) => m.value === base)?.label ?? base
  return inpaint ? `${label} 인페인트` : label
}

/** 보낼 문장 한 덩어리 — 제목·토큰 수·복사 단추와 본문 */
function Block(props: {
  title: ReactNode
  right?: ReactNode
  text: string
  /** 복사 알림에 쓸 말 ("프롬프트를") */
  what: string
  copyLabel: string
  sub?: boolean
}): ReactNode {
  return (
    <section className={cx('rounded-lg border border-line', props.sub ? 'bg-panel' : 'bg-field')}>
      <div className="flex min-h-10 items-center gap-2 pl-3 pr-1">
        <h3 className="min-w-0 flex-1 truncate text-sm">{props.title}</h3>
        {props.right}
        <IconButton label={props.copyLabel} disabled={!props.text} onClick={() => void copyTextWithToast(props.text, props.what)}>
          <Copy size={16} />
        </IconButton>
      </div>
      <p className="select-text whitespace-pre-wrap break-words border-t border-line px-3 py-2 font-mono text-xs leading-relaxed">
        {props.text || <span className="font-sans text-dim">(비어 있음)</span>}
      </p>
    </section>
  )
}

/**
 * "보낼 문장 보기" — 다음 한 장(메인 프롬프트로 생성)에 실제로 보낼 문장. 실제 생성과 같은 함수(previewNextSend →
 * composeItem → buildGenerateImagePayload)로 만든다: 주석을 빼고, 조각·무작위 슬롯을 한 번 뽑고, 퀄리티 태그·
 * 배경 투명 태그·UC 프리셋을 붙인 그대로
 */
export function SendPreviewSheet(props: { onClose: () => void }): ReactNode {
  // 화면 내용이 바뀌면 다시 만든다
  const prompt = usePrompt()
  const cast = useCharacters()
  const source = useSource()
  const fragments = useFragments((f) => f.fragments)
  const fragmentNext = useFragmentSeq((f) => f.next)
  const warnOff = useTokenWarn((s) => s.off)
  // 생성 중이거나 대기열이 있으면 지금 누른 배치는 그 배치들이 끝난 뒤에 돈다 — 순차 자리가 그만큼 넘어가 있다
  const busy = useGeneration((s) => s.running || s.queue.length > 0)
  const [roll, setRoll] = useState(0)
  const preview = useMemo(
    () => previewNextSend(Math.random),
    [prompt, cast, source, fragments, fragmentNext, roll] // eslint-disable-line react-hooks/exhaustive-deps
  )
  const ready = typeof preview !== 'string'
  const model = ready ? preview.model : prompt.params.model
  const limit = promptTokenLimit(model)
  const positive = ready ? promptTextsOf(preview.payload) : []
  const negative = ready ? String(preview.payload.parameters.negative_prompt ?? '') : ''
  const charNegatives = ready
    ? (preview.payload.parameters.v4_negative_prompt as { caption: { char_captions: { char_caption: string }[] } }).caption.char_captions.map(
        (c) => c.char_caption
      )
    : []

  // 없는(또는 빈) 조각 — 이름이 글자 그대로 보내진다
  const missing = ready ? unresolvedFragments([...positive, negative, ...charNegatives]) : []

  // 토큰 수 (보낼 문장 그대로 센다) — 메인 + 캐릭터 프롬프트 합이 한도와 비교된다
  const [pos, setPos] = useState<TokenCounts | null>(null)
  const [neg, setNeg] = useState<TokenCounts | null>(null)
  const posKey = positive.join('\u0000')
  const negKey = [negative, ...charNegatives].join('\u0000')
  useEffect(() => {
    let live = true
    setPos(null)
    setNeg(null)
    void countPromptTokens(model, posKey.split('\u0000'), true).then((r) => live && setPos(r))
    void countPromptTokens(model, negKey.split('\u0000'), true).then((r) => live && setNeg(r))
    return () => {
      live = false
    }
  }, [model, posKey, negKey])

  const count = (c: TokenCounts | null, i: number): string => (c ? `${c.each[i] ?? 0}토큰` : '…')
  const total = (c: TokenCounts | null): ReactNode => (
    <span
      className={cx('shrink-0 font-mono text-xs tabular-nums', c && c.total > limit ? 'text-danger' : 'text-dim')}
      title="캐릭터 프롬프트를 합친 토큰 수 / 토큰 한도"
    >
      {c ? c.total : '…'}/{limit}
    </span>
  )

  return (
    <Sheet
      title="보낼 문장 보기"
      onClose={props.onClose}
      footer={
        <Button className="flex-1" onClick={() => setRoll((n) => n + 1)}>
          <Dices size={16} />
          다시 뽑기
        </Button>
      }
    >
      {!ready ? (
        <p className="text-sm text-danger">{preview}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-dim">
            다음 한 장에 보낼 문장입니다 · {sentModelLabel(model)}
            {preview.inpaint ? ' (인페인트는 인페인트 모델로 요청)' : ''}
          </p>
          <p className="rounded-md bg-raised px-2.5 py-1.5 text-xs">
            조각·무작위 슬롯은 한 번 뽑은 예시입니다. 실제로는 장마다 새로 뽑습니다. 주석(#) 줄과 꺼 둔 부분은 빼고 보냅니다.
          </p>
          {busy && (
            <p className="rounded-md bg-accent/10 px-2.5 py-1.5 text-xs text-accent">
              생성 중·대기 중인 배치가 있습니다 — 지금 누르면 그 배치들이 끝난 뒤에 돌아, 순차 슬롯·변형·조각은 그만큼 넘어간 자리에서 뽑습니다.
              여기 보이는 것과 다를 수 있습니다.
            </p>
          )}
          {preview.notes.map((n) => (
            <p key={n} className="text-xs text-danger">
              {n}
            </p>
          ))}
          {pos && pos.total > limit && (
            <p role="alert" className="rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
              토큰 한도({limit})를 넘어 뒷부분이 잘립니다 — 지금 {pos.total}
            </p>
          )}
          {missing.length > 0 && (
            <p role="alert" className="rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
              없는 조각 {missing.length}개: {missing.map((m) => `<${m}>`).join(', ')} — 이름이 글자 그대로 보내집니다
            </p>
          )}

          <Block
            title="프롬프트"
            right={
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-dim">
                {positive.length > 1 && <span>{count(pos, 0)} · 합계</span>}
                {total(pos)}
              </span>
            }
            text={positive[0] ?? ''}
            what="프롬프트를"
            copyLabel="프롬프트 복사"
          />
          <Block
            title={isMediumEffortModel(model) ? '네거티브 (Medium: Heavy 프리셋만)' : '네거티브 (UC 프리셋 포함)'}
            right={<span className="shrink-0 font-mono text-xs tabular-nums text-dim">{neg ? `${neg.total}/${limit}` : '…'}</span>}
            text={negative}
            what="네거티브를"
            copyLabel="네거티브 복사"
          />

          {preview.chars.map((c, i) => (
            <div key={i} className="flex flex-col gap-1.5 rounded-lg border border-line p-1.5">
              <Block
                title={`캐릭터 ${i + 1}${c.name ? ` · ${c.name}` : ''}`}
                right={<span className="shrink-0 text-xs text-dim">{count(pos, i + 1)}</span>}
                text={positive[i + 1] ?? ''}
                what="캐릭터 프롬프트를"
                copyLabel={`캐릭터 ${i + 1} 프롬프트 복사`}
              />
              <Block
                sub
                title="캐릭터 네거티브"
                text={charNegatives[i] ?? ''}
                what="캐릭터 네거티브를"
                copyLabel={`캐릭터 ${i + 1} 네거티브 복사`}
              />
            </div>
          ))}

          <p className="text-xs text-dim">씬으로 생성하면 이 뒤에 씬 프롬프트가 붙습니다.</p>
          {warnOff && (
            <div className="flex items-center gap-2 rounded-md border border-line px-2.5 py-1">
              <span className="min-w-0 flex-1 text-xs text-dim">생성 전 토큰 한도 경고가 꺼져 있습니다</span>
              <button
                type="button"
                className="h-9 shrink-0 rounded-md px-2 text-xs text-accent active:bg-raised"
                onClick={() => useTokenWarn.getState().setOff(false)}
              >
                다시 켜기
              </button>
            </div>
          )}
        </div>
      )}
    </Sheet>
  )
}

function TokenLimitAsk(props: { message: string }): ReactNode {
  const [dontAsk, setDontAsk] = useState(false)
  const cancel = (): void => answerTokenWarn(false, false)
  useBackClose(cancel)
  return (
    <div
      className="sheet-overlay fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-3 sm:items-center"
      onClick={(e) => e.target === e.currentTarget && cancel()}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="token-limit-title"
        aria-describedby="token-limit-text"
        className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4"
      >
        <h2 id="token-limit-title" className="text-base font-semibold">
          토큰 한도를 넘었습니다
        </h2>
        <p id="token-limit-text" className="mt-1.5 text-sm leading-relaxed">
          {props.message}
        </p>
        <p className="mt-1 text-xs text-dim">프롬프트 칸의 "보낼 문장"에서 무엇이 보내지는지 볼 수 있습니다.</p>
        <label className="mt-2 flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            className="h-5 w-5 shrink-0 accent-[var(--color-accent)]"
            checked={dontAsk}
            onChange={(e) => setDontAsk(e.target.checked)}
          />
          다시 묻지 않기
        </label>
        <div className="mt-2 flex gap-2">
          <Button className="flex-1" onClick={cancel}>
            취소
          </Button>
          <Button variant="primary" className="flex-1" onClick={() => answerTokenWarn(true, dontAsk)}>
            그래도 생성
          </Button>
        </div>
      </div>
    </div>
  )
}

/** 생성 전 토큰 한도 경고 창 — 앱에 하나 둔다 (없으면 window.confirm으로 묻는다) */
export function TokenLimitDialog(): ReactNode {
  const pending = useTokenWarn((s) => s.pending)
  useEffect(() => registerTokenWarnHost(), [])
  if (!pending) return null
  return <TokenLimitAsk key={pending.message} message={pending.message} />
}
