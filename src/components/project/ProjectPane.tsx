/**
 * "프로젝트" 화면 — 에셋 제작 프로젝트 목록과, 연 프로젝트(행렬 · 설정 · 내보내기).
 * 프로젝트 상태는 src/project/store.ts(localStorage 'naip-projects')에 있다.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { AlertTriangle, ChevronLeft, ChevronRight, Copy, FolderKanban, Pencil, Plus, Square, Trash2 } from 'lucide-react'
import { useBackClose } from '../../lib/back'
import * as db from '../../lib/db'
import { cx } from '../../lib/util'
import {
  PROJECT_MODE_LABEL,
  deleteProjectQuestion,
  describeAction,
  expandMatrix,
  matrixTotals,
  pickCounts,
  projectGuide,
  projectMode,
  useProjects,
  type Project,
  type ProjectMode
} from '../../project'
import { projectImageIdSet, projectImageUse } from '../../project/imageUse'
import { exportsToDevice } from '../../project/save'
import { keepImagesForUndo, projectKeptImageIds } from '../../project/store'
import { resetRuntime } from '../../project/model'
import { useGeneration } from '../../stores/generation'
import { toast } from '../../stores/toast'
import { usePrompt } from '../../stores/prompt'
import { useSettings } from '../../stores/settings'
import { Button, Empty, IconButton, Row, Sheet, TextInput, Toggle } from '../ui'
import { confirmStopWork } from '../remote/stopWork'
import { formatDate, ProgressBar, Segmented, useKept } from './common'
import { GuideIntro } from './Guide'
import { MatrixView } from './MatrixView'
import { ProjectEditor } from './ProjectEditor'
import { ExportView } from './ExportView'
import { ModePicker, SortExportView, SortPicksView, SortSettings } from './SortView'

/** 저장된 프로젝트 상태가 이보다 크면 경고 (localStorage는 기기마다 5MB 안팎) */
export const PROJECTS_SIZE_WARN = 3 * 1024 * 1024

function storedSize(): number {
  try {
    return localStorage.getItem('naip-projects')?.length ?? 0
  } catch {
    return 0
  }
}

export function ProjectPane(): ReactNode {
  const project = useProjects((s) => s.projects.find((p) => p.id === s.activeId) ?? null)
  return project ? <ProjectView key={project.id} project={project} /> : <ProjectList />
}

