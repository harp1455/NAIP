/**
 * 내보내기의 "저장할 곳 R2" — 연결·올릴 폴더·충돌 처리, (정리 방식) 주소 규칙·이미지 코드·폴더 이름,
 * 원격과 비교한 동기화 상태(미업로드·동기화 완료·로컬 변경·원격 변경·충돌·원격 삭제·업로드 실패, 눌러서 거르기),
 * 프로젝트에서 빠진 옛 파일 정리, 채팅용 이미지 프로토콜, 아래 줄의 올리기(UploadBar).
 * 정리 방식은 남긴 그림에 캐릭터별 코드를 자동으로 매긴다 (한 번 매긴 코드는 바뀌지 않는다).
 */
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, Copy, MessageSquareText, RefreshCw, Trash2, UploadCloud } from 'lucide-react'
import { useProjects } from '../../project/store'
import { describePreset } from '../../project/presets'
import {
  characterKeyFolder,
  generateRemoteEntries,
  genPathsOf,
  legacyGenPaths,
  REMOTE_STATUS_HINT,
  REMOTE_STATUS_LABEL,
  REMOTE_STATUSES,
  sortRemoteEntries,
  sortRemoteSettings,
  sourceSig,
  type RemotePlan,
  type RemoteStatus,
  type UploadEntry,
  urlUnsafeKey,
  withFailures
} from '../../project/remote-plan'
import { assignPickCodes, codedPicksByCharacter, pickCodeClashes, projectPicks, sortCodeSettings } from '../../project/sort'
import type { PickedImage, Project, ProjectRemoteSettings } from '../../project/types'
import { compareWithRemote, entriesToSend, statusCounts, uploadRequestEstimate, type CompareResult } from '../../remote/compare'
import { publicUrl } from '../../remote/keys'
import { cleanPrefix, profileLabel, readR2Keys, s3For, useR2, type R2Profile } from '../../remote/profiles'
import { deleteUnchanged } from '../../remote/ops'
import { staleCount, useUploads, type ConflictPolicy } from '../../remote/uploader'
import { formatBytes, R2_PRICING, usageThisMonth, useR2Usage } from '../../remote/usage'
import { getStorage } from '../../storage'
import { setSectionsOpen } from '../../lib/sections'
import { copyTextWithToast } from '../../lib/share'
import { cx } from '../../lib/util'
import { toast } from '../../stores/toast'
import { Button, Empty, Row, Section, Select, Toggle } from '../ui'
import { Chip, DraftInput, Field, NumberInput, Segmented, useKeptScroll } from '../project/common'
import { ProfileSheet } from './ProfileSheet'
import { ProtocolSheet } from './ProtocolSheet'
import { UploadBar } from './UploadBar'

const R2Browser = lazy(() => import('./R2Browser'))

const STATUS_STYLE: Record<RemoteStatus, string> = {
  new: 'text-ok',
  same: 'text-dim',
  'local-changed': 'text-accent',
  'remote-changed': 'text-tag-meta',
  conflict: 'text-danger',
  'other-project': 'text-danger',
  'remote-deleted': 'text-accent',
  failed: 'text-danger'
}

/** 원격에 이 앱이 올린 파일이 있는 상태 (프로토콜의 "올린 그림만") */
const PRESENT: ReadonlySet<RemoteStatus> = new Set(['same', 'local-changed', 'remote-changed'])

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

/** 한글·공백 주소로 처음 올리는가 — 그런 주소가 하나도 원격에 없으면 (비교 전이면 모름 → 처음으로 본다) */
export function firstUnsafeUpload(entries: readonly Pick<UploadEntry, 'key'>[], uploaded: ReadonlySet<string> | null): boolean {
  const odd = entries.filter((e) => urlUnsafeKey(e.key))
  return odd.length > 0 && !odd.some((e) => uploaded?.has(e.key))
}

/**
 * "덮어쓰기"로 올리기 전에 물을 말 — 이 앱이 올린 그대로가 아닌 원격 파일(원격 변경·충돌·다른 프로젝트)을 센다.
 * 비교 전이거나 원격 목록을 다 읽지 못했으면 덮을 개수를 모르니 그렇다고 묻는다. 물을 것이 없으면 null
 */
