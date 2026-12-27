import { z } from 'zod'
import { text } from './common.mjs'

export const tools = {
  list_scenes: [
    '씬 이름과 예약 장수, 크기를 조회합니다.',
    {
      offset: z.int().min(0).default(0),
      limit: z.int().min(1).max(100).default(30)
    }
  ],
  add_scene: [
    '예약 없이 새 씬을 하나 만듭니다. 앱 승인 필요.',
    {
      name: z.string().trim().min(1).max(100),
      prompt: z.string().trim().min(1).max(8000),
      negative: text
    },
    true
  ]
}
