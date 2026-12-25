/**
 * 에셋 프로젝트 저장소 (zustand persist, localStorage 'naip-projects').
 * 계산은 모두 순수 함수(model·curation)에 맡기고, 여기서는 프로젝트를 찾아 바꿔 끼우기만 한다.
 *
 * 생성 대기열과 연결 (리드):
 *   planJobs → 배치에 넣을 때 markQueued, 한 장 요청을 시작할 때 markStarted,
 *   히스토리에 저장되면 addImage(분류 표시 tag의 key로), 실패하면 markFailed,
 *   멈춤·대기열에서 뺄 때 못 뽑은 장수만큼 releaseQueued (여러 장이면 releaseRuntime으로 한 번에).
 *   앱을 다시 열면 대기·생성 중 장수는 0으로 돌아간다 — 대기열은 저장되지만(stores/queue-persist) 앱을 다시 열면
 *   그 배치는 돌지 않으므로, 저장된 대기열을 읽을 때(loadResume) 보내지 않은 장을 다시 대기로 센다.
 */
import { create } from 'zustand'
import { persist, type PersistStorage, type StateStorage, type StorageValue } from 'zustand/middleware'
import { toast } from '../stores/toast'
import {
  AXIS_TEMPLATES,
  applyAxisTemplate,
  undoAxisTemplate,
  type AxisTemplate,
  type TemplateOptions,
  type TemplateUndo
} from './axis-templates'
import * as cur from './curation'
import * as model from './model'
import * as sort from './sort'
import type {
  AssetItem,
  AxisKind,
  AxisValue,
  Axis,
  CurationMark,
  Project,
  ProjectCharacter,
  PlatformPreset,
  ProjectMode,
  ProjectParams
} from './types'
import { normalizeProtocolPresets, type ProtocolPreset, type ProtocolPresetBody } from './protocol'

type ProjectPatch = Partial<Omit<Project, 'id' | 'createdAt' | 'items'>>

interface ProjectsState {
  projects: Project[]
  activeId: string | null
  presets: PlatformPreset[]
  /** 채팅용 이미지 프로토콜 프리셋 (내가 저장한 것 — 기본 프리셋은 protocol.ts) */
  protocolPresets: ProtocolPreset[]

  create: (name: string, params?: Partial<ProjectParams>, mode?: ProjectMode) => string
  patch: (id: string, p: ProjectPatch) => void
  remove: (id: string) => void
  duplicate: (id: string) => string | null
  setActive: (id: string | null) => void

  addCharacter: (projectId: string, c: Partial<Omit<ProjectCharacter, 'id'>> & { name: string }) => string | null
  patchCharacter: (projectId: string, charId: string, p: Partial<Omit<ProjectCharacter, 'id'>>) => void
  removeCharacter: (projectId: string, charId: string) => void
  moveCharacter: (projectId: string, charId: string, dir: -1 | 1) => void

  addAxis: (projectId: string, kind: AxisKind, name?: string) => string | null
  patchAxis: (projectId: string, axisId: string, p: Partial<Omit<Axis, 'id' | 'values'>>) => void
  removeAxis: (projectId: string, axisId: string) => void
  moveAxis: (projectId: string, axisId: string, dir: -1 | 1) => void
  addValue: (projectId: string, axisId: string, v: Partial<Omit<AxisValue, 'id'>> & { label: string }) => string | null
  patchValue: (projectId: string, axisId: string, valueId: string, p: Partial<Omit<AxisValue, 'id'>>) => void
  removeValue: (projectId: string, axisId: string, valueId: string) => void
  moveValue: (projectId: string, axisId: string, valueId: string, dir: -1 | 1) => void
  /** 축 빠른 시작 세트(id)나 변형 그룹에서 만든 세트를 넣는다 (axis-templates.applyAxisTemplate) — 넣은 축 id */
  applyAxisTemplate: (projectId: string, template: string | AxisTemplate, opts?: TemplateOptions) => string | null
  /** applyAxisTemplate와 같고 되돌릴 기록도 준다 (알림의 "되돌리기") */
  insertAxisTemplate: (
    projectId: string,
    template: string | AxisTemplate,
    opts?: TemplateOptions
  ) => { axisId: string; undo: TemplateUndo } | null
  /** 세트·변형 그룹 넣기 되돌리기 — 그 사이 바뀐 것과 부딪혀 되돌릴 수 없으면 아무것도 바꾸지 않고 false */
  undoAxisTemplate: (projectId: string, undo: TemplateUndo) => boolean

