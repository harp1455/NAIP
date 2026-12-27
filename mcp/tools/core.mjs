import { z } from 'zod'
import { text } from './common.mjs'

export const tools = {
  status: ['생성 상태와 진행 수, 결과 유무, 대기열 길이. 오류 세부 정보는 앱에서만 확인합니다.', {}],
  search_tags: [
    '앱에 내장된 태그 사전 검색. 한글 키워드 또는 영어 태그.',
    {
      query: z.string().trim().min(1).max(100),
      source: z.enum(['danbooru', 'e621', 'both']).default('danbooru'),
      limit: z.int().min(1).max(25).default(10)
    }
  ],
  estimate: [
    '현재 메인 배치의 예상 Anlas 및 첫 장 예시의 토큰 수와 한도. 실제 과금 및 무작위 결과와 차이 가능.',
    {}
  ],
  generate: [
    '메인 설정으로 1~20장 생성. additional은 이번 배치에만 가변 칸 대체. 무료는 즉시 실행, 유료는 사용자에게 MCP 입력 창으로 배치별 승인 요청. 승인 대행 금지. 무료만 원하면 maxEstimatedAnlas=0, 생략하면 유료 승인 요청 허용. 결과의 completed, billing 확인. 중단 시 naip_status 확인, 자동 재시도 금지.',
    {
      count: z.int().min(1).max(20),
      maxEstimatedAnlas: z.int().min(0).max(100000).optional(),
      additional: text
    },
    true
  ],
  stop: ['앱 승인 후 현재 생성 중지와 대기열 취소를 요청합니다. 전송한 장은 과금될 수 있습니다.', {}, true]
}
