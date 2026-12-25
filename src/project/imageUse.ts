/**
 * 히스토리 그림이 어느 프로젝트에 어떻게 들어 있나 — 히스토리에서 지우기 전에 무엇이 함께 사라지는지 알리는 데 쓴다.
 * (히스토리에서 지우면 프로젝트의 조합·정리에서도 빠진다 — history.remove → forgetImages)
 */
import { projectPicks } from './sort'
import type { Project } from './types'

/** 프로젝트에 든 그림 id 전부 — 조합의 그림·대표, 정리 프로젝트에 넣은 그림(파일에서 넣은 것 포함) */
export function projectImageIdSet(projects: readonly Project[]): Set<number> {
  const ids = new Set<number>()
  for (const p of projects) {
    for (const it of Object.values(p.items)) {
      for (const img of it.images) ids.add(img.id)
      if (it.representative !== undefined) ids.add(it.representative)
    }
    for (const x of Array.isArray(p.picks) ? p.picks : []) if (x && typeof x.id === 'number') ids.add(x.id)
  }
  return ids
}

/** 한 프로젝트에서 빠질 것 */
export interface ProjectImageUse {
  name: string
  /** 들어 있는 장 (아래 셋을 포함한 전부) */
  images: number
  /** 정리: 캐릭터·상황 이름을 붙인 장 */
  named: number
  /** 이미지 코드를 받은 장 (정리) / 코드가 붙은 칸의 채택 장 (생성) */
  coded: number
  /** 생성: 채택한 장 */
  adopted: number
}

/** ids 중 프로젝트에 든 것을 프로젝트마다 센다 (든 것이 없는 프로젝트는 빼고) */
export function projectImageUse(ids: ReadonlySet<number>, projects: readonly Project[]): ProjectImageUse[] {
  const out: ProjectImageUse[] = []
  for (const p of projects) {
    const u: ProjectImageUse = { name: p.name, images: 0, named: 0, coded: 0, adopted: 0 }
    const seen = new Set<number>()
    for (const x of projectPicks(p)) {
      if (!ids.has(x.id) || seen.has(x.id)) continue
      seen.add(x.id)
      u.images++
      if (x.character?.trim() || x.situation?.trim()) u.named++
      if (x.code) u.coded++
    }
    for (const it of Object.values(p.items)) {
      for (const img of it.images) {
        if (!ids.has(img.id) || seen.has(img.id)) continue
        seen.add(img.id)
        u.images++
        if (img.mark === 'adopted') {
          u.adopted++
          if (img.slot !== undefined && it.codes?.[String(img.slot)]) u.coded++
        }
      }
    }
    if (u.images) out.push(u)
  }
  return out
}

/** 빠질 장수 합 (여러 프로젝트에 든 같은 그림은 한 번) */
export function projectImageCount(ids: ReadonlySet<number>, projects: readonly Project[]): number {
  const inProjects = projectImageIdSet(projects)
  let n = 0
  for (const id of ids) if (inProjects.has(id)) n++
  return n
}

/** 프로젝트 하나에서 빠지는 것 한 마디 — 「정리」 이름 붙인 2장·코드 2개 */
function useLine(u: ProjectImageUse): string {
  const parts: string[] = []
  if (u.named) parts.push(`이름 붙인 ${u.named}장`)
  if (u.adopted) parts.push(`채택 ${u.adopted}장`)
  if (u.coded) parts.push(`코드 ${u.coded}개`)
  const rest = u.images - Math.max(u.named, u.adopted)
  if (!parts.length) parts.push(`${u.images}장`)
  else if (rest > 0) parts.push(`그 밖에 ${rest}장`)
  return `「${u.name}」 ${parts.join('·')}`
}

/** 지우면 프로젝트에서도 빠지는 것을 알리는 글 (빠지는 것이 없으면 null) */
export function projectLossText(uses: readonly ProjectImageUse[]): string | null {
  if (!uses.length) return null
  const shown = uses.slice(0, 3).map(useLine)
  if (uses.length > 3) shown.push(`그 밖의 프로젝트 ${uses.length - 3}개`)
  const named = uses.some((u) => u.named || u.coded)
  return [
    `프로젝트에서도 빠집니다: ${shown.join(', ')}.`,
    named ? '손으로 적은 이름·상황·이미지 코드도 함께 사라지고, 빈 코드는 나중에 넣는 그림이 다시 받을 수 있습니다.' : '조합의 선별 기록에서도 사라집니다.'
  ].join(' ')
}

/** 이 그림이 어느 프로젝트에든 들어 있나 (크게 보기의 "프로젝트" 표시) */
export function imageInProjects(id: number, projects: readonly Project[]): boolean {
  for (const p of projects) {
    if (Array.isArray(p.picks) && p.picks.some((x) => x?.id === id)) return true
    for (const it of Object.values(p.items)) if (it.representative === id || it.images.some((img) => img.id === id)) return true
  }
  return false
}