  // ── 생성 진행 (대기열 연결)
  markQueued: (projectId: string, jobs: readonly { key: string; count: number }[]) => void
  releaseQueued: (projectId: string, key: string, count: number) => void
  /** 여러 조합의 대기·생성 중 장수를 한 번에 줄인다 (저장도 한 번) */
  releaseRuntime: (projectId: string, deltas: readonly { key: string; queued: number; generating: number }[]) => void
  markStarted: (projectId: string, key: string) => void
  /** 시작했지만 멈춰서 끝내지 못한 장 (생성 중 장수만 되돌린다 — 실패로 세지 않는다) */
  cancelStarted: (projectId: string, key: string) => void
  /** fromQueue: false = 대기열과 무관한 그림 (분류로 배정·멈춘 뒤 늦게 도착) — 대기·생성 중 장수를 건드리지 않는다 */
  addImage: (projectId: string, key: string, image: cur.NewAssetImage, opts?: { fromQueue?: boolean }) => void
  markFailed: (projectId: string, key: string) => void

  // ── 선별
  setMarks: (projectId: string, key: string, ids: number[], mark: CurationMark) => void
  /** 여러 장의 표시를 한 번에 — 되돌릴 기록을 돌려주고(바뀐 게 없으면 null), 탈락시킨 그림은 되돌릴 틈 동안 남긴다 */
  markImages: (projectId: string, key: string, ids: readonly number[], mark: CurationMark) => cur.MarkUndo | null
  setRepresentative: (projectId: string, key: string, id: number | null) => void
  replaceAdopted: (projectId: string, key: string, oldId: number, newId: number) => void
  setRedo: (projectId: string, key: string, on: boolean) => void
  setDescription: (projectId: string, key: string, imageId: number, text: string) => void
  /** "이 그림 채택 · 나머지 탈락" — 되돌릴 기록 (바꾼 것이 없으면 null) */
  adoptRejectRest: (projectId: string, key: string, imageId: number) => cur.MarkUndo | null
  /** 보류만 남은 조합들의 보류를 모두 탈락으로 (저장 한 번) — 되돌릴 기록 */
  rejectHeld: (projectId: string, keys: readonly string[]) => cur.MarkUndo[]
  /** 빠른 선별 되돌리기 (그 사이 다시 고른 그림은 그대로) */
  undoMarks: (projectId: string, undos: readonly cur.MarkUndo[]) => void

  // ── 내보내기
  setCodes: (projectId: string, codes: readonly { key: string; slot: number; code: string }[]) => void
  /**
   * onDevice: 경로가 기기의 파일 하나(갤러리) — 다른 조합에서 같은 경로를 가리키던 기록도 지운다
   * (ZIP은 내보낼 때마다 다른 파일이라 그대로 둔다). zip: ZIP 안 경로 — 기록에 zip 표시를 붙인다 (curation.markExported)
   */
  markExported: (
    projectId: string,
    done: readonly { key: string; imageId: number; path: string; bytes?: number }[],
    counters?: Record<string, number>,
    opts?: { onDevice?: boolean; zip?: boolean }
  ) => void
  /** 히스토리에서 지운 그림을 모든 프로젝트에서 뺀다 */
  forgetImages: (historyIds: number[]) => void

  // ── 뽑아 둔 그림 정리 (mode: 'sort')
  setMode: (projectId: string, mode: ProjectMode) => void
  /** 그림 넣기 — 넣은 장수와 이미 있어 건너뛴 장수 */
  addPicks: (projectId: string, list: readonly sort.NewPick[]) => { added: number; duplicates: number }
  patchPick: (projectId: string, imageId: number, patch: sort.PickPatch) => void
  /** 여러 장을 한 번에 (sort.patchPicks). 뺌으로 바꾼 그림은 되돌릴 틈 동안 보관 한도 정리에서 남긴다 */
  patchPicks: (projectId: string, list: readonly { id: number; patch: sort.PickPatch }[]) => void
  /** 프로젝트에서만 뺀다 (원본은 그대로) */
  removePicks: (projectId: string, imageIds: readonly number[]) => void
  markPicksExported: (projectId: string, done: readonly { id: number; path: string; bytes?: number; zip?: boolean }[]) => void
  /** 정리 방식 이미지 코드 — 코드 없는 그림에 매기기 / 모두 다시 매기기 / 하나 고치기 */
  assignPickCodes: (projectId: string) => void
  renumberPickCodes: (projectId: string) => void
  setPickCode: (projectId: string, imageId: number, code: string) => void

