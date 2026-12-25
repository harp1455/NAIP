/// <reference types="node" />
/**
 * 설정 탭 R2 연결 — 키는 기기 키 저장소(개발 빌드는 따로 둔 칸)에만 가고 naip-r2·화면 HTML에는 남지 않는다.
 * 저장 규칙(새 연결은 키 필수, 고칠 때는 적은 경우에만 바꿈)과 연결 테스트 표시를 본다.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  // persist는 window.localStorage를 쓴다
  ;(globalThis as Record<string, unknown>).window ??= globalThis
})

vi.mock('zustand', async () => {
  const actual = await vi.importActual<typeof import('zustand')>('zustand')
  type Init = import('zustand').StateCreator<unknown>
  const make = (init: Init): unknown => {
    const api = actual.createStore<unknown>()(init)
    const hook = (selector: (s: unknown) => unknown = (s) => s): unknown => selector(api.getState())
    return Object.assign(hook, api)
  }
  return { ...actual, create: (init?: Init) => (init ? make(init) : make) }
})

import { renderToString } from 'react-dom/server'
import { ProfileSheet, TestSteps } from '../src/components/remote/ProfileSheet'
import { R2Settings } from '../src/components/remote/R2Settings'
import R2Browser, { matchName, sortObjects } from '../src/components/remote/R2Browser'
import { BLANK_PROFILE, forgetKeyCache, maskKey, readR2Keys, saveProfile, testVerdict, useR2 } from '../src/remote/profiles'

const ACCOUNT = '0123456789abcdef0123456789abcdef'
const SECRET = 'S3cr3tValueThatMustNeverLeak0123456789abcd'
const fields = { ...BLANK_PROFILE, name: '개인 R2', accountId: ACCOUNT, bucket: 'naip-assets', publicBase: 'img.example.com/', prefix: '/cast' }

beforeEach(() => {
  localStorage.clear()
  forgetKeyCache()
  useR2.setState({ profiles: [], defaultId: null, tests: {} })
})

const everythingStored = (): string =>
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
    .filter((k) => !k.startsWith('naip-dev-secret:'))
    .map((k) => `${k}=${localStorage.getItem(k)}`)
    .join('\n')

describe('saving an R2 connection', () => {
  it('keeps the secret out of the settings store and cleans the fields', async () => {
    const id = await saveProfile(null, fields, { accessKeyId: ' AKIDEXAMPLE0000 ', secretAccessKey: SECRET })
    const p = useR2.getState().profiles.find((x) => x.id === id)!
    expect(p).toMatchObject({ publicBase: 'https://img.example.com', prefix: 'cast/', bucket: 'naip-assets' })
    expect(useR2.getState().defaultId).toBe(id)
    expect(localStorage.getItem('naip-r2')).toContain('naip-assets')
    expect(everythingStored()).not.toContain(SECRET)
    expect(everythingStored()).not.toContain('AKIDEXAMPLE0000')
    forgetKeyCache()
    expect(await readR2Keys(id)).toEqual({ accessKeyId: 'AKIDEXAMPLE0000', secretAccessKey: SECRET })
  })

  it('needs both keys for a new connection, and checks the account and bucket', async () => {
    await expect(saveProfile(null, fields, null)).rejects.toThrow(/Access Key ID와 Secret/)
    await expect(saveProfile(null, fields, { accessKeyId: 'A', secretAccessKey: '' })).rejects.toThrow(/둘 다/)
    await expect(saveProfile(null, { ...fields, accountId: 'abc' }, { accessKeyId: 'A', secretAccessKey: 'B' })).rejects.toThrow(/32자리/)
    await expect(saveProfile(null, { ...fields, bucket: 'Bad_Bucket' }, { accessKeyId: 'A', secretAccessKey: 'B' })).rejects.toThrow(/버킷 이름/)
    await expect(saveProfile(null, fields, { accessKeyId: 'AK ID', secretAccessKey: 'B' })).rejects.toThrow(/빈칸/)
    expect(useR2.getState().profiles).toEqual([])
  })

  it('keeps the stored keys when editing without typing new ones, and wipes them on delete', async () => {
    const id = await saveProfile(null, fields, { accessKeyId: 'AKIDEXAMPLE0000', secretAccessKey: SECRET })
    await saveProfile(id, { ...fields, name: '바꾼 이름' }, null)
    forgetKeyCache()
    expect((await readR2Keys(id))?.secretAccessKey).toBe(SECRET)
    expect(useR2.getState().profiles[0].name).toBe('바꾼 이름')
    useR2.getState().remove(id)
    await new Promise((r) => setTimeout(r, 0))
    forgetKeyCache()
    expect(await readR2Keys(id)).toBeNull()
  })
})

describe('R2 settings screens', () => {
  it('lists connections with their last test, and never prints the secret', async () => {
    const id = await saveProfile(null, fields, { accessKeyId: 'AKIDEXAMPLE0000', secretAccessKey: SECRET })
    useR2.getState().noteTest(id, 'ok', 1)
    const list = renderToString(<R2Settings />)
    expect(list).toContain('개인 R2')
    expect(list).toContain('img.example.com')
    expect(list).toContain('연결됨')
    const sheet = renderToString(<ProfileSheet id={id} onClose={() => {}} />)
    expect(sheet).toContain('naip-assets')
    expect(sheet).not.toContain(SECRET)
    expect(sheet).not.toContain('AKIDEXAMPLE0000')
    // 사용량: 이번 달 이 앱이 보낸 요청, 무료 한도 안
    expect(sheet).toContain('사용량·비용')
    expect(sheet).toContain('무료 한도 안')
  })

  it('shows this month requests counted for the connection', async () => {
    const { useR2Usage } = await import('../src/remote/usage')
    const id = await saveProfile(null, fields, { accessKeyId: 'A1', secretAccessKey: 'B1' })
    useR2Usage.getState().note(id, 'A')
    useR2Usage.getState().note(id, 'B')
    useR2Usage.getState().note(id, 'B')
    expect(renderToString(<ProfileSheet id={id} onClose={() => {}} />).replace(/<!-- -->/g, '')).toContain('A 1 · B 2')
    // 같은 계정의 다른 연결이 있으면 합계도 (무료 한도는 계정에 한 번)
    const other = await saveProfile(null, { ...fields, bucket: 'naip-other' }, { accessKeyId: 'A1', secretAccessKey: 'B1' })
    useR2Usage.getState().note(other, 'A')
    const html = renderToString(<ProfileSheet id={id} onClose={() => {}} />).replace(/<!-- -->/g, '')
    expect(html).toContain('같은 계정 연결 2개 합계')
    expect(html).toContain('A 2 · B 2')
    expect(html).toContain('이번 달 지금까지 요금')
  })

  it('warns about r2.dev addresses', async () => {
    const id = await saveProfile(null, { ...fields, publicBase: 'https://pub-1a2b3c.r2.dev' }, { accessKeyId: 'A1', secretAccessKey: 'B1' })
    expect(renderToString(<ProfileSheet id={id} onClose={() => {}} />)).toContain('r2-dev-warning')
    expect(renderToString(<R2Settings />)).toContain('(개발용)')
  })

  it('shows the four test steps with their messages', () => {
    const html = renderToString(
      <TestSteps
        running={false}
        steps={[
          { ok: true, message: '버킷 naip-assets 읽기 됨' },
          { ok: true, message: 'cast/.naip-check/x.png (68바이트)' },
          { ok: false, message: '403 — 공개 주소로는 안 열립니다' },
          { ok: true, message: '지움' }
        ]}
      />
    )
    for (const s of ['키 확인', '시험 파일 올리기', '공개 주소로 다시 받기', '시험 파일 지우기', '403']) expect(html).toContain(s)
  })

  it('tests with the trimmed keys and notes the result only for the values it saved', () => {
    const src = readFileSync(join(__dirname, '../src/components/remote/ProfileSheet.tsx'), 'utf8')
    expect(src).toContain('const typed = typedKeys(keyId, secret)')
    expect(src).not.toMatch(/accessKeyId: keyId,/)
    // 저장하지 않은 값으로 한 테스트는 지금 연결에 적지 않는다
    expect(src).toContain('t.values === testedValues(existing, stored)')
    expect(src).toContain('tested.values === testedValues(f, savedKeys)')
  })

  it('sums up a test run', () => {
    expect(testVerdict([{ ok: true }, { ok: true }, { ok: true }, { ok: true }])).toBe('ok')
    expect(testVerdict([{ ok: true }, { ok: true }, { ok: false, skipped: true }, { ok: true }])).toBe('partial')
    expect(testVerdict([{ ok: false }, { ok: false, skipped: true }])).toBe('fail')
    expect(maskKey('6b1d84aa0000ffff09fa')).toBe('6b1d…09fa')
  })
})

describe('R2 browser', () => {
  it('opens at the connection path with folder and upload actions', async () => {
    const id = await saveProfile(null, fields, { accessKeyId: 'A1', secretAccessKey: 'B1' })
    const html = renderToString(<R2Browser profileId={id} onClose={() => {}} />)
    expect(html).toContain('naip-assets')
    expect(html).toContain('>cast<')
    expect(html).toContain('새 폴더')
    expect(html).toContain('기기에서 올리기')
    expect(renderToString(<R2Browser profileId={id} initialPrefix="" onClose={() => {}} />)).not.toContain('>cast<')
  })

  it('clears the upload progress when the connection fails before uploading', () => {
    const src = readFileSync(join(__dirname, '../src/components/remote/R2Browser.tsx'), 'utf8')
    const start = src.indexOf('const uploadFiles')
    const fn = src.slice(start, src.indexOf('if (!profile) {', start))
    // 키를 못 읽으면(ops가 거부) 진행 표시째 멈추지 않고 지운 뒤 알린다
    expect(fn).toMatch(/try \{\s*d = await ops\(\)\s*\} catch \(e\) \{[^}]*setBusy\(null\)[\s\S]{0,120}return\s*\}/)
    expect(fn).not.toMatch(/const d = await ops\(\)/)
  })

  it('says so when there is no connection', () => {
    expect(renderToString(<R2Browser profileId="none" onClose={() => {}} />)).toContain('R2 연결이 없습니다')
  })

  it('sorts and searches names', () => {
    const o = (key: string, size: number, lastModified: number) => ({ key, size, etag: '', lastModified })
    const list = [o('cast/GM/10.webp', 5, 1), o('cast/GM/2.webp', 9, 3), o('cast/GM/평상시.webp', 1, 2)]
    expect(sortObjects(list, 'name').map((x) => x.key)).toEqual(['cast/GM/2.webp', 'cast/GM/10.webp', 'cast/GM/평상시.webp'])
    expect(sortObjects(list, 'date')[0].key).toBe('cast/GM/2.webp')
    expect(sortObjects(list, 'size')[0].key).toBe('cast/GM/2.webp')
    expect(list.filter((x) => matchName(x.key, '평상')).length).toBe(1)
    // 폴더 이름이 아니라 파일 이름만 본다
    expect(matchName('cast/GM/01.webp', 'cast')).toBe(false)
  })
})
