/**
 * 복원이 스토어·히스토리를 바꾸는 중인지 (backup/app.ts applyRestore). 그동안 생성은 새로 시작하지 않는다 (stores/generation.ts) —
 * 히스토리 "바꾸기"가 그 사이 새로 만든(과금된) 그림을 백업에 없다고 지우거나, 프로젝트의 대기 장수가 어긋나 같은 장을 또 넣을 수 있다.
 * 기억만 한다 (앱을 다시 열면 풀려 있다)
 */
let holds = 0

export const RESTORING_NOTE = '복원 중에는 생성할 수 없습니다 — 복원이 끝난 뒤 다시 눌러 주세요'

export function isRestoring(): boolean {
  return holds > 0
}

/** 복원을 시작한다 — 돌려받은 함수로 푼다 (여러 번 불러도 한 번만 푼다) */
export function holdForRestore(): () => void {
  holds++
  let released = false
  return () => {
    if (released) return
    released = true
    holds--
  }
}
