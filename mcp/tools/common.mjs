import { z } from 'zod'

/** 프롬프트 칸 (빈 문자열 = 지우기) */
export const text = z.string().max(8000).optional()
export const size = z.int().min(64).max(8192).multipleOf(64).optional()
export const id = z.int().min(-9007199254740991).max(9007199254740991)
/** null = 미분류 (폴더) */
export const folderId = z.union([id, z.null()])
export const name = z.string().trim().min(1).max(100)
export const offset = z.int().min(0).default(0)
export const limit = (max = 100, def = 30) => z.int().min(1).max(max).default(def)
/** 캐릭터 위치 (0~1 비율). null = AI 선택 */
export const center = z.union([z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) }), z.null()])
