/**
 * 화면 스모크 — 실제 빌드(vite build → vite preview)를 Chromium의 휴대폰 화면(390×844, 터치)으로 열고
 * 주요 흐름을 손으로 하듯 눌러 본다. NovelAI·GitHub 응답은 page.route로 가짜를 주고, 그 밖의 바깥 요청은 모두 막는다
 * (실제 서버로는 한 번도 나가지 않는다).
 *
 *   npm run test:browser        # 이 스모크 + 변환 점검(convert.browser.cjs)
 *   node tests/smoke.browser.cjs
 *
 * 포트는 NAIP_BROWSER_PORT (기본 4178). Chromium은 `npx playwright install chromium`으로 한 번 받아 둔다.
 */
const { after, before, describe, it } = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')
const zlib = require('node:zlib')
const { chromium } = require('playwright')
const { encode } = require('@msgpack/msgpack')

const ROOT = path.resolve(__dirname, '..')
const PORT = Number(process.env.NAIP_BROWSER_PORT || 4178)
const URL_ = `http://localhost:${PORT}/`

/** w×h 단색 PNG */
function png(w, h) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // 8비트
  ihdr[9] = 2 // RGB
  const row = Buffer.alloc(1 + w * 3)
  for (let x = 0; x < w; x++) row.set([200, 120, 60], 1 + x * 3)
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** generate-image-stream 응답 한 토막: [4바이트 길이][msgpack] */
function frame(obj) {
  const m = Buffer.from(encode(obj))
  const len = Buffer.alloc(4)
  len.writeUInt32BE(m.length)
  return Buffer.concat([len, m])
}

const IMAGE = png(64, 96)
const CORS = { 'access-control-allow-origin': '*' }

let browser
let closeServer
let outDir

before(async () => {
  const vite = await import('vite')
  outDir = path.join(os.tmpdir(), `naip-smoke-${PORT}`)
  await vite.build({ root: ROOT, logLevel: 'error', build: { outDir, emptyOutDir: true } })
  const server = await vite.preview({ root: ROOT, build: { outDir }, preview: { port: PORT, strictPort: true }, logLevel: 'error' })
  closeServer = () => new Promise((resolve) => server.httpServer.close(resolve))
  browser = await chromium.launch()
})

after(async () => {
  await browser?.close()
  await closeServer?.()
  if (outDir) require('node:fs').rmSync(outDir, { recursive: true, force: true })
})

/**
 * 새 기기처럼 빈 저장소로 연다. 토큰은 개발 빌드의 비밀값 자리(localStorage)에 넣어 둔다.
 * stream: 생성 요청에 줄 응답 본문(기본은 미리보기 한 장 + 완성본). release: GitHub 최신 릴리스 응답
 * width: 화면 너비(기본 390). projects: 처음 열 때 넣어 둘 프로젝트 기록(naip-projects의 state)
 */
async function open({ stream, release, width = 390, projects } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, locale: 'ko-KR' })
  await ctx.addInitScript((projects) => {
    if (!localStorage.getItem('naip-dev-secret:naiToken')) localStorage.setItem('naip-dev-secret:naiToken', 'pst-smoke')
    if (projects && !localStorage.getItem('naip-projects')) localStorage.setItem('naip-projects', JSON.stringify({ state: projects, version: 1 }))
  }, projects)
  const page = await ctx.newPage()
  const seen = { generate: 0, outside: [], errors: [] }
  page.on('pageerror', (e) => seen.errors.push(e.message))
  await page.route(/^https?:\/\/(?!localhost[:/])/, async (route) => {
    const u = new URL(route.request().url())
    if (u.host === 'image.novelai.net' && u.pathname === '/user/subscription') {
      return route.fulfill({ headers: CORS, json: { tier: 3, trainingStepsLeft: { fixedTrainingStepsLeft: 5000, purchasedTrainingSteps: 0 } } })
    }
    if (u.host === 'image.novelai.net' && u.pathname === '/ai/generate-image-stream') {
      seen.generate++
      const body = stream ?? Buffer.concat([frame({ event_type: 'intermediate', step_ix: 0, image: IMAGE }), frame({ event_type: 'final', image: IMAGE })])
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/x-msgpack' }, body })
    }
    if (u.host === 'api.github.com' && u.pathname.endsWith('/releases/latest')) {
      return release ? route.fulfill({ headers: CORS, json: release }) : route.fulfill({ status: 404, headers: CORS, json: {} })
    }
    seen.outside.push(u.href)
    return route.abort()
  })
  await page.goto(URL_)
  await page.getByRole('button', { name: '생성', exact: true }).waitFor()
  return { ctx, page, seen }
}

const generateButton = (page) => page.getByRole('button', { name: '생성', exact: true })

/** 생성이 끝날 때까지 (중지 단추가 사라지고 생성 단추가 돌아옴) */
async function waitIdle(page) {
  await generateButton(page).waitFor({ timeout: 20000 })
  await page.waitForFunction(() => !document.querySelector('[aria-label^="중지"]'), null, { timeout: 20000 })
}

