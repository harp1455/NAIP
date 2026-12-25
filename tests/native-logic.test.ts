/// <reference types="node" />
/**
 * 네이티브 플러그인의 순수 로직(NativeLogic.java)을 데스크톱 JVM에서 돌린다 — 내보내기 이름 정리가 JS와 같은지,
 * SQL 문장 종류(바뀐 행 수를 세는지), 응답 본문 한도와 잘림 표시. 플러그인 자체(MediaStore·SQLite·HTTP)는 기기에서만 돈다.
 * JDK가 없는 곳에서는 Java 쪽을 건너뛴다 (CI는 APK를 빌드하려고 JDK를 설치한 뒤 테스트를 돌린다).
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cleanExportFileName, cleanExportSegment, cleanFolderPath } from '../src/lib/native'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const JAVA = join(ROOT, 'android/app/src/main/java/io/github/harp1455/naip')
const SOURCES = [join(JAVA, 'NativeLogic.java'), join(ROOT, 'tests/java/NativeLogicCheck.java')]
const hasJdk = spawnSync('javac', ['-version'], { stdio: 'ignore' }).status === 0
let out = ''

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64')
const unb64 = (s: string): string => Buffer.from(s, 'base64').toString('utf8')

function java(cmd: string, lines: string[] = []): { code: number; stdout: string } {
  const r = spawnSync('java', ['-cp', out, 'io.github.harp1455.naip.NativeLogicCheck', cmd], {
    input: lines.map(b64).join('\n') + '\n',
    encoding: 'utf8'
  })
  return { code: r.status ?? -1, stdout: r.stdout }
}

/** JS와 Java가 같게 정리해야 하는 이름들 — 금지 문자·제어 문자, 앞뒤 점·공백(NBSP·전각 공백), 긴 한글·이모지, 확장자 */
const NAMES = [
  '유나_웃음.png',
  'a/b\\c:d*e?f"g<h>i|j.png',
  'tab\tnew\nline\u0001.png',
  '  ..숨김.png. ',
  '\u00a0앞뒤 NBSP\u00a0',
  '\u3000전각 공백\u3000.webp',
  '\ufeffBOM.png',
  '.png',
  '...',
  '',
  'name.verylongext',
  'archive.tar.gz',
  '가'.repeat(100) + '.png',
  '가'.repeat(66) + 'ab.png',
  '😀'.repeat(60) + '.webp',
  'a'.repeat(250),
  '🙂'.repeat(49) + 'x' + '🙂'.repeat(10),
  'P/민지/../x/./y',
  '/앞/뒤/',
  'folder name /  sub . /file.png'
]

describe('이름 한도 상수', () => {
  it('JS EXPORT_NAME_BYTES와 Java NAME_BYTES가 같다', () => {
    const js = /const EXPORT_NAME_BYTES = (\d+)/.exec(readFileSync(join(ROOT, 'src/lib/native.ts'), 'utf8'))?.[1]
    const jv = /static final int NAME_BYTES = (\d+);/.exec(readFileSync(join(JAVA, 'NativeLogic.java'), 'utf8'))?.[1]
    expect(js).toBeDefined()
    expect(jv).toBe(js)
  })

  it('플러그인은 이름 정리를 NativeLogic에 맡긴다 (따로 고친 사본이 남지 않게)', () => {
    const plugin = readFileSync(join(JAVA, 'NaipNativePlugin.java'), 'utf8')
    expect(plugin).toMatch(/return NativeLogic\.cleanSegment\(name\);/)
    expect(plugin).toMatch(/return NativeLogic\.cleanFileSegment\(name\);/)
    expect(plugin).toMatch(/return NativeLogic\.cleanPath\(path\);/)
    expect(plugin).not.toMatch(/Pattern\.compile\("\[\\\\\\\\\/:/)
    expect(plugin).toMatch(/NativeLogic\.readCapped\(src, MAX_RESPONSE_BYTES\)/)
    expect(plugin).toMatch(/if \(truncated\) result\.put\("truncated", true\);/)
    const storage = readFileSync(join(JAVA, 'NaipStoragePlugin.java'), 'utf8')
    expect(storage).toMatch(/if \(NativeLogic\.changesRows\(sql\)\)/)
  })
})

describe.skipIf(!hasJdk)('NativeLogic on a desktop JVM', () => {
  beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), 'naip-logic-'))
    const r = spawnSync('javac', ['-encoding', 'UTF-8', '-d', out, ...SOURCES], { encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`javac failed:\n${r.stdout}${r.stderr}`)
  }, 120_000)
  afterAll(() => {
    if (out) rmSync(out, { recursive: true, force: true })
  })

  it('내보내기 이름 정리가 JS(cleanExportSegment·cleanExportFileName·cleanFolderPath)와 글자 하나까지 같다', () => {
    const r = java('names', NAMES)
    expect(r.code).toBe(0)
    const rows = r.stdout.replace(/\n$/, '').split('\n')
    expect(rows).toHaveLength(NAMES.length)
    rows.forEach((row, i) => {
      const [seg, file, path] = row.split(' ').map(unb64)
      const name = NAMES[i]
      expect({ name, seg, file, path }).toEqual({
        name,
        seg: cleanExportSegment(name),
        file: cleanExportFileName(name),
        path: cleanFolderPath(name)
      })
    })
  })

  it('긴 이름은 UTF-8 200바이트 안에서 글자를 쪼개지 않고 자르고, 확장자는 남긴다', () => {
    const [, file] = java('names', ['가'.repeat(100) + '.png']).stdout.trim().split(' ').map(unb64)
    expect(file).toBe('가'.repeat(66) + '.png')
    expect(Buffer.byteLength(file.replace(/\.png$/, ''))).toBeLessThanOrEqual(200)
  })

  it('SQL 종류: 앞의 공백·주석을 건너뛰고 INSERT·REPLACE·UPDATE·DELETE만 바뀐 행 수를 센다', () => {
    const sql = [
      'INSERT INTO t VALUES (1)',
      '  update t SET a = 1',
      '-- 주석\nDELETE FROM t',
      '/* 앞 주석 */ REPLACE INTO t VALUES (2)',
      'CREATE TABLE x (a)',
      'PRAGMA user_version = 2',
      'SELECT 1',
      '-- 주석만'
    ]
    expect(java('sql', sql).stdout.replace(/\n$/, '').split('\n')).toEqual([
      '1 INSERT',
      '1 UPDATE',
      '1 DELETE',
      '1 REPLACE',
      '0 CREATE',
      '0 PRAGMA',
      '0 SELECT',
      '0 '
    ])
  })

  it('응답 본문: 한도 안은 그대로, 넘으면 앞부분만 담고 잘렸다고 표시한다', () => {
    const r = java('capped')
    expect(r.stdout.trim()).toBe('')
    expect(r.code).toBe(0)
  })
})