  // ── 변환 프리셋 (사용자 정의만)
  savePreset: (p: Omit<PlatformPreset, 'id'> & { id?: string }) => string
  removePreset: (id: string) => void
  /** 같은 이름이 있으면 덮어쓴다. id를 돌려준다 */
  saveProtocolPreset: (name: string, settings: ProtocolPresetBody) => string
  removeProtocolPreset: (id: string) => void
}

let lastSaveWarning = 0

/**
 * 저장이 실패해도(저장 공간 한도 초과 등) 동작을 막지 않는다 — zustand persist는 setItem 오류를 그대로 던져,
 * 상태는 메모리에서 바뀐 채 그 동작을 부른 곳(생성 대기열의 진행 알림·선별 단추)이 오류로 멈춘다.
 * 메모리의 상태는 그대로 두고 저장하지 못했다고 알린다 (자주 띄우지 않는다)
 */
export function guardedStorage(base: StateStorage, onError: (e: unknown) => void = warnSaveFailed): StateStorage {
  return {
    getItem: (k) => base.getItem(k),
    setItem: (k, v) => {
      try {
        const r = base.setItem(k, v)
        if (r instanceof Promise) r.catch(onError)
      } catch (e) {
        onError(e)
      }
    },
    removeItem: (k) => base.removeItem(k)
  }
}

function warnSaveFailed(e: unknown): void {
  console.warn('프로젝트 기록 저장 실패', e)
  const now = Date.now()
  if (now - lastSaveWarning < 60_000) return
  lastSaveWarning = now
  toast('프로젝트 기록을 저장하지 못했습니다 (저장 한도) — 앱을 닫으면 최근 변경이 사라질 수 있으니 끝난 프로젝트를 정리해 주세요', true)
}

/** 브라우저가 아닌 곳(단위 테스트)에서는 메모리에 둔다 */
function storage(): StateStorage {
  if (typeof localStorage !== 'undefined') return guardedStorage(localStorage)
  const mem = new Map<string, string>()
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, v),
    removeItem: (k) => void mem.delete(k)
  }
}

type Persisted = Pick<ProjectsState, 'projects' | 'activeId' | 'presets' | 'protocolPresets'>

/** 프로젝트 기록 쓰기를 모으는 시간 — 마지막 변경 뒤 이만큼 조용하면 쓴다 */
export const PROJECTS_WRITE_DELAY_MS = 400
/** 바뀌는 것이 이어져도(내보내기·빠른 선별) 이보다 오래 미루지 않는다 */
export const PROJECTS_WRITE_MAX_WAIT_MS = 1000

/**
 * 쓰기를 모아서 하는 JSON 저장소. zustand persist는 set마다(바뀐 것이 없어도) 상태 전체를 JSON으로 만들어 쓰는데,
 * 프로젝트 기록은 수천 장이면 수 MB라 한 번에 수십~수백 ms가 든다 (생성 한 장에 2~3번, 내보내기·선별 한 번마다).
 * - 마지막 변경 뒤 delayMs 조용하면 한 번 쓴다 (이어서 바뀌어도 maxWaitMs보다 미루지 않는다)
 * - 지난번에 받은 상태와 칸마다 같은 것(바뀐 것이 없는 set)은 쓰지 않는다
 * - 앱이 뒤로 가거나 닫힐 때(visibilitychange·pagehide)는 바로 쓴다
 * 아직 쓰지 않은 값은 getItem이 돌려준다 (다시 불러와도 최근 변경이 보인다)
 */
