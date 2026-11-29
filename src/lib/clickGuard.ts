/**
 * 꾹 눌러 연 창이 손을 뗄 때의 click을 받지 않게 한다.
 * 꾹 누르기(useLongPress)는 누른 단추의 click만 막는데, 누르는 사이에 열린 창의 단추가 손가락 밑에 오면
 * 손을 뗄 때 click이 그 단추로 갈 수 있다 (뷰어의 "바로 저장"을 꾹 눌러 연 저장 시트의 "1장 저장" 등 — 설정을 바꾸려던 것이
 * 지난 설정으로 바로 저장된다). 창이 열린 뒤 새로 누른(pointerdown) 적이 없는 click은 버린다.
 * 키보드로 누른 click(detail 0)은 그대로 둔다. 돌려주는 함수로 푼다
 */
export function ignoreReleaseClick(target: EventTarget): () => void {
  let armed = false
  const arm = (): void => {
    armed = true
  }
  const guard = (e: Event): void => {
    if (armed || (e as MouseEvent).detail === 0) return
    e.preventDefault()
    e.stopPropagation()
  }
  target.addEventListener('pointerdown', arm, true)
  target.addEventListener('click', guard, true)
  return () => {
    target.removeEventListener('pointerdown', arm, true)
    target.removeEventListener('click', guard, true)
  }
}
