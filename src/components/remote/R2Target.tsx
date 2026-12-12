/**
 * 내보내기의 "저장할 곳 R2" — 연결·올릴 폴더·충돌 처리, (정리 방식) 주소 규칙·이미지 코드·폴더 이름,
 * 원격과 비교한 미리보기(새로·같음·바뀜·원격에 다른 파일), 아래 줄의 올리기(UploadBar).
 * 정리 방식은 남긴 그림에 캐릭터별 코드를 자동으로 매긴다 (한 번 매긴 코드는 바뀌지 않는다).
 */
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, Copy, RefreshCw, UploadCloud } from 'lucide-react'
import { useProjects } from '../../project/store'
import { describePreset } from '../../project/presets'
import {
  characterFolder,
  generateRemoteEntries,
  REMOTE_STATUS_LABEL,
  sortRemoteEntries,
  sortRemoteSettings,
  sourceSig,
  type RemotePlan,
  type RemoteStatus,
  type UploadEntry
} from '../../project/remote-plan'
import { assignPickCodes, codedPicksByCharacter, pickCodeClashes, projectPicks, sortCodeSettings } from '../../project/sort'
import type { PickedImage, Project, ProjectRemoteSettings } from '../../project/types'
import { compareWithRemote, entriesToSend, statusCounts, type CompareResult } from '../../remote/compare'
import { publicUrl } from '../../remote/keys'
import { cleanPrefix, profileLabel, readR2Keys, s3For, useR2, type R2Profile } from '../../remote/profiles'
import { useUploads, type ConflictPolicy } from '../../remote/uploader'
import { getStorage } from '../../storage'
import { copyTextWithToast } from '../../lib/share'
import { cx } from '../../lib/util'
import { toast } from '../../stores/toast'
import { Button, Empty, Row, Section, Select, Toggle } from '../ui'
import { DraftInput, Field, NumberInput, Segmented, useKeptScroll } from '../project/common'
import { ProfileSheet } from './ProfileSheet'
import { UploadBar } from './UploadBar'

const R2Browser = lazy(() => import('./R2Browser'))

const STATUS_STYLE: Record<RemoteStatus, string> = {
  new: 'text-ok',
  same: 'text-dim',
  changed: 'text-accent',
  conflict: 'text-danger'
}

const PATH_VARS = ['character', 'code', 'situation', 'project', 'index'] as const

/** 이 프로젝트가 쓸 연결 (정한 것이 지워졌으면 기본 연결) */
export function projectProfile(p: Pick<Project, 'remote'>, profiles: readonly R2Profile[], defaultId: string | null): R2Profile | null {
  return profiles.find((x) => x.id === p.remote?.profileId) ?? profiles.find((x) => x.id === defaultId) ?? profiles[0] ?? null
}

/** 올릴 폴더 — 프로젝트에서 정한 것, 없으면 연결의 기본 경로 */
export function projectPrefix(p: Pick<Project, 'remote'>, profile: R2Profile | null): string {
  return cleanPrefix(p.remote?.prefix ?? profile?.prefix ?? '')
}

export function planForProject(p: Project, presets: Parameters<typeof sortRemoteEntries>[1], prefix: string): RemotePlan & { newCodes: { key: string; slot: number; code: string }[] } {
  return p.mode === 'sort' ? { ...sortRemoteEntries(p, presets, prefix), newCodes: [] } : generateRemoteEntries(p, presets, prefix)
}

function setRemote(p: Project, profile: R2Profile | null, patch: Partial<ProjectRemoteSettings>): void {
  const cur: ProjectRemoteSettings = { profileId: p.remote?.profileId ?? profile?.id ?? null, policy: p.remote?.policy ?? 'skip', ...(p.remote?.prefix !== undefined ? { prefix: p.remote.prefix } : {}) }
  useProjects.getState().patch(p.id, { remote: { ...cur, ...patch } })
}