export function deferredJsonStorage<S extends object>(
  base: StateStorage,
  opts: { delayMs?: number; maxWaitMs?: number } = {}
): PersistStorage<S, void> & { flush: () => void } {
  const delayMs = opts.delayMs ?? PROJECTS_WRITE_DELAY_MS
  const maxWaitMs = opts.maxWaitMs ?? PROJECTS_WRITE_MAX_WAIT_MS
  const pending = new Map<string, StorageValue<S>>()
  const last = new Map<string, StorageValue<S>>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let firstAt = 0
  const same = (a: StorageValue<S> | undefined, b: StorageValue<S>): boolean => {
    if (!a || a.version !== b.version) return false
    const ka = Object.keys(a.state)
    const kb = Object.keys(b.state)
    return ka.length === kb.length && kb.every((k) => (a.state as Record<string, unknown>)[k] === (b.state as Record<string, unknown>)[k])
  }
  const flush = (): void => {
    clearTimeout(timer)
    timer = undefined
    const list = [...pending]
    pending.clear()
    for (const [name, value] of list) {
      let text: string
      try {
        text = JSON.stringify(value)
      } catch (e) {
        console.warn('프로젝트 기록을 글로 바꾸지 못했습니다', e)
        continue
      }
      // base는 guardedStorage — 저장 한도 초과 등은 알리고 넘어간다
      void base.setItem(name, text)
    }
  }
  return {
    flush,
    getItem: (name) => {
      const p = pending.get(name)
      if (p) return p
      const read = (raw: string | null): StorageValue<S> | null => (raw === null ? null : (JSON.parse(raw) as StorageValue<S>))
      const raw = base.getItem(name)
      return raw !== null && typeof raw === 'object' ? Promise.resolve(raw).then(read) : read(raw)
    },
    setItem: (name, value) => {
      if (same(pending.get(name) ?? last.get(name), value)) return
      last.set(name, value)
      const now = Date.now()
      if (!pending.size) firstAt = now
      pending.set(name, value)
      clearTimeout(timer)
      timer = setTimeout(flush, Math.max(0, Math.min(delayMs, firstAt + maxWaitMs - now)))
    },
    removeItem: (name) => {
      pending.delete(name)
      last.delete(name)
      void base.removeItem(name)
    }
  }
}

const projectsStorage = deferredJsonStorage<Persisted>(storage())

/** 모아 둔 프로젝트 기록을 지금 쓴다 (앱이 뒤로 갈 때 저절로 부른다) */
export function flushProjectsStorage(): void {
  projectsStorage.flush()
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushProjectsStorage()
  })
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('pagehide', flushProjectsStorage)

/**
 * 이 실행(앱 프로세스)에서 조합에 넣은 그림 id — 디스크의 프로젝트 기록에 닿았는지 알 수 없다.
 * 빠진 그림 찾기의 시작점(project/queue.ts adoptCutoff)은 이것을 빼고 정한다: 앱을 연 뒤 늦게 도는 찾기가 이번 실행에
 * 들어온 새 그림을 기준으로 삼으면 그보다 먼저(지난 실행에) 빠진 그림을 영영 건너뛴다
 */
const addedThisRun = new Set<number>()
export function addedInThisRun(imageId: number): boolean {
  return addedThisRun.has(imageId)
}

/**
 * 한꺼번에 탈락으로 바꾼 그림 (id → 이때까지 남김, ms). 알림의 "되돌리기"를 누를 틈 동안은 히스토리 보관 한도 정리에서
 * 지우지 않는다 — 보관 한도가 켜져 있으면 다음 생성에서 바로 지워져 되돌려도 그림이 없게 된다. 기억만 (앱을 다시 열면 비어 있다)
 */
const undoKept = new Map<number, number>()
/** 되돌리기를 위해 남겨 두는 시간 — 알림(되돌리기 단추가 있으면 6초)보다 넉넉히 */
export const UNDO_KEEP_MS = 2 * 60_000
function keepForUndo(undos: readonly cur.MarkUndo[], now = Date.now()): void {
  for (const u of undos) for (const c of u.changes) if (c.to === 'rejected') undoKept.set(c.id, now + UNDO_KEEP_MS)
}