export function overwriteQuestion(counts: Readonly<Record<RemoteStatus, number>>, cmp: Pick<CompareResult, 'listed'> | null): string | null {
  const parts = [
    counts['remote-changed'] ? `다른 곳에서 바뀐 파일 ${counts['remote-changed']}개` : '',
    counts.conflict ? `기록 없는 파일·충돌 ${counts.conflict}개` : '',
    counts['other-project'] ? `다른 프로젝트가 쓰는 주소 ${counts['other-project']}개` : ''
  ].filter(Boolean)
  const known = parts.length ? ` (${parts.join(' · ')})` : ''
  const total = counts['remote-changed'] + counts.conflict + counts['other-project']
  if (!cmp || !cmp.listed) {
    const why = cmp ? '원격 목록을 다 읽지 못해' : '원격과 비교하기 전이라'
    return `${why} 덮어쓸 파일 수를 모릅니다${known ? ` — 지금 아는 것만${known}` : ''}. 같은 주소에 있는 파일은 누가 올렸든 바뀌고 되돌릴 수 없습니다. 계속할까요?`
  }
  return total ? `원격에 있는 다른 파일 ${total}개를 덮어씁니다${known}. 되돌릴 수 없습니다. 계속할까요?` : null
}

/** 생성 방식의 주소 규칙을 바꾸기 전에 물을 말 (이미 올린 그림이 있을 때) */
export const GEN_PATHS_SWITCH =
  '주소 규칙을 바꾸면 올린 그림도 새 주소로 다시 올라갑니다. 지금 주소의 파일은 지우지 않고 "프로젝트에서 빠진 옛 파일"에 남으니, 채팅용 글을 새로 만들어 봇에 넣은 뒤에 지우세요. 바꿀까요?'

/**
 * 주소 규칙을 정하지 않은 예전 생성 프로젝트의 규칙을 정한다 — used: 이 프로젝트가 올린 적이 있다 (R2 기록·올리기 작업).
 * 올린 흔적이 있으면 그때의 주소 그대로(내보내기 이름), 없으면 캐릭터/코드. 이미 정했으면 그대로 (연결·폴더·충돌 처리도 그대로)
 */
export function settleGenPaths(projectId: string, used: boolean): void {
  const cur = useProjects.getState().projects.find((x) => x.id === projectId)
  if (!cur || cur.mode === 'sort' || cur.remote?.genPaths !== undefined) return
  useProjects.getState().patch(projectId, { remote: { ...(cur.remote ?? { profileId: null, policy: 'skip' }), genPaths: legacyGenPaths(cur, used) } })
}

function setRemote(p: Project, profile: R2Profile | null, patch: Partial<ProjectRemoteSettings>): void {
  const cur: ProjectRemoteSettings = {
    profileId: p.remote?.profileId ?? profile?.id ?? null,
    policy: p.remote?.policy ?? 'skip',
    ...(p.remote?.prefix !== undefined ? { prefix: p.remote.prefix } : {}),
    ...(p.remote?.genPaths ? { genPaths: p.remote.genPaths } : {})
  }
  useProjects.getState().patch(p.id, { remote: { ...cur, ...patch } })
}

function useCompare(
  profile: R2Profile | null,
  entries: readonly UploadEntry[],
  refresh: number,
  projectId: string,
  prefix: string
): { result: CompareResult | null; busy: boolean } {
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
          const result = await compareWithRemote(
            entries,
            {
              records: (k) => repo.getObjects(profile.id, k),
              list: async (prefix, limit) => (await s3For(profile, undefined, keys)).listAll(prefix, limit),
              prefixRecords: (prefix) => repo.prefixRecords(profile.id, prefix)
            },
            undefined,
            projectId,
            prefix
          )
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
              className="h-11 min-w-11 rounded-md border border-line px-2 font-mono text-[11px] text-dim active:bg-raised"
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
          <div id="r2-folder-names" className="rounded-lg border border-line bg-field px-3 py-1">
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
  /** 지난 올리기에서 실패한 이유 */
  error?: string | null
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
        {props.status === 'failed' && props.error && <div className="text-[11px] text-danger">{props.error}</div>}
      </div>
      {props.status && (
        <span title={REMOTE_STATUS_HINT[props.status]} className={cx('shrink-0 text-[11px]', STATUS_STYLE[props.status])}>
          {REMOTE_STATUS_LABEL[props.status]}
        </span>
      )}
      {url && (
        <button
          type="button"
          aria-label="공개 주소 복사"
          title={url}
          onClick={() => void copyTextWithToast(url, '공개 주소를')}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-dim active:bg-raised"
        >
          <Copy size={15} />
        </button>
      )}
    </li>
  )
}

