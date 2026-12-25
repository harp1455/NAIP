/**
 * 그림 보기 정보 칸의 "R2 주소" — 이 그림을 이 기기에서 R2에 올린 기록(어느 연결이든)과 공개 주소, 복사 단추.
 * 기록이 없으면 아무것도 그리지 않는다. 원격에서 그 뒤 지워졌는지는 여기서 보지 않는다 (내보내기 미리보기에서 비교).
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Copy } from 'lucide-react'
import { publicUrl } from '../../remote/keys'
import { profileLabel, useR2 } from '../../remote/profiles'
import type { RemoteRecord } from '../../storage/remote-repo'
import { getStorage } from '../../storage'
import { copyTextWithToast } from '../../lib/share'

export function RemoteLinks(props: { imageId: number }): ReactNode {
  const profiles = useR2((s) => s.profiles)
  const [records, setRecords] = useState<RemoteRecord[]>([])
  useEffect(() => {
    let live = true
    setRecords([])
    void getStorage()
      .then((st) => st.remote.byImage([props.imageId]))
      .then((r) => live && setRecords(r.sort((a, b) => b.uploadedAt - a.uploadedAt)))
      .catch(() => {})
    return () => {
      live = false
    }
  }, [props.imageId])
  const rows = records.flatMap((r) => {
    const profile = profiles.find((x) => x.id === r.profileId)
    return profile ? [{ r, profile, url: profile.publicBase ? publicUrl(profile.publicBase, r.key) : '' }] : []
  })
  if (!rows.length) return null
  return (
    <div className="mt-2" data-testid="remote-links">
      <span className="text-dim">R2 주소 (이 기기에서 올린 기록)</span>
      <ul className="mt-0.5 flex flex-col gap-1">
        {rows.map(({ r, profile, url }) => (
          <li key={`${r.profileId}:${r.key}`} className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <div className="break-all font-mono">{url || r.key}</div>
              <div className="text-[11px] text-dim">
                {profileLabel(profile)} · {profile.bucket} · {new Date(r.uploadedAt).toLocaleDateString('ko-KR')}
              </div>
            </div>
            {url && (
              <button
                type="button"
                aria-label="R2 주소 복사"
                onClick={() => void copyTextWithToast(url, '공개 주소를')}
                className="flex h-10 shrink-0 items-center gap-1 rounded-md px-2 text-[11px] text-accent active:bg-raised"
              >
                <Copy size={12} />
                복사
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