function NameSheet(props: {
  title: string
  initial: string
  hint?: string
  action: string
  /** 새 프로젝트면 작업 방식도 고른다 (생성 방식이면 프롬프트 탭의 고정 프롬프트·네거티브를 가져올지도 — 기본 켬) */
  withMode?: boolean
  onSave: (name: string, mode: ProjectMode, withPrompt: boolean) => void
  onClose: () => void
}): ReactNode {
  const [name, setName] = useState(props.initial)
  const [mode, setMode] = useState<ProjectMode>('generate')
  const [withPrompt, setWithPrompt] = useState(true)
  return (
    <Sheet
      title={props.title}
      onClose={props.onClose}
      footer={
        <Button
          variant="primary"
          className="flex-1"
          disabled={!name.trim()}
          onClick={() => {
            props.onSave(name.trim(), mode, !!props.withMode && mode === 'generate' && withPrompt)
            props.onClose()
          }}
        >
          {props.action}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <TextInput label="프로젝트 이름" value={name} onChange={setName} placeholder="예: 봄 이벤트 표정 세트" />
        {props.withMode && <ModePicker titled value={mode} onChange={setMode} />}
        {props.withMode && mode === 'generate' && (
          <div className="rounded-lg border border-line bg-field px-3">
            <Row label="프롬프트 탭의 프롬프트 가져오기" hint="고정 프롬프트 → 화풍, 네거티브 → 공통 네거티브">
              <Toggle label="프롬프트 탭의 프롬프트 가져오기" checked={withPrompt} onChange={setWithPrompt} />
            </Row>
          </div>
        )}
        {props.hint && (!props.withMode || mode === 'generate') && <p className="text-xs text-dim">{props.hint}</p>}
      </div>
    </Sheet>
  )
}

function SortCardBody(props: { project: Project }): ReactNode {
  const c = pickCounts(props.project)
  const next =
    c.total === 0
      ? '그림 넣기'
      : c.unreviewed
        ? `${c.unreviewed}장 고르기`
        : c.missing
          ? `이름 빠진 ${c.missing}장에 이름 적기`
          : c.ready
            ? `${c.ready}장 내보내기`
            : '남길 그림 고르기'
  return (
    <>
      <div className="mt-1 text-xs text-dim">
        {PROJECT_MODE_LABEL.sort} · 그림 {c.total}장 · 남김 {c.kept} · 뺌 {c.dropped}
      </div>
      <ProgressBar className="mt-2" value={c.total ? (c.ready + c.dropped) / c.total : 0} label={`${props.project.name} 진행률`} />
      <div className="mt-2 flex items-center gap-1 text-xs text-accent">
        <span className="min-w-0 flex-1 truncate">다음: {next}</span>
        <ChevronRight size={14} className="shrink-0" />
      </div>
    </>
  )
}

function ProjectCard(props: { project: Project; onRename: () => void }): ReactNode {
  const p = props.project
  const s = useProjects.getState()
  return (
    <li className="rounded-xl border border-line bg-panel">
      <button type="button" onClick={() => s.setActive(p.id)} className="block w-full px-3 pb-2 pt-3 text-left" aria-label={`${p.name} 열기`}>
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">{p.name}</span>
          <span className="shrink-0 text-[11px] text-dim">{formatDate(p.updatedAt)}</span>
        </div>
        {projectMode(p) === 'sort' ? <SortCardBody project={p} /> : <GenerateCardBody project={p} />}
      </button>
      <ProjectCardActions project={p} onRename={props.onRename} />
    </li>
  )
}

function GenerateCardBody(props: { project: Project }): ReactNode {
  const p = props.project
  const { totals, guide } = useMemo(() => {
    const m = expandMatrix(p)
    const device = exportsToDevice(p)
    return { totals: m.tooMany ? null : matrixTotals(p, m, device), guide: projectGuide(p, m, device) }
  }, [p])
  const next = guide.actions[0]
  const images = Object.values(p.items).reduce((n, i) => n + i.images.length, 0)
  return (
    <>
      {totals ? (
        <>
          <div className="mt-1 text-xs text-dim">
            조합 {totals.combos}개 · 채택 {totals.adopted}/{totals.target} · 그림 {images}장
          </div>
          <ProgressBar className="mt-2" value={totals.progress} label={`${p.name} 진행률`} />
        </>
      ) : (
        <div className="mt-1 text-xs text-danger">조합이 너무 많아 진행을 셀 수 없습니다</div>
      )}
      <div className={cx('mt-2 flex items-center gap-1 text-xs', next.kind === 'done' ? 'text-ok' : 'text-accent')}>
        <span className="min-w-0 flex-1 truncate">
          {next.kind === 'done' ? '' : '다음: '}
          {describeAction(next)}
        </span>
        <ChevronRight size={14} className="shrink-0" />
      </div>
    </>
  )
}

/**
 * 지운 프로젝트를 되살린다 (삭제 알림의 되돌리기). 그사이 히스토리에서 지워진 그림은 빼고 넣는다 —
 * 지운 프로젝트에는 히스토리 삭제가 닿지 않으니 그대로 넣으면 없는 그림을 가리킨다
 */
export async function restoreDeletedProject(p: Project): Promise<void> {
  const s = useProjects.getState()
  if (s.projects.some((x) => x.id === p.id)) return
  useProjects.setState({ projects: [...s.projects, p] })
  const ids = [...projectImageIdSet([p])]
  if (!ids.length) return
  const have = new Set((await db.getMetas(ids)).map((m) => m.id))
  const gone = ids.filter((id) => !have.has(id))
  if (gone.length) useProjects.getState().forgetImages(gone)
}

function ProjectCardActions(props: { project: Project; onRename: () => void }): ReactNode {
  const p = props.project
  const s = useProjects.getState()
  // 휴지통은 왼쪽 끝에 따로 — 바로 옆 복제를 누르려다 지우지 않게
  return (
    <div className="flex items-center gap-0.5 border-t border-line px-1 py-0.5">
      <IconButton
        label={`${p.name} 삭제`}
        onClick={() => {
          // 대기·생성 중인 장이 있으면 함께 취소할지 묻는다 — 그대로 두면 지운 프로젝트의 그림이 계속 생성(과금)된다
          const busy = Object.values(p.items).reduce((n, i) => n + i.queued + i.generating, 0)
          const loss = projectImageUse(projectImageIdSet([p]), [p])[0]
          if (!window.confirm(deleteProjectQuestion(p.name, busy, useSettings.getState().historyLimit, loss))) return
          if (!confirmStopWork(p.id)) return
          let cancelled = false
          if (busy && window.confirm(`대기·생성 중인 ${busy}장도 취소할까요?\n취소하지 않으면 계속 생성(과금)되어 히스토리에만 남습니다.`)) {
            useGeneration.getState().cancelProject(p.id)
            cancelled = true
          }
          const kept = useProjects.getState().projects.find((x) => x.id === p.id) ?? p
          // 되돌릴 틈 동안은 이 프로젝트가 남기던 그림을 보관 한도 정리에서 지우지 않는다
          keepImagesForUndo(projectKeptImageIds({ projects: [kept] }))
          s.remove(p.id)
          toast(`"${p.name}" 프로젝트를 삭제했습니다`, false, {
            label: '되돌리기',
            // 취소한 대기·생성 장수는 되살리지 않는다 (앱을 다시 열 때처럼 0으로)
            run: () => void restoreDeletedProject(cancelled || !busy ? resetRuntime(kept) : kept)
          })
        }}
      >
        <Trash2 size={16} className="text-danger" />
      </IconButton>
      <span className="flex-1" />
      <IconButton label={`${p.name} 이름 바꾸기`} onClick={props.onRename}>
        <Pencil size={16} />
      </IconButton>
      <IconButton label={`${p.name} 복제`} onClick={() => s.duplicate(p.id)}>
        <Copy size={16} />
      </IconButton>
    </div>
  )
}

/**
 * 새 프로젝트 — 프롬프트 탭의 모델·해상도·샘플링 설정으로 시작하고, withPrompt면 고정 프롬프트·네거티브도 화풍·공통 네거티브로
 * (프롬프트 탭에서 다듬은 것을 그대로 — 빈 화풍으로 시작해 밋밋한 그림이 나오지 않게)
 */
export function createFromScreen(name: string, mode: ProjectMode, withPrompt: boolean): string {
  const screen = usePrompt.getState()
  const id = useProjects.getState().create(name, { ...screen.params }, mode)
  if (withPrompt) useProjects.getState().patch(id, { stylePrompt: screen.base.trim(), negative: screen.negative.trim() })
  return id
}

function ProjectList(): ReactNode {
  const projects = useProjects((s) => s.projects)
  const [creating, setCreating] = useState(false)
  const [renaming, setRenaming] = useState<Project | null>(null)
  const size = useMemo(storedSize, [projects])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-line px-3">
        <span className="flex-1 text-sm font-semibold">
          에셋 프로젝트 <span className="ml-1 font-mono text-xs font-normal text-dim">{projects.length}</span>
        </span>
        <Button variant="primary" className="px-3" onClick={() => setCreating(true)}>
          <Plus size={16} />새 프로젝트
        </Button>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
        {size > PROJECTS_SIZE_WARN && (
          <p role="alert" className="mb-3 flex gap-2 rounded-lg bg-danger/15 px-3 py-2 text-xs text-danger">
            <AlertTriangle size={16} className="shrink-0" />
            프로젝트 기록이 {(size / 1024 / 1024).toFixed(1)}MB로 커졌습니다. 브라우저 저장 한도(약 5MB)에 가까워지면 저장이 실패할 수 있으니,
            끝난 프로젝트를 지우거나 복제본을 정리해 주세요.
          </p>
        )}
        {projects.length === 0 ? (
          <Empty>
            <FolderKanban size={28} className="mx-auto mb-2 text-dim" />
            캐릭터 × 표정 × 의상처럼 조합마다 그림을 만들어 고르고, 정해 둔 이름으로 내보내는 작업 단위입니다. 이미 뽑아 둔 그림을 골라 이름을 붙여 내보낼 수도 있습니다.
            <GuideIntro />
            <Button variant="primary" className="mx-auto mt-4" onClick={() => setCreating(true)}>
              <Plus size={16} />새 프로젝트 만들기
            </Button>
          </Empty>
        ) : (
          <ul className="mx-auto flex max-w-3xl flex-col gap-2">
            {[...projects]
              .sort((a, b) => b.updatedAt - a.updatedAt)
              .map((p) => (
                <ProjectCard key={p.id} project={p} onRename={() => setRenaming(p)} />
              ))}
          </ul>
        )}
      </div>
      {creating && (
        <NameSheet
          title="새 프로젝트"
          initial=""
          action="만들기"
          withMode
          hint="지금 프롬프트 화면의 모델·해상도·샘플링 설정으로 시작합니다 (나중에 바꿀 수 있습니다). 만든 뒤 캐릭터와 축(표정·의상 …)을 넣습니다."
          onSave={createFromScreen}
          onClose={() => setCreating(false)}
        />
      )}
      {renaming && (
        <NameSheet
          title="이름 바꾸기"
          initial={renaming.name}
          action="저장"
          onSave={(name) => useProjects.getState().patch(renaming.id, { name })}
          onClose={() => setRenaming(null)}
        />
      )}
    </div>
  )
}

