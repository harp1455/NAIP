/**
 * 연결 편집 창의 "사용량·비용" — 이번 달 이 앱이 보낸 요청(Class A·B), 버킷 크기 재기, 이번 달 지금까지 요금 (무료 한도는 같은 계정 연결을 더해 한 번).
 * 이 앱이 보낸 요청만 센다 (채팅에서 그림을 볼 때 생기는 읽기와 다른 도구의 요청은 모른다).
 */
import { useState, type ReactNode } from 'react'
import { readR2Keys, s3For, useR2, type R2Profile } from '../../remote/profiles'
import { describeS3Error } from '../../remote/s3'
import {
  accountUsageThisMonth,
  estimateMonthlyCost,
  formatBytes,
  formatUsd,
  measureBucket,
  R2_PRICING,
  usageThisMonth,
  useR2Usage,
  type BucketSize
} from '../../remote/usage'
import { Button } from '../ui'

export function UsageSection(props: { profile: R2Profile }): ReactNode {
  // 선택자는 저장된 값 그대로 (새 객체를 만들면 매번 다시 그린다)
  const usage = useR2Usage((s) => s.usage)
  const profiles = useR2((s) => s.profiles)
  const month = usageThisMonth(usage, props.profile.id)
  // 무료 한도는 계정에 한 번 — 같은 계정(Account ID)의 다른 연결 요청도 더해서 뺀다
  const account = accountUsageThisMonth(usage, profiles.some((x) => x.id === props.profile.id) ? profiles : [...profiles, props.profile], props.profile.accountId)
  const [size, setSize] = useState<BucketSize | null>(null)
  const [measuring, setMeasuring] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cost = estimateMonthlyCost({ storageBytes: size?.bytes ?? 0, classA: account.a, classB: account.b })
  const P = R2_PRICING

  const measure = async (): Promise<void> => {
    setMeasuring(true)
    setError(null)
    try {
      const keys = await readR2Keys(props.profile.id)
      setSize(await measureBucket(await s3For(props.profile, undefined, keys), ''))
    } catch (e) {
      setError(describeS3Error(e))
    } finally {
      setMeasuring(false)
    }
  }

  return (
    <section className="mt-3 rounded-lg border border-line bg-field p-2.5" aria-label="사용량·비용">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-medium">사용량·비용</span>
        <Button className="h-9 px-3" disabled={measuring} onClick={() => void measure()}>
          {measuring ? '재는 중…' : size ? '다시 재기' : '버킷 크기 재기'}
        </Button>
      </div>
      <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-dim">이번 달 요청 ({month.month})</dt>
        <dd className="text-right font-mono tabular-nums" data-testid="usage-requests">
          A {month.a.toLocaleString()} · B {month.b.toLocaleString()}
        </dd>
        {account.profiles > 1 && (
          <>
            <dt className="text-dim">같은 계정 연결 {account.profiles}개 합계</dt>
            <dd className="text-right font-mono tabular-nums" data-testid="usage-account">
              A {account.a.toLocaleString()} · B {account.b.toLocaleString()}
            </dd>
          </>
        )}
        <dt className="text-dim">버킷 크기</dt>
        <dd className="text-right font-mono tabular-nums">
          {size ? `${formatBytes(size.bytes)} · ${size.objects.toLocaleString()}개${size.truncated ? ' 이상' : ''}` : '재 보지 않음'}
        </dd>
        <dt className="text-dim">이번 달 지금까지 요금</dt>
        <dd className="text-right font-mono tabular-nums">
          {formatUsd(cost.total)}
          {cost.free && <span className="ml-1 font-sans text-ok">무료 한도 안</span>}
        </dd>
      </dl>
      {error && <p className="mt-1 text-xs text-danger">{error}</p>}
      <p className="mt-1.5 text-[11px] leading-relaxed text-dim">
        이 앱이 보낸 요청만 셉니다 (올리기·복사·목록 = Class A, 받기·확인 = Class B, 지우기와 키·권한으로 거절된 요청은 무료). 채팅에서 그림을 볼 때 생기는 읽기와 다른 도구의 요청은 세지 못하니 정확한
        값은 Cloudflare 대시보드 → R2 → 지표에서 보세요. 버킷 크기를 재면 파일 1,000개마다 Class A 요청 1번이 듭니다.
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-dim">
        요금({P.checked} 기준): 저장 ${P.storage}/GB-월 ({P.storageChange}부터 ${P.storageFrom2027}, 2027-01-01 이후 새 가입은 처음부터), Class A ${P.classA}/백만, Class B $
        {P.classB}/백만, 이그레스 무료. 무료 한도는 계정 전체에 한 번 — 저장 {P.free.storageGB}GB, A {P.free.classA / 1e6}백만, B {P.free.classB / 1e6}백만 회/월.
      </p>
    </section>
  )
}