/** 프로젝트를 지운 뒤 되돌릴 틈 동안 그 프로젝트가 남기던 그림도 보관 한도 정리에서 지우지 않는다 (되살렸는데 그림이 없지 않게) */
export function keepImagesForUndo(ids: Iterable<number>, now = Date.now()): void {
  for (const id of ids) undoKept.set(id, now + UNDO_KEEP_MS)
}

export const useProjects = create<ProjectsState>()(
  persist(
    (set, get) => {
      /** 프로젝트 하나를 바꿔 끼운다 (바뀐 게 없으면 그대로) */
      const update = (id: string, fn: (p: Project) => Project): void => {
        set((s) => {
          const i = s.projects.findIndex((p) => p.id === id)
          if (i < 0) return s
          const next = fn(s.projects[i])
          if (next === s.projects[i]) return s
          const projects = [...s.projects]
          projects[i] = next.updatedAt === s.projects[i].updatedAt ? { ...next, updatedAt: Date.now() } : next
          return { projects }
        })
      }
      const item = (projectId: string, key: string, fn: (i: AssetItem) => AssetItem): void =>
        update(projectId, (p) => model.withItem(p, key, fn))

      return {
        projects: [],
        activeId: null,
        presets: [],
        protocolPresets: [],

        create: (name, params, mode) => {
          const p = model.createProject(name, params, Date.now(), mode)
          set((s) => ({ projects: [...s.projects, p], activeId: p.id }))
          return p.id
        },
        patch: (id, patch) => update(id, (p) => ({ ...p, ...patch })),
        remove: (id) =>
          set((s) => ({
            projects: s.projects.filter((p) => p.id !== id),
            activeId: s.activeId === id ? null : s.activeId
          })),
        duplicate: (id) => {
          const src = get().projects.find((p) => p.id === id)
          if (!src) return null
          const copy = model.duplicateProject(src)
          set((s) => {
            const i = s.projects.findIndex((p) => p.id === id)
            return { projects: [...s.projects.slice(0, i + 1), copy, ...s.projects.slice(i + 1)] }
          })
          return copy.id
        },
        setActive: (id) => set({ activeId: id }),

        addCharacter: (projectId, c) => {
          let id: string | null = null
          update(projectId, (p) => {
            // 이미 프로젝트에 있는 라이브러리 캐릭터는 한 번 더 넣지 않는다 (화면도 고르지 못하게 막는다)
            if (model.libraryOwner(p, c.libraryId)) return p
            const r = model.addCharacter(p, c)
            id = r.id
            return r.project
          })
          return id
        },
        patchCharacter: (projectId, charId, patch) =>
          update(projectId, (p) => {
            // 다른 프로젝트 캐릭터가 가리키는 라이브러리 캐릭터로는 바꾸지 않는다 (나머지 고친 것은 그대로)
            let x = patch
            if (model.libraryOwner(p, x.libraryId, charId)) {
              const { libraryId: _, ...rest } = x
              x = rest
              if (!Object.keys(x).length) return p
            }
            return { ...p, characters: p.characters.map((c) => (c.id === charId ? { ...c, ...x } : c)) }
          }),
        removeCharacter: (projectId, charId) => update(projectId, (p) => model.removeCharacter(p, charId)),
        moveCharacter: (projectId, charId, dir) => update(projectId, (p) => model.moveCharacter(p, charId, dir)),

        addAxis: (projectId, kind, name) => {
          let id: string | null = null
          update(projectId, (p) => {
            const r = model.addAxis(p, kind, name)
            id = r.id
            return r.project
          })
          return id
        },
        patchAxis: (projectId, axisId, patch) =>
          update(projectId, (p) => ({ ...p, axes: p.axes.map((a) => (a.id === axisId ? { ...a, ...patch } : a)) })),
        removeAxis: (projectId, axisId) => update(projectId, (p) => model.removeAxis(p, axisId)),
        moveAxis: (projectId, axisId, dir) => update(projectId, (p) => model.moveAxis(p, axisId, dir)),
        addValue: (projectId, axisId, v) => {
          let id: string | null = null
          update(projectId, (p) => {
            const r = model.addValue(p, axisId, v)
            id = r.id
            return r.project
          })
          return id
        },
        patchValue: (projectId, axisId, valueId, patch) =>
          update(projectId, (p) => ({
            ...p,
            axes: p.axes.map((a) =>
              a.id === axisId ? { ...a, values: a.values.map((v) => (v.id === valueId ? model.patchedValue(v, patch) : v)) } : a
            )
          })),
        removeValue: (projectId, axisId, valueId) => update(projectId, (p) => model.removeValue(p, axisId, valueId)),
        moveValue: (projectId, axisId, valueId, dir) => update(projectId, (p) => model.moveValue(p, axisId, valueId, dir)),
        applyAxisTemplate: (projectId, template, opts) => get().insertAxisTemplate(projectId, template, opts)?.axisId ?? null,
        insertAxisTemplate: (projectId, template, opts) => {
          const t = typeof template === 'string' ? AXIS_TEMPLATES.find((x) => x.id === template) : template
          if (!t) return null
          let out: { axisId: string; undo: TemplateUndo } | null = null
          update(projectId, (p) => {
            const r = applyAxisTemplate(p, t, opts)
            out = { axisId: r.axisId, undo: r.undo }
            return r.project
          })
          return out
        },
        undoAxisTemplate: (projectId, undo) => {
          let done = false
          update(projectId, (p) => {
            const next = undoAxisTemplate(p, undo)
            if (!next) return p
            done = true
            return next
          })
          return done
        },

        markQueued: (projectId, jobs) =>
          update(projectId, (p) =>
            jobs.reduce((acc, j) => (j.count > 0 ? model.withItem(acc, j.key, (i) => cur.bumpRuntime(i, { queued: j.count })) : acc), p)
          ),
        releaseQueued: (projectId, key, count) => item(projectId, key, (i) => cur.bumpRuntime(i, { queued: -count })),
        releaseRuntime: (projectId, deltas) =>
          update(projectId, (p) =>
            deltas.reduce(
              (acc, d) => model.withItem(acc, d.key, (i) => cur.bumpRuntime(i, { queued: -d.queued, generating: -d.generating })),
              p
            )
          ),
        markStarted: (projectId, key) =>
          item(projectId, key, (i) => cur.bumpRuntime(i, { queued: i.queued > 0 ? -1 : 0, generating: 1 })),
        cancelStarted: (projectId, key) => item(projectId, key, (i) => cur.bumpRuntime(i, { generating: -1 })),
        addImage: (projectId, key, image, opts) => {
          addedThisRun.add(image.id)
          item(projectId, key, (i) => cur.addImage(i, image, opts))
        },
        markFailed: (projectId, key) =>
          item(projectId, key, (i) =>
            cur.bumpRuntime(i, i.generating > 0 ? { generating: -1, failed: 1 } : { queued: -1, failed: 1 })
          ),

        setMarks: (projectId, key, ids, mark) => item(projectId, key, (i) => cur.setMarks(i, ids, mark)),
        markImages: (projectId, key, ids, mark) => {
          let undo: cur.MarkUndo | null = null
          item(projectId, key, (i) => {
            const r = cur.markImages(i, ids, mark)
            if (r.undo.changes.length) undo = r.undo
            return r.item
          })
          if (undo) keepForUndo([undo])
          return undo
        },
        setRepresentative: (projectId, key, id) => item(projectId, key, (i) => cur.setRepresentative(i, id)),
        replaceAdopted: (projectId, key, oldId, newId) => item(projectId, key, (i) => cur.replaceAdopted(i, oldId, newId)),
        setRedo: (projectId, key, on) =>
          item(projectId, key, (i) => {
            if (!!i.redo === on) return i
            const next = { ...i }
            if (on) next.redo = true
            else delete next.redo
            return next
          }),
        setDescription: (projectId, key, imageId, text) =>
          item(projectId, key, (i) => ({
            ...i,
            images: i.images.map((img) => (img.id === imageId ? { ...img, description: text } : img))
          })),

        adoptRejectRest: (projectId, key, imageId) => {
          let undo: cur.MarkUndo | null = null
          item(projectId, key, (i) => {
            const r = cur.adoptRejectRest(i, imageId)
            if (r.undo.changes.length) undo = r.undo
            return r.item
          })
          if (undo) keepForUndo([undo])
          return undo
        },
        rejectHeld: (projectId, keys) => {
          const undos: cur.MarkUndo[] = []
          update(projectId, (p) =>
            keys.reduce((acc, key) => {
              const it = acc.items[key]
              if (!it) return acc
              const r = cur.rejectHeld(it)
              if (!r.undo.changes.length) return acc
              undos.push(r.undo)
              return { ...acc, items: { ...acc.items, [key]: r.item } }
            }, p)
          )
          keepForUndo(undos)
          return undos
        },
        undoMarks: (projectId, undos) =>
          update(projectId, (p) =>
            undos.reduce((acc, u) => {
              const it = acc.items[u.key]
              if (!it) return acc
              const next = cur.undoMarks(it, u)
              return next === it ? acc : { ...acc, items: { ...acc.items, [u.key]: next } }
            }, p)
          ),

        setCodes: (projectId, codes) =>
          update(projectId, (p) =>
            codes.reduce((acc, c) => model.withItem(acc, c.key, (i) => cur.setSlotCodes(i, { [c.slot]: c.code })), p)
          ),
        markExported: (projectId, done, counters, opts) =>
          update(projectId, (p) => {
            const at = Date.now()
            let next = done.reduce(
              (acc, d) => model.withItem(acc, d.key, (i) => cur.markExported(i, d.imageId, d.path, at, d.bytes, !!opts?.zip)),
              p
            )
            if (opts?.onDevice) {
              for (const d of done) {
                for (const [k, it] of Object.entries(next.items)) {
                  if (k === d.key) continue
                  const fixed = cur.forgetExportedPath(it, d.path, d.imageId)
                  if (fixed !== it) next = { ...next, items: { ...next.items, [k]: fixed } }
                }
              }
            }
            return counters ? { ...next, exportCounters: { ...next.exportCounters, ...counters } } : next
          }),
        forgetImages: (historyIds) => {
          const ids = new Set(historyIds)
          set((s) => {
            // 그 그림이 어느 프로젝트에도 없으면(보관 한도 정리 대부분) 아무것도 바꾸지 않는다 — 새 목록을 만들면 다시 그리고 저장한다
            let any = false
            const projects = s.projects.map((p) => {
              let changed = false
              // 넣은 그림에서 빼기 — 그 그림이 쓰던 이미지 코드는 비워 둔다 (sort.removePicks)
              const base = sort.removePicks(p, historyIds)
              if (base !== p) changed = true
              const items = { ...p.items }
              for (const [k, it] of Object.entries(p.items)) {
                if (!it.images.some((img) => ids.has(img.id))) continue
                items[k] = cur.removeImages(it, historyIds)
                changed = true
              }
              if (!changed) return p
              any = true
              return { ...base, items, updatedAt: Date.now() }
            })
            return any ? { projects } : s
          })
        },

        setMode: (projectId, mode) =>
          update(projectId, (p) => (sort.projectMode(p) === mode ? p : { ...p, mode, ...(mode === 'sort' && !p.picks ? { picks: [] } : {}) })),
        addPicks: (projectId, list) => {
          let out = { added: 0, duplicates: list.length }
          update(projectId, (p) => {
            const r = sort.addPicks(p, list)
            out = { added: r.added, duplicates: r.duplicates }
            return r.project
          })
          return out
        },
        patchPick: (projectId, imageId, patch) => update(projectId, (p) => sort.patchPick(p, imageId, patch)),
        patchPicks: (projectId, list) => {
          update(projectId, (p) => sort.patchPicks(p, list))
          const now = Date.now()
          for (const x of list) if (x.patch.mark === 'dropped') undoKept.set(x.id, now + UNDO_KEEP_MS)
        },
        removePicks: (projectId, imageIds) => update(projectId, (p) => sort.removePicks(p, imageIds)),
        markPicksExported: (projectId, done) => update(projectId, (p) => sort.markPicksExported(p, done)),
        assignPickCodes: (projectId) => update(projectId, (p) => sort.assignPickCodes(p)),
        renumberPickCodes: (projectId) => update(projectId, (p) => sort.renumberPickCodes(p)),
        setPickCode: (projectId, imageId, code) => update(projectId, (p) => sort.setPickCode(p, imageId, code)),

        savePreset: (preset) => {
          const id = preset.id ?? model.newId()
          set((s) => {
            const next: PlatformPreset = { ...preset, id, name: preset.name.trim() || '이름 없는 프리셋' }
            return {
              presets: s.presets.some((x) => x.id === id) ? s.presets.map((x) => (x.id === id ? next : x)) : [...s.presets, next]
            }
          })
          return id
        },
        removePreset: (id) =>
          set((s) => ({
            presets: s.presets.filter((p) => p.id !== id),
            projects: s.projects.map((p) =>
              p.convertPresetId === id || p.sortExportPresetId === id
                ? { ...p, ...(p.convertPresetId === id ? { convertPresetId: null } : {}), ...(p.sortExportPresetId === id ? { sortExportPresetId: null } : {}) }
                : p
            )
          })),
        saveProtocolPreset: (name, settings) => {
          const clean = name.trim() || '이름 없는 프로토콜'
          const list = normalizeProtocolPresets(get().protocolPresets)
          const id = list.find((x) => x.name === clean)?.id ?? model.newId()
          const next: ProtocolPreset = { id, name: clean, settings: { ...settings } }
          set({ protocolPresets: list.some((x) => x.id === id) ? list.map((x) => (x.id === id ? next : x)) : [...list, next] })
          return id
        },
        removeProtocolPreset: (id) => set((s) => ({ protocolPresets: normalizeProtocolPresets(s.protocolPresets).filter((x) => x.id !== id) }))
      }
    },
    {
      name: 'naip-projects',
      version: 1,
      storage: projectsStorage,
      partialize: (s): Persisted => ({ projects: s.projects, activeId: s.activeId, presets: s.presets, protocolPresets: s.protocolPresets }),
      // 빠진 칸 채우기 + 대기·생성 중 장수 초기화 (저장된 대기열의 장은 loadResume이 다시 센다)
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<Persisted>
        return {
          ...current,
          activeId: p.activeId ?? null,
          presets: p.presets ?? [],
          protocolPresets: normalizeProtocolPresets(p.protocolPresets),
          projects: (p.projects ?? []).map((x) => model.resetRuntime(model.normalizeProject(x)))
        }
      }
    }
  )
)