type View = 'matrix' | 'edit' | 'export' | 'sort'

/** 화면 순서 = 작업 순서 (설정 → 행렬에서 생성·선별 → 내보내기) */
const VIEWS: { value: View; label: string }[] = [
  { value: 'edit', label: '설정' },
  { value: 'matrix', label: '행렬' },
  { value: 'export', label: '내보내기' }
]

/** 뽑아 둔 그림 정리 — 설정 → 선별 → 내보내기 */
const SORT_VIEWS: { value: View; label: string }[] = [
  { value: 'edit', label: '설정' },
  { value: 'sort', label: '선별' },
  { value: 'export', label: '내보내기' }
]

/** 생성 중일 때 어느 화면에서나 보이는 한 줄 (중지 포함) */
export function RunStrip(): ReactNode {
  const g = useGeneration()
  if (!g.running && !g.error) return null
  const settled = g.done + g.failed
  const queued = g.queue.reduce((n, b) => n + b.count, 0)
  return (
    <div className="shrink-0 border-t border-line bg-panel px-3 py-1.5">
      {g.error && !g.running && <p className="line-clamp-2 text-xs text-danger">{g.error}</p>}
      {g.running && (
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            {/* 진행 수는 앞에 따로 — 배치 이름이 길어도 잘리지 않는다 (이름만 줄임표) */}
            <div className="flex min-w-0 items-baseline gap-1.5 text-xs">
              <span className="shrink-0 font-mono font-semibold tabular-nums">
                {Math.min(settled + 1, g.total)}/{g.total}
              </span>
              <span className="min-w-0 truncate">{g.currentLabel}</span>
              {queued ? <span className="shrink-0 text-dim">대기 {queued}장</span> : null}
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-raised">
              <div className="h-full bg-accent transition-[width]" style={{ width: `${g.total ? (settled / g.total) * 100 : 0}%` }} />
            </div>
          </div>
          <Button
            variant="default"
            className="px-3"
            onClick={() => {
              if (g.queue.length && !window.confirm(`지금 배치를 멈추고 대기 중인 ${g.queue.length}개도 취소할까요?`)) return
              g.stop()
            }}
          >
            <Square size={13} className="fill-current" />
            중지
          </Button>
        </div>
      )}
    </div>
  )
}

