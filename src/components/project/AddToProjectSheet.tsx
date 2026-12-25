import { useState, type ReactNode } from 'react'
import { FolderPlus, Plus } from 'lucide-react'
import * as db from '../../lib/db'
import { cx } from '../../lib/util'
import { projectMode, projectPicks } from '../../project/sort'
import { describeAdded, pickFromMeta } from '../../project/sort-import'
import { useProjects } from '../../project/store'
import { toast } from '../../stores/toast'
import { Button, Empty, Sheet, TextInput } from '../ui'

/**
 * 히스토리·결과 탭·크게 보기에서 고른 그림을 "뽑아 둔 그림 정리" 프로젝트에 바로 넣는다.
 * 원본은 가리키기만 한다 (복사·변경 없음). 마지막으로 넣은 프로젝트는 이 기기에 기억해 맨 위에 둔다.
 */

const LAST_KEY = 'naip-last-sort-project'

function lastProjectId(): string | null {
  try {
    return localStorage.getItem(LAST_KEY)
  } catch {
    return null
  }
}

function rememberProject(id: string): void {
  try {
    localStorage.setItem(LAST_KEY, id)
  } catch {
    // 기억하지 못해도 넣기는 된다
  }
}

/** 고른 그림을 프로젝트에 넣는다 — 순서는 받은 순서대로, 지워진 그림은 건너뛴다 */
export async function addHistoryToProject(projectId: string, ids: readonly number[], loaded: readonly db.HistoryMeta[] = []): Promise<string> {
  const known = new Map(loaded.map((m) => [m.id, m]))
  const missing = ids.filter((id) => !known.has(id))
  if (missing.length) for (const m of await db.getMetas(missing)) known.set(m.id, m)
  const metas = ids.flatMap((id) => {
    const m = known.get(id)
    return m ? [m] : []
  })
  // 다른 화면에서 골라 넣은 그림은 남김으로 시작한다 (프로젝트 설정에서 끌 수 있음)
  const keep = useProjects.getState().projects.find((p) => p.id === projectId)?.sortAddKept !== false
  const r = useProjects.getState().addPicks(
    projectId,
    metas.map((m) => ({ ...pickFromMeta(m), ...(keep ? { mark: 'kept' as const } : {}) }))
  )
  rememberProject(projectId)
  const gone = ids.length - metas.length
  const name = useProjects.getState().projects.find((p) => p.id === projectId)?.name ?? '프로젝트'
  return `"${name}"에 ${describeAdded(r)}${keep && r.added ? ' (남김)' : ''}${gone ? ` · 지워진 그림 ${gone}장 건너뜀` : ''}`
}

export function AddToProjectSheet(props: {
  /** 넣을 히스토리 그림 id (보이는 순서) */
  ids: readonly number[]
  /** 이미 읽어 둔 meta (없는 것은 DB에서 읽는다) */
  metas?: readonly db.HistoryMeta[]
  onClose: () => void
  /** 넣은 뒤 (선택 줄 닫기 등) */
  onDone?: () => void
}): ReactNode {
  const projects = useProjects((s) => s.projects)
  const last = lastProjectId()
  const list = projects
    .filter((p) => projectMode(p) === 'sort')
    .sort((a, b) => (a.id === last ? -1 : b.id === last ? 1 : b.updatedAt - a.updatedAt))
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const want = new Set(props.ids)

  const put = async (projectId: string): Promise<void> => {
    setBusy(true)
    try {
      toast(await addHistoryToProject(projectId, props.ids, props.metas))
      props.onDone?.()
      props.onClose()
    } catch (e) {
      toast(`프로젝트에 넣지 못했습니다: ${(e as Error).message}`, true)
    } finally {
      setBusy(false)
    }
  }

  const create = (): void => {
    const s = useProjects.getState()
    const before = s.activeId
    const id = s.create(name.trim() || `정리 ${new Date().toLocaleDateString('ko-KR')}`, {}, 'sort')
    // 프로젝트 탭에서 보던 프로젝트는 그대로 둔다 (넣기만 했는데 화면이 바뀌지 않게)
    if (before) s.setActive(before)
    void put(id)
  }

  return (
    <Sheet title="프로젝트에 넣기" onClose={props.onClose} top>
      <div className="flex flex-col gap-3">
        <p className="text-xs text-dim">
          {props.ids.length}장을 "뽑아 둔 그림 정리" 프로젝트에 넣습니다. 원본은 그대로 두고 가리키기만 하며, 이미 들어 있는 그림은 건너뜁니다.
        </p>
        {list.length === 0 ? (
          <Empty>아직 "뽑아 둔 그림 정리" 프로젝트가 없습니다. 아래에서 새로 만드세요.</Empty>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {list.map((p) => {
              const picks = projectPicks(p)
              const already = picks.filter((x) => want.has(x.id)).length
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void put(p.id)}
                    className={cx(
                      'flex min-h-12 w-full items-center gap-3 rounded-lg border bg-field px-3 py-2 text-left active:bg-raised',
                      p.id === last ? 'border-accent' : 'border-line'
                    )}
                  >
                    <FolderPlus size={18} className="shrink-0 text-dim" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p.name}</span>
                      <span className="block text-xs text-dim">
                        그림 {picks.length}장{already ? ` · 이 중 ${already}장은 이미 있음` : ''}
                        {p.id === last ? ' · 마지막으로 넣은 곳' : ''}
                      </span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        <div className="flex flex-col gap-2 rounded-lg border border-dashed border-line p-3">
          <span className="text-xs text-dim">새 "뽑아 둔 그림 정리" 프로젝트를 만들어 넣기</span>
          <div className="flex gap-2">
            <TextInput label="새 프로젝트 이름" value={name} onChange={setName} placeholder="프로젝트 이름" className="min-w-0 flex-1" />
            <Button variant="default" className="shrink-0 px-3" disabled={busy} onClick={create}>
              <Plus size={16} />
              만들기
            </Button>
          </div>
        </div>
      </div>
    </Sheet>
  )
}
