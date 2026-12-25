/// <reference types="node" />
/**
 * 밖으로 내보내는 그림의 출력 규칙(lib/output.ts) — 갤러리 자동 저장·저장 창·바로 저장·공유·프로젝트 내보내기·정리 내보내기·R2가
 * 모두 같은 규칙으로 형식을 정하고 바이트를 만든다. 경로마다 메타데이터 지우기·변환을 따로 정하면 한 곳을 빠뜨린 경로로만
 * 프롬프트가 든 원본이 나간다 (예전에 자동 저장·정리 내보내기가 그랬다). 이름 정리도 한 규칙(lib/names.ts)을 쓴다.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => ({ stripped: [] as Blob[], converted: [] as { blob: Blob; format: string }[], fallback: false }))
vi.mock('../src/lib/strip', () => ({
  STRIP_CONCURRENCY: 1,
  stripMetadata: vi.fn(async (b: Blob) => {
    calls.stripped.push(b)
    return new Blob(['clean'], { type: 'image/png' })
  })
}))
vi.mock('../src/project/convert', async (orig) => {
  const real = await orig<typeof import('../src/project/convert')>()
  return {
    ...real,
    convertInWorker: vi.fn(async (blob: Blob, opts: { format: 'png' | 'jpeg' | 'webp' }) => {
      calls.converted.push({ blob, format: opts.format })
      // 기기가 WebP를 못 만들면 PNG로 (convert.ts와 같게)
      const format = calls.fallback ? 'png' : opts.format
      return { blob: new Blob(['conv'], { type: real.FORMAT_MIME[format] }), format, width: 1, height: 1, bytes: 4, scale: 1, encodes: 1, reachedTarget: null, warnings: ['w'] }
    })
  }
})

import { keepsOriginal, outputFormat, outputRule, prepareOutput, withExt } from '../src/lib/output'
import { cleanExportSegment, cleanFileName } from '../src/lib/native'
import { cleanNamePart } from '../src/lib/names'
import { sanitizeName } from '../src/project/template'
import { BLANK_PRESET } from '../src/project/presets'

const webp = { ...BLANK_PRESET, format: 'webp' as const }

beforeEach(() => {
  calls.stripped.length = 0
  calls.converted.length = 0
  calls.fallback = false
})

describe('출력 규칙', () => {
  it('변환 프리셋이 있으면 메타데이터 지우기는 따로 하지 않는다 (변환이 다시 인코딩한다)', () => {
    expect(outputRule(webp, true)).toEqual({ convert: webp, strip: false })
    expect(outputRule(null, true)).toEqual({ convert: null, strip: true })
    expect(outputRule(null, undefined)).toEqual({ convert: null, strip: false })
    expect(keepsOriginal(outputRule(null, false))).toBe(true)
    expect(keepsOriginal(outputRule(null, true))).toBe(false)
    expect(keepsOriginal(outputRule(webp, false))).toBe(false)
  })

  it('형식: 프리셋 형식, 지우기면 PNG, 원본이면 원본 형식 (모르는 형식은 PNG)', () => {
    expect(outputFormat(outputRule(webp, true), 'image/png')).toEqual({ mime: 'image/webp', ext: 'webp' })
    expect(outputFormat(outputRule(null, true), 'image/webp')).toEqual({ mime: 'image/png', ext: 'png' })
    expect(outputFormat(outputRule(null, false), 'image/webp')).toEqual({ mime: 'image/webp', ext: 'webp' })
    expect(outputFormat(outputRule(null, false), 'image/jpeg')).toEqual({ mime: 'image/jpeg', ext: 'jpg' })
    expect(outputFormat(outputRule(null, false), 'image/gif')).toEqual({ mime: 'image/png', ext: 'png' })
  })

  it('prepareOutput: 변환은 실제로 만든 형식으로, 지우기는 지운 PNG로, 원본은 그 바이트 그대로', async () => {
    const original = new Blob(['orig'], { type: 'image/png' })
    const conv = await prepareOutput(original, 'image/png', outputRule(webp, true))
    expect(calls.stripped).toHaveLength(0)
    expect(conv).toMatchObject({ mime: 'image/webp', ext: 'webp' })
    expect(conv.converted?.warnings).toEqual(['w'])
    calls.fallback = true
    expect(await prepareOutput(original, 'image/png', outputRule(webp, false))).toMatchObject({ mime: 'image/png', ext: 'png' })

    const clean = await prepareOutput(new Blob(['w'], { type: 'image/webp' }), 'image/webp', outputRule(null, true))
    expect(clean).toMatchObject({ mime: 'image/png', ext: 'png' })
    expect(await clean.blob.text()).toBe('clean')
    expect(clean.converted).toBeUndefined()

    const same = await prepareOutput(original, 'image/png', outputRule(null, false))
    expect(same.blob).toBe(original)
    expect(same).toMatchObject({ mime: 'image/png', ext: 'png' })
    expect(calls.converted).toHaveLength(2)
    expect(calls.stripped).toHaveLength(1)
  })

  it('확장자 바꾸기', () => {
    expect(withExt('NAIP_1_2.webp', 'png')).toBe('NAIP_1_2.png')
    expect(withExt('a.b.c', 'jpg')).toBe('a.b.jpg')
    expect(withExt('이름', 'png')).toBe('이름.png')
  })
})

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

describe('내보내는 길이 출력 규칙을 따로 정하지 않는다', () => {
  it('메타데이터 지우기·변환은 lib/output.ts만 부른다 (그 모듈·워커는 빼고)', () => {
    const own = new Set(['src/lib/output.ts', 'src/lib/strip.ts', 'src/project/convert.ts', 'src/project/convert.worker.ts'])
    const found: string[] = []
    for (const f of walk(join(ROOT, 'src'))) {
      const rel = relative(ROOT, f).replace(/\\/g, '/')
      if (own.has(rel)) continue
      const text = readFileSync(f, 'utf8')
      if (/\b(stripMetadata|convertInWorker|convertImage|convertBatch)\s*\(/.test(text)) found.push(rel)
    }
    expect(found).toEqual([])
  })

  it('쓸 수 없는 문자 목록은 lib/names.ts 하나에만 있다', () => {
    const found: string[] = []
    for (const f of walk(join(ROOT, 'src'))) {
      const rel = relative(ROOT, f).replace(/\\/g, '/')
      if (rel === 'src/lib/names.ts') continue
      if (readFileSync(f, 'utf8').includes('[\\\\/:*?"<>|')) found.push(rel)
    }
    expect(found).toEqual([])
  })
})

describe('이름 정리는 한 규칙', () => {
  const names = ['유나: 웃음/기쁨?', '  ..숨김.  ', 'tab\there', '도윤_' + '💪'.repeat(45), '가'.repeat(100), 'a'.repeat(250), '...']

  it('갤러리 저장·내보내기·이름 규칙이 같은 글자 정리와 바이트 한도를 쓴다 (이모지를 쪼개지 않는다)', () => {
    for (const n of names) {
      expect(cleanFileName(n)).toBe(cleanNamePart(n, 200, 80))
      expect(cleanExportSegment(n)).toBe(cleanNamePart(n))
      // 이름 규칙은 공백 줄이기·예약 이름 등을 더할 뿐 — 그런 것이 없는 이름은 내보내기와 같다
      if (!/\s{2}|\t/.test(n)) expect(sanitizeName(n, { maxLength: 1000 })).toBe(cleanExportSegment(n))
    }
    const emoji = cleanFileName('도윤_' + '💪'.repeat(45))
    expect(emoji.endsWith('💪')).toBe(true)
    expect(Buffer.from(emoji, 'utf8').includes(Buffer.from([0xef, 0xbf, 0xbd]))).toBe(false)
  })
})
