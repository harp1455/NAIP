/// <reference types="node" />
/**
 * 오픈소스 고지(scripts/third-party-notices.mjs): 앱에 들어가는 npm 패키지마다 라이선스 전문을 넣고,
 * 코드·자료 출처(NAIS3, T5 어휘, Qwen, 태그 데이터)를 적고, 개발용 패키지는 넣지 않는다.
 * 빌드가 이 파일을 dist에 넣고 설정 탭이 같은 이름으로 읽는지도 본다.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const read = (p: string): string => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

function notices(): string {
  const r = spawnSync(process.execPath, ['scripts/third-party-notices.mjs'], { cwd: ROOT, encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
  return r.stdout
}

describe('오픈소스 고지', () => {
  const text = notices()
  const pkg = JSON.parse(read('package.json')) as { dependencies: Record<string, string>; devDependencies: Record<string, string> }

  it('앱이 쓰는 패키지마다 라이선스 전문이 들어간다', () => {
    for (const name of Object.keys(pkg.dependencies)) expect(text).toContain(`---- ${name} `)
    expect(text).toMatch(/---- react \S+ — MIT ----\nMIT License\n\nCopyright \(c\) Meta Platforms/)
    expect(text).toMatch(/---- @huggingface\/tokenizers \S+ — Apache-2\.0 ----\n[\s\S]*?Apache License\s+Version 2\.0/)
    // 패키지에 딸린 것(jszip의 pako 등)도 넣고, 라이선스 파일이 없는 것은 README의 License 절로 채운다
    expect(text).toContain('---- pako ')
    expect(text).toMatch(/---- isarray \S+ — MIT ----\n\(MIT\)\n\nCopyright \(c\) 2013 Julian Gruber/)
    expect(text).not.toContain('라이선스 파일이 없습니다')
  })

  it('코드·자료 출처를 적는다', () => {
    for (const s of ['NAIS3 (© sunanakgo, GPL-3.0)', 'SDStudio (© sunho, MIT)', 'public/t5_vocab.json', 'public/qwen35', 'e621 db export', 'NAIA2.0', 'AndroidX'])
      expect(text).toContain(s)
  })

  it('개발용 패키지는 넣지 않는다', () => {
    for (const name of ['vitest', 'vite', 'typescript', 'eslint', 'playwright', '@vitejs/plugin-react']) {
      expect(pkg.devDependencies[name]).toBeDefined()
      expect(text).not.toContain(`---- ${name} `)
    }
  })

  it('빌드가 고지 파일을 넣고 설정 탭이 같은 이름으로 읽는다', () => {
    expect(read('vite.config.ts')).toMatch(/plugins: \[[^\]]*noticesPlugin\(\)/)
    expect(read('scripts/third-party-notices.mjs')).toContain("NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt'")
    expect(read('src/components/LicenseNotice.tsx')).toContain("fetch('./THIRD_PARTY_NOTICES.txt')")
    expect(read('src/components/SettingsPane.tsx')).toContain('<LicenseNotice />')
  })
})
