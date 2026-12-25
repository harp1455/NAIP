// 오픈소스 고지(THIRD_PARTY_NOTICES.txt)를 만든다. 빌드 때 dist에 넣고(vite.config.ts), 설정 탭 맨 아래에서 연다.
// package-lock.json의 개발용이 아닌 패키지 전부(웹 번들·워커·APK에 들어가는 것)의 라이선스 파일과
// 코드·자료 출처를 한 파일로 모은다. node 내장 모듈만 쓴다.
//   node scripts/third-party-notices.mjs            표준 출력으로
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export const NOTICES_FILE = 'THIRD_PARTY_NOTICES.txt'

const LICENSE_FILE = /^(licen[cs]e|copying)([.-].*)?$/i

/** 앱에 들어가는 npm 패키지: lockfile에서 dev·devOptional 이 아닌 것 (이름순) */
export function appPackages(lock) {
  const out = []
  for (const [key, p] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith('node_modules/') || p.dev || p.devOptional || p.link) continue
    out.push({ name: key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length), path: key, version: p.version, license: p.license })
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.path.length - b.path.length))
}

/** 패키지 폴더의 라이선스 전문. 파일이 없으면 README의 License 절, 그것도 없으면 null */
export function licenseText(dir) {
  if (!existsSync(dir)) return null
  const files = readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort()
  if (files.length) return files.map((f) => readFileSync(join(dir, f), 'utf8').trim()).join('\n\n')
  const readme = readdirSync(dir).find((f) => /^readme(\.md)?$/i.test(f))
  if (!readme) return null
  const m = /^#+\s*licen[cs]e\s*\n([\s\S]*?)(?=\n#+\s|(?![\s\S]))/im.exec(readFileSync(join(dir, readme), 'utf8'))
  return m ? m[1].trim() : null
}

function androidLibraries(root) {
  const file = join(root, 'android', 'variables.gradle')
  const vars = existsSync(file) ? readFileSync(file, 'utf8') : ''
  const v = (name) => {
    const m = new RegExp(`${name}\\s*=\\s*'([^']+)'`).exec(vars)
    return m ? ` ${m[1]}` : ''
  }
  return [
    `AndroidX appcompat${v('androidxAppCompatVersion')}, coordinatorlayout${v('androidxCoordinatorLayoutVersion')}, core-splashscreen${v('coreSplashScreenVersion')} (© The Android Open Source Project, Apache-2.0)`,
    `Apache Cordova Android${v('cordovaAndroidVersion')} (Capacitor Android에 딸림, © The Apache Software Foundation, Apache-2.0)`
  ]
}

const SOURCES = [
  'NAIS3 (© sunanakgo, GPL-3.0) — 요청 조립·비용 계산·전처리 코드의 바탕. https://github.com/sunanakgo/NAIS3',
  'SDStudio (© sunho, MIT) — V5 레퍼런스 종류·크기 규칙 (src/nai/reference.ts)',
  'T5 토크나이저 어휘 (public/t5_vocab.json) — Google T5 SentencePiece 어휘 (Apache-2.0). NAIS3 resources/t5_tokenizer.json에서 어휘만 옮김',
  'Qwen 3.5 토크나이저 (public/qwen35) — Qwen/Qwen3.5-9B (© Alibaba Cloud, Apache-2.0). 같은 폴더의 LICENSE·NOTICE.md',
  '단부루 태그 (public/tags/danbooru.tsv) — NAIS3 resources/tags.json',
  'e621 태그 (public/tags/e621.tsv) — e621 db export (https://e621.net/db_exports)',
  '한국어 태그 키워드 (public/tags/*.tsv 넷째 칸) — NAIA2.0 (© DNT-LAB, GPL-3.0)'
]

/** 고지 전문 */
export function buildNotices(root) {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  const pkgs = appPackages(lock)
  const lines = [
    'NAIP 오픈소스 고지',
    '',
    'NAIP는 GPL-3.0으로 배포합니다. NovelAI와 무관한 비공식 개인용 클라이언트입니다.',
    '아래는 앱(웹 번들·APK)에 들어간 다른 사람의 코드·자료와 그 저작권·라이선스 고지입니다.',
    '',
    '== 코드·자료 출처 ==',
    ...SOURCES.map((s) => `- ${s}`),
    '',
    '== Android 라이브러리 ==',
    ...androidLibraries(root).map((s) => `- ${s}`),
    '  Apache-2.0 전문은 아래 @huggingface/tokenizers 항목과 같습니다.',
    '',
    `== npm 패키지 (${pkgs.length}개) ==`
  ]
  for (const p of pkgs) {
    lines.push('', `---- ${p.name} ${p.version ?? ''} — ${p.license ?? '라이선스 표시 없음'} ----`)
    lines.push(licenseText(join(root, p.path)) ?? `라이선스 파일이 없습니다. package.json의 license: ${p.license ?? '없음'}`)
  }
  return lines.join('\n') + '\n'
}

/** vite 플러그인: 빌드 결과에 고지 파일을 넣고, 개발 서버에서도 같은 주소로 준다 */
export function noticesPlugin() {
  let root = process.cwd()
  return {
    name: 'naip-third-party-notices',
    configResolved(config) {
      root = config.root
    },
    configureServer(server) {
      server.middlewares.use(`/${NOTICES_FILE}`, (_req, res) => {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(buildNotices(root))
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: NOTICES_FILE, source: buildNotices(root) })
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(buildNotices(process.cwd()))
}
