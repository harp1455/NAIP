/**
 * 생성 작업(GenerationJob) → 생성 대기열 배치 (순수 함수 — 저장소·화면과 무관해 시험할 수 있다).
 *
 * - 프로젝트 프롬프트가 화면 프롬프트를 통째로 대신한다 (덧붙이지 않음). 장마다 계획 칸에 프롬프트를 담는다
 * - 캐릭터 프롬프트 = 라이브러리 캐릭터의 고정·가변·디테일 칸 + 조합 조각 (변형 그룹은 쓰지 않는다 —
 *   의상·표정은 프로젝트 축이 정한다). 라이브러리에서 지워졌으면 조합 조각만
 * - 해상도는 작업의 것, 그 밖의 설정은 job.params, 바이브·레퍼런스는 refs 저장소의 그 id들
 * - 레퍼런스는 배치마다 한 번 준비하므로 캐릭터(= 바이브·레퍼런스 묶음)마다 배치 하나, 1장 = 계획 칸 하나
 * - 대기 중에 라이브러리·레퍼런스를 고쳐도 누른 순간의 내용대로 돌도록 여기서 모두 복사해 둔다
 */
import type { SettingsSnapshot } from '../lib/db'
import { composeCaption, type CastCharacter } from '../nai/cast'
import type { FragmentSource } from '../nai/fragments'
import type { FragmentLibrary } from '../stores/fragments'
import { modelCapabilities } from '../nai/models'
import type { GenerationRequest } from '../nai/types'
import { uid } from '../lib/util'
import type { CharRef, Vibe } from '../stores/refs'
import type { QueueBatch, QueuePlanItem } from '../stores/generation'
import { joinPrompt, type GenerationJob, type PlanWarning } from './matrix'
import type { ProjectPlanItem } from './queue'

export interface BatchContext {
  /** 캐릭터 라이브러리 (stores/characters) */
  library: readonly CastCharacter[]
  vibes: readonly Vibe[]
  charRefs: readonly CharRef[]
  /** 조각 라이브러리 사본 (대기열 저장용)과 그것으로 만든 치환 함수 */
  fragmentLib: FragmentLibrary
  fragments: FragmentSource
  /**
   * 배치 id (기본: uid — 앱 전체에서 겹치지 않는다). 대기열·취소·대기열 저장(queue_batches)이 모두 id로 배치를 찾으므로
   * 넣을 때마다 1부터 세면 다른 배치와 겹쳐 엉뚱한 배치가 취소되거나 저장 기록이 덮어써진다
   */
  newId?: () => number
}

export interface BuiltBatches {
  batches: QueueBatch[]
  images: number
  /** 화면에 알릴 참고 (지워진 캐릭터·레퍼런스 등, 같은 문구는 한 번) */
  notes: string[]
}

/** 라이브러리 캐릭터의 캡션 (변형 그룹 없이). 없으면 null */
export function libraryCaption(
  libraryId: number | null,
  library: readonly CastCharacter[]
): { prompt: string; negative: string } | null {
  if (libraryId === null) return null
  const c = library.find((x) => x.id === libraryId)
  if (!c) return null
  return { prompt: composeCaption(c, []), negative: c.negative.trim() }
}

/**
 * 생성하기 전에 알릴 캐릭터 문제 — 라이브러리에서 지운 캐릭터(정체성 프롬프트 없이 축 조각만 간다),
 * 라이브러리·프로젝트 프롬프트가 모두 빈 캐릭터. 이 계획(jobs)에 들어가는 캐릭터만, 이름을 모아 한 줄씩.
 * 대기열에 넣을 때(jobsToBatches)의 알림과 같은 기준이지만, 넣은 뒤가 아니라 시작 단추를 누르기 전에 보인다.
 * 라이브러리 캐릭터의 가변 칸(프롬프트 탭에서 잠깐 넣어 둔 표정·복장 등)이 모든 조합에 붙는다는 것도 참고(info)로 알린다
 */
export function characterWarnings(
  characters: readonly { id: string; libraryId: number | null; name: string; prompt?: string }[],
  jobs: readonly Pick<GenerationJob, 'character' | 'count'>[],
  library: readonly CastCharacter[]
): PlanWarning[] {
  const used = new Set(jobs.filter((j) => j.count > 0 && j.character).map((j) => j.character!.id))
  const gone: string[] = []
  const empty: string[] = []
  const variable: string[] = []
  for (const c of characters) {
    if (!used.has(c.id)) continue
    const lib = libraryCaption(c.libraryId, library)
    if (c.libraryId !== null && !lib) gone.push(c.name)
    else if (!joinPrompt(lib?.prompt, c.prompt)) empty.push(c.name)
    const additional = (library.find((x) => x.id === c.libraryId)?.additional ?? '').replace(/\s+/g, ' ').trim()
    if (additional) variable.push(`"${c.name}"(${additional.length > 30 ? `${additional.slice(0, 30)}…` : additional})`)
  }
  const out: PlanWarning[] = []
  const names = (list: string[]): string => list.map((n) => `"${n}"`).join(', ')
  if (gone.length) {
    out.push({
      code: 'characters',
      level: 'warn',
      message: `라이브러리에서 지운 캐릭터: ${names(gone)} — 캐릭터 프롬프트 없이 축 조각만 보냅니다. 설정 → 캐릭터에서 다시 고르거나 프롬프트를 적어 주세요`
    })
  }
  if (empty.length) {
    out.push({
      code: 'characters',
      level: 'warn',
      message: `프롬프트가 빈 캐릭터: ${names(empty)} — 축 조각만 캐릭터 프롬프트로 보냅니다`
    })
  }
  if (variable.length) {
    out.push({
      code: 'characters',
      level: 'info',
      message: `캐릭터 가변 칸도 모든 조합에 붙습니다: ${variable.join(', ')} — 축과 겹치면 캐릭터에서 비워 주세요`
    })
  }
  return out
}

