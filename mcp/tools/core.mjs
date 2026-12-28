import { z } from 'zod'
import { id, text } from './common.mjs'

export const tools = {
  status: [
    '생성 상태(진행 단계, 지금 배치 이름, 진행 수, 대기열 배치 이름), 마지막 MCP 생성의 과금 판정·받은 결과 id(imageIds), 결과 화면의 최근 결과 id. 오류 세부 정보는 앱에서만 확인합니다.',
    {}
  ],
  get_account: [
    'NovelAI 구독 등급, Anlas 잔액(고정·구매), V5 게이지(남은 %·소진 여부)를 읽습니다. refresh=true면 서버에서 새로 읽습니다. 토큰은 돌려주지 않습니다.',
    { refresh: z.boolean().default(false) }
  ],
  search_tags: [
    '앱에 내장된 태그 사전 검색. 한글 키워드 또는 영어 태그.',
    {
      query: z.string().trim().min(1).max(100),
      source: z.enum(['danbooru', 'e621', 'both']).default('danbooru'),
      limit: z.int().min(1).max(25).default(10)
    }
  ],
  estimate: [
    '예상 Anlas. 인자가 없거나 count만 주면 메인 배치(count장, 생략하면 화면 장수·크기·원본 i2i/인페인트·레퍼런스·바이브 반영)와 첫 장 예시의 토큰 수·한도, sceneIds를 주면 그 씬들의 예약분, regenerateId를 주면 그 결과를 다시 생성하는 한 장. mcpEstimatedAnlas는 naip_generate 기준(원본 이미지가 있으면 Opus 무료 아님). 실제 과금 및 무작위 결과와 차이 가능.',
    { count: z.int().min(1).max(20).optional(), sceneIds: z.array(id).min(1).max(200).optional(), regenerateId: id.optional() }
  ],
  generate: [
    '생성 요청 (셋 중 하나): count = 메인 설정으로 1~20장 (additional은 이번 배치에만 가변 칸 대체), sceneIds = 그 씬들의 예약 장수만큼 (합 20장 이하, 예약은 naip_set_scene_reserves), regenerateId = 그 결과 기록을 같은 설정·새 시드로 한 장 (redraw=true면 같은 슬롯·변형 설정으로 다시 뽑기). 무료는 즉시 실행, 유료는 사용자에게 MCP 입력 창으로 배치별 승인 요청. 승인 대행 금지. 무료만 원하면 maxEstimatedAnlas=0, 생략하면 유료 승인 요청 허용. 결과의 completed, billing, imageIds 확인 (그림은 naip_preview). 중단 시 naip_status 확인, 자동 재시도 금지.',
    {
      count: z.int().min(1).max(20).optional(),
      sceneIds: z.array(id).min(1).max(200).optional(),
      regenerateId: id.optional(),
      redraw: z.boolean().optional(),
      maxEstimatedAnlas: z.int().min(0).max(100000).optional(),
      additional: text
    },
    true
  ],
  stop: ['앱 승인 후 현재 생성 중지와 대기열 취소를 요청합니다. 전송한 장은 과금될 수 있습니다.', {}, true]
}
