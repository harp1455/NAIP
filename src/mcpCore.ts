import { RequestError } from './mcpLink'
import type { Approver } from './mcpApproval'
import { isRestoring } from './lib/restoring'
import { useGeneration } from './stores/generation'
import { useStorageBoot } from './stores/storage'

/**
 * MCP 요청 처리기들이 함께 쓰는 것 (src/mcp.ts가 키마다 처리기를 고른다).
 * 규칙: 읽기는 승인 없이. 저장되는 변경은 값을 다 확인한 뒤 ask()로 앱에서 승인받고, 승인 뒤 다시 확인하고 바꾼다.
 * 앱 데이터(프롬프트·캐릭터 이름 등)는 그대로 돌려주되 토큰·이미지 본문·내부 기록은 넣지 않는다.
 */

/** 앱 승인 창 — 거절·만료면 RequestError */
export type Ask = (summary: string, action?: string) => Promise<void>

export type Reply = { data: unknown } | { image: string }

export interface McpCtx {
  ask: Ask
  approver: Approver
}

export type Handler = (a: Record<string, unknown>, ctx: McpCtx) => Promise<Reply>

export { RequestError }

export function check(ok: unknown, reason = '요청 값이나 앱 상태를 다시 확인하세요.'): asserts ok {
  if (!ok) throw new RequestError(reason)
}

export function integer(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max
}

export function number(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max
}

/** 없거나(undefined) 길이 안의 문자열 */
export function optionalText(x: unknown, max = 8000): x is string | undefined {
  return x === undefined || (typeof x === 'string' && x.length <= max)
}

/** 앞뒤 공백을 뺀 1~max자 이름 */
export function name(x: unknown, max = 100): x is string {
  return typeof x === 'string' && x.trim().length > 0 && x.length <= max
}

/** 정수 id 또는 null (null = 미분류 등) */
export function idOrNull(x: unknown): x is number | null {
  return x === null || (typeof x === 'number' && Number.isSafeInteger(x))
}

export function id(x: unknown): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x)
}

export const BUSY = '생성·복원 중이거나 대기열이 있거나 앱 저장소를 준비하는 중입니다. 끝난 뒤 다시 요청하세요.'

/** 저장소가 준비됐고(옮기는 중·공간 부족·오류 화면이 아님) 생성·복원·대기열이 없는가 */
export function idleNow(): boolean {
  const g = useGeneration.getState()
  return storageReady() && !isRestoring() && !g.preparing && !g.running && !g.queue.length
}

/** 앱 저장소가 쓸 수 있는 상태인가 — 옮기기·공간 부족·오류 화면이 앱을 덮고 있으면 바꾸지 않는다 */
export function storageReady(): boolean {
  const phase = useStorageBoot.getState().phase
  return phase !== 'migrating' && phase !== 'nospace' && phase !== 'failed' && phase !== 'error'
}

export function requireIdle(): void {
  check(idleNow(), BUSY)
}

/**
 * 승인 창이 떠 있는 동안 사용자가 같은 것을 고쳤는지 — 요청을 받을 때의 스토어 상태(객체)를 잡아 두고
 * 승인 뒤 그대로인지 본다 (zustand는 바뀔 때마다 새 객체). 바뀌었으면 덮어쓰지 않고 RequestError
 */
export function unchanged(...reads: (() => unknown)[]): () => void {
  const before = reads.map((r) => r())
  return () => check(reads.every((r, i) => r() === before[i]), '승인하는 동안 앱에서 내용이 바뀌었습니다. 다시 읽고 요청하세요.')
}

/** 승인 창 요약에 넣을 짧은 문장 (긴 프롬프트는 자른다) */
export function short(v: unknown, max = 160): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** 목록의 offset/limit 확인 (기본값은 MCP 서버 스키마가 채운다) */
export function page(a: Record<string, unknown>, maxLimit = 100): { offset: number; limit: number } {
  const offset = a.offset ?? 0
  const limit = a.limit ?? 30
  check(integer(offset, 0, Number.MAX_SAFE_INTEGER) && integer(limit, 1, maxLimit), 'offset은 0 이상, limit은 1~' + maxLimit + '입니다.')
  return { offset, limit }
}
