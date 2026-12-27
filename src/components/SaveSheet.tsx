import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, FolderPlus } from 'lucide-react'
import * as db from '../lib/db'
import type { HistoryMeta } from '../lib/db'
import { ignoreReleaseClick } from '../lib/clickGuard'
import { cleanFileName } from '../lib/native'
import { outputFormat, outputRule } from '../lib/output'
import { saveImages, type SaveOptions } from '../lib/save'
import { cleanSaveFormat, cleanWebpQuality, saveFormatHint, SAVE_FORMATS, WEBP_QUALITIES, webpOutputOf, type SaveFormat } from '../lib/saveFormat'
import { assignName, clonePlan, defaultName, startPlan, type NamePlan } from '../lib/saveNames'
import { cx } from '../lib/util'
import { useSaver } from '../stores/saver'
import { useSettings } from '../stores/settings'
import { toast } from '../stores/toast'
import { Button, Select, Sheet, TextInput } from './ui'

const ROOT = ''
/** 목록에 보여 주는 장수 — 더 많이 골랐으면 앞쪽만 보이고 나머지는 같은 규칙으로 저장한다 */
const ROWS = 100

/** 고른 이미지를 폴더·파일 형식·이름·메타데이터 유무를 정해 갤러리(Pictures/NAIP/폴더)에 저장한다 */
export function SaveSheet(): ReactNode {
  const { items, ids: openIds, onDone, close } = useSaver()
  const settings = useSettings()
  const ids = openIds ?? items?.map((m) => m.id) ?? []
  const [folder, setFolder] = useState(settings.saveFolder)
  const [strip, setStrip] = useState(settings.stripMeta)
  const [format, setFormat] = useState<SaveFormat>(cleanSaveFormat(settings.saveFormat))
  const [quality, setQuality] = useState(cleanWebpQuality(settings.webpQuality))
  const [names, setNames] = useState<Record<number, string>>({})
  const [mode, setMode] = useState<'auto' | 'manual'>(ids.length > ROWS ? 'auto' : settings.nameMode)
  const [base, setBase] = useState(typeof settings.saveBase === 'string' ? settings.saveBase : '')
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  // 목록에 보일 앞쪽 그림 (나머지는 저장할 때 조금씩 읽는다)
  const [known, setKnown] = useState<Map<number, HistoryMeta>>(() => new Map((items ?? []).map((m) => [m.id, m])))
  // 이번에 저장한 장 (id → 경로). 일부가 실패한 뒤 다시 누르면 남은 장만 저장한다
  const done = useRef(new Map<number, string>())
  const gone = useRef(new Set<number>())
  /** 원본 파일이 없어 저장할 수 없는 장 */
  const missing = useRef(new Set<number>())
  /** 같은 이름이 있어 기기가 이름을 바꿔 저장한 장 */
  const renamed = useRef(new Set<number>())
  const [, setTick] = useState(0)
  // 저장을 시작할 때 정한 이름 — 다시 누를 때도 그대로 쓴다 (설정을 바꾸면 남은 장의 이름을 새로 정한다)
  const plan = useRef<{ key: string; plan: NamePlan } | null>(null)

  // 꾹 눌러 열었을 때 손을 떼는 click이 아래쪽 "N장 저장"을 누르지 않게 (새로 누른 것만 받는다)
  useLayoutEffect(() => ignoreReleaseClick(window), [])

  // 하나씩 지정으로 열리면(지난번에 그렇게 저장했으면) 칸을 비워 두지 않고 쓸 이름(날짜·시드 기본 이름)을 채워 둔다
  useEffect(() => {
    if (mode !== 'manual') return
    const fill: Record<number, string> = {}
    for (const id of ids.slice(0, ROWS)) {
      const m = known.get(id)
      if (m && names[id] === undefined) fill[id] = defaultName(m)
    }
    if (Object.keys(fill).length) setNames((n) => ({ ...fill, ...n }))
  }, [mode, known]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const need = ids.slice(0, ROWS).filter((id) => !known.has(id))
    if (!need.length) return
    let live = true
    db.getMetas(need)
      .then((metas) => {
        if (!live) return
        setKnown((k) => new Map([...k, ...metas.map((m) => [m.id, m] as const)]))
      })
      // 목록만 비어 보인다 (저장할 때 다시 읽는다)
      .catch((e: unknown) => console.warn('저장할 그림 정보를 읽지 못했습니다', e))
    return () => {
      live = false
    }
  }, [openIds]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!items) return null

  const count = ids.length
  const folders = settings.saveFolders.includes(folder) || folder === ROOT ? settings.saveFolders : [...settings.saveFolders, folder]
  const busy = progress !== null
  const cleanBase = cleanFileName(base)
  const opts: SaveOptions = { folder, strip, format, webpQuality: quality, mode, base: cleanBase, names }
  const rule = outputRule(null, strip, webpOutputOf(format, quality))
  const planKey = JSON.stringify([folder, mode, mode === 'auto' ? cleanBase : names])
  const skip = (id: number): boolean => done.current.has(id) || gone.current.has(id) || missing.current.has(id)
  const todo = ids.filter((id) => !skip(id))
  const savedCount = done.current.size

  // 목록에 보일 이름 — 정해 둔 계획(있으면)에 이어서, 아직 저장하지 않은 장을 고른 순서대로
  const preview = (() => {
    const p = plan.current?.key === planKey ? clonePlan(plan.current.plan) : startPlan(opts, settings.nameCounters, todo.length)
    const out = new Map<number, string>()
    for (const id of ids.slice(0, ROWS)) {
      if (skip(id)) continue
      const m = known.get(id)
      // 아직 읽지 못한 장이 있으면 그 뒤 번호는 읽은 뒤에 보여 준다 (순서대로 매기므로)
      if (!m) break
      out.set(id, assignName(m, opts, p))
    }
    return out
  })()
  const startAt = plan.current?.key === planKey ? plan.current.plan.startAt : startPlan(opts, settings.nameCounters, todo.length).startAt

  const addFolder = (): void => {
    const name = cleanFileName(window.prompt('새 폴더 이름 (Pictures/NAIP 안에 만들어집니다)', '') ?? '')
    if (!name) return
    if (!settings.saveFolders.includes(name)) settings.patch({ saveFolders: [...settings.saveFolders, name] })
    setFolder(name)
  }

  const save = async (): Promise<void> => {
    setError(null)
    // 다음 "바로 저장"과 자동 저장이 이 설정을 쓴다 (하나씩 지정이면 날짜·시드 기본 이름)
    settings.patch({
      saveFolder: folder,
      stripMeta: strip,
      saveFormat: format,
      webpQuality: quality,
      nameMode: mode,
      saveBase: mode === 'auto' ? cleanBase : ''
    })
    if (plan.current?.key !== planKey) {
      plan.current = { key: planKey, plan: startPlan(opts, useSettings.getState().nameCounters, todo.length) }
    }
    const before = done.current.size
    const namePlan = plan.current.plan
    setProgress(0)
    let failure: Error | null
    try {
      failure = await saveImages(todo, opts, namePlan, done.current, {
        load: async (part) => {
          const have = part.map((id) => known.get(id)).filter((m): m is HistoryMeta => !!m)
          const rest = part.filter((id) => !known.has(id))
          return rest.length ? [...have, ...(await db.getMetas(rest))] : have
        },
        onSaved: () => setProgress(done.current.size - before),
        onRenamed: (id) => renamed.current.add(id),
        onGone: (id) => gone.current.add(id),
        onMissing: (id) => missing.current.add(id)
      })
    } catch (e) {
      // 예상 못 한 오류도 실패로 보여 준다 — 시트가 "저장 중"으로 멈춰 닫히지 않게
      failure = e instanceof Error ? e : new Error(String(e))
    } finally {
      setProgress(null)
      setTick((t) => t + 1)
    }
    const left = ids.filter((id) => !skip(id)).length
    if (failure && left) {
      setError(`${done.current.size}장 저장, ${left}장 남음 — ${failure.message} · 다시 누르면 남은 ${left}장만 저장합니다`)
      return
    }
    const unsaved = [
      missing.current.size && `원본 파일이 없는 ${missing.current.size}장`,
      gone.current.size && `히스토리에서 지워진 ${gone.current.size}장`
    ].filter(Boolean)
    // 같은 이름이 있어 기기가 "이름 (1)"처럼 바꿔 저장한 장 — 바란 이름과 다르니 알린다
    const renamedNote = renamed.current.size ? ` — ${renamed.current.size}장은 같은 이름이 있어 이름을 바꿔 저장했습니다` : ''
    if (failure) toast(failure.message, true)
    else if (unsaved.length)
      toast(`${done.current.size ? `${done.current.size}장 저장 — ` : ''}${unsaved.join(', ')}은 저장하지 못했습니다`, true)
    else if (count > 1) toast(`${done.current.size}장을 저장했습니다${renamedNote}`)
    else if (done.current.size) toast(`저장했습니다: ${[...done.current.values()][0]}${renamedNote ? ' (같은 이름이 있어 이름을 바꿈)' : ''}`)
    onDone?.()
    close()
  }

  const choice = (active: boolean): string =>
    cx(
      'h-11 flex-1 rounded-lg border text-sm',
      active ? 'border-accent bg-accent/15 text-accent' : 'border-line bg-field text-dim'
    )
  const label = busy
    ? `저장 중 ${progress}/${todo.length}`
    : savedCount > 0 && todo.length < count
      ? `남은 ${todo.length}장 저장`
      : `${count}장 저장`

  return (
    <Sheet
      top
      title={`${count}장 저장`}
      onClose={() => !busy && close()}
      footer={
        <>
          <Button onClick={close} disabled={busy}>
            {savedCount > 0 ? '닫기' : '취소'}
          </Button>
          <Button variant="primary" className="flex-1" disabled={busy || todo.length === 0} onClick={() => void save()}>
            {label}
          </Button>
        </>
      }
    >
      {error && (
        <p role="alert" className="mb-2 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          {error}
        </p>
      )}
      <div className="text-xs text-dim">저장 폴더</div>
      <div className="mt-1 flex gap-1.5">
        <Select
          label="저장 폴더"
          className="min-w-0 flex-1"
          value={folder}
          options={[
            { value: ROOT, label: 'Pictures/NAIP (기본)' },
            ...folders.map((f) => ({ value: f, label: `Pictures/NAIP/${f}` }))
          ]}
          onChange={setFolder}
        />
        <Button onClick={addFolder}>
          <FolderPlus size={16} />새 폴더
        </Button>
      </div>

      <div className="mt-3 text-xs text-dim">파일 형식</div>
      <div className="mt-1 flex gap-1.5" role="radiogroup" aria-label="파일 형식">
        {SAVE_FORMATS.map((f) => (
          <button
            key={f.value}
            type="button"
            role="radio"
            aria-checked={format === f.value}
            className={choice(format === f.value)}
            onClick={() => setFormat(f.value)}
          >
            {f.label}
          </button>
        ))}
      </div>
      {format === 'webp' && (
        <Select
          label="WebP 품질"
          className="mt-1.5"
          value={quality}
          options={WEBP_QUALITIES.map((q) => ({ value: q, label: `품질 ${Math.round(q * 100)}${q === 0.9 ? ' (권장)' : ''}` }))}
          onChange={setQuality}
        />
      )}
      <p className="mt-1 text-xs text-dim">{saveFormatHint(format, strip)}</p>

      <div className="mt-3 text-xs text-dim">NAI 메타데이터 (프롬프트·설정 정보)</div>
      <div className="mt-1 flex gap-1.5" role="radiogroup" aria-label="NAI 메타데이터">
        <button type="button" role="radio" aria-checked={!strip} className={choice(!strip)} onClick={() => setStrip(false)}>
          남기기
        </button>
        <button type="button" role="radio" aria-checked={strip} className={choice(strip)} onClick={() => setStrip(true)}>
          지우고 저장
        </button>
      </div>
      <p className="mt-1 text-xs text-dim">
        {strip
          ? '파일에서 프롬프트·시드 등 생성 정보를 모두 지웁니다. 그림은 그대로이고, 앱 히스토리의 정보는 남습니다.'
          : format === 'png'
            ? '원본 파일 그대로 저장합니다. 다른 사람이 파일에서 프롬프트를 읽을 수 있습니다.'
            : 'NovelAI가 만드는 WebP와 같은 자리에 생성 정보를 남깁니다. 다른 사람이 파일에서 프롬프트를 읽을 수 있습니다.'}
      </p>

      <div className="mt-3 text-xs text-dim">파일 이름</div>
      <div className="mt-1 flex gap-1.5" role="radiogroup" aria-label="파일 이름 정하는 방식">
        <button type="button" role="radio" aria-checked={mode === 'auto'} className={choice(mode === 'auto')} onClick={() => setMode('auto')}>
          자동 (번호)
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'manual'}
          disabled={count > ROWS}
          className={cx(choice(mode === 'manual'), 'disabled:opacity-40')}
          onClick={() => {
            // 자동으로 매겨진 이름에서 이어서 고칠 수 있게 넘겨준다
            setNames(Object.fromEntries([...preview].map(([id, name]) => [id, name])))
            setMode('manual')
          }}
        >
          하나씩 지정
        </button>
      </div>
      {count > ROWS && <p className="mt-1 text-xs text-dim">하나씩 지정은 {ROWS}장까지 고를 때만 쓸 수 있습니다.</p>}
      {mode === 'auto' && (
        <>
          <div className="mt-1.5">
            <TextInput label="이름" value={base} onChange={setBase} placeholder="이름 (비우면 날짜·시드로 자동)" />
          </div>
          <p className="mt-1 text-xs text-dim">
            {cleanBase
              ? `"${cleanBase}_번호"로 저장합니다.${startAt > 1 ? ` 이 폴더에서 쓰던 번호에 이어 ${startAt}번부터 매깁니다.` : ''}`
              : '이름을 적으면 뒤에 번호를 붙이고, 비워 두면 날짜와 시드로 된 이름을 자동으로 붙입니다.'}
          </p>
        </>
      )}

      <ul className="mt-2 flex flex-col gap-1.5">
        {ids.slice(0, ROWS).map((id) => {
          const m = known.get(id)
          const savedPath = done.current.get(id)
          return (
            <li key={id} className="flex items-center gap-2">
              {m?.thumb ? (
                <img src={m.thumb} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" />
              ) : (
                <span className="h-12 w-12 shrink-0 rounded-md bg-raised" />
              )}
              <div className="min-w-0 flex-1">
                {savedPath ? (
                  <p className="flex items-center gap-1 truncate font-mono text-[13px] text-ok" data-testid="saved-name">
                    <Check size={14} strokeWidth={3} className="shrink-0" />
                    <span className="truncate">{savedPath}</span>
                  </p>
                ) : mode === 'manual' && m ? (
                  <TextInput
                    label={`seed ${m.seed} 파일 이름`}
                    value={names[id] ?? ''}
                    placeholder={defaultName(m)}
                    onChange={(v) => setNames({ ...names, [id]: v })}
                    className="font-mono !text-[13px]"
                  />
                ) : (
                  <p className="truncate font-mono text-[13px]" data-testid="auto-name">
                    {preview.has(id) && m ? `${preview.get(id)}.${outputFormat(rule, m.mime).ext}` : skip(id) ? '' : '…'}
                  </p>
                )}
                {!savedPath && m?.saved && <p className="mt-0.5 truncate text-[11px] text-ok">이미 저장됨: {m.saved}</p>}
                {gone.current.has(id) && <p className="mt-0.5 text-[11px] text-danger">히스토리에서 지워졌습니다</p>}
                {missing.current.has(id) && <p className="mt-0.5 text-[11px] text-danger">원본 파일이 없어 저장하지 못했습니다</p>}
              </div>
            </li>
          )
        })}
      </ul>
      {count > ROWS && (
        <p className="mt-2 text-center text-xs text-dim">
          외 {count - ROWS}장도 같은 규칙으로 이어서 저장합니다
        </p>
      )}
    </Sheet>
  )
}
