/**
 * 채팅용 이미지 프로토콜 창 — 올린(올릴) 그림의 주소·코드를 캐릭터 채팅 프롬프트에 붙일 글로 만든다.
 * 형식·캐릭터별 나누기·공백 줄이기·고른 캐릭터와 그림만, 글자 수(UTF-16)와 한도 경고, 프리셋 저장, 복사·파일로 저장.
 * 설정은 프로젝트에 남고(project.protocol), 프리셋은 모든 프로젝트가 같이 쓴다.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, Copy, Download, Trash2 } from 'lucide-react'
import { useProjects } from '../../project/store'
import {
  BUILTIN_PROTOCOL_PRESETS,
  buildProtocol,
  DEFAULT_PROTOCOL,
  normalizeProtocolPresets,
  PROTOCOL_FORMATS,
  protocolItems,
  selectItems,
  type ProtocolFormat,
  type ProtocolPresetBody,
  type ProtocolSettings
} from '../../project/protocol'
import type { UploadEntry } from '../../project/remote-plan'
import type { Project } from '../../project/types'
import type { R2Profile } from '../../remote/profiles'
import { isNative, saveTextAt } from '../../lib/native'
import { copyTextWithToast } from '../../lib/share'
import { cx } from '../../lib/util'
import { toast } from '../../stores/toast'
import { Button, IconButton, Row, Section, Select, Sheet, Toggle } from '../ui'
import { Chip, DraftInput, Field, NumberInput } from '../project/common'

const EXT: Record<ProtocolFormat, { ext: string; mime: string }> = {
  md: { ext: 'md', mime: 'text/markdown;charset=utf-8' },
  url: { ext: 'txt', mime: 'text/plain;charset=utf-8' },
  html: { ext: 'html', mime: 'text/html;charset=utf-8' },
  json: { ext: 'json', mime: 'application/json;charset=utf-8' },
  csv: { ext: 'csv', mime: 'text/csv;charset=utf-8' },
  custom: { ext: 'txt', mime: 'text/plain;charset=utf-8' }
}

const LINE_VARS = ['{code}', '{situation}', '{character}', '{folder}', '{url}'] as const

/** 프로젝트에 저장된 설정 (없으면 기본) */
export function projectProtocol(p: Pick<Project, 'protocol'>): ProtocolSettings {
  return p.protocol ?? DEFAULT_PROTOCOL
}

function presetBody(s: ProtocolSettings): ProtocolPresetBody {
  const { characters: _c, excluded: _e, ...rest } = s
  return rest
}

function sameBody(a: ProtocolPresetBody, b: ProtocolPresetBody): boolean {
  return (Object.keys(presetBody(DEFAULT_PROTOCOL)) as (keyof ProtocolPresetBody)[]).every((k) => a[k] === b[k])
}