/** 움직이는 중(여닫는 애니메이션)이 아닐 때의 자리 */
async function stableBox(page, locator) {
  let prev = null
  for (let i = 0; i < 50; i++) {
    const box = await locator.boundingBox()
    if (box && prev && box.x === prev.x && box.y === prev.y && box.height === prev.height) return box
    prev = box
    await page.waitForTimeout(100)
  }
  throw new Error('자리가 멈추지 않음')
}

/** 손가락으로 끌기 (pointer 이벤트) */
async function drag(page, locator, dy) {
  const box = await stableBox(page, locator)
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + (dy * i) / 8)
  await page.mouse.up()
}

describe('화면 스모크', () => {
  it('오류 없이 열리고, 바깥 요청은 가짜 응답으로만 간다', async () => {
    const { ctx, page, seen } = await open()
    await page.getByRole('button', { name: '설정', exact: true }).last().click()
    await page.getByText('앱 업데이트').first().waitFor()
    // 설정 맨 아래의 오픈소스 고지는 빌드가 넣은 파일을 읽어 보여 준다
    await page.getByText('오픈소스 라이선스').click()
    await page.getByText(/---- react-dom [\d.]+ — MIT ----/).waitFor()
    assert.deepEqual(seen.errors, [])
    assert.deepEqual(seen.outside, [])
    await ctx.close()
  })

  it('프롬프트 탭에서 생성하면 탭은 그대로, 결과 줄을 끌어내려 크게 보고 밀어 올려 닫는다 (요청은 한 번)', async () => {
    const { ctx, page, seen } = await open()
    const fixed = page.getByRole('textbox').first()
    await fixed.fill('1girl, smile')
    await generateButton(page).click()
    const strip = page.getByTestId('result-strip')
    await strip.waitFor()
    await waitIdle(page)
    assert.equal(seen.generate, 1)
    // 프롬프트 화면에 머문다
    assert.equal(await fixed.inputValue(), '1girl, smile')
    await page.getByText('새 결과 1장').waitFor()
    await drag(page, strip, 400)
    const pull = page.getByTestId('result-pull')
    await pull.waitFor()
    await pull.locator('img').first().waitFor()
    const shot = await pull.locator('img').first().boundingBox()
    // 결과는 화면 폭에 가깝게 크게
    assert.ok(shot && shot.width > 300, `결과 그림 폭 ${shot?.width}`)
    await drag(page, page.getByRole('button', { name: '결과 닫고 프롬프트로' }), -500)
    await pull.waitFor({ state: 'detached' })
    assert.deepEqual(seen.errors, [])
    await ctx.close()
  })

  it('3장을 생성하면 요청을 정확히 세 번 보내고 히스토리에 세 장이 남는다', async () => {
    const { ctx, page, seen } = await open()
    await page.getByRole('textbox').first().fill('1girl')
    await page.getByRole('button', { name: '장수 늘리기' }).click()
    await page.getByRole('button', { name: '장수 늘리기' }).click()
    await generateButton(page).click()
    await page.getByText('새 결과 3장').waitFor({ timeout: 30000 })
    await waitIdle(page)
    assert.equal(seen.generate, 3)
    await page.getByRole('button', { name: '히스토리', exact: true }).last().click()
    await page.waitForFunction(() => document.querySelectorAll('main img, [role="grid"] img, img[src^="blob:"]').length >= 3, null, { timeout: 10000 })
    assert.deepEqual(seen.errors, [])
    await ctx.close()
  })

  it('응답이 온 뒤 끊긴 장은 다시 보내지 않는다 (이미 과금됐을 수 있음)', async () => {
    const { ctx, page, seen } = await open({ stream: frame({ event_type: 'intermediate', step_ix: 0, image: IMAGE }) })
    await page.getByRole('textbox').first().fill('1girl')
    await generateButton(page).click()
    await waitIdle(page)
    // 잠시 기다려도 다시 요청하지 않는다
    await page.waitForTimeout(3000)
    assert.equal(seen.generate, 1)
    await ctx.close()
  })

  it('캐릭터 패널을 열어 새 캐릭터의 고정 프롬프트를 적으면, 닫았다 다시 열어도 남아 있다', async () => {
    const { ctx, page, seen } = await open()
    await page.getByRole('button', { name: '캐릭터 패널 열기' }).click()
    await page.getByRole('button', { name: '새 캐릭터' }).click()
    const area = page.getByPlaceholder(/얼굴|체형|머리/).first()
    await area.fill('blue hair, red eyes')
    await page.getByRole('button', { name: '캐릭터 패널 닫기' }).click()
    await page.getByRole('button', { name: '캐릭터 패널 열기' }).click()
    assert.equal(await page.getByPlaceholder(/얼굴|체형|머리/).first().inputValue(), 'blue hair, red eyes')
    assert.deepEqual(seen.errors, [])
    await ctx.close()
  })

  it('앱 업데이트: 번호만 크고 버전이 낮은 릴리스는 경고만, 새 버전은 업데이트로 보인다', async () => {
    const asset = (v) => [{ name: `NAIP-${v}-b999999.apk`, size: 1048576, url: 'https://api.github.com/x', browser_download_url: 'https://github.com/x' }]
    const older = { tag_name: 'build-999999', name: 'NAIP 0.0.1 (build 999999)', body: '옛 브랜치', assets: asset('0.0.1') }
    const newer = { tag_name: 'build-999999', name: 'NAIP 99.0.0 (build 999999)', body: '## 99.0.0\n새 기능', assets: asset('99.0.0') }

    let s = await open({ release: older })
    await s.page.getByRole('button', { name: '설정', exact: true }).last().click()
    await s.page.getByRole('button', { name: '업데이트 확인' }).click()
    await s.page.getByText('옛 버전이라 업데이트로 띄우지 않습니다').waitFor()
    assert.equal(await s.page.getByText(/새 버전이 있습니다/).count(), 0)
    await s.ctx.close()

    s = await open({ release: newer })
    await s.page.getByText(/새 버전이 있습니다/).first().waitFor()
    await s.page.getByRole('button', { name: '설정', exact: true }).last().click()
    await s.page.getByRole('button', { name: /내려받아 설치/ }).waitFor()
    await s.ctx.close()
  })

  it('프롬프트 칸: 커서만 둔 태그에 강조·약화가 떠도 꺼 둔 수와 모두 켜기는 남고, ;) 는 통째로 강조한다', async () => {
    const { ctx, page, seen } = await open()
    const area = page.getByRole('textbox', { name: '가변 프롬프트', exact: true })
    const caret = (at) => area.evaluate((el, at) => el.setSelectionRange(at, at), at)
    await area.fill('1girl, /*smile*/, blue eyes')
    await caret(20)
    await page.getByRole('button', { name: '가변 프롬프트 강조' }).waitFor()
    const allOn = page.getByRole('button', { name: '가변 프롬프트 모두 켜기' })
    assert.equal(await allOn.innerText(), '1')
    // 한 줄에 다 들어간다 (가장 좁은 캐릭터 변형 칸도 같은 규칙 — 좁으면 강조·약화가 아이콘만)
    const bar = area.locator('xpath=ancestor::*[@data-field-box][1]/div[contains(@class, "border-t")]')
    assert.ok(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await allOn.tap()
    assert.equal(await area.inputValue(), '1girl, smile, blue eyes')
    assert.ok(await area.evaluate((el) => document.activeElement === el))
    await area.fill('1girl, ;), blush')
    await caret(8)
    await page.getByRole('button', { name: '가변 프롬프트 강조' }).tap()
    assert.equal(await area.inputValue(), '1girl, 1.1::;)::, blush')
    assert.deepEqual(seen.errors, [])
    await ctx.close()
  })

  it('360px 정리 선별: 수가 네 자리여도 "이름 빠짐" 칩은 칩 줄 끝의 흐림 밖에 다 보인다', async () => {
    // 1200장: 미선별 400 · 남김 600(그중 이름 빠짐 120) · 뺌 200
    const picks = Array.from({ length: 1200 }, (_, i) => {
      const mark = i < 400 ? 'unreviewed' : i < 1000 ? 'kept' : 'dropped'
      const named = mark === 'kept' && i >= 520
      return { id: i + 1, added: 1, source: 'history', mark, ...(named ? { character: '가', situation: '나' } : {}) }
    })
    const project = { id: 'smoke-sort', name: '정리', mode: 'sort', picks, createdAt: 1, updatedAt: 1 }
    const { ctx, page, seen } = await open({ width: 360, projects: { projects: [project], activeId: project.id, presets: [] } })
    await page.getByRole('button', { name: '프로젝트', exact: true }).last().click()
    const row = page.getByRole('group', { name: '보기', exact: true })
    const missing = row.getByRole('button', { name: '이름 빠짐 120', exact: true })
    await missing.waitFor()
    const r = await row.boundingBox()
    const m = await missing.boundingBox()
    // 칸이 넘치면 오른쪽 끝 28px를 흐린다 (scrollFade.ts SCROLL_FADE)
    assert.equal(await row.getAttribute('data-more'), '')
    assert.ok(m.x >= r.x && m.x + m.width <= r.x + r.width - 28, `이름 빠짐 칩 ${m.x}~${m.x + m.width}, 칩 줄 ${r.x}~${r.x + r.width}`)
    // 수가 있으면 다른 칩과 달리 빨갛게 (칩의 기본 색에 묻히지 않는다)
    const color = (l) => l.evaluate((el) => getComputedStyle(el).color)
    assert.notEqual(await color(missing), await color(row.getByRole('button', { name: '미선별 400', exact: true })))
    assert.deepEqual(seen.errors, [])
    await ctx.close()
  })
})