function ProjectView(props: { project: Project }): ReactNode {
  const p = props.project
  // 보던 화면은 다른 탭에 다녀와도 그대로 (프로젝트마다)
  const sortMode = projectMode(p) === 'sort'
  const [kept, setView] = useKept<View>(`project:${p.id}:view`, () => (sortMode ? 'sort' : p.characters.length || p.axes.length ? 'matrix' : 'edit'))
  // 작업 방식을 바꾼 뒤에도 그 방식에 있는 화면으로
  const view: View = sortMode ? (kept === 'matrix' ? 'sort' : kept) : kept === 'sort' ? 'matrix' : kept
  const close = (): void => useProjects.getState().setActive(null)
  useBackClose(close)
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-line pr-2">
        <IconButton label="프로젝트 목록" onClick={close}>
          <ChevronLeft size={20} />
        </IconButton>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{p.name}</h2>
      </div>
      <div className="shrink-0 border-b border-line px-3 py-2">
        <Segmented
          label="프로젝트 화면"
          value={view}
          onChange={setView}
          options={sortMode ? SORT_VIEWS : VIEWS}
          className="mx-auto max-w-3xl"
        />
      </div>
      <div className={cx('flex min-h-0 flex-1 flex-col')}>
        {sortMode ? (
          <>
            {view === 'sort' && <SortPicksView project={p} onExport={() => setView('export')} />}
            {view === 'edit' && <SortSettings project={p} onPicks={() => setView('sort')} />}
            {view === 'export' && <SortExportView project={p} />}
          </>
        ) : (
          <>
            {view === 'matrix' && <MatrixView project={p} onEdit={() => setView('edit')} onExport={() => setView('export')} />}
            {view === 'edit' && <ProjectEditor project={p} onMatrix={() => setView('matrix')} />}
            {view === 'export' && <ExportView project={p} />}
          </>
        )}
      </div>
      <RunStrip />
    </div>
  )
}