/** 작업 하나의 장 내용 (모든 장이 같다 — 조각 치환·시드는 장마다 대기열이) */
export function projectPlanItem(job: GenerationJob, library: readonly CastCharacter[], notes?: Set<string>): ProjectPlanItem {
  const characters: ProjectPlanItem['characters'] = []
  if (job.character) {
    const lib = libraryCaption(job.character.libraryId, library)
    if (job.character.libraryId !== null && !lib) {
      notes?.add(`"${job.character.name}" 캐릭터가 라이브러리에서 지워져 프로젝트 조각만 보냅니다`)
    }
    const prompt = joinPrompt(lib?.prompt, job.characterPrompt)
    const negative = joinPrompt(lib?.negative, job.characterNegative)
    if (prompt) characters.push({ name: job.character.name, prompt, negative })
    else notes?.add(`"${job.character.name}" 캐릭터 프롬프트가 비어 캐릭터 없이 보냅니다`)
  }
  return { tag: job.tag, label: job.label, prompt: job.prompt, negative: job.negative, characters }
}

/** 배치를 나누는 열쇠 — 캐릭터 + 바이브·레퍼런스 + (해상도를 뺀) 설정이 같으면 한 배치 */
function groupKey(job: GenerationJob): string {
  const { width: _w, height: _h, ...rest } = job.params
  void _w
  void _h
  return JSON.stringify([job.character?.id ?? '', [...job.vibeIds].sort(), [...job.refIds].sort(), rest])
}

export function jobsToBatches(projectName: string, jobs: readonly GenerationJob[], ctx: BatchContext): BuiltBatches {
  const newId = ctx.newId ?? uid
  const notes = new Set<string>()
  const groups = new Map<string, GenerationJob[]>()
  for (const job of jobs) {
    if (job.count <= 0) continue
    const k = groupKey(job)
    const list = groups.get(k)
    if (list) list.push(job)
    else groups.set(k, [job])
  }
  const batches: QueueBatch[] = []
  let images = 0
  for (const list of groups.values()) {
    const first = list[0]
    const caps = modelCapabilities(first.params.model)
    const vibes = caps.vibes
      ? first.vibeIds.flatMap((id) => {
          const v = ctx.vibes.find((x) => x.id === id)
          if (!v) notes.add('지워진 바이브가 있어 빼고 보냅니다')
          return v ? [{ ...v, encodings: { ...v.encodings }, enabled: true }] : []
        })
      : []
    if (!caps.vibes && first.vibeIds.length) notes.add('이 모델은 바이브를 받지 않아 빼고 보냅니다')
    const charRefs = first.refIds.flatMap((id) => {
      const r = ctx.charRefs.find((x) => x.id === id)
      if (!r) notes.add('지워진 정밀 레퍼런스가 있어 빼고 보냅니다')
      // 프로젝트가 고른 레퍼런스는 저장소에서 꺼 두었어도 쓴다
      return r ? [{ ...r, enabled: true }] : []
    })
    const plan: QueuePlanItem[] = []
    for (const job of list) {
      const project = projectPlanItem(job, ctx.library, notes)
      for (let k = 0; k < job.count; k++) {
        // 장마다 따로 복사 — 계획 칸마다 진행 상태를 따로 센다 (queue.ts)
        plan.push({ offset: k, size: { width: job.width, height: job.height }, project: { ...project, characters: project.characters.map((c) => ({ ...c })) } })
      }
    }
    images += plan.length
    const base: GenerationRequest = {
      ...first.params,
      prompt: first.prompt,
      negativePrompt: first.negative,
      seed: 0,
      characterPrompts: [],
      useCoords: false
    }
    const snap: SettingsSnapshot = {
      base: first.prompt,
      additional: '',
      detail: '',
      negative: first.negative,
      params: { ...first.params },
      chars: []
    }
    const who = first.character?.name ?? '공통'
    batches.push({
      id: newId(),
      label: `${projectName} · ${who} · ${plan.length}장`,
      base,
      snap,
      fixedSeed: null,
      source: { image: null, mask: null, strength: 0.7, noise: 0, originId: null },
      vibes,
      charRefs,
      fragmentLib: ctx.fragmentLib,
      fragments: ctx.fragments,
      plan,
      verbatim: false,
      cast: null
    })
  }
  return { batches, images, notes: [...notes] }
}
