/// <reference types="node" />
/**
 * 0.14 앱 틀(shell) — 해상도 "목록에 추가"가 친 크기를 내놓기·3MP 안내, 스위치 줄 전체 누르기,
 * 글 칠 때 아래 줄 숨기기, 자동완성 띠, 저장 안 한 씬·조각 확인, 생성 서비스 시간 한도, 마지막 백업 날짜.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 스토어·마지막 백업이 localStorage 를 쓴다 (node 에는 없다) — 가져오기 전에 메모리 것을 둔다
const mem = vi.hoisted(() => {
  const m = new Map<string, string>()
  const store = {
    failWrites: false,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (store.failWrites) throw new Error('QuotaExceededError')
      m.set(k, String(v))
    },
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    }
  }
  ;(globalThis as Record<string, unknown>).localStorage = store
  ;(globalThis as Record<string, unknown>).window ??= globalThis
  return store
})

import { createElement, type ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { fitTypedSize, sizeAdjustment, sizeAdjustmentText } from '../src/nai/resolutionList'
import { Row, rowClickToggles, rowToggle, settleSuggestOffset, Toggle } from '../src/components/ui'
import { createTypingWatch, isTextEntry, KEYBOARD_MIN_PX, type FocusLike } from '../src/lib/typing'
import { sceneDraftDirty, type SceneDraft } from '../src/components/ScenePane'
import { fragmentDraftDirty } from '../src/components/FragmentSheet'
import {
  BACKUP_REMIND_DAYS,
  daysSince,
  LAST_BACKUP_KEY,
  lastBackupText,
  needsBackupReminder,
  parseLastBackup,
  readLastBackup,
  recordBackup,
  resetLastBackupCache,
  snoozeBackupReminder
} from '../src/lib/lastBackup'
import { bytesSource, memorySink, openNaipBackup, planRestore, writeNaipBackup } from '../src/backup'
import { applyRestorePlan, collectStoreData, normalizeBackupData } from '../src/backup/stores'

describe('해상도: 생성 설정의 "목록에 추가…"와 새 해상도 안내', () => {
  it('칸에 친 크기를 "적용"과 같은 규칙(너비 유지)으로 맞춘다 — 적용 전이어도', () => {
    expect(fitTypedSize('700', '1400', 'width')).toEqual({ width: 704, height: 1408 })
    expect(fitTypedSize('1024', '1088', 'width')).toEqual({ width: 1024, height: 1088 })
    // 3MP 를 넘으면 너비를 두고 높이를 줄인다 (ParamsSheet 의 적용과 같다)
    expect(fitTypedSize('2048', '2048', 'width')).toEqual({ width: 2048, height: 1536 })
    expect(fitTypedSize('2048', '2048', 'height')).toEqual({ width: 1536, height: 2048 })
  })

  it('빈 칸·0·숫자가 아닌 칸은 크기로 보지 않는다 (64로 바뀌지 않게)', () => {
    for (const [w, h] of [
      ['', '1024'],
      ['1024', ''],
      ['0', '1024'],
      ['abc', '1024'],
      ['1024', '-64'],
      [' ', ' ']
    ])
      expect(fitTypedSize(w, h), `${w}x${h}`).toBeNull()
  })

  it('3MP 에 걸려 줄었으면 "64 배수로"가 아니라 최대 크기 때문이라고 말한다', () => {
    const fit = fitTypedSize('2048', '2048', 'height')!
    expect(sizeAdjustment({ width: 2048, height: 2048 }, fit)).toEqual({ snapped: false, capped: true, shrunk: 'width' })
    const text = sizeAdjustmentText({ width: 2048, height: 2048 }, fit)!
    expect(text).toContain('최대 약 3MP')
    expect(text).toContain('너비를 줄여 1536×2048')
    expect(text).not.toContain('64 배수로')
  })

  it('64 배수가 아니면서 3MP 도 넘으면 둘 다 말한다', () => {
    const fit = fitTypedSize('2000', '2000', 'height')!
    expect(fit).toEqual({ width: 1536, height: 1984 })
    expect(sizeAdjustmentText({ width: 2000, height: 2000 }, fit)).toMatch(/^64 배수와 최대 약 3MP.*너비를 줄여 1536×1984로 더합니다/)
  })

  it('64 배수로만 맞췄으면 그렇게 말하고, 그대로면 아무 말도 하지 않는다', () => {
    expect(sizeAdjustmentText({ width: 700, height: 1400 }, { width: 704, height: 1408 })).toBe('64 배수로 맞춰 704×1408로 더합니다.')
    expect(sizeAdjustmentText({ width: 1024, height: 1024 }, { width: 1024, height: 1024 })).toBeNull()
  })
})

describe('스위치: 넓은 누르는 곳, 줄 전체 누르기', () => {
  const props = (over: Partial<{ checked: boolean; disabled: boolean }> = {}) => {
    const calls: boolean[] = []
    return { calls, p: { label: '완료 시 진동', checked: false, onChange: (v: boolean) => calls.push(v), ...over } }
  }
  const el = (matches: boolean): EventTarget => ({ closest: (sel: string) => (matches && sel.includes('button') ? {} : null) }) as unknown as EventTarget

  it('스위치 그림은 44×24 그대로, 누르는 곳은 위아래로 넓힌다', () => {
    const html = renderToString(createElement(Toggle, props().p))
    expect(html).toContain('role="switch"')
    expect(html).toContain('h-6 w-11')
    expect(html).toContain('before:-inset-y-3')
  })

  it('스위치 하나만 든 줄만 줄 전체가 누르는 곳이 된다', () => {
    const { p } = props()
    expect(rowToggle(createElement(Toggle, p))).toEqual(p)
    expect(rowToggle(createElement('button', null, '열기'))).toBeNull()
    expect(rowToggle([createElement(Toggle, { ...p, key: 1 }), createElement(Toggle, { ...p, key: 2 })] as ReactNode)).toBeNull()
    expect(rowToggle('글자')).toBeNull()
    expect(renderToString(createElement(Row, { label: '완료 시 진동', children: createElement(Toggle, p) }))).toContain('cursor-pointer')
    expect(renderToString(createElement(Row, { label: '열기', children: createElement('button', null, '열기') }))).not.toContain('cursor-pointer')
  })

  it('이름·설명을 누르면 한 번 바뀌고, 스위치 자체를 누른 것은 스위치가 처리한다 (두 번 바뀌지 않게)', () => {
    const a = props()
    expect(rowClickToggles(rowToggle(createElement(Toggle, a.p)), el(false))).toBe(true)
    expect(a.calls).toEqual([true])
    const b = props({ checked: true })
    expect(rowClickToggles(rowToggle(createElement(Toggle, b.p)), el(true))).toBe(false)
    expect(b.calls).toEqual([])
  })

  it('꺼 둔(disabled) 스위치는 줄을 눌러도 바뀌지 않는다', () => {
    const a = props({ disabled: true })
    expect(rowClickToggles(rowToggle(createElement(Toggle, a.p)), el(false))).toBe(false)
    expect(a.calls).toEqual([])
  })
})

describe('글 칠 때 아래 탭·생성 줄 숨기기 (body.typing)', () => {
  function env(h = 740, w = 360) {
    const s = { h, w, active: null as FocusLike | null, calls: [] as boolean[] }
    const watch = createTypingWatch({
      active: () => s.active,
      height: () => s.h,
      width: () => s.w,
      set: (on) => s.calls.push(on)
    })
    return { s, watch }
  }
  const textarea: FocusLike = { tagName: 'TEXTAREA' }

  it('키보드를 띄우는 칸만 센다', () => {
    expect(isTextEntry(textarea)).toBe(true)
    expect(isTextEntry({ tagName: 'INPUT', type: 'text' })).toBe(true)
    expect(isTextEntry({ tagName: 'INPUT', type: 'password' })).toBe(true)
    expect(isTextEntry({ tagName: 'INPUT', type: 'checkbox' })).toBe(false)
    expect(isTextEntry({ tagName: 'INPUT', type: 'range' })).toBe(false)
    expect(isTextEntry({ tagName: 'TEXTAREA', readOnly: true })).toBe(false)
    expect(isTextEntry({ tagName: 'BUTTON' })).toBe(false)
    expect(isTextEntry(null)).toBe(false)
  })

  it('포커스만으로는 숨기지 않고, 키보드로 화면이 줄었을 때만 숨긴다', () => {
    const { s, watch } = env()
    s.active = textarea
    expect(watch.update()).toBe(false)
    s.h = 740 - 330
    expect(watch.update()).toBe(true)
    expect(s.calls).toEqual([true])
  })

  it('키보드가 없으면(줄지 않았거나 조금만 줄면) 숨기지 않는다', () => {
    const { s, watch } = env()
    s.active = textarea
    s.h = 740 - KEYBOARD_MIN_PX
    expect(watch.update()).toBe(false)
    s.active = { tagName: 'INPUT', type: 'checkbox' }
    s.h = 400
    expect(watch.update()).toBe(false)
    expect(s.calls).toEqual([])
  })

  it('포커스가 빠지거나 키보드만 내려도 바로 되돌린다', () => {
    const { s, watch } = env()
    s.active = textarea
    s.h = 410
    watch.update()
    s.h = 740 // 뒤로가기로 키보드만 닫음 (포커스는 그대로)
    expect(watch.update()).toBe(false)
    s.h = 410
    expect(watch.update()).toBe(true)
    s.active = null // 바깥을 눌러 포커스가 빠짐
    expect(watch.update()).toBe(false)
    expect(s.calls).toEqual([true, false, true, false])
  })

  it('숨길 줄 안의 칸(생성 줄의 장수)을 치는 동안은 숨기지 않는다 — 치던 칸이 사라지지 않게', () => {
    const { s, watch } = env()
    s.active = { tagName: 'INPUT', type: 'text', closest: (sel: string) => (sel === '.typing-hide' ? {} : null) }
    s.h = 410
    expect(watch.update()).toBe(false)
    s.active = { tagName: 'TEXTAREA', closest: () => null }
    expect(watch.update()).toBe(true)
  })

  it('화면을 돌리면 기준 높이를 새로 잡는다', () => {
    const { s, watch } = env(740, 360)
    s.active = textarea
    s.w = 740
    s.h = 360
    expect(watch.update()).toBe(false)
    s.h = 360 - 200
    expect(watch.update()).toBe(true)
  })
})

describe('자동완성 줄이 사라진 직후 연 시트 아래의 검은 띠', () => {
  function fakeDoc(suggesting: boolean, bar: boolean) {
    const classes = new Set(suggesting ? ['suggesting'] : [])
    return {
      classes,
      doc: {
        body: { classList: { contains: (c: string) => classes.has(c), remove: (c: string) => void classes.delete(c) } },
        querySelector: (sel: string) => (bar && sel.includes('태그 자동완성') ? {} : null)
      } as unknown as Pick<Document, 'body' | 'querySelector'>
    }
  }

  it('줄은 이미 없는데 suggesting 이 남아 있으면 시트를 열 때 바로 거둔다', () => {
    const f = fakeDoc(true, false)
    expect(settleSuggestOffset(f.doc)).toBe(true)
    expect(f.classes.has('suggesting')).toBe(false)
  })

  it('줄이 떠 있으면(시트 안에서 입력 중) 그대로 둔다 — 저장 단추가 줄에 가리지 않게', () => {
    const f = fakeDoc(true, true)
    expect(settleSuggestOffset(f.doc)).toBe(false)
    expect(f.classes.has('suggesting')).toBe(true)
    expect(settleSuggestOffset(fakeDoc(false, false).doc)).toBe(false)
  })

  it('index.css: 띠 규칙과 typing 규칙이 있다 (:has 규칙은 따로 — 모르는 웹뷰에서 함께 버려지지 않게)', () => {
    const css = readFileSync(join(__dirname, '../src/index.css'), 'utf8')
    expect(css).toMatch(/body\.suggesting \.sheet-overlay \{\s*bottom: 48px;/)
    expect(css).toMatch(/body\.typing \.typing-hide \{\s*display: none;/)
    expect(css).not.toMatch(/\.typing-hide,\s*body\.typing div:has/)
  })
})

describe('저장 안 한 씬·조각을 닫을 때 묻기', () => {
  const all = (): boolean => true
  const scene = {
    id: 3,
    name: '해변',
    folderId: null,
    prompt: 'beach',
    negative: '',
    size: { width: 832, height: 1216 },
    cast: [1, 2],
    castCenters: { 1: { x: 0.3, y: 0.5 } }
  }
  const draft = (over: Partial<SceneDraft> = {}): SceneDraft => ({
    name: scene.name,
    folderId: scene.folderId,
    prompt: scene.prompt,
    negative: scene.negative,
    size: scene.size,
    cast: scene.cast,
    castCenters: scene.castCenters,
    ...over
  })

  it('그대로면 묻지 않는다 (새 씬을 열자마자 닫아도)', () => {
    expect(sceneDraftDirty(scene, draft(), all)).toBe(false)
    expect(sceneDraftDirty({ folderId: 4 }, { name: '', folderId: 4, prompt: '', negative: '', size: null, cast: undefined, castCenters: {} }, all)).toBe(false)
  })

  it('이름·프롬프트·네거티브·묶음·해상도·출연·위치 중 하나라도 바뀌면 묻는다', () => {
    expect(sceneDraftDirty(scene, draft({ name: '해변 석양' }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ prompt: 'beach, sunset' }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ negative: 'rain' }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ folderId: 9 }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ size: null }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ size: { width: 1216, height: 832 } }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ cast: undefined }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ cast: [2, 1] }), all)).toBe(true)
    expect(sceneDraftDirty(scene, draft({ castCenters: { 1: { x: 0.7, y: 0.5 } } }), all)).toBe(true)
  })

  it('라이브러리에서 지워진 캐릭터가 빠진 것만으로는 바뀐 것으로 보지 않는다', () => {
    const exists = (id: number): boolean => id !== 2
    expect(sceneDraftDirty(scene, draft({ cast: [1] }), exists)).toBe(false)
  })

  it('조각: 이름·폴더·선택지가 바뀌면 묻는다', () => {
    const f = { id: 1, name: '머리색', folderId: null, content: 'black hair\nblonde hair' }
    expect(fragmentDraftDirty(f, { name: '머리색', folderId: null, content: f.content })).toBe(false)
    expect(fragmentDraftDirty({ folderId: null }, { name: '', folderId: null, content: '' })).toBe(false)
    expect(fragmentDraftDirty(f, { name: '머리', folderId: null, content: f.content })).toBe(true)
    expect(fragmentDraftDirty(f, { name: '머리색', folderId: 2, content: f.content })).toBe(true)
    expect(fragmentDraftDirty(f, { name: '머리색', folderId: null, content: 'red hair' })).toBe(true)
  })
})

describe('생성 서비스: Android 15 의 dataSync 시간 한도', () => {
  const MAIN = join(__dirname, '../android/app/src/main')
  const service = readFileSync(join(MAIN, 'java/io/github/harp1455/naip/GenerationService.java'), 'utf8')
  const plugin = readFileSync(join(MAIN, 'java/io/github/harp1455/naip/NaipNativePlugin.java'), 'utf8')
  const manifest = readFileSync(join(MAIN, 'AndroidManifest.xml'), 'utf8')
  const onTimeout = service.slice(service.indexOf('public void onTimeout('), service.indexOf('public void onDestroy('))

  it('onTimeout(int, int)에서 바로 멈추고 알림을 남긴다', () => {
    expect(service).toMatch(/@Override\s+public void onTimeout\(int startId, int fgsType\)/)
    expect(onTimeout).toContain('stopSelf()')
    expect(onTimeout).toContain('stopForeground(STOP_FOREGROUND_REMOVE)')
    expect(onTimeout).toContain('releaseWakeLock()')
    expect(onTimeout).toContain('TIMEOUT_TEXT')
    expect(service).toContain('백그라운드 시간 한도로 멈췄습니다 — 앱을 열면 이어서 할 수 있어요')
  })

  it('저장된 대기열을 지우는 "중지"를 보내지 않고, 뒤이은 진행 소식이 진행 알림을 다시 띄우지 않게 한다', () => {
    expect(onTimeout).not.toContain('requestStop')
    expect(onTimeout).toContain('NaipNativePlugin.jobTimedOut()')
    expect(plugin).toMatch(/static void jobTimedOut\(\)[\s\S]*?plugin\.jobRunning = false/)
    expect(plugin).toMatch(/private volatile boolean jobRunning/)
  })

  it('한도를 피하는 꾀를 쓰지 않는다 (서비스 종류는 dataSync 그대로)', () => {
    expect(manifest).toMatch(/foregroundServiceType="dataSync"/)
    expect(manifest).not.toContain('specialUse')
    expect(service).toContain('FOREGROUND_SERVICE_TYPE_DATA_SYNC')
    expect(service).not.toMatch(/SPECIAL_USE|startForegroundService/)
  })

  it('wake lock 은 진행 소식마다 다시 잡고, 소식이 끊기면 저절로 풀린다 (6시간 한 번이 아니라)', () => {
    expect(service).not.toContain('6L * 60 * 60 * 1000')
    expect(service).toMatch(/WAKE_LOCK_WINDOW_MS = 30L \* 60 \* 1000/)
    expect(plugin).toMatch(/updateJob[\s\S]*?if \(jobRunning\) GenerationService\.refreshWakeLock\(\)/)
  })
})

describe('마지막 백업 날짜 (이 기기, 백업에 넣지 않음)', () => {
  const now = new Date(2026, 10, 28, 15, 0)
  beforeEach(() => {
    mem.failWrites = false
    mem.clear()
    resetLastBackupCache()
  })

  it('한 번도 안 했으면 "아직 백업하지 않았습니다"', () => {
    expect(lastBackupText(readLastBackup(), now)).toBe('아직 백업하지 않았습니다')
  })

  it('"마지막 백업: 11월 20일 (8일 전)" — 오늘·어제·다른 해', () => {
    expect(lastBackupText({ at: new Date(2026, 10, 20, 23, 50).toISOString() }, now)).toBe('마지막 백업: 11월 20일 (8일 전)')
    expect(lastBackupText({ at: new Date(2026, 10, 28, 0, 5).toISOString() }, now)).toBe('마지막 백업: 11월 28일 (오늘)')
    expect(lastBackupText({ at: new Date(2026, 10, 27, 23, 59).toISOString() }, now)).toBe('마지막 백업: 11월 27일 (어제)')
    expect(lastBackupText({ at: new Date(2025, 11, 31, 12).toISOString() }, now)).toBe('마지막 백업: 2025년 12월 31일 (332일 전)')
    // 시계가 틀려 미래면 오늘로
    expect(daysSince(new Date(2026, 11, 2).toISOString(), now)).toBe(0)
  })

  it('백업을 마치면 기록하고, 다시 읽어도 같다', () => {
    recordBackup('2026-11-20T10:00:00.000Z', 'full')
    expect(JSON.parse(mem.getItem(LAST_BACKUP_KEY)!)).toEqual({ at: '2026-11-20T10:00:00.000Z', mode: 'full' })
    resetLastBackupCache()
    expect(readLastBackup()).toEqual({ at: '2026-11-20T10:00:00.000Z', mode: 'full' })
  })

  it('깨진 기록은 버리고 읽힌다 (앱이 멈추지 않게)', () => {
    expect(parseLastBackup('{oops')).toEqual({})
    expect(parseLastBackup('[1,2]')).toEqual({})
    expect(parseLastBackup(JSON.stringify({ at: 'not a date', mode: 'weird', snoozeUntil: 5 }))).toEqual({})
    expect(parseLastBackup(JSON.stringify({ at: '2026-11-20T10:00:00.000Z', mode: 'light' }))).toEqual({ at: '2026-11-20T10:00:00.000Z', mode: 'light' })
  })

  it('저장이 막혀도 이번 실행 동안은 맞게 보인다', () => {
    mem.failWrites = true
    recordBackup(now, 'light')
    expect(readLastBackup().at).toBe(now.toISOString())
  })

  it('알림 카드: 14일이 넘었거나 안 했고, 히스토리 50장 초과나 프로젝트가 있을 때만', () => {
    const old = { at: new Date(2026, 10, 28 - BACKUP_REMIND_DAYS - 1).toISOString() }
    const fresh = { at: new Date(2026, 10, 28 - BACKUP_REMIND_DAYS).toISOString() }
    expect(needsBackupReminder({}, { historyCount: 51, projectCount: 0 }, now)).toBe(true)
    expect(needsBackupReminder({}, { historyCount: 0, projectCount: 1 }, now)).toBe(true)
    expect(needsBackupReminder({}, { historyCount: 50, projectCount: 0 }, now)).toBe(false)
    expect(needsBackupReminder(old, { historyCount: 51, projectCount: 0 }, now)).toBe(true)
    expect(needsBackupReminder(fresh, { historyCount: 500, projectCount: 3 }, now)).toBe(false)
  })

  it('"나중에"는 14일 동안 숨기고, 새로 백업하면 미룬 것도 지운다', () => {
    const data = { historyCount: 120, projectCount: 0 }
    snoozeBackupReminder(now)
    expect(needsBackupReminder(readLastBackup(), data, now)).toBe(false)
    expect(needsBackupReminder(readLastBackup(), data, new Date(2026, 11, 13, 16))).toBe(true)
    recordBackup(now, 'light')
    expect(readLastBackup().snoozeUntil).toBeUndefined()
  })

  it('백업 파일에 들어가지 않고, 복원해도 바뀌지 않는다', async () => {
    recordBackup('2026-11-20T10:00:00.000Z', 'full')
    const data = collectStoreData()
    expect(JSON.stringify(data)).not.toContain('2026-11-20T10:00:00.000Z')
    expect(JSON.stringify(data)).not.toContain(LAST_BACKUP_KEY)
    const sink = memorySink()
    await writeNaipBackup(data, sink, { mode: 'light', appVersion: '0.14.0', createdAt: '2026-11-28T00:00:00.000Z' })
    const reader = await openNaipBackup(bytesSource(sink.bytes()))
    const incoming = normalizeBackupData((await reader.readData()).data)
    applyRestorePlan(planRestore(collectStoreData(), incoming, { mode: 'overwrite' }))
    resetLastBackupCache()
    expect(readLastBackup()).toEqual({ at: '2026-11-20T10:00:00.000Z', mode: 'full' })
  })
})