/** 지금 고른 프로젝트 */
export function activeProject(s: Pick<ProjectsState, 'projects' | 'activeId'> = useProjects.getState()): Project | null {
  return s.projects.find((p) => p.id === s.activeId) ?? null
}

/**
 * 히스토리 보관 한도 정리(자동 삭제)에서 지우지 않을 그림 — 프로젝트에 든 그림 중 탈락이 아닌 것(미선별·채택·보류),
 * 내보낸 것, 대표 그림. 이것들은 사용자가 직접 지울 때만 지운다 (모르는 사이에 지우면 조합이 비어 다시 생성·과금하게 된다).
 * 방금 한꺼번에 탈락시킨 그림도 되돌릴 틈(UNDO_KEEP_MS) 동안은 남긴다
 */
export function projectKeptImageIds(s: Pick<ProjectsState, 'projects'> = useProjects.getState(), now = Date.now()): Set<number> {
  const ids = new Set<number>()
  for (const [id, until] of undoKept) {
    if (until > now) ids.add(id)
    else undoKept.delete(id)
  }
  for (const p of s.projects) {
    for (const it of Object.values(p.items)) {
      if (it.representative !== undefined) ids.add(it.representative)
      for (const img of it.images) if (img.mark !== 'rejected' || img.exported) ids.add(img.id)
    }
    // 뽑아 둔 그림 정리: 뺌이 아닌 것과 내보낸 것
    for (const x of Array.isArray(p.picks) ? p.picks : []) if (x && typeof x.id === 'number' && (x.mark !== 'dropped' || x.exported)) ids.add(x.id)
  }
  return ids
}

/** 히스토리를 모두 지웠을 때 — 모든 프로젝트에서 그림을 뺀다 (선별·코드 기록은 칸에 남는다) */
export function forgetAllProjectImages(): void {
  const s = useProjects.getState()
  const ids = s.projects.flatMap((p) => [
    ...Object.values(p.items).flatMap((i) => i.images.map((img) => img.id)),
    ...(p.picks ?? []).map((x) => x.id)
  ])
  if (ids.length) s.forgetImages(ids)
}
