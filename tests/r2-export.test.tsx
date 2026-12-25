/// <reference types="node" />
/**
 * 내보내기 "저장할 곳 R2" — 정리 방식 프로젝트의 주소 미리보기(코드·폴더 이름), 원격과 비교, 올리기 줄 문구.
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
import { exportTargets, useExportRun } from '../src/components/project/ExportView'
import { busyWork, confirmStopWork } from '../src/components/remote/stopWork'
import {
  firstUnsafeUpload,
  GEN_PATHS_SWITCH,
  overwriteQuestion,
  planForProject,
  projectPrefix,
  projectProfile,
  R2ExportPane,
  settleGenPaths
} from '../src/components/remote/R2Target'
import { ProtocolSheet } from '../src/components/remote/ProtocolSheet'
import { describeJob, UploadBar } from '../src/components/remote/UploadBar'
import { addImage, emptyItem, setMarks } from '../src/project/curation'
import { expandMatrix } from '../src/project/matrix'
import { createProject } from '../src/project/model'
import { sourceSig, type RemoteStatus, type UploadEntry } from '../src/project/remote-plan'
import { addPicks, assignPickCodes, patchPick, renumberPickCodes } from '../src/project/sort'
import { useProjects } from '../src/project/store'
import type { Project } from '../src/project/types'
import { COMPARE_MAX_BASE_FOLDERS, compareFolders, compareWithRemote, entriesToSend, statusCounts } from '../src/remote/compare'
import { DEFAULT_PROTOCOL } from '../src/project/protocol'
import type { RemoteRecord } from '../src/storage/remote-repo'
import { BLANK_PROFILE, useR2, type R2Profile } from '../src/remote/profiles'
import { plannedEntries, staleCount, staleReason, useUploads, type JobView } from '../src/remote/uploader'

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
    // 변환은 갤러리·ZIP과 따로 고르고, 프리셋은 이 화면에서도 만든다 (창은 정리 내보내기 화면이 연다)
    expect(html).toContain('갤러리·ZIP의 변환과 따로 고릅니다')
    expect(renderToString(<R2ExportPane project={p} header={null} onPresets={() => {}} />)).toContain('프리셋 관리</button>')
    // 한글 폴더는 주소에서 %로 바뀐다고 알린다
    expect(html).toContain('%로 바뀝니다')
    expect(html).toContain('채팅용 이미지 프로토콜')
    // 올리기 단추 바로 위에도 (폴더 이름 칸으로 가는 단추와 함께)
    const bar = html.slice(html.indexOf('data-testid="r2-url-warning"'))
    expect(bar).toContain('폴더 이름 정하기')
    expect(bar.indexOf('폴더 이름 정하기')).toBeLessThan(bar.indexOf('3장 R2에 올리기'))
    expect(html).toContain('id="r2-folder-names"')
    // 영문 폴더만이면 경고가 없다
    const ascii = { ...p, sortRemote: { pathTemplate: '{character}/{code}', folders: { 도윤: 'GM', 재혁: 'JH' } } }
    expect(renderToString(<R2ExportPane project={ascii} header={null} />)).not.toContain('r2-url-warning')
  })

  it('says under skip that only files this project uploaded get the new picture', () => {
    useR2.setState({ profiles: [profile], defaultId: 'r1' })
    const p = sortProject()
    useProjects.setState({ projects: [p], presets: [] })
    const html = renderToString(<R2ExportPane project={p} header={null} />)
    // 다른 프로젝트가 올린 같은 주소는 건너뛰기에서 그대로 둔다 (미리보기의 "다른 프로젝트"와 맞게)
    expect(html).toContain('이 프로젝트가 올린 파일은 새 그림으로 바꾸고, 다른 프로젝트나 다른 곳에서 올렸거나')
    expect(html).not.toContain('이 앱이 올린 파일은 새 그림으로')
  })

  it('asks about Korean addresses only before the first upload with them', () => {
    const odd = [{ key: 'cast/재혁/01.webp' }, { key: 'cast/GM/01.webp' }]
    expect(firstUnsafeUpload(odd, null)).toBe(true)
    expect(firstUnsafeUpload(odd, new Set(['cast/GM/01.webp']))).toBe(true)
    expect(firstUnsafeUpload(odd, new Set(['cast/재혁/01.webp']))).toBe(false)
    expect(firstUnsafeUpload([{ key: 'cast/GM/01.webp' }], null)).toBe(false)
  })

  it('a generate project picks the address rule — project/character/code by default, the export naming on request', () => {
    useR2.setState({ profiles: [profile], defaultId: 'r1' })
    let p = createProject('봄', {}, 1)
    p = { ...p, slug: 'spring', characters: [{ id: 'A', libraryId: null, name: '민지', slug: 'minji', vibeIds: [], refIds: [] }] }
    p.axes = [{ id: 'e', kind: 'expression', name: '표정', target: 'character', values: [{ id: 's', label: '웃음', prompt: 'smile' }] }]
    p.defaults = { count: 1, target: 1 }
    const key = expandMatrix(p).combos[0].key
    p.items = { [key]: setMarks(addImage(emptyItem(key), { id: 7, ts: 7, mime: 'image/png' }, { fromQueue: false }), [7], 'adopted') }
    useProjects.setState({ projects: [p], presets: [] })
    const html = renderToString(<R2ExportPane project={p} header={null} />)
    expect(html).toContain('주소 규칙')
    expect(html).toContain('cast/spring/minji/A001.png')
    expect(html).toContain('채택을 바꿔도 다른 그림의 주소는 그대로')
    const old = { ...p, remote: { profileId: null, policy: 'skip' as const, genPaths: 'export' as const } }
    useProjects.setState({ projects: [old] })
    const legacy = renderToString(<R2ExportPane project={old} header={null} />)
    expect(legacy).toContain('cast/spring/minji/minji_웃음_01.png')
    expect(legacy).toContain('번호가 밀려')
  })

  it('a generate project saved before the address rule keeps its uploaded addresses, and gets character/code only if it never uploaded', () => {
    useR2.setState({ profiles: [profile], defaultId: 'r1' })
    let base = createProject('봄', {}, 1)
    base = { ...base, slug: 'spring', characters: [{ id: 'A', libraryId: null, name: '민지', slug: 'minji', vibeIds: [], refIds: [] }] }
    base.axes = [{ id: 'e', kind: 'expression', name: '표정', target: 'character', values: [{ id: 's', label: '웃음', prompt: 'smile' }] }]
    base.defaults = { count: 1, target: 1 }
    const key = expandMatrix(base).combos[0].key
    base.items = { [key]: setMarks(addImage(emptyItem(key), { id: 7, ts: 7, mime: 'image/png' }, { fromQueue: false }), [7], 'adopted') }
    // 0.18.0까지 저장한 프로젝트 (주소 규칙이 없다) — 화면이 정하기 전에는 그때 올린 주소 그대로이고 올리기를 막는다
    const { remote: _, ...saved } = base
    const old = { ...saved, id: 'old' } as Project
    useProjects.setState({ projects: [old], presets: [] })
    const html = renderToString(<R2ExportPane project={old} header={null} />)
    expect(html).toContain('cast/spring/minji/minji_웃음_01.png')
    expect(html).toMatch(/aria-checked="true"[^>]*>내보내기 이름 그대로/)
    const button = html.slice(html.lastIndexOf('<button', html.indexOf('1장 R2에 올리기')), html.indexOf('1장 R2에 올리기'))
    expect(button).toContain('disabled=""')
    // 올린 기록이 있으면 그대로 (연결·충돌 처리를 정한 것도 지킨다)
    const touched = { ...old, id: 'touched', remote: { profileId: 'r1', policy: 'overwrite' as const } }
    const fresh = { ...old, id: 'fresh' }
    useProjects.setState({ projects: [old, touched, fresh] })
    settleGenPaths('old', true)
    settleGenPaths('touched', false)
    settleGenPaths('fresh', false)
    const after = (id: string): Project => useProjects.getState().projects.find((x) => x.id === id)!
    expect(after('old').remote).toEqual({ profileId: null, policy: 'skip', genPaths: 'export' })
    expect(after('touched').remote).toEqual({ profileId: 'r1', policy: 'overwrite', genPaths: 'export' })
    expect(planForProject(after('old'), [], 'cast/').entries.map((e) => e.key)).toEqual(['cast/spring/minji/minji_웃음_01.png'])
    // 올린 적이 없으면 캐릭터/코드 (한 번 정하면 다시 바꾸지 않는다)
    expect(after('fresh').remote).toEqual({ profileId: null, policy: 'skip', genPaths: 'code' })
    expect(planForProject(after('fresh'), [], 'cast/').entries.map((e) => e.key)).toEqual(['cast/spring/minji/A001.png'])
    settleGenPaths('fresh', true)
    expect(after('fresh').remote?.genPaths).toBe('code')
  })

  it('switching the address rule after an upload asks first and says the old files stay', () => {
    expect(GEN_PATHS_SWITCH).toContain('새 주소로 다시 올라갑니다')
    expect(GEN_PATHS_SWITCH).toContain('프로젝트에서 빠진 옛 파일')
    expect(GEN_PATHS_SWITCH).toContain('채팅용 글을 새로 만들어')
  })

  it('builds the chat protocol from the planned addresses, with a UTF-16 count', () => {
    const presets = [{ id: 'w', name: '채팅용', format: 'webp' as const, quality: 0.85, maxWidth: 1024 }]
    const p = { ...sortProject(), sortRemote: { pathTemplate: '{character}/{code}', folders: { 도윤: 'GM', 재혁: 'JH' } } }
    useProjects.setState({ projects: [p], presets, protocolPresets: [] })
    const plan = planForProject(p, presets, 'cast/')
    const html = renderToString(<ProtocolSheet project={p} entries={plan.entries} profile={profile} uploaded={null} onClose={() => {}} />)
    expect(html).toContain('-형식: ![](https://img.example.com/cast/{폴더}/{code}.webp)')
    expect(html).toContain('## 도윤 (폴더 GM)')
    expect(html).toContain('01=평상시')
    expect(html).toContain('(UTF-16)')
    expect(html).toContain('마크다운 (기본)')
    // 프로젝트에 저장한 설정을 쓴다
    const short = { ...p, protocol: { ...p.protocol!, ...DEFAULT_PROTOCOL, compact: true, characters: ['재혁'] } }
    const html2 = renderToString(<ProtocolSheet project={short} entries={plan.entries} profile={profile} uploaded={null} onClose={() => {}} />)
    // 캐릭터가 하나면 폴더는 형식 줄에 글 그대로
    expect(html2).toContain('-형식: ![](https://img.example.com/cast/JH/{code}.webp)')
    expect(html2).toContain('재혁:01=평상시')
    expect(html2).not.toContain('도윤(GM)')
    expect(html2).toContain('짧게 (글자 수 줄이기)')
  })

  it('saves protocol presets by name and overwrites the same name', () => {
    useProjects.setState({ protocolPresets: [] })
    const { saveProtocolPreset, removeProtocolPreset } = useProjects.getState()
    const { characters: _c, excluded: _e, ...body } = DEFAULT_PROTOCOL
    const id = saveProtocolPreset(' 크랙용 ', { ...body, compact: true })
    expect(saveProtocolPreset('크랙용', { ...body, format: 'url' })).toBe(id)
    expect(useProjects.getState().protocolPresets).toEqual([{ id, name: '크랙용', settings: { ...body, format: 'url' } }])
    removeProtocolPreset(id)
    expect(useProjects.getState().protocolPresets).toEqual([])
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

describe('before overwriting', () => {
  const counts = (pairs: [string, RemoteStatus][]): ReturnType<typeof statusCounts> =>
    statusCounts(
      pairs.map(([k]) => entry(k)),
      new Map(pairs)
    )

  it('counts files changed elsewhere along with conflicts and other projects', () => {
    const q = overwriteQuestion(counts([['a', 'remote-changed'], ['b', 'conflict'], ['c', 'other-project'], ['d', 'new']]), { listed: true })
    expect(q).toContain('다른 파일 3개를 덮어씁니다')
    expect(q).toContain('다른 곳에서 바뀐 파일 1개')
    expect(q).toContain('기록 없는 파일·충돌 1개')
    expect(q).toContain('다른 프로젝트가 쓰는 주소 1개')
    // 밖에서 바뀐 파일만 있어도 묻는다
    expect(overwriteQuestion(counts([['a', 'remote-changed']]), { listed: true })).toContain('다른 파일 1개')
    // 이 앱이 올린 그대로인 자리만 바꾸면 묻지 않는다
    expect(overwriteQuestion(counts([['a', 'new'], ['b', 'local-changed'], ['c', 'remote-deleted']]), { listed: true })).toBeNull()
  })

  it('asks when it cannot know, before the comparison or without the remote listing', () => {
    expect(overwriteQuestion(counts([]), null)).toMatch(/^원격과 비교하기 전이라 덮어쓸 파일 수를 모릅니다/)
    const q = overwriteQuestion(counts([['a', 'new'], ['b', 'remote-changed']]), { listed: false })
    expect(q).toMatch(/^원격 목록을 다 읽지 못해/)
    expect(q).toContain('지금 아는 것만 (다른 곳에서 바뀐 파일 1개)')
  })
})

describe('preview rows', () => {
  it('show the last upload failure and its reason, like the status chips', () => {
    const src = readFileSync(join(__dirname, '../src/components/remote/R2Target.tsx'), 'utf8')
    const row = src.slice(src.indexOf('<EntryRow'), src.indexOf('/>', src.indexOf('<EntryRow')))
    // 칩·거르기와 같은 상태(지난 실패를 덮은 것)를 줄에도 넘긴다 — 비교 결과만 넘기면 "업로드 실패"와 이유가 안 보인다
    expect(row).toContain('status={status?.get(e.key)}')
    expect(row).toContain('error={failed.get(e.key)}')
  })
})

describe('resuming a stopped upload after the list changed', () => {
  const presets = [{ id: 'w', name: '채팅용', format: 'webp' as const, quality: 0.85, maxWidth: 1024 }]

  it('rebuilds the list the same way the R2 screen does', () => {
    const p = sortProject()
    useProjects.setState({ projects: [p], presets })
    const screen = planForProject(p, presets, projectPrefix(p, profile)).entries
    expect([...plannedEntries(p.id, profile)!.values()]).toEqual(screen)
    expect(plannedEntries('gone', profile)).toBeNull()
  })

  it('finds pictures whose address now needs another picture, or is gone', () => {
    const p = sortProject()
    useProjects.setState({ projects: [p], presets })
    const old = planForProject(p, presets, 'cast/').entries
    expect(old.map((e) => e.key)).toEqual(['cast/GM/01.webp', 'cast/GM/02.webp', 'cast/재혁/01.webp'])
    // 도윤 01(평상시)을 빼고 번호를 다시 매기면 02였던 미소가 01이 된다
    const after = renumberPickCodes(patchPick(p, 1, { mark: 'dropped' }))
    useProjects.setState({ projects: [after], presets })
    const planned = plannedEntries(p.id, profile)
    expect(old.map((e) => staleReason(e, planned))).toEqual(['그사이 이 주소에 갈 그림이 바뀌어 건너뜀', '그사이 올릴 목록에서 빠져 건너뜀', null])
    const items = old.map((e, idx) => ({ idx, key: e.key, state: 'pending' as const, sig: sourceSig(e) }))
    expect(staleCount(items, planned!)).toBe(2)
    expect(staleCount(items.map((x) => ({ ...x, state: 'done' as const })), planned!)).toBe(0)
  })
})

describe('deleting while an upload or export is running', () => {
  const running = (projectId: string, pending: number): JobView => ({
    id: 1,
    profileId: 'r1',
    label: '헬스장',
    projectId,
    policy: 'skip',
    items: Array.from({ length: pending + 1 }, (_, idx) => ({ idx, key: `k${idx}`, label: `l${idx}`, state: idx ? 'pending' : 'done', error: null, bytes: 0 })),
    checks: [],
    bytesSent: 0,
    activeMs: 0,
    runningSince: null,
    running: true,
    paused: false,
    error: null,
    finished: false,
    cancelled: false
  })

  it('asks first, then cancels the upload and aborts the export, or deletes nothing', () => {
    const cancel = useUploads.getState().cancel
    const spy = vi.fn(async () => {})
    const asked: string[] = []
    let answer = false
    vi.stubGlobal('confirm', (q: string) => (asked.push(q), answer))
    try {
      useUploads.setState({ job: running('p1', 3), cancel: spy })
      const controller = new AbortController()
      useExportRun.setState({ running: { projectId: 'p1', projectName: '헬스장', controller, progress: { done: 2, total: 9, label: '' } } })
      // 다른 프로젝트를 지울 때는 묻지 않는다
      expect(busyWork('p2')).toEqual([])
      expect(confirmStopWork('p2')).toBe(true)
      expect(asked).toEqual([])
      expect(busyWork(null)).toEqual(['R2 올리기 "헬스장" — 남은 3장', '내보내기 "헬스장" — 2/9'])
      // 멈추지 않으면 지우지 않는다
      expect(confirmStopWork(null)).toBe(false)
      expect(asked[0]).toContain('멈추고 지울까요?')
      expect(spy).not.toHaveBeenCalled()
      expect(controller.signal.aborted).toBe(false)
      answer = true
      expect(confirmStopWork('p1')).toBe(true)
      expect(spy).toHaveBeenCalledTimes(1)
      expect(controller.signal.aborted).toBe(true)
      // 끝난 올리기는 묻지 않는다
      useExportRun.setState({ running: null })
      useUploads.setState({ job: { ...running('p1', 0), running: false, finished: true } })
      expect(busyWork(null)).toEqual([])
    } finally {
      vi.unstubAllGlobals()
      useUploads.setState({ cancel })
      useExportRun.setState({ running: null })
    }
  })
})

const entry = (key: string): UploadEntry => ({ key, imageId: 1, sourceMime: 'image/png', mime: 'image/webp', convert: null, strip: false, label: key, projectId: 'p', ref: 'pick:1' })

describe('compare with remote', () => {
  it('lists each planned folder, not the shared one, and falls back to records only for a folder that is cut off', async () => {
    const listed: string[] = []
    const remote = ['cast/GM/01.webp', 'cast/JH/01.webp', 'cast/JH/02.webp', 'cast/other-bot/01.webp', 'cast/other-bot/02.webp']
    const deps = {
      records: async () => new Map(),
      // 진짜 listAll처럼 limit개까지만 준다
      list: async (prefix: string, limit: number) => {
        listed.push(prefix)
        return remote
          .filter((k) => k.startsWith(prefix))
          .slice(0, limit)
          .map((key) => ({ key, size: 1, etag: 'x', lastModified: 0 }))
      }
    }
    const r = await compareWithRemote([entry('cast/GM/01.webp'), entry('cast/GM/02.webp'), entry('cast/JH/03.webp')], deps)
    // 다른 봇 폴더(cast/other-bot/)까지 읽는 공용 폴더 cast/를 나열하지 않는다
    expect(listed.sort()).toEqual(['cast/GM/', 'cast/JH/'])
    expect([...r.status.values()]).toEqual(['conflict', 'new', 'new'])
    expect(r.listed).toBe(true)
    // 딱 한도만큼 있는 폴더는 다 읽은 것
    expect((await compareWithRemote([entry('cast/JH/03.webp')], deps, 2)).listed).toBe(true)
    // 한 폴더만 한도를 넘으면 그 폴더만 기록으로 본다
    const cut = await compareWithRemote([entry('cast/GM/01.webp'), entry('cast/JH/01.webp')], deps, 1)
    expect(cut.listed).toBe(false)
    expect(cut.error).toMatch(/cast\/JH\/에 파일이 1개를 넘어/)
    expect(cut.status.get('cast/GM/01.webp')).toBe('conflict')
    expect(cut.status.get('cast/JH/01.webp')).toBe('new')
  })

  it('groups many folders into their parents so a comparison stays a few requests', () => {
    expect(compareFolders(['cast/GM/01.webp', 'cast/GM/02.webp', 'cast/JH/01.webp'])).toEqual(['cast/GM/', 'cast/JH/'])
    expect(compareFolders(['a.webp', 'cast/GM/01.webp'])).toEqual([''])
    const many = Array.from({ length: 10 }, (_, i) => `cast/c${i}/01.webp`)
    expect(compareFolders(many)).toEqual(['cast/'])
    expect(compareFolders(['cast/GM/a/1.webp', 'cast/GM/b/1.webp', 'cast/JH/1.webp'], 2)).toEqual(['cast/GM/', 'cast/JH/'])
  })

  it('never groups character folders into the shared base folder, unless there are very many', async () => {
    const nine = Array.from({ length: 9 }, (_, i) => `cast/${'ABCDEFGHI'[i]}/01.webp`)
    // 캐릭터 9명 — 기본 경로 cast/로 묶지 않고 캐릭터 폴더마다
    expect(compareFolders(nine, undefined, 'cast/')).toEqual(nine.map((k) => k.replace('01.webp', '')))
    // 캐릭터 폴더 안의 폴더는 여전히 캐릭터 폴더로 묶는다
    const deep = Array.from({ length: 12 }, (_, i) => `cast/GM/s${i}/01.webp`)
    expect(compareFolders([...deep, 'cast/JH/01.webp'], undefined, 'cast/')).toEqual(['cast/GM/', 'cast/JH/'])
    // 생성 프로젝트(기본 경로/프로젝트/캐릭터)는 프로젝트 폴더까지 묶는다
    const gen = Array.from({ length: 9 }, (_, i) => `cast/spring/c${i}/A001.png`)
    expect(compareFolders(gen, undefined, 'cast/')).toEqual(['cast/spring/'])
    // 기본 경로가 없으면 버킷 맨 위로 묶지 않는다
    expect(compareFolders(nine.map((k) => k.slice(5)), undefined, '')).toHaveLength(9)
    // 캐릭터 폴더가 아주 많을 때만 기본 경로를 읽는다
    const many = Array.from({ length: COMPARE_MAX_BASE_FOLDERS + 1 }, (_, i) => `cast/c${i}/01.webp`)
    expect(compareFolders(many, undefined, 'cast/')).toEqual(['cast/'])
    expect(compareFolders(many.slice(1), undefined, 'cast/')).toHaveLength(COMPARE_MAX_BASE_FOLDERS)

    // 다른 봇 파일이 한도를 넘게 쌓인 공용 폴더를 읽지 않아 모두 원격 목록으로 비교한다
    const listed: string[] = []
    let open = 0
    let peak = 0
    const remote = [...nine, ...Array.from({ length: 30 }, (_, i) => `cast/other-bot/${i}.webp`)]
    const r = await compareWithRemote(
      nine.map(entry),
      {
        records: async () => new Map(),
        list: async (prefix, limit) => {
          listed.push(prefix)
          peak = Math.max(peak, ++open)
          await new Promise((res) => setTimeout(res, 2))
          open--
          return remote
            .filter((k) => k.startsWith(prefix))
            .slice(0, limit)
            .map((key) => ({ key, size: 1, etag: 'x', lastModified: 0 }))
        }
      },
      20,
      'p',
      'cast/'
    )
    expect(listed).not.toContain('cast/')
    expect(listed).toHaveLength(9)
    expect(r.listed).toBe(true)
    expect(r.error).toBeNull()
    expect([...r.status.values()].every((st) => st === 'conflict')).toBe(true)
    // 목록 요청은 몇 개씩만 한꺼번에
    expect(peak).toBeLessThanOrEqual(4)
    // 미리보기는 프로젝트의 올릴 폴더를 기본 경로로 넘긴다
    expect(readFileSync(join(__dirname, '../src/components/remote/R2Target.tsx'), 'utf8')).toMatch(/compareWithRemote\([\s\S]{0,400}projectId,\s*prefix\s*\)/)
  })

  it('finds files this project uploaded earlier that are no longer planned, and only those', async () => {
    const rec = (key: string, projectId: string, etag: string): RemoteRecord =>
      ({ profileId: 'r1', key, etag, sha256: '', bytes: 1, mime: 'image/webp', imageId: 1, sourceSig: '', projectId, ref: '', uploadedAt: 1, checkStatus: null, checkedAt: null })
    const r = await compareWithRemote(
      [entry('cast/GM/01.webp')],
      {
        records: async () => new Map(),
        list: async () => [
          { key: 'cast/GM/01.webp', size: 1, etag: 'a', lastModified: 0 },
          { key: 'cast/GM/02.webp', size: 1, etag: 'b', lastModified: 0 },
          { key: 'cast/GM/03.webp', size: 1, etag: 'c2', lastModified: 0 },
          { key: 'cast/GM/04.webp', size: 1, etag: 'd', lastModified: 0 },
          { key: 'cast/GM/99.webp', size: 1, etag: 'z', lastModified: 0 }
        ],
        prefixRecords: async () => [
          rec('cast/GM/02.webp', 'p', 'b'), // 옛 파일 — 지울 수 있음
          rec('cast/GM/03.webp', 'p', 'c'), // 그 뒤 원격에서 바뀜 — 넣지 않음
          rec('cast/GM/04.webp', 'other', 'd'), // 다른 프로젝트 — 넣지 않음
          rec('cast/GM/05.webp', 'p', 'e') // 원격에 없음 — 넣지 않음
        ]
      },
      undefined,
      'p'
    )
    expect(r.orphans.map((o) => o.key)).toEqual(['cast/GM/02.webp'])
  })

  it('also lists the folder of an old file this project left elsewhere', async () => {
    const listed: string[] = []
    const r = await compareWithRemote(
      [entry('cast/GM/01.webp')],
      {
        records: async () => new Map(),
        list: async (prefix) => {
          listed.push(prefix)
          return [{ key: 'cast/GM/01.webp', size: 1, etag: 'a', lastModified: 0 }, { key: 'cast/OLD/01.webp', size: 1, etag: 'o', lastModified: 0 }].filter((o) =>
            o.key.startsWith(prefix)
          )
        },
        prefixRecords: async () => [
          { profileId: 'r1', key: 'cast/OLD/01.webp', etag: 'o', sha256: '', bytes: 1, mime: 'image/webp', imageId: 1, sourceSig: '', projectId: 'p', ref: '', uploadedAt: 1, checkStatus: null, checkedAt: null }
        ]
      },
      undefined,
      'p'
    )
    expect(listed.sort()).toEqual(['cast/GM/', 'cast/OLD/'])
    expect(r.orphans.map((o) => o.key)).toEqual(['cast/OLD/01.webp'])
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
    expect(entriesToSend(es, new Map<string, RemoteStatus>([['a', 'same'], ['b', 'local-changed']])).map((e) => e.key)).toEqual(['b', 'c'])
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

  const bar = (j: JobView | null): string => {
    useUploads.setState({ job: j })
    return renderToString(<UploadBar projectId="p" action={<button type="button">올리기 단추</button>} />)
  }

  it('shows the upload button next to a finished job or one with only failures left, of any project', () => {
    expect(bar(null)).toContain('올리기 단추')
    const done = bar(job(['done', 'skipped'], { finished: true }))
    expect(done).toContain('올리기 단추')
    expect(done).toContain('1장 올림 · 건너뜀 1')
    expect(done).toContain('올리기 결과 닫기')
    const failedOther = bar(job(['done', 'failed'], { projectId: 'other' }))
    expect(failedOther).toContain('올리기 단추')
    expect(failedOther.replace(/<!-- -->/g, '')).toContain('&quot;헬스장&quot; 2장 중 실패 1')
    expect(failedOther).toContain('실패만 다시')
    // 남은 장이 있는 작업만 막는다
    const paused = bar(job(['done', 'pending'], { projectId: 'other', paused: true }))
    expect(paused).not.toContain('올리기 단추')
    expect(paused).toContain('이어 올리기')
    expect(paused).toContain('다른 프로젝트의 올리기가 끝나거나 취소하면')
    expect(paused).not.toContain('목록이 바뀐 장')
    useUploads.setState({ job: job(['done', 'pending'], { paused: true }) })
    const changed = renderToString(<UploadBar projectId="p" action={null} stale={1} onRestart={() => {}} />)
    expect(changed).toContain('멈춘 사이 올릴 목록이 바뀐 장 <!-- -->1')
  })

  it('turns off retry and close while a new upload or a retry is being set up', () => {
    // 그 글자가 든 단추의 여는 태그
    const tag = (html: string, text: string): string => html.slice(html.lastIndexOf('<button', html.indexOf(text)), html.indexOf('>', html.indexOf(text)))
    const idle = bar(job(['done', 'failed']))
    expect(tag(idle, '실패만 다시')).not.toContain('disabled')
    expect(tag(idle, '올리기 결과 닫기')).not.toContain('disabled')
    useUploads.setState({ starting: true })
    try {
      const busy = bar(job(['done', 'failed']))
      expect(tag(busy, '실패만 다시')).toContain('disabled=""')
      expect(tag(busy, '올리기 결과 닫기')).toContain('disabled=""')
    } finally {
      useUploads.setState({ starting: false })
    }
  })

  it('tells harmless skips from skips that leave another picture at the address', () => {
    const j = job(['skipped', 'skipped', 'skipped', 'done'], { finished: true })
    j.items[0].note = '이미 같은 파일이 있음'
    j.items[1].note = '원격에 다른 파일이 있어 건너뜀'
    j.items[2].note = '다른 프로젝트가 올린 파일이 있어 건너뜀'
    const html = bar(j)
    expect(html.replace(/<!-- -->/g, '')).toContain('건너뜀 3장 (원격에 다른 그림 2)')
    expect(bar(job(['skipped', 'done'], { finished: true }))).toContain('같은 파일이라 건너뜀 1장')
    expect(html).toContain('text-tag-meta')
  })
})
