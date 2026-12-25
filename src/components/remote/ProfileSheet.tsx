/**
 * R2 연결 편집 창 — 계정·키·버킷·공개 주소·기본 경로와 연결 테스트(4단계).
 * 저장한 Secret은 다시 보여 주지 않는다 (바꿀 때만 새로 적는다). 테스트는 저장 전 입력값으로 한다.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Check, Circle, Eye, EyeOff, LoaderCircle, Minus, X } from 'lucide-react'
import { CONNECTION_STEPS, runConnectionTest, type StepResult } from '../../remote/connection'
import {
  BLANK_PROFILE,
  cleanProfile,
  DEFAULT_CACHE_CONTROL,
  isDevPublicUrl,
  keysProblem,
  maskKey,
  profileLabel,
  profileProblem,
  readR2Keys,
  s3For,
  saveProfile,
  testedValues,
  testVerdict,
  typedKeys,
  useR2,
  type Jurisdiction,
  type TestVerdict,
  type R2Keys,
  type R2Profile
} from '../../remote/profiles'
import { describeS3Error, isAuthError, r2Endpoint } from '../../remote/s3'
import { defaultTransport } from '../../remote/transport'
import { DRAFT_USAGE_ID, useR2Usage } from '../../remote/usage'
import { toast } from '../../stores/toast'
import { cx } from '../../lib/util'
import { Button, IconButton, Row, Select, Sheet, Stepper, TextInput, Toggle } from '../ui'
import { UsageSection } from './UsageSection'

const JURISDICTIONS: { value: Jurisdiction; label: string }[] = [
  { value: 'default', label: '기본' },
  { value: 'eu', label: 'EU' },
  { value: 'fedramp', label: 'FedRAMP' }
]

type Fields = Omit<R2Profile, 'id'>

function Field(props: { label: ReactNode; children: ReactNode; hint?: ReactNode }): ReactNode {
  return (
    <label className="mt-2.5 flex flex-col gap-1 text-xs text-dim">
      {props.label}
      {props.children}
      {props.hint && <span className="text-[11px] leading-relaxed text-dim/80">{props.hint}</span>}
    </label>
  )
}

function StepMark(props: { r: StepResult | null | undefined; running: boolean }): ReactNode {
  const r = props.r
  if (!r) return props.running ? <LoaderCircle size={16} className="animate-spin text-accent" /> : <Circle size={16} className="text-line" />
  if (r.skipped) return <Minus size={16} className="text-dim" />
  return r.ok ? <Check size={16} className="text-ok" /> : <X size={16} className="text-danger" />
}

/** 연결 테스트 4단계 표시 */
export function TestSteps(props: { steps: readonly (StepResult | null)[]; running: boolean }): ReactNode {
  const firstOpen = props.steps.findIndex((x) => !x)
  const current = props.running ? (firstOpen < 0 ? props.steps.length : firstOpen) : -1
  return (
    <ol className="mt-1 flex flex-col gap-1.5" data-testid="r2-test-steps">
      {CONNECTION_STEPS.map((label, i) => {
        const r = props.steps[i]
        return (
          <li key={label} className="flex gap-2 text-sm">
            <span className="mt-0.5 shrink-0">
              <StepMark r={r} running={i === current} />
            </span>
            <span className="min-w-0 flex-1">
              <span className={cx(r || i === current ? 'text-fg' : 'text-dim')}>{label}</span>
              {r?.message && (
                <span className={cx('block break-all text-xs', r.ok || r.skipped ? 'text-dim' : 'text-danger')}>{r.message}</span>
              )}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

export function ProfileSheet(props: { id: string | null; onClose: () => void }): ReactNode {
  const existing = useR2((s) => (props.id ? s.profiles.find((x) => x.id === props.id) : undefined))
  const isDefault = useR2((s) => !!props.id && s.defaultId === props.id)
  const [f, setF] = useState<Fields>(() => {
    if (!existing) return { ...BLANK_PROFILE }
    const { id: _id, ...rest } = existing
    return rest
  })
  const [keyId, setKeyId] = useState('')
  const [secret, setSecret] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const [stored, setStored] = useState<R2Keys | null>(null)
  const [steps, setSteps] = useState<(StepResult | null)[]>([])
  /** 마지막 테스트가 본 값과 결과 — 저장된 값과 같을 때만 연결에 적는다 */
  const [tested, setTested] = useState<{ values: string; verdict: TestVerdict; at: number } | null>(null)
  const [testing, setTesting] = useState(false)
  const [buckets, setBuckets] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  // 새 연결의 테스트 요청은 저장하기 전 몫으로 세다가 저장하면 그 연결로 옮긴다 (지난번에 저장하지 않고 닫은 몫은 버린다)
  useEffect(() => {
    if (!props.id) useR2Usage.getState().reset(DRAFT_USAGE_ID)
  }, [props.id])

  useEffect(() => {
    if (!props.id) return
    let live = true
    readR2Keys(props.id)
      .then((k) => live && setStored(k))
      .catch(() => live && setStored(null))
    return () => {
      live = false
    }
  }, [props.id])

  const patch = (p: Partial<Fields>): void => {
    setF((x) => ({ ...x, ...p }))
    setError(null)
  }
  // 붙여 넣은 키의 앞뒤 빈칸은 지운다 (저장할 때와 같은 값으로 테스트한다)
  const typed = typedKeys(keyId, secret)
  const keyProblem = typed && keysProblem(typed)
  const keys = (): R2Keys | null => (typed ? (keyProblem ? null : typed) : stored)
  const clean = cleanProfile(f)
  const accountOk = /^[0-9a-f]{32}$/.test(clean.accountId)
  const draft: R2Profile = { ...clean, id: props.id ?? DRAFT_USAGE_ID }

  const test = async (): Promise<void> => {
    const problem = profileProblem(f) ?? keyProblem
    const k = keys()
    if (problem || !k) {
      setError(problem || 'Access Key ID와 Secret Access Key를 적어 주세요')
      return
    }
    setError(null)
    setTesting(true)
    setSteps([null, null, null, null])
    try {
      const results = await runConnectionTest(
        draft,
        defaultTransport(),
        (i, r) =>
          setSteps((s) => {
            const n = [...s]
            n[i] = r
            return n
          }),
        k
      )
      const t = { values: testedValues(f, k), verdict: testVerdict(results), at: Date.now() }
      setTested(t)
      // 저장된 값 그대로 한 테스트만 지금 연결에 적는다 (고친 값은 저장할 때 같으면 적는다)
      if (props.id && existing && stored && t.values === testedValues(existing, stored)) useR2.getState().noteTest(props.id, t.verdict, t.at)
    } finally {
      setTesting(false)
    }
  }

  const loadBuckets = async (): Promise<void> => {
    const k = keys()
    if (!accountOk || !k) {
      setError(!accountOk ? 'Account ID를 먼저 적어 주세요' : keyProblem || 'Access Key ID와 Secret Access Key를 적어 주세요')
      return
    }
    try {
      const s3 = await s3For({ ...draft, bucket: draft.bucket || 'x' }, defaultTransport(), k)
      const names = await s3.listBuckets()
      setBuckets(names)
      if (!names.length) setError('이 계정에 버킷이 없습니다 — Cloudflare 대시보드에서 먼저 만들어 주세요')
    } catch (e) {
      setBuckets(null)
      setError(
        isAuthError(e)
          ? '이 키로는 버킷 목록을 볼 수 없습니다. 버킷 하나만 허용한 키는 원래 그렇습니다 — 버킷 이름을 직접 적어 주세요'
          : describeS3Error(e)
      )
    }
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      const id = await saveProfile(props.id, f, typed)
      if (!props.id) useR2Usage.getState().move(DRAFT_USAGE_ID, id)
      toast(props.id ? '연결을 저장했습니다' : '연결을 추가했습니다 — 연결 테스트로 확인해 보세요')
      const savedKeys = typed ?? stored
      if (tested && savedKeys && tested.values === testedValues(f, savedKeys)) useR2.getState().noteTest(id, tested.verdict, tested.at)
      props.onClose()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const remove = (): void => {
    if (!props.id || !existing) return
    if (!window.confirm(`'${profileLabel(existing)}' 연결을 지울까요?\n기기에 저장한 키도 지웁니다. 버킷의 파일은 그대로 남습니다.`)) return
    useR2.getState().remove(props.id)
    toast('연결을 지웠습니다')
    props.onClose()
  }

  const dev = isDevPublicUrl(clean.publicBase)

  return (
    <Sheet
      title={props.id ? `연결 편집 · ${profileLabel(existing ?? clean)}` : 'R2 연결 추가'}
      onClose={props.onClose}
      footer={
        <>
          {props.id && (
            <Button variant="danger" onClick={remove}>
              지우기
            </Button>
          )}
          <Button variant="primary" className="flex-1" disabled={saving || testing} onClick={() => void save()}>
            저장
          </Button>
        </>
      }
    >
      <Field label="이름 (나만 보는 이름)">
        <TextInput label="연결 이름" value={f.name} onChange={(name) => patch({ name })} placeholder="개인 R2" />
      </Field>

      <Field label="Account ID" hint="Cloudflare 대시보드 → R2 개요 화면의 Account ID (32자리)">
        <span className="flex gap-1.5">
          <TextInput label="Account ID" value={f.accountId} onChange={(accountId) => patch({ accountId })} className="font-mono" />
          <Select label="관할" className="w-28 shrink-0" value={f.jurisdiction} options={JURISDICTIONS} onChange={(jurisdiction) => patch({ jurisdiction })} />
        </span>
      </Field>

      <Field
        label="Access Key ID"
        hint={stored && !typed ? `저장됨 (${maskKey(stored.accessKeyId)}) — 바꿀 때만 새로 적으세요` : undefined}
      >
        <TextInput label="Access Key ID" value={keyId} onChange={(v) => (setKeyId(v), setError(null))} placeholder={stored ? '저장됨' : ''} className="font-mono" />
      </Field>

      <Field label="Secret Access Key" hint="키는 이 기기의 키 저장소에 암호화해 두고, 백업·내보내기에는 넣지 않습니다">
        <span className="flex gap-1.5">
          <TextInput
            label="Secret Access Key"
            type={showSecret ? 'text' : 'password'}
            value={secret}
            onChange={(v) => (setSecret(v), setError(null))}
            placeholder={stored ? '저장됨 (다시 보여 주지 않음)' : ''}
            className="font-mono"
          />
          <IconButton label={showSecret ? 'Secret 숨기기' : 'Secret 보기'} onClick={() => setShowSecret(!showSecret)} className="h-11 w-11">
            {showSecret ? <EyeOff size={18} /> : <Eye size={18} />}
          </IconButton>
        </span>
      </Field>

      <Field label="버킷">
        <span className="flex gap-1.5">
          <TextInput label="버킷 이름" value={f.bucket} onChange={(bucket) => patch({ bucket })} className="font-mono" />
          <Button className="shrink-0" onClick={() => void loadBuckets()}>
            목록
          </Button>
        </span>
      </Field>
      {buckets && buckets.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {buckets.map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => (patch({ bucket: b }), setBuckets(null))}
              className={cx('h-9 rounded-full border px-3 font-mono text-xs', b === f.bucket ? 'border-accent text-accent' : 'border-line text-fg')}
            >
              {b}
            </button>
          ))}
        </div>
      )}

      <Field label="S3 주소 (자동)" hint="S3 주소는 올리기·관리용, 공개 주소는 채팅에 넣을 그림 주소용입니다">
        <span className="block truncate rounded-lg bg-field px-3 py-2.5 font-mono text-xs text-dim">
          {accountOk ? r2Endpoint(clean.accountId, clean.jurisdiction).replace(/^https:\/\//, '') : 'Account ID를 적으면 정해집니다'}
        </span>
      </Field>

      <Field label="공개 주소 (사용자 도메인 또는 r2.dev)">
        <TextInput label="공개 주소" value={f.publicBase} onChange={(publicBase) => patch({ publicBase })} placeholder="https://img.example.com" className="font-mono" />
      </Field>
      {dev && (
        <p className="mt-1.5 rounded-md bg-danger/10 px-2.5 py-1.5 text-xs leading-relaxed text-danger" data-testid="r2-dev-warning">
          r2.dev 주소는 개발용입니다. 속도 제한이 있고 캐시가 없어 채팅에서 그림이 늦게 뜨거나 막힐 수 있습니다. 버킷 설정에서 사용자 도메인을
          연결해 쓰세요.
        </p>
      )}

      <Field label="기본 올릴 경로" hint="프로젝트에서 따로 정하지 않으면 이 폴더 아래에 올립니다 (예: cast/)">
        <TextInput label="기본 올릴 경로" value={f.prefix} onChange={(prefix) => patch({ prefix })} placeholder="비우면 버킷 맨 위" className="font-mono" />
      </Field>

      <details className="mt-3 text-xs text-dim">
        <summary className="cursor-pointer py-1.5">올리기 설정</summary>
        <Row label="동시에 올릴 개수" hint="느린 망에서는 줄이세요">
          <Stepper label="동시에 올릴 개수" value={f.concurrency} min={1} max={6} onChange={(concurrency) => patch({ concurrency })} />
        </Row>
        <Row label="다 올린 뒤 공개 주소 확인" hint="올린 그림마다 공개 주소로 열리는지 받아 봅니다">
          <Toggle label="다 올린 뒤 공개 주소 확인" checked={f.checkAfterUpload} onChange={(checkAfterUpload) => patch({ checkAfterUpload })} />
        </Row>
        <Field label="Cache-Control" hint={`같은 주소에 다시 올리면 캐시가 지난 뒤 바뀝니다. 기본 ${DEFAULT_CACHE_CONTROL} (10분)`}>
          <TextInput label="Cache-Control" value={f.cacheControl} onChange={(cacheControl) => patch({ cacheControl })} className="font-mono" />
        </Field>
      </details>

      {error && (
        <p role="alert" className="mt-3 rounded-md bg-danger/15 px-2.5 py-1.5 text-xs text-danger">
          {error}
        </p>
      )}

      <section className="mt-3 rounded-lg border border-line bg-field p-2.5">
        <div className="flex items-center gap-2">
          <span className="flex-1 text-sm font-medium">연결 테스트</span>
          <Button className="h-9 px-3" disabled={testing} onClick={() => void test()}>
            {testing ? '확인 중…' : steps.length ? '다시 테스트' : '테스트'}
          </Button>
        </div>
        <p className="mt-0.5 text-[11px] text-dim">시험 파일을 올려 공개 주소로 받아 본 뒤 지웁니다. 저장하기 전에 해 볼 수 있습니다</p>
        {steps.length > 0 && <TestSteps steps={steps} running={testing} />}
      </section>

      {props.id && !isDefault && (
        <Button variant="ghost" className="mt-2 w-full" onClick={() => useR2.getState().setDefault(props.id!)}>
          기본 연결로 쓰기
        </Button>
      )}

      {existing && <UsageSection profile={existing} />}

      <details className="mt-3 pb-2 text-xs leading-relaxed text-dim">
        <summary className="cursor-pointer py-1.5">키 만드는 법</summary>
        <ol className="ml-4 list-decimal space-y-1">
          <li>Cloudflare 대시보드 → R2 → API 토큰 관리에서 새 토큰을 만듭니다.</li>
          <li>권한은 "Object Read &amp; Write", 적용 대상은 이 버킷 하나만 고릅니다 (관리자 권한은 필요 없습니다).</li>
          <li>만든 뒤 보이는 Access Key ID와 Secret Access Key를 위에 붙여 넣습니다. Secret은 그때 한 번만 보입니다.</li>
          <li>버킷 → 설정 → 공개 접근에서 사용자 도메인을 연결하고, 그 주소를 공개 주소에 적습니다.</li>
        </ol>
      </details>
    </Sheet>
  )
}