async function saveAsFile(text: string, format: ProtocolFormat, project: Project): Promise<void> {
  const { ext, mime } = EXT[format]
  const name = `${project.name.trim() || 'NAIP'}_프로토콜.${ext}`
  if (isNative) {
    const saved = await saveTextAt(text, mime, project.sortFolder?.trim() || project.name.trim() || 'NAIP', name, true)
    toast(`Download/NAIP/${saved.path}에 저장했습니다`)
    return
  }
  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function ProtocolSheet(props: {
  project: Project
  entries: readonly UploadEntry[]
  profile: R2Profile | null
  /** 원격에 있는 키 (원격과 비교하기 전이면 null) */
  uploaded: ReadonlySet<string> | null
  onClose: () => void
}): ReactNode {
  const p = props.project
  const s = projectProtocol(p)
  const rawPresets = useProjects((st) => st.protocolPresets)
  const presets = useMemo(() => normalizeProtocolPresets(rawPresets), [rawPresets])
  const publicBase = props.profile?.publicBase ?? ''
  const set = (patch: Partial<ProtocolSettings>): void => useProjects.getState().patch(p.id, { protocol: { ...projectProtocol(useProjects.getState().projects.find((x) => x.id === p.id) ?? p), ...patch } })

  const all = useMemo(() => protocolItems(props.entries, publicBase), [props.entries, publicBase])
  const characters = useMemo(() => [...new Set(all.map((x) => x.character))], [all])
  const chosen = selectItems(all, s, props.uploaded)
  const result = buildProtocol(chosen, s, publicBase)
  const missingInfo = props.entries.length - all.length

  const allPresets = [...BUILTIN_PROTOCOL_PRESETS, ...presets]
  const current = allPresets.find((x) => sameBody(x.settings, presetBody(s)))
  const [picked, setPicked] = useState<string>(current?.id ?? '')
  useEffect(() => setPicked(current?.id ?? ''), [current?.id])
  const userPreset = presets.find((x) => x.id === picked)

  const toggleCharacter = (name: string): void => {
    const on = s.characters ? new Set(s.characters) : new Set(characters)
    if (on.has(name)) on.delete(name)
    else on.add(name)
    set({ characters: on.size === characters.length ? null : characters.filter((c) => on.has(c)) })
  }

  return (
    <Sheet
      title="채팅용 이미지 프로토콜"
      onClose={props.onClose}
      footer={
        <>
          <Button className="flex-1" disabled={!result.text} onClick={() => void saveAsFile(result.text, s.format, p).catch((e) => toast((e as Error).message, true))}>
            <Download size={16} />
            파일로 저장
          </Button>
          <Button variant="primary" className="flex-1" disabled={!result.text} onClick={() => void copyTextWithToast(result.text, '프로토콜을')}>
            <Copy size={16} />
            복사
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex items-end gap-2">
          <Field label="프리셋" className="min-w-0 flex-1">
            <Select
              label="프로토콜 프리셋"
              value={picked}
              options={[
                ...(current ? [] : [{ value: '', label: '(지금 설정 — 저장 안 함)' }]),
                ...allPresets.map((x) => ({ value: x.id, label: x.name }))
              ]}
              onChange={(id) => {
                const preset = allPresets.find((x) => x.id === id)
                if (!preset) return
                setPicked(id)
                set({ ...preset.settings })
              }}
            />
          </Field>
          {userPreset && (
            <IconButton
              label="프리셋 지우기"
              onClick={() => {
                if (window.confirm(`프리셋 "${userPreset.name}"을 지울까요?`)) useProjects.getState().removeProtocolPreset(userPreset.id)
              }}
            >
              <Trash2 size={17} />
            </IconButton>
          )}
          <Button
            onClick={() => {
              const name = window.prompt('프리셋 이름 (같은 이름이면 덮어씁니다)', userPreset?.name ?? '')
              if (name === null) return
              const id = useProjects.getState().saveProtocolPreset(name, presetBody(s))
              setPicked(id)
              toast('프리셋을 저장했습니다')
            }}
          >
            저장
          </Button>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-dim">형식</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="형식">
            {PROTOCOL_FORMATS.map((f) => (
              <Chip key={f.value} on={s.format === f.value} onClick={() => set({ format: f.value })}>
                {f.label}
              </Chip>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-line bg-field px-3">
          {s.format !== 'csv' && (
            <Row label="캐릭터별로 나누기">
              <Toggle label="캐릭터별로 나누기" checked={s.grouped} onChange={(grouped) => set({ grouped })} />
            </Row>
          )}
          {s.format !== 'csv' && s.format !== 'url' && s.format !== 'html' && (
            <Row label="짧게" hint="빈 줄을 없애고 코드를 한 줄에 이어 씁니다">
              <Toggle label="짧게" checked={s.compact} onChange={(compact) => set({ compact })} />
            </Row>
          )}
          <Row label="올린 그림만" hint={props.uploaded ? '원격에 있는 그림만 넣습니다' : '원격과 비교한 뒤에 걸러집니다'}>
            <Toggle label="올린 그림만" checked={s.onlyUploaded} onChange={(onlyUploaded) => set({ onlyUploaded })} />
          </Row>
        </div>

        {characters.length > 1 && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-dim">넣을 캐릭터</span>
            <div className="flex flex-wrap gap-1.5">
              {characters.map((c) => (
                <Chip key={c} on={!s.characters || s.characters.includes(c)} onClick={() => toggleCharacter(c)}>
                  {c}
                </Chip>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center gap-2" data-testid="protocol-count">
          <div className="min-w-0 flex-1">
            <div className={cx('font-mono text-lg tabular-nums', result.over ? 'text-danger' : 'text-fg')}>
              {result.count.toLocaleString()}
              {s.limit > 0 && <span className="text-sm text-dim"> / {s.limit.toLocaleString()}</span>}
              <span className="ml-1.5 text-xs text-dim">자 (UTF-16)</span>
            </div>
            <div className="text-[11px] text-dim">
              그림 {result.items}장{chosen.length !== all.length ? ` (전체 ${all.length}장 중)` : ''}
            </div>
          </div>
          <Field label="한도 (0 = 없음)">
            <NumberInput label="글자 수 한도" value={s.limit} min={0} max={1000000} onCommit={(limit) => set({ limit: Math.round(limit) })} />
          </Field>
        </div>
        {result.over > 0 && (
          <p className="flex gap-1.5 text-xs text-danger">
            <AlertTriangle size={14} className="shrink-0" />
            한도를 {result.over.toLocaleString()}자 넘었습니다 — "짧게"를 켜거나 캐릭터·그림을 줄여 보세요
          </p>
        )}
        {[...result.warnings, ...(missingInfo > 0 ? [`코드가 없는 그림 ${missingInfo}장은 넣지 않았습니다`] : [])].map((w) => (
          <p key={w} className="flex gap-1.5 text-xs text-tag-meta">
            <AlertTriangle size={14} className="shrink-0" />
            {w}
          </p>
        ))}

        <pre
          aria-label="만든 프로토콜"
          className="scroll-thin max-h-72 select-text overflow-auto whitespace-pre-wrap break-all rounded-lg border border-line bg-field p-3 font-mono text-xs leading-relaxed"
        >
          {result.text || ' '}
        </pre>

        <Section title={`그림 고르기 (${all.length - s.excluded.filter((k) => all.some((x) => x.key === k)).length}/${all.length})`} defaultOpen={false} persistKey="protocol-items">
          <ul className="flex flex-col gap-1 pb-2">
            {all.map((x) => {
              const off = s.excluded.includes(x.key)
              return (
                <li key={x.key}>
                  <label className="flex min-h-10 items-center gap-2 rounded-md bg-field px-2 text-xs">
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[var(--color-accent)]"
                      checked={!off}
                      onChange={() => set({ excluded: off ? s.excluded.filter((k) => k !== x.key) : [...s.excluded, x.key] })}
                    />
                    <span className="w-16 shrink-0 truncate">{x.character}</span>
                    <span className="w-10 shrink-0 font-mono">{x.code}</span>
                    <span className="min-w-0 flex-1 truncate text-dim">{x.situation}</span>
                    {props.uploaded && !props.uploaded.has(x.key) && <span className="shrink-0 text-[11px] text-tag-meta">안 올림</span>}
                  </label>
                </li>
              )
            })}
          </ul>
        </Section>

        <Section title="글 고치기" defaultOpen={false} persistKey="protocol-text">
          <div className="flex flex-col gap-2 pb-2">
            {s.format === 'md' && (
              <>
                <Field label="제목">
                  <DraftInput label="제목" value={s.title} onCommit={(title) => set({ title })} />
                </Field>
                <Field label="지침" hint="형식 줄 아래에 '-'로 붙습니다. 비우면 넣지 않습니다">
                  <DraftInput label="지침" value={s.instruction} onCommit={(instruction) => set({ instruction })} />
                </Field>
                <Field label="코드 목록 제목">
                  <DraftInput label="코드 목록 제목" value={s.codesTitle} onCommit={(codesTitle) => set({ codesTitle })} />
                </Field>
              </>
            )}
            {s.format === 'custom' && (
              <>
                <Field label="맨 앞 글" hint="{pattern} = 공개 주소 형식 (예: https://…/{폴더}/{code}.webp)">
                  <DraftInput label="맨 앞 글" value={s.before} onCommit={(before) => set({ before })} />
                </Field>
                <Field label="캐릭터 머리" hint="{character} {folder}. 비우면 넣지 않습니다">
                  <DraftInput label="캐릭터 머리" value={s.header} onCommit={(header) => set({ header })} />
                </Field>
              </>
            )}
            {(s.format === 'md' || s.format === 'custom') && (
              <Field label="그림 한 줄" hint={LINE_VARS.join(' ')}>
                <DraftInput label="그림 한 줄" value={s.line} onCommit={(line) => set({ line: line || DEFAULT_PROTOCOL.line })} className="font-mono" />
              </Field>
            )}
            {s.format !== 'md' && s.format !== 'custom' && <p className="text-xs text-dim">이 형식은 고칠 글이 없습니다 (마크다운·사용자 정의에서 고칠 수 있음)</p>}
            <Button variant="ghost" className="self-start" onClick={() => set({ ...presetBody(DEFAULT_PROTOCOL) })}>
              기본값으로
            </Button>
          </div>
        </Section>
      </div>
    </Sheet>
  )
}
