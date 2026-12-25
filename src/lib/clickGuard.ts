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

/**
 * 끌거나 눌러서 여닫는 손잡이(결과 줄, 캐릭터 패널 손잡이)용 — 누르기(끌지 않음)는 손을 뗄 때(pointerup)가 아니라
 * 그 뒤의 click에서 여닫는다. pointerup에서 바로 열면 새로 그려진 화면의 단추가 손가락 밑에 오고, 터치는 손을 뗀 뒤
 * 따로 오는 click이 그 단추로 간다 (결과 줄을 누르면 결과의 "바로 저장"·즐겨찾기가 함께 눌리고, 닫으면 밑의 캐릭터 칸이 눌렸다).
 * click은 손잡이 자신에게 먼저 떨어지므로 그때 바꾸면 밑의 화면은 아무것도 받지 않는다.
 * 끈 손놀림 뒤의 click(마우스, 조금만 움직인 터치)은 버린다. 누르지 않고 온 click(화면 읽기 프로그램)은 받는다
 */
export interface TapGate {
  down: () => void
  /** 손을 뗐다 — moved: 끌었나 (끌었으면 놓은 자리로 정하고, 뒤따르는 click은 버린다) */
  up: (moved: boolean) => void
  /** 손놀림이 취소됐다 (pointercancel) */
  cancel: () => void
  /** click이 왔다 — true면 이 click으로 여닫는다 */
  click: () => boolean
}

export function tapGate(): TapGate {
  let state: 'idle' | 'down' | 'tap' | 'drag' = 'idle'
  return {
    down: () => void (state = 'down'),
    up: (moved) => void (state = moved ? 'drag' : 'tap'),
    cancel: () => void (state = 'drag'),
    click: () => {
      const was = state
      state = 'idle'
      return was === 'tap' || was === 'idle'
    }
  }
}
