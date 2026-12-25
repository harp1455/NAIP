/**
 * NovelAI HTTP 오류의 한국어 풀이 (client.ts가 오류 문구를 만들 때, 생성이 Anlas 부족에 말을 덧붙일 때).
 * client.ts와 따로 둔다 — 테스트가 client.ts를 통째로 흉내 내도 생성 쪽이 이것을 그대로 쓴다
 */

/** 상태 번호의 한국어 풀이 — 서버 문구(영어)와 번호만으로는 무엇을 해야 할지 알기 어렵다 */
export function httpErrorHint(status: number): string | null {
  switch (status) {
    case 400:
      return '잘못된 요청입니다 — 크기·설정·레퍼런스를 확인하세요'
    case 401:
      return '토큰이 올바르지 않거나 만료됐습니다 — 설정에서 토큰을 다시 넣으세요'
    case 402:
      return 'Anlas가 부족합니다'
    case 403:
      return '이 계정으로는 할 수 없는 요청입니다 — 구독 등급을 확인하세요'
    case 408:
      return '서버가 요청을 제때 받지 못했습니다'
    case 413:
      return '요청이 너무 큽니다 — 레퍼런스·원본 이미지를 줄이세요'
    case 422:
      return '요청 값이 맞지 않습니다 — 크기·설정을 확인하세요'
    case 429:
      return '다른 곳에서 생성 중이거나 요청이 너무 잦습니다'
  }
  return status >= 500 ? 'NovelAI 서버 오류입니다' : null
}

/** "생성 실패 — 풀이 · 덧붙일 말 (402: 서버 문구)". 풀이가 없는 번호는 예전처럼 "생성 실패 (418) 서버 문구" */
export function httpErrorMessage(label: string, status: number, detail: string, note?: string): string {
  const hint = httpErrorHint(status)
  if (!hint) return `${label} (${status}) ${detail}`.trim()
  return `${label} — ${hint}${note ? ` · ${note}` : ''} (${status}${detail ? `: ${detail}` : ''})`
}