/** onPresets: 정리 방식 — 변환 옆 "프리셋 관리"를 누르면 (프리셋 창은 내보내기 화면이 연다) */
export function R2ExportPane(props: { project: Project; header: ReactNode; onPresets?: () => void }): ReactNode {
  const p = props.project
  const sortMode = p.mode === 'sort'
  const profiles = useR2((s) => s.profiles)
  const defaultId = useR2((s) => s.defaultId)
  const presets = useProjects((s) => s.presets)
  const job = useUploads((s) => s.job)
  const starting = useUploads((s) => s.starting)
  const [adding, setAdding] = useState<'new' | string | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const [filter, setFilter] = useState<RemoteStatus | null>(null)
  const [protocolOpen, setProtocolOpen] = useState(false)
  const [cleaning, setCleaning] = useState<string | null>(null)
  const usage = useR2Usage((s) => s.usage)
  const scrollRef = useKeptScroll(`project:${p.id}:r2`)

  const profile = projectProfile(p, profiles, defaultId)
  const prefix = projectPrefix(p, profile)
  const policy: ConflictPolicy = p.remote?.policy ?? 'skip'
  const preset = p.convertPresetId ? (presets.find((x) => x.id === p.convertPresetId) ?? null) : null

  // 정리 방식: 남긴 그림에 코드를 매긴다 (이미 있는 코드는 그대로)
  useEffect(() => {
    if (sortMode && assignPickCodes(p) !== p) useProjects.getState().assignPickCodes(p.id)
  }, [p, sortMode])

  // 생성 방식: 이 프로젝트가 올린 적이 있는가 (주소 규칙을 바꾸기 전에 묻는다). 주소 규칙을 정하지 않은 예전 프로젝트는
  // 올린 적이 없을 때만 캐릭터/코드로, 있으면 그때 올린 주소 그대로(내보내기 이름)로 정한다 — 정할 때까지 올리기는 막는다
  const [uploadedBefore, setUploadedBefore] = useState(false)
  useEffect(() => {
    if (sortMode) return
    let live = true
    void (async () => {
      try {
        const used = await (await getStorage()).remote.projectUploaded(p.id)
        if (!live) return
        setUploadedBefore(used)
        settleGenPaths(p.id, used)
      } catch {
        // 모르면 올린 적이 있는 것으로 (주소를 바꾸지 않는다)
        if (live) settleGenPaths(p.id, true)
      }
    })()
    return () => {
      live = false
    }
  }, [p.id, sortMode])
  const genPaths = genPathsOf(p)
  const settling = !sortMode && p.remote?.genPaths === undefined

  const plan = useMemo(() => planForProject(p, presets, prefix), [p, presets, prefix])
  // 올리기가 멈추거나 끝나면 다시 비교한다
  const jobRunning = job?.running ?? false
  useEffect(() => {
    if (!jobRunning) setRefresh((n) => n + 1)
  }, [jobRunning])
  const { result: cmp, busy } = useCompare(profile, plan.entries, refresh, p.id, prefix)
  // 이 프로젝트·연결의 마지막 올리기에서 실패한 것은 "업로드 실패"로 덮는다
  const failed = useMemo(
    () =>
      job && job.projectId === p.id && job.profileId === profile?.id
        ? new Map(job.items.filter((it) => it.state === 'failed').map((it) => [it.key, it.error]))
        : new Map<string, string | null>(),
    [job, p.id, profile?.id]
  )
  const status = useMemo(() => (cmp ? withFailures(cmp.status, failed.keys()) : null), [cmp, failed])
  const uploaded = useMemo(() => (cmp ? new Set([...cmp.status].filter(([, st]) => PRESENT.has(st)).map(([k]) => k)) : null), [cmp])
  const counts = statusCounts(plan.entries, status)
  const todo = entriesToSend(plan.entries, status)
  const activeFilter = filter && counts[filter] ? filter : null
  const estimate = uploadRequestEstimate(todo.length)
  const month = profile ? usageThisMonth(usage, profile.id) : null
  const clashes = sortMode ? pickCodeClashes(p) : []
  const picks = useMemo(() => new Map(projectPicks(p).map((x) => [x.id, x])), [p])
  const blocked = !profile || plan.errors.length > 0 || clashes.length > 0 || settling

  const upload = (): void => {
    if (!profile || blocked || useUploads.getState().starting) return
    if (!todo.length) {
      toast('모두 원격과 같습니다 — 올릴 것이 없습니다')
      return
    }
    // 한글·공백 주소는 처음 올릴 때 한 번 묻는다 (경고는 아래 미리보기 안에 있어 놓치기 쉽다)
    if (plan.warnings.length && firstUnsafeUpload(plan.entries, uploaded) && !window.confirm(`${plan.warnings[0]}\n그대로 올릴까요?`)) return
    // 지난번 실패로 덮은 칸도 원격 상태대로 센다
    const overwrite = policy === 'overwrite' ? overwriteQuestion(statusCounts(todo, cmp?.status ?? null), cmp) : null
    if (overwrite && !window.confirm(overwrite)) return
    if (plan.newCodes.length) useProjects.getState().setCodes(p.id, plan.newCodes)
    useUploads
      .getState()
      .start(profile, p.name, p.id, todo, policy)
      .catch((e) => toast((e as Error).message, true))
  }

  // 멈춘 이 프로젝트 작업의 남은 장 중 그사이 목록이 바뀐 것 — 이어 올리기 전에 지금 목록으로 다시 만들지 묻는다
  const stale = useMemo(
    () =>
      job && !job.running && !job.finished && job.projectId === p.id && job.profileId === profile?.id
        ? staleCount(job.items, new Map(plan.entries.map((e) => [e.key, e])))
        : 0,
    [job, p.id, profile?.id, plan]
  )
  const restart = (): void => {
    void useUploads
      .getState()
      .cancel()
      .then(upload)
  }

  const showFolders = (): void => {
    setSectionsOpen(['r2-sort-rules'], true)
    window.requestAnimationFrame(() => document.getElementById('r2-folder-names')?.scrollIntoView({ block: 'center', behavior: 'smooth' }))
  }

  const visible = activeFilter && status ? plan.entries.filter((e) => status.get(e.key) === activeFilter) : plan.entries
  const shown = showAll ? visible : visible.slice(0, 60)

  const orphans = cmp?.orphans ?? []
  const cleanOrphans = async (): Promise<void> => {
    if (!profile || !orphans.length) return
    if (
      !window.confirm(
        `이 프로젝트가 예전에 올린 파일 ${orphans.length}개를 R2에서 지웁니다. 되돌릴 수 없습니다.\n채팅 프롬프트에 아직 이 주소를 쓰고 있다면 그림이 보이지 않게 됩니다. 계속할까요?`
      )
    )
      return
    setCleaning(`0/${orphans.length}`)
    try {
      const keys = await readR2Keys(profile.id)
      const deps = { s3: await s3For(profile, undefined, keys), repo: (await getStorage()).remote, profileId: profile.id }
      const r = await deleteUnchanged(deps, orphans, (n) => setCleaning(`${n}/${orphans.length}`))
      toast(
        r.failed.length ? `${r.ok.length}개 지움 · ${r.failed.length}개 못 지움 (${r.failed[0].error})` : `옛 파일 ${r.ok.length}개를 지웠습니다`,
        r.failed.length > 0
      )
    } catch (e) {
      toast(`지우지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      setCleaning(null)
      setRefresh((n) => n + 1)
    }
  }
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
                      ? '이 프로젝트가 올린 파일은 새 그림으로 바꾸고, 다른 프로젝트나 다른 곳에서 올렸거나 밖에서 바뀐 파일은 그대로 둡니다.'
                      : '같은 주소에 있는 파일을 누가 올렸든 새 그림으로 바꿉니다.'}
                  </p>
                  {!sortMode && (
                    <>
                      <Segmented<'code' | 'export'>
                        label="주소 규칙"
                        value={genPaths}
                        onChange={(v) => {
                          if (v === genPaths) return
                          if ((uploadedBefore || (uploaded?.size ?? 0) > 0) && !window.confirm(GEN_PATHS_SWITCH)) return
                          setRemote(p, profile, { genPaths: v })
                        }}
                        options={[
                          { value: 'code', label: '캐릭터/코드' },
                          { value: 'export', label: '내보내기 이름 그대로' }
                        ]}
                      />
                      <p className="text-[11px] text-dim">
                        {genPaths === 'code'
                          ? '프로젝트/캐릭터 파일 이름/이미지 코드 (예: spring/minji/A001.webp) — 채택을 바꿔도 다른 그림의 주소는 그대로이고, 채팅용 글이 형식 줄 하나로 짧아집니다.'
                          : `내보내기의 폴더·파일 이름 그대로 — 이름 규칙에 {index}가 있으면 채택을 바꿀 때 번호가 밀려 올린 주소가 다른 그림을 가리킬 수 있습니다.${
                              uploadedBefore ? ' 이 프로젝트는 올린 적이 있어, 바꾸면 새 주소로 다시 올립니다.' : ''
                            }`}
                      </p>
                    </>
                  )}
                  {sortMode && (
                    <>
                      <Field label="변환" hint="채팅용으로는 WebP·최대 크기를 정한 프리셋을 권합니다. 갤러리·ZIP의 변환과 따로 고릅니다">
                        <div className="flex gap-2">
                          <Select
                            label="변환 프리셋"
                            className="min-w-0 flex-1"
                            value={p.convertPresetId ?? ''}
                            options={[{ value: '', label: '변환 안 함 (원본 형식)' }, ...presets.map((x) => ({ value: x.id, label: `${x.name} — ${describePreset(x)}` }))]}
                            onChange={(id) => useProjects.getState().patch(p.id, { convertPresetId: id || null })}
                          />
                          {props.onPresets && (
                            <Button variant="default" className="shrink-0 px-3" onClick={props.onPresets}>
                              프리셋 관리
                            </Button>
                          )}
                        </div>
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

          {profile && plan.entries.length > 0 && (
            <section className="flex items-center gap-3 rounded-lg border border-line bg-field px-3 py-2">
              <MessageSquareText size={18} className="shrink-0 text-dim" />
              <div className="min-w-0 flex-1">
                <div className="text-sm">채팅용 이미지 프로토콜</div>
                <div className="text-[11px] text-dim">주소 형식과 이미지 코드를 채팅 프롬프트에 넣을 글로 (글자 수 UTF-16)</div>
              </div>
              <Button onClick={() => setProtocolOpen(true)}>만들기</Button>
            </section>
          )}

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
              {cmp && status && (
                <>
                  <div className="flex flex-wrap gap-1.5" data-testid="r2-status-counts" aria-label="동기화 상태 (눌러서 거르기)">
                    {REMOTE_STATUSES.filter((k) => counts[k]).map((k) => (
                      <Chip key={k} on={activeFilter === k} onClick={() => setFilter(activeFilter === k ? null : k)} className="h-8 px-2.5">
                        <span className={STATUS_STYLE[k]}>{REMOTE_STATUS_LABEL[k]}</span>
                        <span className="tabular-nums">{counts[k]}</span>
                      </Chip>
                    ))}
                  </div>
                  <p className="text-[11px] text-dim">
                    {activeFilter ? REMOTE_STATUS_HINT[activeFilter] : '상태를 누르면 그것만 보입니다'}
                    {!cmp.listed && ' · 이 기기 기록으로만 비교'}
                  </p>
                </>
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
                        <span className="font-mono text-dim">{characterKeyFolder(sortRemoteSettings(p), g.name)}/</span>
                      </div>
                    )}
                    <ul className="flex flex-col gap-1" aria-label={g.name ? `${g.name} 주소 미리보기` : '주소 미리보기'}>
                      {g.entries.map((e) => (
                        <EntryRow
                          key={e.key}
                          entry={e}
                          status={status?.get(e.key)}
                          publicBase={profile?.publicBase ?? ''}
                          pick={sortMode ? picks.get(e.imageId) : undefined}
                          projectId={p.id}
                          error={failed.get(e.key)}
                        />
                      ))}
                    </ul>
                  </div>
                ))
              )}
              {!showAll && visible.length > 60 && (
                <Button variant="ghost" className="w-full" onClick={() => setShowAll(true)}>
                  {visible.length - 60}개 더 보기
                </Button>
              )}
              {profile && todo.length > 0 && month && (
                <p className="text-[11px] text-dim" data-testid="r2-request-estimate">
                  올리면 요청 약 Class A {estimate.classA.toLocaleString()} · Class B {estimate.classB.toLocaleString()}회 · 이번 달 이 앱이 보낸 요청 A{' '}
                  {month.a.toLocaleString()} · B {month.b.toLocaleString()} (계정 무료 한도 A {(R2_PRICING.free.classA / 1e6).toLocaleString()}백만 · B{' '}
                  {(R2_PRICING.free.classB / 1e6).toLocaleString()}백만)
                </p>
              )}
            </div>
          </Section>

          {orphans.length > 0 && (
            <Section title={`프로젝트에서 빠진 옛 파일 ${orphans.length}개`} defaultOpen={false} persistKey="r2-orphans">
              <div className="flex flex-col gap-1.5 pb-2">
                <p className="text-xs text-dim">
                  이 프로젝트가 예전에 올렸지만 지금 올릴 목록에는 없는 파일입니다 (번호를 다시 매겼거나 그림을 뺐을 때). 이 기기에서 올린 그대로인 것만 보입니다.
                  채팅 프롬프트에 아직 이 주소를 쓰고 있다면 지우지 마세요.
                </p>
                <ul className="flex flex-col gap-1" aria-label="옛 파일">
                  {orphans.slice(0, 100).map((o) => (
                    <li key={o.key} className="flex items-center gap-2 rounded-md bg-field px-2 py-1.5 text-[11px]">
                      <span className="min-w-0 flex-1 break-all font-mono">{o.key}</span>
                      <span className="shrink-0 text-dim">{formatBytes(o.size)}</span>
                    </li>
                  ))}
                  {orphans.length > 100 && <li className="px-2 text-[11px] text-dim">… {orphans.length - 100}개 더</li>}
                </ul>
                <Button variant="danger" className="self-start" disabled={!!cleaning || jobRunning} onClick={() => void cleanOrphans()}>
                  <Trash2 size={15} />
                  {cleaning ? `지우는 중 ${cleaning}` : `${orphans.length}개 R2에서 지우기`}
                </Button>
              </div>
            </Section>
          )}
        </div>
      </div>
      <UploadBar
        projectId={p.id}
        stale={stale}
        onRestart={restart}
        action={
          <>
            {profile && plan.entries.some((e) => urlUnsafeKey(e.key)) && (
              <div className="mb-2 flex items-center gap-1.5 text-xs text-tag-meta" data-testid="r2-url-warning">
                <AlertTriangle size={14} className="shrink-0" />
                <span className="min-w-0 flex-1">주소의 한글·공백이 %로 바뀝니다</span>
                {sortMode && (
                  <button type="button" onClick={showFolders} className="h-9 shrink-0 rounded-md border border-line px-2.5 text-xs text-fg active:bg-raised">
                    폴더 이름 정하기
                  </button>
                )}
              </div>
            )}
            <Button variant="primary" className="w-full" disabled={blocked || !plan.entries.length || starting} onClick={upload}>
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
          </>
        }
      />
      {adding && <ProfileSheet id={adding === 'new' ? null : adding} onClose={() => setAdding(null)} />}
      {protocolOpen && <ProtocolSheet project={p} entries={plan.entries} profile={profile} uploaded={uploaded} onClose={() => setProtocolOpen(false)} />}
      {browsing && profile && (
        <Suspense fallback={null}>
          <R2Browser profileId={profile.id} initialPrefix={prefix} onClose={() => setBrowsing(false)} />
        </Suspense>
      )}
    </div>
  )
}