function useCompare(profile: R2Profile | null, entries: readonly UploadEntry[], refresh: number): { result: CompareResult | null; busy: boolean } {
  const sig = entries.map((e) => `${e.key}|${sourceSig(e)}`).join('\n')
  const [state, setState] = useState<{ sig: string; result: CompareResult } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!profile || !entries.length) return
    let live = true
    const t = window.setTimeout(() => {
      setBusy(true)
      void (async () => {
        try {
          const repo = (await getStorage()).remote
          const keys = await readR2Keys(profile.id)
          const result = await compareWithRemote(entries, {
            records: (k) => repo.getObjects(profile.id, k),
            list: async (prefix, limit) => (await s3For(profile, undefined, keys)).listAll(prefix, limit)
          })
          if (live) setState({ sig, result })
        } catch (e) {
          if (live) toast(`원격과 비교하지 못했습니다: ${(e as Error).message}`, true)
        } finally {
          if (live) setBusy(false)
        }
      })()
    }, 500)
    return () => {
      live = false
      window.clearTimeout(t)
    }
  }, [profile, sig, refresh]) // eslint-disable-line react-hooks/exhaustive-deps
  return { result: state?.sig === sig ? state.result : null, busy }
}

/** 정리 방식: 주소 규칙·코드 규칙·캐릭터 폴더 이름 */
function SortAddressRules(props: { project: Project }): ReactNode {
  const p = props.project
  const settings = sortRemoteSettings(p)
  const codes = sortCodeSettings(p)
  const groups = codedPicksByCharacter(p)
  const patchRemote = (x: Partial<typeof settings>): void => useProjects.getState().patch(p.id, { sortRemote: { ...settings, ...x } })
  return (
    <Section title="주소 규칙" persistKey="r2-sort-rules">
      <div className="flex flex-col gap-2 pb-2">
        <Field label="경로 (확장자 제외)" hint="올릴 폴더 뒤에 붙습니다. {character}는 아래 폴더 이름으로 바뀝니다">
          <DraftInput label="경로 템플릿" value={settings.pathTemplate} onCommit={(v) => patchRemote({ pathTemplate: v.trim() || '{character}/{code}' })} className="font-mono" />
        </Field>
        <div className="flex flex-wrap gap-1" aria-label="변수">
          {PATH_VARS.map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => patchRemote({ pathTemplate: `${settings.pathTemplate}${settings.pathTemplate.endsWith('/') ? '' : '_'}{${v}}` })}
              className="h-7 rounded-md border border-line px-1.5 font-mono text-[11px] text-dim active:bg-raised"
            >
              {`{${v}}`}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Field label="이미지 코드 규칙" hint="{n:02} → 01, 02 … 캐릭터마다 따로 셉니다">
            <DraftInput
              label="코드 규칙"
              value={codes.pattern}
              onCommit={(pattern) => useProjects.getState().patch(p.id, { sortCodes: { ...codes, pattern: pattern.trim() || '{n:02}' } })}
              className="font-mono"
            />
          </Field>
          <Field label="첫 번호">
            <NumberInput label="첫 번호" value={codes.start} min={0} max={9999} onCommit={(start) => useProjects.getState().patch(p.id, { sortCodes: { ...codes, start } })} />
          </Field>
        </div>
        <Button
          variant="ghost"
          className="self-start"
          onClick={() => {
            if (
              window.confirm(
                '남긴 그림의 코드를 지금 순서대로 다시 매길까요?\n이미 채팅 프롬프트에 넣은 코드나 올린 주소가 다른 그림을 가리키게 될 수 있습니다.'
              )
            )
              useProjects.getState().renumberPickCodes(p.id)
          }}
        >
          번호 다시 매기기
        </Button>
        {groups.length > 0 && (
          <div className="rounded-lg border border-line bg-field px-3 py-1">
            <div className="py-1 text-xs text-dim">캐릭터 폴더 이름 (주소에 쓸 영문 이름 — 비우면 캐릭터 이름 그대로)</div>
            {groups.map((g) => (
              <Row key={g.character} label={g.character} hint={`${g.picks.length}장`}>
                <div className="w-36">
                  <DraftInput
                    label={`${g.character} 폴더 이름`}
                    value={settings.folders[g.character] ?? ''}
                    placeholder={g.character}
                    onCommit={(v) => {
                      const folders = { ...settings.folders }
                      if (v.trim()) folders[g.character] = v.trim()
                      else delete folders[g.character]
                      patchRemote({ folders })
                    }}
                    className="font-mono"
                  />
                </div>
              </Row>
            ))}
          </div>
        )}
      </div>
    </Section>
  )
}

