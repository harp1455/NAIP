/// <reference types="node" />
/**
 * 첫 화면 번들 — 프로젝트·설정 탭, 크게 보기, JSZip은 앱을 열 때 읽지 않고 따로 읽는다.
 * 따로 읽는 화면은 미리 읽어 둔 뒤에는 기다림 없이 바로 그리고, JSZip은 요청을 보내기 전에 읽는다.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { lazyView, preloadWhenIdle } from '../src/lib/lazyView'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

/** 값으로 쓰는 정적 import·export … from (타입만 가져오는 것과 import()는 빼고) */
function staticImports(file: string): string[] {
  const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const out: string[] = []
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st)) {
      const c = st.importClause
      if (c?.isTypeOnly) continue
      const named = c?.namedBindings
      if (c && !c.name && named && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly)) continue
      out.push((st.moduleSpecifier as ts.StringLiteral).text)
    } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && !st.isTypeOnly) {
      out.push((st.moduleSpecifier as ts.StringLiteral).text)
    }
  }
  return out
}

function resolveLocal(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec.replace(/\?.*$/, ''))
  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const p = base + ext
    if (existsSync(p) && statSync(p).isFile()) return p
  }
  return null
}

/** 앱을 열 때 읽는 것 — main.tsx에서 정적 import로 닿는 src 파일과 패키지 */
function startup(): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>()
  const packages = new Set<string>()
  const stack = [join(ROOT, 'src/main.tsx')]
  while (stack.length) {
    const f = stack.pop()!
    if (files.has(f)) continue
    files.add(f)
    if (!/\.tsx?$/.test(f)) continue
    for (const spec of staticImports(f)) {
      if (spec.startsWith('.')) {
        const r = resolveLocal(f, spec)
        if (r) stack.push(r)
      } else packages.add(spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0])
    }
  }
  return { files, packages }
}

describe('첫 화면 번들', () => {
  const { files, packages } = startup()
  const rel = [...files].map((f) => relative(ROOT, f).replaceAll('\\', '/'))

  it('프로젝트·설정 탭과 크게 보기 화면은 앱을 열 때 읽지 않는다', () => {
    expect(rel).toContain('src/App.tsx')
    expect(rel).toContain('src/components/PromptPanel.tsx')
    // 프로젝트 화면 가운데 히스토리의 "프로젝트에 넣기" 창만 첫 화면에 있다
    expect(rel.filter((f) => f.startsWith('src/components/project/'))).toEqual(['src/components/project/AddToProjectSheet.tsx'])
    expect(rel).not.toContain('src/components/SettingsPane.tsx')
    expect(rel).not.toContain('src/components/ImageViewer.tsx')
    expect(rel).not.toContain('src/components/remote/R2Target.tsx')
    expect(rel).not.toContain('src/components/BackupSheet.tsx')
  })

  it('내보내기 진행 스토어는 첫 화면에 있다 (화면 켜 두기·작업 멈추기 확인이 본다)', () => {
    expect(rel).toContain('src/project/export-run.ts')
    expect(rel).toContain('src/lib/workAwake.ts')
  })

  it('JSZip은 zip 응답을 받을 때 읽는다', () => {
    expect(packages.has('react')).toBe(true)
    expect(packages.has('jszip')).toBe(false)
  })
})

describe('따로 읽는 화면 (lazyView)', () => {
  const Hello = (p: { name: string }) => createElement('p', null, `안녕 ${p.name}`)

  it('미리 읽은 뒤에는 기다림 없이 바로 그린다', async () => {
    const load = vi.fn(async () => Hello)
    const View = lazyView(load)
    expect(load).not.toHaveBeenCalled()
    // 읽기 전에는 빈 자리 (여는 쪽이 읽기 시작한다)
    expect(renderToString(createElement(View, { name: '나연' }))).toBe('')
    await View.preload()
    await View.preload()
    expect(load).toHaveBeenCalledTimes(1)
    expect(renderToString(createElement(View, { name: '나연' }))).toBe('<p>안녕 나연</p>')
  })

  it('못 읽었으면 다음에 다시 읽는다', async () => {
    const load = vi.fn<() => Promise<typeof Hello>>().mockRejectedValueOnce(new Error('없음')).mockResolvedValue(Hello)
    const View = lazyView(load)
    await expect(View.preload()).rejects.toThrow('없음')
    await View.preload()
    expect(load).toHaveBeenCalledTimes(2)
    expect(renderToString(createElement(View, { name: '나연' }))).toBe('<p>안녕 나연</p>')
  })

  it('앱을 열고 잠시 뒤 한가할 때 미리 읽고, 그만두면 읽지 않는다', () => {
    vi.useFakeTimers()
    try {
      const a = { preload: vi.fn(async () => {}) }
      const b = { preload: vi.fn(async () => Promise.reject(new Error('없음'))) }
      preloadWhenIdle([a, b])
      const stop = preloadWhenIdle([a])
      stop()
      vi.advanceTimersByTime(1499)
      expect(a.preload).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(a.preload).toHaveBeenCalledTimes(1)
      expect(b.preload).toHaveBeenCalledTimes(1)
      // 한가할 때를 알려 주는 브라우저에서는 그때까지 기다린다
      const idle: (() => void)[] = []
      vi.stubGlobal('requestIdleCallback', (f: () => void) => idle.push(f))
      vi.stubGlobal('cancelIdleCallback', () => {})
      preloadWhenIdle([b])
      vi.advanceTimersByTime(1500)
      expect(b.preload).toHaveBeenCalledTimes(1)
      idle.forEach((f) => f())
      expect(b.preload).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })
})

describe('JSZip 따로 읽기', () => {
  afterEach(() => {
    vi.doUnmock('jszip')
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('JSZip을 읽지 못하면 요청을 보내지 않는다 (과금된 뒤 풀지 못하는 일이 없게)', async () => {
    vi.resetModules()
    vi.doMock('jszip', () => {
      throw new Error('조각을 읽지 못함')
    })
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const client = await import('../src/nai/client')
    const { withParamDefaults } = await import('../src/stores/prompt')
    const req = { ...withParamDefaults({}), prompt: 'a', negativePrompt: '', seed: 1, characterPrompts: [], useCoords: false } as never
    await expect(client.generateImage('t', req)).rejects.toThrow()
    await expect(client.upscaleImage('t', new Blob([new Uint8Array([1])]))).rejects.toThrow()
    await expect(client.augmentImage('t', { method: 'lineart', imageBase64: 'AA', width: 8, height: 8 })).rejects.toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })
})
