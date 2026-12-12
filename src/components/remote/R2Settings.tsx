/**
 * 설정 탭 "외부 저장소 (R2)" — 연결 목록, 연결 추가·편집(ProfileSheet), 둘러보기(R2Browser, 따로 여는 창).
 * 올리기 자체는 프로젝트 내보내기의 "저장할 곳 R2"에서 한다.
 */
import { lazy, Suspense, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { isDevPublicUrl, profileLabel, useR2, type R2TestNote } from '../../remote/profiles'
import { cx } from '../../lib/util'
import { Button } from '../ui'
import { ProfileSheet } from './ProfileSheet'

// 둘러보기는 열 때만 불러온다
const R2Browser = lazy(() => import('./R2Browser'))

const VERDICT: Record<R2TestNote['verdict'], { text: string; cls: string }> = {
  ok: { text: '● 연결됨', cls: 'text-ok' },
  partial: { text: '● 공개 주소 확인 필요', cls: 'text-accent' },
  fail: { text: '● 연결 안 됨', cls: 'text-danger' }
}

export function hostOf(base: string): string {
  return base.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
}

export function R2Settings(): ReactNode {
  const profiles = useR2((s) => s.profiles)
  const defaultId = useR2((s) => s.defaultId)
  const tests = useR2((s) => s.tests)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [browsing, setBrowsing] = useState<string | null>(null)

  return (
    <>
      {profiles.length === 0 ? (
        <p className="pb-2 pt-0.5 text-xs leading-relaxed text-dim">
          Cloudflare R2 버킷에 그림을 올려 캐릭터 채팅에 넣을 이미지 주소를 만듭니다. 연결을 추가한 뒤 프로젝트 내보내기에서 "저장할 곳 R2"로
          올립니다.
        </p>
      ) : (
        <ul className="divide-y divide-line" data-testid="r2-profiles">
          {profiles.map((p) => {
            const t = tests[p.id]
            const v = t ? VERDICT[t.verdict] : null
            return (
              <li key={p.id}>
                <button type="button" onClick={() => setEditing(p.id)} className="flex min-h-14 w-full items-center gap-2 py-1.5 text-left">
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm">
                      <span className="truncate">{profileLabel(p)}</span>
                      {p.id === defaultId && profiles.length > 1 && (
                        <span className="shrink-0 rounded bg-raised px-1.5 py-0.5 text-[10px] text-dim">기본</span>
                      )}
                    </span>
                    <span className="block truncate font-mono text-xs text-dim">
                      {p.bucket} · {p.publicBase ? hostOf(p.publicBase) : '공개 주소 없음'}
                      {isDevPublicUrl(p.publicBase) ? ' (개발용)' : ''}
                    </span>
                  </span>
                  <span className={cx('shrink-0 text-[11px]', v ? v.cls : 'text-dim')}>{v ? v.text : '확인 안 함'}</span>
                  <ChevronRight size={16} className="shrink-0 text-dim" />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <div className="flex gap-2 pb-2 pt-1">
        <Button onClick={() => setEditing('new')}>연결 추가</Button>
        {profiles.length > 0 && (
          <Button variant="ghost" onClick={() => setBrowsing(defaultId ?? profiles[0].id)}>
            R2 둘러보기
          </Button>
        )}
      </div>
      {editing && <ProfileSheet id={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {browsing && (
        <Suspense fallback={null}>
          <R2Browser profileId={browsing} onClose={() => setBrowsing(null)} />
        </Suspense>
      )}
    </>
  )
}