function EntryRow(props: {
  entry: UploadEntry
  status: RemoteStatus | undefined
  publicBase: string
  pick?: PickedImage
  projectId: string
}): ReactNode {
  const e = props.entry
  const url = props.publicBase ? publicUrl(props.publicBase, e.key) : ''
  return (
    <li className="flex items-center gap-2 rounded-md bg-field px-2 py-1.5">
      {props.pick && (
        <div className="w-14 shrink-0">
          <DraftInput
            label={`${props.pick.character} ${props.pick.situation} 코드`}
            value={props.pick.code ?? ''}
            onCommit={(v) => useProjects.getState().setPickCode(props.projectId, props.pick!.id, v)}
            className="h-9 px-1.5 text-center font-mono"
          />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs">{props.pick ? props.pick.situation : e.label}</div>
        <div className="break-all font-mono text-[11px] text-dim">{e.key}</div>
      </div>
      {props.status && <span className={cx('shrink-0 text-[11px]', STATUS_STYLE[props.status])}>{REMOTE_STATUS_LABEL[props.status]}</span>}
      {url && (
        <button
          type="button"
          aria-label="공개 주소 복사"
          title={url}
          onClick={() => void copyTextWithToast(url, '공개 주소를')}
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-dim active:bg-raised"
        >
          <Copy size={15} />
        </button>
      )}
    </li>
  )
}

export function R2ExportPane(props: { project: Project; header: ReactNode }): ReactNode {
  const p = props.project
  const sortMode = p.mode === 'sort'
  const profiles = useR2((s) => s.profiles)
  const defaultId = useR2((s) => s.defaultId)
  const presets = useProjects((s) => s.presets)
  const job = useUploads((s) => s.job)
  const [adding, setAdding] = useState<'new' | string | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const scrollRef = useKeptScroll(`project:${p.id}:r2`)

  const profile = projectProfile(p, profiles, defaultId)
  const prefix = projectPrefix(p, profile)
  const policy: ConflictPolicy = p.remote?.policy ?? 'skip'
  const preset = p.convertPresetId ? (presets.find((x) => x.id === p.convertPresetId) ?? null) : null

  // 정리 방식: 남긴 그림에 코드를 매긴다 (이미 있는 코드는 그대로)
  useEffect(() => {
    if (sortMode && assignPickCodes(p) !== p) useProjects.getState().assignPickCodes(p.id)
  }, [p, sortMode])

  const plan = useMemo(() => planForProject(p, presets, prefix), [p, presets, prefix])
  // 올리기가 멈추거나 끝나면 다시 비교한다
  const jobRunning = job?.running ?? false
  useEffect(() => {
    if (!jobRunning) setRefresh((n) => n + 1)
  }, [jobRunning])
  const { result: cmp, busy } = useCompare(profile, plan.entries, refresh)
  const counts = statusCounts(plan.entries, cmp?.status ?? null)
  const todo = entriesToSend(plan.entries, cmp?.status ?? null)
  const clashes = sortMode ? pickCodeClashes(p) : []
  const picks = useMemo(() => new Map(projectPicks(p).map((x) => [x.id, x])), [p])
  const blocked = !profile || plan.errors.length > 0 || clashes.length > 0

  const upload = (): void => {
    if (!profile || blocked) return
    if (!todo.length) {
      toast('모두 원격과 같습니다 — 올릴 것이 없습니다')
      return
    }
    if (policy === 'overwrite' && counts.conflict && !window.confirm(`원격에 있는 다른 파일 ${counts.conflict}개를 덮어씁니다. 되돌릴 수 없습니다. 계속할까요?`)) return
    if (plan.newCodes.length) useProjects.getState().setCodes(p.id, plan.newCodes)
    useUploads
      .getState()
      .start(profile, p.name, p.id, todo, policy)
      .catch((e) => toast((e as Error).message, true))
  }

  const shown = showAll ? plan.entries : plan.entries.slice(0, 60)
  const groups = useMemo(() => {
    if (!sortMode) return [{ name: '', entries: shown }]
    const m = new Map<string, UploadEntry[]>()
    for (const e of shown) {
      const name = picks.get(e.imageId)?.character?.trim() ?? ''
      m.set(name, [...(m.get(name) ?? []), e])
    }
    return [...m].map(([name, entries]) => ({ name, entries }))
  }, [shown, sortMode, picks])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollRef} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-2 p-3">
          <Section title="저장할 곳">
            <div className="flex flex-col gap-2 pb-2">
              {props.header}
              {!profile ? (
                <div className="rounded-lg border border-line bg-field p-3">
                  <p className="text-sm">R2 연결이 없습니다</p>
                  <p className="mt-0.5 text-xs text-dim">Cloudflare R2 버킷의 키와 공개 주소를 넣으면 여기서 바로 올릴 수 있습니다.</p>
                  <Button variant="primary" className="mt-2" onClick={() => setAdding('new')}>
                    R2 연결 추가
                  </Button>
                </div>
              ) : (
                <>
                  <div className="flex gap-2">
                    {profiles.length > 1 ? (
                      <Select
                        label="R2 연결"
                        className="min-w-0 flex-1"
                        value={profile.id}
                        options={profiles.map((x) => ({ value: x.id, label: `${profileLabel(x)} · ${x.bucket}` }))}
                        onChange={(profileId) => setRemote(p, profile, { profileId })}
                      />
                    ) : (
                      <div className="flex min-w-0 flex-1 items-center truncate rounded-lg border border-line bg-field px-3 text-sm">
                        {profileLabel(profile)} · <span className="ml-1 font-mono text-xs text-dim">{profile.bucket}</span>
                      </div>
                    )}
                    <Button onClick={() => setAdding(profile.id)}>연결 설정</Button>
                  </div>
                  <Field label="올릴 폴더" hint={`버킷 ${profile.bucket} 안. 비우면 연결의 기본 경로(${profile.prefix || '맨 위'})`}>
                    <DraftInput
                      label="올릴 폴더"
                      value={p.remote?.prefix ?? ''}
                      placeholder={profile.prefix || '(맨 위)'}
                      onCommit={(v) => setRemote(p, profile, { prefix: v.trim() ? cleanPrefix(v) : undefined })}
                      className="font-mono"
                    />
                  </Field>
                  <Segmented<ConflictPolicy>
                    label="원격에 다른 파일이 있을 때"
                    value={policy}
                    onChange={(v) => setRemote(p, profile, { policy: v })}
                    options={[
                      { value: 'skip', label: '건너뛰기 (안전)' },
                      { value: 'overwrite', label: '덮어쓰기' }
                    ]}
                  />
                  <p className="text-[11px] text-dim">
                    {policy === 'skip'
                      ? '이 앱이 올린 파일은 새 그림으로 바꾸고, 다른 곳에서 올렸거나 밖에서 바뀐 파일은 그대로 둡니다.'
                      : '같은 주소에 있는 파일을 누가 올렸든 새 그림으로 바꿉니다.'}
                  </p>
                  {sortMode && (
                    <>
                      <Field label="변환" hint="채팅용으로는 WebP·최대 크기를 정한 프리셋을 권합니다 (프리셋은 생성해서 고르기의 내보내기에서 만듭니다)">
                        <Select
                          label="변환 프리셋"
                          value={p.convertPresetId ?? ''}
                          options={[{ value: '', label: '변환 안 함 (원본 형식)' }, ...presets.map((x) => ({ value: x.id, label: `${x.name} — ${describePreset(x)}` }))]}
                          onChange={(id) => useProjects.getState().patch(p.id, { convertPresetId: id || null })}
                        />
                      </Field>
                      {!preset && (
                        <Row label="NAI 메타데이터 지우기" hint="프롬프트 기록을 지운 PNG로 올립니다 (원본은 그대로)">
                          <Toggle label="NAI 메타데이터 지우기" checked={!!p.exportStripMeta} onChange={(on) => useProjects.getState().patch(p.id, { exportStripMeta: on })} />
                        </Row>
                      )}
                    </>
                  )}
                  <Button variant="ghost" className="self-start" onClick={() => setBrowsing(true)}>
                    올릴 폴더 둘러보기
                  </Button>
                  {!profile.publicBase && (
                    <p className="flex gap-1.5 text-xs text-danger">
                      <AlertTriangle size={14} className="shrink-0" />
                      공개 주소가 없어 채팅에 넣을 주소를 만들 수 없습니다 — 연결 설정에서 공개 주소를 적어 주세요
                    </p>
                  )}
                </>
              )}
            </div>
          </Section>

          {sortMode && <SortAddressRules project={p} />}

          <Section
            title={`미리보기 ${plan.entries.length}장`}
            right={
              profile && plan.entries.length > 0 ? (
                <button type="button" aria-label="원격과 다시 비교" onClick={() => setRefresh((n) => n + 1)} className="flex h-8 items-center gap-1 text-dim">
                  <RefreshCw size={13} className={cx(busy && 'animate-spin')} />
                  {busy ? '비교 중' : '다시 비교'}
                </button>
              ) : null
            }
          >
            <div className="flex flex-col gap-1.5 pb-2">
              {[...plan.errors, ...clashes.map((c) => `코드가 겹칩니다: ${c}`)].map((e) => (
                <p key={e} className="flex gap-1.5 text-xs text-danger">
                  <AlertTriangle size={14} className="shrink-0" />
                  {e}
                </p>
              ))}
              {plan.warnings.map((w) => (
                <p key={w} className="flex gap-1.5 text-xs text-tag-meta">
                  <AlertTriangle size={14} className="shrink-0" />
                  {w}
                </p>
              ))}
              {cmp && (
                <p className="text-xs text-dim" data-testid="r2-status-counts">
                  {(['new', 'changed', 'conflict', 'same'] as const)
                    .filter((k) => counts[k])
                    .map((k) => `${REMOTE_STATUS_LABEL[k]} ${counts[k]}`)
                    .join(' · ') || '비교할 것이 없습니다'}
                  {!cmp.listed && ' (이 기기 기록으로만 비교)'}
                </p>
              )}
              {cmp?.error && <p className="text-xs text-danger">원격 목록: {cmp.error}</p>}
              {plan.entries.length === 0 ? (
                <Empty>
                  {sortMode ? '올릴 그림이 없습니다. 선별에서 남김으로 고르고 캐릭터 이름·상황을 적어 주세요' : '올릴 채택 그림이 없습니다'}
                </Empty>
              ) : (
                groups.map((g) => (
                  <div key={g.name || '_'}>
                    {g.name && (
                      <div className="flex items-baseline gap-2 px-1 pb-1 pt-1.5 text-xs">
                        <span className="font-semibold">{g.name}</span>
                        <span className="font-mono text-dim">{characterFolder(sortRemoteSettings(p), g.name)}/</span>
                      </div>
                    )}
                    <ul className="flex flex-col gap-1" aria-label={g.name ? `${g.name} 주소 미리보기` : '주소 미리보기'}>
                      {g.entries.map((e) => (
                        <EntryRow
                          key={e.key}
                          entry={e}
                          status={cmp?.status.get(e.key)}
                          publicBase={profile?.publicBase ?? ''}
                          pick={sortMode ? picks.get(e.imageId) : undefined}
                          projectId={p.id}
                        />
                      ))}
                    </ul>
                  </div>
                ))
              )}
              {!showAll && plan.entries.length > 60 && (
                <Button variant="ghost" className="w-full" onClick={() => setShowAll(true)}>
                  {plan.entries.length - 60}개 더 보기
                </Button>
              )}
            </div>
          </Section>
        </div>
      </div>
      <UploadBar
        projectId={p.id}
        action={
          <Button variant="primary" className="w-full" disabled={blocked || !plan.entries.length} onClick={upload}>
            <UploadCloud size={16} />
            {!profile
              ? 'R2 연결을 먼저 추가하세요'
              : plan.errors.length || clashes.length
                ? '위의 문제를 먼저 고쳐 주세요'
                : cmp
                  ? todo.length
                    ? `${todo.length}장 R2에 올리기`
                    : '모두 올라가 있습니다'
                  : `${plan.entries.length}장 R2에 올리기`}
          </Button>
        }
      />
      {adding && <ProfileSheet id={adding === 'new' ? null : adding} onClose={() => setAdding(null)} />}
      {browsing && profile && (
        <Suspense fallback={null}>
          <R2Browser profileId={profile.id} initialPrefix={prefix} onClose={() => setBrowsing(false)} />
        </Suspense>
      )}
    </div>
  )
}
