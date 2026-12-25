import { useLayoutEffect, useState, type ReactNode } from 'react'
import { useBackClose } from '../lib/back'
import { projectImageIdSet, projectImageUse, projectLossText } from '../project/imageUse'
import { useProjects } from '../project/store'
import { getStorage } from '../storage'
import { useHistory } from '../stores/history'
import { toast } from '../stores/toast'
import { Button, settleSuggestOffset } from './ui'

/**
 * 히스토리에서 지울 그림 중 프로젝트에 든 것이 있을 때 묻는 창 — 프로젝트 그림은 남기고 지우기(기본) / 모두 지우기 / 취소.
 * 히스토리에서 지우면 프로젝트의 조합·정리에서도 빠져, 손으로 적은 이름·상황·이미지 코드와 채택이 함께 사라진다.
 * 뒤로가기·바깥 누르기는 취소
 */
function DeleteImagesDialog(props: {
  title: string
  message: string
  /** 프로젝트에 들지 않은 장 (0이면 "남기고 지우기"가 없다) */
  keep: number
  all: number
  onKeep: () => void
  onAll: () => void
  onCancel: () => void
}): ReactNode {
  useBackClose(props.onCancel)
  useLayoutEffect(() => void settleSuggestOffset(), [])
  return (
    <div
      className="sheet-overlay fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-3 sm:items-center"
      onClick={(e) => e.target === e.currentTarget && props.onCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-images-title"
        className="sheet-in safe-bottom w-full max-w-md rounded-2xl border border-line bg-panel p-4"
      >
        <h2 id="delete-images-title" className="text-base font-semibold">
          {props.title}
        </h2>
        <p className="mt-1.5 whitespace-pre-line break-words text-sm leading-relaxed">{props.message}</p>
        <div className="mt-4 flex flex-col gap-2">
          {props.keep > 0 && (
            <Button variant="primary" onClick={props.onKeep}>
              프로젝트 그림은 남기고 {props.keep.toLocaleString('ko-KR')}장 삭제
            </Button>
          )}
          <Button variant="danger" onClick={props.onAll}>
            {props.all > 1 ? `${props.all.toLocaleString('ko-KR')}장 모두 삭제` : '삭제'} (프로젝트에서도 빠짐)
          </Button>
          <Button variant="ghost" onClick={props.onCancel}>
            취소
          </Button>
        </div>
      </div>
    </div>
  )
}

type Asking = { title: string; message: string; keep: number[]; all: number[]; run: (ids: number[]) => Promise<void> }

/**
 * 지울 그림 중 프로젝트에 든 것이 있으면 그 손실을 적은 묻는 글과 프로젝트에 들지 않은 id (없으면 null — 예전처럼 확인 한 번).
 * subject: 여러 장일 때 글의 주어 (예: "선택한 3장")
 */
export function deleteImagesAsk(
  ids: readonly number[],
  subject: string,
  projects = useProjects.getState().projects
): { message: string; keep: number[] } | null {
  const inProjects = projectImageIdSet(projects)
  const used = ids.filter((id) => inProjects.has(id))
  if (!used.length) return null
  const loss = projectLossText(projectImageUse(new Set(used), projects)) ?? ''
  const head =
    ids.length > 1 ? `${subject} 중 ${used.length.toLocaleString('ko-KR')}장은 프로젝트에 들어 있습니다.` : '이 이미지는 프로젝트에 들어 있습니다.'
  return { message: `${head}\n${loss}\n되돌릴 수 없습니다.`, keep: ids.filter((id) => !inProjects.has(id)) }
}

/** 히스토리 비우기 — 프로젝트에 든 그림이 있으면 그 손실을 적은 글과 남기고 지울 id (없으면 null). ids는 히스토리의 모든 id */
export function clearHistoryAsk(
  ids: readonly number[],
  projects = useProjects.getState().projects
): { message: string; keep: number[] } | null {
  const inProjects = projectImageIdSet(projects)
  const used = ids.filter((id) => inProjects.has(id))
  if (!used.length) return null
  const n = (v: number): string => v.toLocaleString('ko-KR')
  const loss = projectLossText(projectImageUse(new Set(used), projects)) ?? ''
  return {
    message: `히스토리의 이미지 ${n(ids.length)}장 중 ${n(used.length)}장은 프로젝트에 들어 있습니다.\n모두 지우면 ${loss}\n되돌릴 수 없습니다 (갤러리에 저장한 파일은 남습니다).`,
    keep: ids.filter((id) => !inProjects.has(id))
  }
}

/** 많이 지울 때는 나눠서 (한 번에 수천 장을 넘기지 않게) */
async function removeInParts(ids: readonly number[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 500) await useHistory.getState().remove(ids.slice(i, i + 500))
}

/**
 * 히스토리 그림 지우기 — 프로젝트에 든 그림이 있으면 무엇이 함께 사라지는지 알리고 "프로젝트 그림은 남기고"를 기본으로 묻는다.
 * 없으면 예전처럼 확인 한 번. dialog를 화면에 둔다
 */
export function useDeleteImages(): {
  /** question: 프로젝트 그림이 없을 때의 확인 글, subject: 창 제목·글의 주어 (예: "선택한 3장"), onDone: 지운 id로 */
  ask: (ids: number[], opts: { question: string; subject: string; onDone?: (removed: number[]) => void }) => void
  /**
   * 히스토리 비우기 — 프로젝트 그림이 있으면 남기는 것을 기본으로 묻는다.
   * beforeClear: 모두 지우기로 정한 뒤 실제로 비우기 직전에 (false면 지우지 않는다 — 진행 중인 올리기·내보내기 확인)
   */
  askClear: (beforeClear?: () => boolean) => Promise<void>
  dialog: ReactNode
} {
  const [asking, setAsking] = useState<Asking | null>(null)
  const fail = (e: unknown): void => toast(`삭제하지 못했습니다: ${(e as Error).message}`, true)
  const ask = (ids: number[], opts: { question: string; subject: string; onDone?: (removed: number[]) => void }): void => {
    if (!ids.length) return
    const run = async (list: number[]): Promise<void> => {
      if (!list.length) return
      await removeInParts(list)
      opts.onDone?.(list)
    }
    const q = deleteImagesAsk(ids, opts.subject)
    if (!q) {
      if (window.confirm(opts.question)) void run(ids).catch(fail)
      return
    }
    setAsking({ title: `${opts.subject} 삭제`, message: q.message, keep: q.keep, all: ids, run })
  }
  const askClear = async (beforeClear?: () => boolean): Promise<void> => {
    const h = useHistory.getState()
    const total = h.total
    let ids: number[]
    try {
      ids = await (await getStorage()).history.ids({})
    } catch (e) {
      fail(e)
      return
    }
    const q = clearHistoryAsk(ids)
    if (!q) {
      if (window.confirm(`히스토리의 이미지 ${total.toLocaleString('ko-KR')}장을 모두 삭제할까요? 되돌릴 수 없습니다.`) && (beforeClear?.() ?? true))
        void h.clear().catch(fail)
      return
    }
    setAsking({
      title: '히스토리 비우기',
      message: q.message,
      keep: q.keep,
      all: ids,
      run: async (list) => {
        // 모두 지우기는 한꺼번에 비운다 (그사이 새로 들어온 그림까지). 프로젝트 그림을 남기는 쪽은 올리기·내보내기의 원본이 남으니 묻지 않는다
        if (list.length === ids.length) {
          if (beforeClear && !beforeClear()) return
          await useHistory.getState().clear()
        } else await removeInParts(list)
      }
    })
  }
  const close = (): void => setAsking(null)
  const dialog = asking ? (
    <DeleteImagesDialog
      title={asking.title}
      message={asking.message}
      keep={asking.keep.length}
      all={asking.all.length}
      onKeep={() => {
        close()
        void asking.run(asking.keep).catch(fail)
      }}
      onAll={() => {
        close()
        void asking.run(asking.all).catch(fail)
      }}
      onCancel={close}
    />
  ) : null
  return { ask, askClear, dialog }
}
