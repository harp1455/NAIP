import { useEffect, type ReactNode } from 'react'
import { create } from 'zustand'
import { isNative, notificationStatus, requestNotifications, type NotifyState } from '../lib/native'
import { Button, Row } from './ui'

/** 알림 권한 상태 — 휴대폰에서만 읽는다 (null: 아직 모름) */
const useNotify = create<{ state: NotifyState | null }>(() => ({ state: null }))

function refresh(): void {
  void notificationStatus()
    .then((state) => useNotify.setState({ state }))
    .catch(() => {})
}

/**
 * 알림 켜기 — 물어볼 수 있으면 시스템 창으로 묻고, 두 번 거부했거나 앱 알림을 꺼 두었으면(openSettings) 앱 알림 설정을 연다.
 * "백그라운드에서 계속 생성"을 켤 때는 묻기만 한다 (설정 화면으로 데려가지 않는다)
 */
export function askNotifications(openSettings: boolean): void {
  if (!isNative) return
  void requestNotifications(openSettings)
    .then((state) => useNotify.setState({ state }))
    .catch(() => {})
}

/**
 * 알림이 꺼져 있을 때만 보이는 줄 — 백그라운드 생성의 진행 알림과 "중지" 단추, 완료·멈춤(시간 한도) 알림이 보이지 않는다는 것을
 * 알리고 켜는 길을 준다. 앱 알림 설정에서 돌아오면 다시 읽는다
 */
export function NotifyRow(): ReactNode {
  const state = useNotify((s) => s.state)
  useEffect(() => {
    if (!isNative) return
    refresh()
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])
  if (!state || state === 'granted') return null
  return (
    <Row
      label="알림이 꺼져 있습니다"
      hint="백그라운드 생성의 진행 알림과 '중지' 단추, 완료·멈춤(시간 한도) 알림이 보이지 않습니다"
    >
      <Button onClick={() => askNotifications(state === 'denied')}>{state === 'denied' ? '설정 열기' : '켜기'}</Button>
    </Row>
  )
}

/** 시험용 */
export const notifyStore = useNotify
