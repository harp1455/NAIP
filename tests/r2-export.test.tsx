/// <reference types="node" />
/**
 * 내보내기 "저장할 곳 R2" — 정리 방식 프로젝트의 주소 미리보기(코드·폴더 이름), 원격과 비교, 올리기 줄 문구.
 */
import 'fake-indexeddb/auto'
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
import { exportTargets } from '../src/components/project/ExportView'
import { projectPrefix, projectProfile, R2ExportPane } from '../src/components/remote/R2Target'
import { describeJob } from '../src/components/remote/UploadBar'
import { createProject } from '../src/project/model'
import type { UploadEntry } from '../src/project/remote-plan'
import { addPicks, assignPickCodes, patchPick } from '../src/project/sort'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { compareWithRemote, entriesToSend } from '../src/remote/compare'
import { BLANK_PROFILE, useR2, type R2Profile } from '../src/remote/profiles'
import { useUploads, type JobView } from '../src/remote/uploader'

const profile: R2Profile = { ...BLANK_PROFILE, id: 'r1', name: '개인 R2', accountId: 'a'.repeat(32), bucket: 'naip-assets', publicBase: 'https://img.example.com', prefix: 'cast/' }

function sortProject(): Project {
  let p = createProject('헬스장', {}, 1, 'sort')
  p = addPicks(p, [1, 2, 3].map((id) => ({ id, source: 'history' as const, mime: 'image/png' }))).project
  p = patchPick(p, 1, { character: '도윤', situation: '평상시', mark: 'kept' })
  p = patchPick(p, 2, { character: '도윤', situation: '미소', mark: 'kept' })
  p = patchPick(p, 3, { character: '재혁', situation: '평상시', mark: 'kept' })
  return assignPickCodes({ ...p, convertPresetId: 'w', sortRemote: { pathTemplate: '{character}/{code}', folders: { 도윤: 'GM' } } })
}

beforeEach(() => {
  useR2.setState({ profiles: [], defaultId: null, tests: {} })
  useUploads.setState({ job: null })
})

describe('R2 export pane', () => {
  it('offers R2 next to the other targets', () => {
    expect(exportTargets().map((x) => x.value)).toContain('r2')
  })

  it('previews addresses with codes and folder names for a sort project', () => {
    useR2.setState({ profiles: [profile], defaultId: 'r1' })
    const p = sortProject()
    useProjects.setState({ projects: [p], presets: [{ id: 'w', name: '채팅용', format: 'webp', quality: 0.85, maxWidth: 1024 }] })
    const html = renderToString(<R2ExportPane project={p} header={null} />)
    expect(html).toContain('cast/GM/01.webp')
    expect(html).toContain('cast/GM/02.webp')
    expect(html).toContain('cast/재혁/01.webp')
    expect(html).toContain('캐릭터 폴더 이름')
    expect(html).toContain('번호 다시 매기기')
    expect(html).toContain('3장 R2에 올리기')
    // 한글 폴더는 주소에서 %로 바뀐다고 알린다
    expect(html).toContain('%로 바뀝니다')
  })

  it('asks for a connection when there is none', () => {
    const p = sortProject()
    useProjects.setState({ projects: [p], presets: [] })
    const html = renderToString(<R2ExportPane project={p} header={null} />)
    expect(html).toContain('R2 연결 추가')
    expect(html).toContain('R2 연결을 먼저 추가하세요')
  })

  it('uses the project connection, else the default, and the project folder, else the connection path', () => {
    const other = { ...profile, id: 'r2', prefix: 'other/' }
    expect(projectProfile({ remote: { profileId: 'r2', policy: 'skip' } }, [profile, other], 'r1')?.id).toBe('r2')
    expect(projectProfile({ remote: { profileId: 'gone', policy: 'skip' } }, [profile, other], 'r1')?.id).toBe('r1')
    expect(projectPrefix({}, profile)).toBe('cast/')
    expect(projectPrefix({ remote: { profileId: null, policy: 'skip', prefix: '/chars' } }, profile)).toBe('chars/')
    expect(projectPrefix({ remote: { profileId: null, policy: 'skip', prefix: '' } }, profile)).toBe('')
  })
})

const entry = (key: string): UploadEntry => ({ key, imageId: 1, sourceMime: 'image/png', mime: 'image/webp', convert: null, strip: false, label: key, projectId: 'p', ref: 'pick:1' })

describe('compare with remote', () => {
  it('lists the common folder once and falls back to records when the listing is cut off', async () => {
    const listed: string[] = []
    const deps = {
      records: async () => new Map(),
      list: async (prefix: string) => {
        listed.push(prefix)
        return [{ key: 'cast/GM/01.webp', size: 1, etag: 'x', lastModified: 0 }]
      }
    }
    const r = await compareWithRemote([entry('cast/GM/01.webp'), entry('cast/GM/02.webp')], deps)
    expect(listed).toEqual(['cast/GM/'])
    expect([...r.status.values()]).toEqual(['conflict', 'new'])
    const cut = await compareWithRemote([entry('cast/GM/01.webp')], deps, 1)
    expect(cut.listed).toBe(false)
    expect(cut.error).toMatch(/넘어/)
    expect(cut.status.get('cast/GM/01.webp')).toBe('new')
  })

  it('reports a listing error but still classifies from records', async () => {
    const r = await compareWithRemote([entry('a.webp')], {
      records: async () => new Map(),
      list: async () => {
        throw new Error('연결 끊김')
      }
    })
    expect(r.error).toBe('연결 끊김')
    expect(r.status.get('a.webp')).toBe('new')
  })

  it('sends everything but unchanged files', () => {
    const es = [entry('a'), entry('b'), entry('c')]
    expect(entriesToSend(es, new Map([['a', 'same'], ['b', 'changed']])).map((e) => e.key)).toEqual(['b', 'c'])
    expect(entriesToSend(es, null).length).toBe(3)
  })
})

describe('upload bar text', () => {
  const job = (states: JobView['items'][number]['state'][], extra: Partial<JobView> = {}): JobView => ({
    id: 1,
    profileId: 'r1',
    label: '헬스장',
    projectId: 'p',
    policy: 'skip',
    items: states.map((state, idx) => ({ idx, key: `k${idx}`, label: `l${idx}`, state, error: null, bytes: 0 })),
    checks: [],
    bytesSent: 2 * 1024 * 1024,
    activeMs: 2000,
    runningSince: null,
    running: false,
    paused: false,
    error: null,
    finished: false,
    cancelled: false,
    ...extra
  })
  it('describes running, paused, failed and finished jobs', () => {
    expect(describeJob(job(['done', 'uploading', 'pending'], { running: true }), 0)).toMatch(/^올리는 중 1\/3 · 1(\.0+)? ?MB\/s$/)
    expect(describeJob(job(['done', 'pending', 'failed']))).toBe('멈춤 2/3 · 실패 1')
    expect(describeJob(job(['done', 'failed']))).toBe('2장 중 실패 1 · 올림 1')
    expect(describeJob(job(['done', 'skipped'], { finished: true }))).toBe('1장 올림 · 건너뜀 1')
  })
})
