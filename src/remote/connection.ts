/**
 * 연결 테스트 4단계 — 0 키 확인·목록 읽기, 1 시험 파일 올리기, 2 공개 주소로 받기, 3 시험 파일 지우기.
 * 공개 주소 검사가 실패해도 올라간 시험 파일은 지운다. 결과 문구에 키는 들어가지 않는다.
 */
import { checkPublicUrl } from './check'
import { joinKey, publicUrl } from './keys'
import type { R2Keys, R2Profile } from './profiles'
import { s3For } from './profiles'
import { describeS3Error } from './s3'
import type { Transport } from './transport'
import { countingTransport } from './usage'

export interface StepResult {
  ok: boolean
  /** 앞 단계 때문에 하지 않음 */
  skipped?: boolean
  message: string
}

export const CONNECTION_STEPS = ['키 확인 · 버킷 안 목록 읽기', '시험 파일 올리기', '공개 주소로 다시 받기', '시험 파일 지우기'] as const

/** 1×1 투명 PNG */
const TEST_PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0)
)

export async function runConnectionTest(
  profile: R2Profile,
  transport: Transport,
  onStep: (index: number, r: StepResult) => void = () => {},
  keys?: R2Keys | null
): Promise<StepResult[]> {
  const results: StepResult[] = []
  const put = (i: number, r: StepResult): void => {
    results[i] = r
    onStep(i, r)
  }
  const skipRest = (from: number, why: string): StepResult[] => {
    for (let i = from; i < CONNECTION_STEPS.length; i++) put(i, { ok: false, skipped: true, message: why })
    return results
  }

  let s3
  try {
    s3 = await s3For(profile, transport, keys)
    const page = await s3.listObjects({ prefix: profile.prefix, maxKeys: 1 })
    put(0, { ok: true, message: `버킷 ${profile.bucket} 읽기 됨${page.objects.length ? '' : ' (이 경로는 아직 비어 있음)'}` })
  } catch (e) {
    put(0, { ok: false, message: describeS3Error(e) })
    return skipRest(1, '첫 단계가 실패해 하지 않았습니다')
  }

  const key = joinKey(profile.prefix, '.naip-check', `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.png`)
  try {
    await s3.put(key, TEST_PNG, { contentType: 'image/png', cacheControl: 'no-store' })
    put(1, { ok: true, message: `${key} (${TEST_PNG.length}바이트)` })
  } catch (e) {
    put(1, { ok: false, message: `${describeS3Error(e)} — 키에 쓰기 권한(Object Read & Write)이 있는지 확인하세요` })
    return skipRest(2, '올리지 못해 하지 않았습니다')
  }

  if (!profile.publicBase) {
    put(2, { ok: false, skipped: true, message: '공개 주소가 비어 있어 검사하지 않았습니다 — 채팅에 넣을 주소를 만들려면 공개 주소가 필요합니다' })
  } else {
    // 공개 주소로 받기도 Class B 요청으로 센다
    const c = await checkPublicUrl(publicUrl(profile.publicBase, key), { size: TEST_PNG.length, contentType: 'image/png' }, countingTransport(profile.id, transport, () => 'B'))
    put(2, { ok: c.ok, message: c.ok ? `${c.status} · ${c.contentType ?? ''} · 크기 같음` : c.message })
  }

  try {
    await s3.remove(key)
    put(3, { ok: true, message: '지움' })
  } catch (e) {
    put(3, { ok: false, message: `${describeS3Error(e)} — ${key}를 직접 지워 주세요` })
  }
  return results
}
