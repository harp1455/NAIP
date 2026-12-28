import { tools as core } from './tools/core.mjs'
import { tools as prompt } from './tools/prompt.mjs'
import { tools as cast } from './tools/cast.mjs'
import { tools as scenes } from './tools/scenes.mjs'
import { tools as refs } from './tools/refs.mjs'
import { tools as library } from './tools/library.mjs'
import { tools as results } from './tools/results.mjs'

export const app = 'naip',
  port = 47832

/** 도구 이름(접두사 naip_ 뺀 것) → [설명, 입력 스키마, 쓰기(앱 승인)인가] */
export const tools = {}
for (const part of [core, prompt, cast, scenes, refs, library, results]) {
  for (const [key, value] of Object.entries(part)) {
    if (key in tools) throw Error('duplicate MCP tool ' + key)
    tools[key] = value
  }
}
