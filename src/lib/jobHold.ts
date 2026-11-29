/**
 * 백그라운드 생성의 "멈춤" — 휴대폰에서 생성 중인데 생성 서비스 없이 앱이 뒤에 있을 때(Android 15+ 의 시간 한도,
 * 서비스를 띄우지 못함) 네이티브(GenerationJob.java)가 jobHold 이벤트로 알린다 (src/lib/native.ts 가 받는다).
 * 멈춘 동안 생성은 새 요청을 보내지 않고 기다린다 — 이미 보낸 장은 마저 받고, 대기열(과 대기열 저장)은 그대로다.
 * 앱을 열면 네이티브가 서비스를 다시 띄운 뒤 풀어 주고, 생성은 그 자리에서 이어서 한다. 그 사이 앱이 닫히면 저장된
 * 대기열을 다음에 열 때 이어서 할지 묻는다 (보내지 않은 장이라 "확인 필요"로 남지 않는다).
 * 시간 한도를 피하는 장치가 아니다: 시스템이 서비스를 내린 뒤 서비스 없이 뒤에서 요청을 보내지 않으려는 것이다.
 */
let held = false
const waiters = new Set<() => void>()

const abortError = (): DOMException => new DOMException('Aborted', 'AbortError')

/** 네이티브의 jobHold 이벤트 (true = 멈춤, false = 이어서). 생성을 시작·끝낼 때도 푼다 */
export function setJobHeld(on: boolean): void {
  held = on
  if (on) return
  const list = [...waiters]
  waiters.clear()
  for (const w of list) w()
}

export function isJobHeld(): boolean {
  return held
}

/** 멈춤이 풀릴 때까지 기다린다 (멈추지 않았으면 바로). 그사이 중지(signal)하면 AbortError */
export function whenJobAllowed(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(abortError())
  if (!held) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const done = (): void => {
      signal?.removeEventListener('abort', aborted)
      resolve()
    }
    const aborted = (): void => {
      waiters.delete(done)
      reject(abortError())
    }
    waiters.add(done)
    signal?.addEventListener('abort', aborted, { once: true })
  })
}
