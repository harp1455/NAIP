/** 도구 정의 (설명, zod 입력 모양, 쓰기 여부) — 앱 시험이 처리기 이름과 맞는지 본다 */
export const app: string
export const port: number
export const tools: Record<string, [description: string, input: Record<string, unknown>, write?: boolean]>
