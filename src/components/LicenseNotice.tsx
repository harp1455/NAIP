import { useState, type ReactNode } from 'react'

/** 설정 탭 맨 아래: 빌드 때 만든 오픈소스 고지(THIRD_PARTY_NOTICES.txt)를 펼칠 때 읽어 보여 준다 */
export function LicenseNotice(): ReactNode {
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  const load = async (): Promise<void> => {
    try {
      const res = await fetch('./THIRD_PARTY_NOTICES.txt')
      if (!res.ok) throw new Error(String(res.status))
      setText(await res.text())
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }

  return (
    <details
      className="-mt-3 px-1 pb-4 text-[11px] text-dim"
      onToggle={(e) => {
        if (e.currentTarget.open && text === null) void load()
      }}
    >
      <summary className="cursor-pointer py-1.5">오픈소스 라이선스</summary>
      {text !== null ? (
        <pre className="max-h-80 overflow-auto rounded-lg border border-line bg-field p-2 text-[10px] leading-snug break-words whitespace-pre-wrap select-text">
          {text}
        </pre>
      ) : (
        <p className="py-1">{failed ? '고지 파일을 열지 못했습니다' : '불러오는 중…'}</p>
      )}
    </details>
  )
}
