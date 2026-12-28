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
/** 내려받은 백업·ZIP을 두는 곳 */
let files

before(async () => {
  const vite = await import('vite')
  outDir = path.join(os.tmpdir(), `naip-smoke-${PORT}`)
  await vite.build({ root: ROOT, logLevel: 'error', build: { outDir, emptyOutDir: true } })
  const server = await vite.preview({ root: ROOT, build: { outDir }, preview: { port: PORT, strictPort: true }, logLevel: 'error' })
  closeServer = () => new Promise((resolve) => server.httpServer.close(resolve))
  browser = await chromium.launch()
  files = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'naip-smoke-files-'))
})

after(async () => {
  await browser?.close()
  await closeServer?.()
  if (outDir) require('node:fs').rmSync(outDir, { recursive: true, force: true })
  if (files) require('node:fs').rmSync(files, { recursive: true, force: true })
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

/** 누르면 브라우저 빌드가 내려받기로 내보내는 파일(백업·ZIP)을 받아 경로를 돌려준다 */
async function download(page, button, name) {
  const wait = page.waitForEvent('download')
  await button.click()
  const file = path.join(files, name)
  await (await wait).saveAs(file)
  return file
}

/** 저장(STORE)한 ZIP의 항목 이름 → 바이트 (중앙 디렉터리를 읽는다) */
function readStoredZip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  const out = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50)
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLen = buf.readUInt16LE(at + 28)
    const extra = buf.readUInt16LE(at + 30)
    const comment = buf.readUInt16LE(at + 32)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8')
    assert.equal(method, 0, `${name}: 저장(STORE)이 아님`)
    const data = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    out.set(name, buf.subarray(data, data + size))
    at += 46 + nameLen + extra + comment
  }
  return out
}

/** 설정 → 백업·복원 화면 */
async function openBackup(page) {
  await page.getByRole('button', { name: '설정', exact: true }).last().click()
  await page.getByRole('button', { name: '열기', exact: true }).click()
  await page.getByTestId('backup-restore').waitFor()
}

/** 복원 미리보기에서 덮어쓰기(이미 골라져 있으면 그대로)로 복원을 마친다 */
async function restoreOverwrite(page) {
  await page.getByRole('radio', { name: '덮어쓰기' }).click()
  await page.getByRole('button', { name: '다음 — 바뀌는 것 확인' }).click()
  await page.getByRole('button', { name: '복원 시작' }).click()
  await page.getByText('복원을 마쳤습니다').waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: '확인', exact: true }).last().click()
}

/** 백업·복원 화면을 닫고 프롬프트 탭으로 */
async function closeBackup(page) {
  await page.getByRole('button', { name: '닫기', exact: true }).last().click()
  await page.getByTestId('backup-restore').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '프롬프트', exact: true }).last().click()
}

/** 두 손가락 터치 (Chromium 터치 입력) — from·to는 [[x1, y1], [x2, y2]] */
async function pinch(cdp, from, to, steps = 10) {
  const at = (t) => from.map((p, i) => ({ id: i + 1, x: p[0] + (to[i][0] - p[0]) * t, y: p[1] + (to[i][1] - p[1]) * t }))
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
  for (let k = 1; k <= steps; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(k / steps) })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** 한 손가락으로 끌기 (터치) */
async function swipe(cdp, [x, y], [dx, dy], steps = 8) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 1, x, y }] })
  for (let k = 1; k <= steps; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 1, x: x + (dx * k) / steps, y: y + (dy * k) / steps }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

/** 결과 그림의 transform → { s, x, y } */
async function zoomOf(img) {
  const t = await img.evaluate((el) => el.style.transform || '')
  const m = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px, 0px?\) scale\(([\d.]+)\)/.exec(t)
  return m ? { x: Number(m[1]), y: Number(m[2]), s: Number(m[3]) } : { x: 0, y: 0, s: 1 }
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

  it('결과 탭: 두 손가락으로 벌리면 그 자리에서 커지고 한 손가락으로 옮기며, 오므리면 돌아온다 (확대 중 새 그림은 넘기지 않음)', async () => {
    const { ctx, page, seen } = await open()
    // 두 번째 장은 확대한 뒤에 오도록 붙잡아 둔다
    let release
    const gate = new Promise((r) => (release = r))
    let n = 0
    await page.route('https://image.novelai.net/ai/generate-image-stream', async (route) => {
      seen.generate++
      if (++n === 2) await gate
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/x-msgpack' }, body: frame({ event_type: 'final', image: IMAGE }) })
    })
    await page.getByRole('textbox').first().fill('1girl')
    await page.getByRole('button', { name: '장수 늘리기' }).click()
    await generateButton(page).click()
    await page.getByRole('button', { name: '결과', exact: true }).last().click()
    const box = page.getByRole('button', { name: /^이미지 크게 보기/ })
    await box.waitFor({ timeout: 20000 })
    await page.waitForFunction(() => document.querySelector('[aria-label^="이미지 크게 보기"] img')?.getAttribute('src')?.startsWith('blob:') || document.querySelector('[aria-label^="이미지 크게 보기"] img')?.complete, null, { timeout: 20000 })
    const img = box.locator('img')
    const b = await stableBox(page, box)
    const cx = b.x + b.width / 2
    const cy = b.y + b.height / 2
    const cdp = await ctx.newCDPSession(page)

    // 벌리기 → 커진다, "원래 크기로"
    await pinch(cdp, [[cx - 20, cy], [cx + 20, cy]], [[cx - 110, cy], [cx + 110, cy]])
    const zoomed = await zoomOf(img)
    assert.ok(zoomed.s > 3, `배율 ${zoomed.s}`)
    await page.getByRole('button', { name: '원래 크기로' }).waitFor()
    // 한 손가락으로 끌면 옮겨진다 (크게 보기가 열리거나 다음 그림으로 넘어가지 않는다)
    await swipe(cdp, [cx, cy], [90, 60])
    const moved = await zoomOf(img)
    assert.ok(Math.abs(moved.x - zoomed.x - 90) < 2 && Math.abs(moved.y - zoomed.y - 60) < 2, JSON.stringify({ zoomed, moved }))
    assert.equal(await page.getByRole('button', { name: '닫기', exact: true }).count(), 0)

    // 확대 중에 다음 장이 나와도 그대로 — "새 그림 1장 · 최신 보기"
    release()
    await page.getByRole('button', { name: /새 그림 1장/ }).waitFor({ timeout: 20000 })
    assert.equal((await zoomOf(img)).s, moved.s)
    await waitIdle(page)

    // 오므리면 원래 크기로
    await pinch(cdp, [[cx - 120, cy], [cx + 120, cy]], [[cx - 5, cy], [cx + 5, cy]])
    assert.equal((await zoomOf(img)).s, 1)
    await page.getByRole('button', { name: '원래 크기로' }).waitFor({ state: 'detached' })
    // 다시 벌렸다가 단추로 돌아오기
    await pinch(cdp, [[cx - 20, cy], [cx + 20, cy]], [[cx - 80, cy], [cx + 80, cy]])
    await page.getByRole('button', { name: '원래 크기로' }).click()
    await page.waitForFunction(() => /scale\(1\)/.test(document.querySelector('[aria-label^="이미지 크게 보기"] img')?.style.transform ?? ''))

    // 확대하지 않은 채 한 번 누르면 크게 보기
    await page.touchscreen.tap(cx, cy)
    await page.getByRole('button', { name: '닫기', exact: true }).waitFor()
    assert.equal(seen.generate, 2)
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

  it('히스토리: 두 손가락으로 벌리면 칸이 커지고(열 줄어듦) 오므리면 작아지며, 고른 열 수는 다시 열어도 남는다 (칸은 눌리지 않음)', async () => {
    const { ctx, page, seen } = await open()
    await page.getByRole('textbox').first().fill('1girl')
    for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '장수 늘리기' }).click()
    await generateButton(page).click()
    await page.getByText('새 결과 4장').waitFor({ timeout: 30000 })
    await waitIdle(page)
    await page.getByRole('button', { name: '히스토리', exact: true }).last().click()
    const scroll = page.getByTestId('history-scroll')
    const list = scroll.locator('ul')
    const cols = async () => Number(await list.getAttribute('data-cols'))
    const cellWidth = async () => (await list.locator('li').first().boundingBox()).width
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="history-scroll"] li').length === 4, null, { timeout: 10000 })
    assert.equal(await cols(), 3)
    const narrow = await cellWidth()
    const b = await scroll.boundingBox()
    const cx = b.x + b.width / 2
    const cy = b.y + 80
    const cdp = await ctx.newCDPSession(page)

    // 조금 벌리면 한 단계 — 3열 → 2열, 칸이 커진다
    await pinch(cdp, [[cx - 30, cy], [cx + 30, cy]], [[cx - 42, cy], [cx + 42, cy]])
    assert.equal(await cols(), 2)
    assert.ok((await cellWidth()) > narrow * 1.4, `칸 폭 ${await cellWidth()}`)
    // 크게 벌리면 한 줄에 한 장까지, 칸이 크면 썸네일 대신 원본을 띄운다
    await pinch(cdp, [[cx - 20, cy], [cx + 20, cy]], [[cx - 150, cy], [cx + 150, cy]])
    assert.equal(await cols(), 1)
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="history-scroll"] li img[data-original]')
      return img && img.complete && img.naturalWidth > 0 && img.classList.contains('opacity-100')
    }, null, { timeout: 10000 })
    // 두 손가락으로 만진 칸이 크게 보기로 열리거나 복사되지 않는다
    assert.equal(await page.getByRole('button', { name: '닫기', exact: true }).count(), 0)
    // 손가락을 따라 키워 보이던 것은 끝나면 제 크기로
    await page.waitForFunction(() => !document.querySelector('[data-testid="history-scroll"] ul').style.transform)

    // 크게 오므리면 여러 단계 — 기본(3열)보다 작은 칸으로
    await pinch(cdp, [[cx - 150, cy], [cx + 150, cy]], [[cx - 15, cy], [cx + 15, cy]], 16)
    const small = await cols()
    assert.ok(small > 3, `열 ${small}`)
    assert.ok((await cellWidth()) < narrow, `칸 폭 ${await cellWidth()}`)
    // 컴퓨터: Ctrl+휠을 올리면 한 단계 크게
    await page.mouse.move(cx, cy)
    await page.keyboard.down('Control')
    await page.mouse.wheel(0, -120)
    await page.keyboard.up('Control')
    await page.waitForFunction((n) => Number(document.querySelector('[data-testid="history-scroll"] ul').dataset.cols) === n, small - 1)
    const saved = JSON.parse(await page.evaluate(() => localStorage.getItem('naip-settings'))).state.historyZoom
    assert.equal(saved, small - 1 - 3)

    // 다시 열어도 그 열 수
    await page.reload()
    await page.getByRole('button', { name: '히스토리', exact: true }).last().click()
    await page.waitForFunction(() => document.querySelectorAll('[data-testid="history-scroll"] li').length === 4, null, { timeout: 10000 })
    assert.equal(await cols(), small - 1)
    // 한 손가락으로 누르면 예전처럼 크게 보기
    const first = await list.locator('li').first().boundingBox()
    await page.touchscreen.tap(first.x + first.width / 2, first.y + first.height / 2)
    await page.getByRole('button', { name: '닫기', exact: true }).waitFor()
    assert.equal(seen.generate, 4)
    assert.deepEqual(seen.errors, [])
    await ctx.close()
  })

  it('히스토리: 많이 내려간 자리에서 오므리거나 벌려도 손가락 밑의 그림이 그대로 있고, 1·2열 사이에서 떨리지 않는다', async () => {
    const { ctx, page, seen } = await open()
    // 장 사이 기다림 없이 60장 (가짜 응답)
    await page.evaluate(() => localStorage.setItem('naip-settings', JSON.stringify({ state: { delayMin: 0, delayMax: 0 }, version: 0 })))
    await page.reload()
    await generateButton(page).waitFor()
    await page.getByRole('textbox').first().fill('1girl')
    await page.getByRole('textbox', { name: '장수', exact: true }).fill('60')
    await generateButton(page).click()
    await page.getByText('새 결과 60장').waitFor({ timeout: 60000 })
    await waitIdle(page)
    await page.getByRole('button', { name: '히스토리', exact: true }).last().click()
    const scroll = page.getByTestId('history-scroll')
    const list = scroll.locator('ul')
    const cols = async () => Number(await list.getAttribute('data-cols'))
    await page.waitForFunction(() => document.querySelector('[data-testid="history-scroll"] ul')?.dataset.cols === '3')
    const b = await scroll.boundingBox()
    const cx = b.x + b.width / 2
    const cy = b.y + b.height / 2
    const under = () => page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? null, [cx, cy])
    // 열 수가 바뀌면 그림이 옆 칸으로 갈 수는 있지만, 손가락이 있던 높이에 그대로 걸쳐 있어야 한다
    const stillUnder = async (label) => {
      await page.waitForTimeout(300)
      const box = await scroll.getByRole('button', { name: label, exact: true }).boundingBox()
      assert.ok(box && box.y - 6 <= cy && cy <= box.y + box.height + 6, `${label}: ${JSON.stringify(box)} / 손가락 높이 ${cy}`)
    }
    const cdp = await ctx.newCDPSession(page)
    await scroll.evaluate((el) => (el.scrollTop = 1200))
    await page.waitForTimeout(200)

    // 오므리기 (목록이 짧아짐) — 그 그림이 그대로 손가락 밑에
    const before = await under()
    assert.ok(before, '손가락 밑에 그림이 없음')
    await pinch(cdp, [[cx - 60, cy], [cx + 60, cy]], [[cx - 44, cy], [cx + 44, cy]])
    assert.equal(await cols(), 4)
    await stillUnder(before)
    assert.ok((await scroll.evaluate((el) => el.scrollTop)) > 300)
    // 벌리기 (목록이 길어짐)
    await pinch(cdp, [[cx - 40, cy], [cx + 40, cy]], [[cx - 56, cy], [cx + 56, cy]])
    assert.equal(await cols(), 3)
    await stillUnder(before)

    // 2열에서 천천히 크게 벌려도 1열로 한 번만 바뀐다 (1열 → 2열로 되돌아가며 떨리지 않는다)
    await pinch(cdp, [[cx - 40, cy], [cx + 40, cy]], [[cx - 52, cy], [cx + 52, cy]])
    assert.equal(await cols(), 2)
    await page.evaluate(() => {
      window.__cols = []
      const ul = document.querySelector('[data-testid="history-scroll"] ul')
      new MutationObserver(() => window.__cols.push(ul.dataset.cols)).observe(ul, { attributes: true, attributeFilter: ['data-cols'] })
    })
    await pinch(cdp, [[cx - 50, cy], [cx + 50, cy]], [[cx - 130, cy], [cx + 130, cy]], 40)
    assert.equal(await cols(), 1)
    assert.deepEqual(await page.evaluate(() => window.__cols), ['1'])
    // 조금만 벌렸다 떼도(한 단계가 안 되게) 손을 떼면 한 단계 — 바뀐 뒤 바로 떼면 되돌아가지 않는다
    await pinch(cdp, [[cx - 60, cy], [cx + 60, cy]], [[cx - 50, cy], [cx + 50, cy]])
    assert.equal(await cols(), 2)
    await pinch(cdp, [[cx - 40, cy], [cx + 40, cy]], [[cx - 51, cy], [cx + 51, cy]])
    assert.equal(await cols(), 1)
    assert.equal(seen.generate, 60)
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

  it('백업 만들기 → 다른 내용으로 바꾼 뒤 그 파일로 덮어쓰기 복원 → 복원 전 자동 백업으로 되돌리기', async () => {
    const { ctx, page, seen } = await open()
    const prompt = () => page.getByRole('textbox').first()
    await prompt().fill('smoke backup A')
    await openBackup(page)
    const file = await download(page, page.getByRole('button', { name: '백업 파일 만들기' }), 'smoke.naipbackup')
    await page.getByText('백업을 만들었습니다').waitFor()
    assert.ok(require('node:fs').statSync(file).size > 0)
    await page.getByRole('button', { name: '확인', exact: true }).last().click()
    await closeBackup(page)
    await prompt().fill('smoke backup B')

    await openBackup(page)
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: '백업 파일 열기' }).click()
    await (await chooser).setFiles(file)
    await page.getByText('모든 항목의 체크섬이 맞습니다').waitFor()
    await restoreOverwrite(page)
    await closeBackup(page)
    assert.equal(await prompt().inputValue(), 'smoke backup A')

    // 복원 전 자동 백업(B)이 목록에 남아 있고, 되돌리면 B로 돌아온다
    await openBackup(page)
    await page.getByTestId('safety-list').getByRole('button', { name: '되돌리기', exact: true }).click()
    await restoreOverwrite(page)
    await closeBackup(page)
    assert.equal(await prompt().inputValue(), 'smoke backup B')
    assert.deepEqual(seen.errors, [])
    assert.deepEqual(seen.outside, [])
    await ctx.close()
  })

  it('정리 프로젝트: 히스토리에서 넣고 이름을 적어 ZIP으로 내보내면, 원본 그대로 담기고 장마다 내보냄으로 남는다', async () => {
    const { ctx, page, seen } = await open()
    await page.getByRole('textbox').first().fill('1girl')
    await page.getByRole('button', { name: '장수 늘리기' }).click()
    await generateButton(page).click()
    await page.getByText('새 결과 2장').waitFor({ timeout: 30000 })
    await waitIdle(page)
    assert.equal(seen.generate, 2)
    // 히스토리에서 둘 다 골라 새 "뽑아 둔 그림 정리" 프로젝트에 넣는다 (남김으로 들어감)
    await page.getByRole('button', { name: '히스토리', exact: true }).last().click()
    await page.getByRole('button', { name: '선택', exact: true }).click()
    await page.getByRole('button', { name: '모두 선택' }).click()
    await page.getByRole('button', { name: '선택한 이미지 프로젝트에 넣기' }).click()
    await page.getByRole('textbox', { name: '새 프로젝트 이름' }).fill('스모크 정리')
    await page.getByRole('button', { name: '만들기' }).click()
    await page.getByRole('button', { name: '프로젝트', exact: true }).last().click()
    // 한 장씩 보며 캐릭터 이름·상황을 적는다
    await page.getByRole('list', { name: '넣은 그림' }).getByRole('button', { name: /^그림 / }).first().click()
    const view = page.getByRole('dialog', { name: '그림 정리' })
    await view.getByRole('button', { name: '이름 열기' }).click()
    const names = [['유나', '웃음'], ['도윤', '화남']]
    for (const [i, [character, situation]] of names.entries()) {
      await view.getByRole('textbox', { name: '캐릭터 이름' }).fill(character)
      await view.getByRole('textbox', { name: '상황' }).fill(situation)
      await page.waitForTimeout(700) // 이름 칸은 잠깐 뒤에 적힌다
      await view.getByRole('button', { name: i < names.length - 1 ? '다음' : '마치기', exact: true }).click()
    }
    await view.waitFor({ state: 'detached' })
    await page.getByText('내보낼 수 있는 그림 2장').waitFor()
    await page.getByRole('button', { name: '내보내기', exact: true }).last().click()
    const zip = await download(page, page.getByRole('button', { name: '2장 내보내기' }), 'sort.zip')
    await page.getByText('저장한 곳: 스모크 정리.zip').waitFor()
    const entries = readStoredZip(require('node:fs').readFileSync(zip))
    assert.deepEqual([...entries.keys()].sort(), ['스모크 정리/도윤_화남.png', '스모크 정리/유나_웃음.png'])
    for (const data of entries.values()) assert.ok(data.equals(IMAGE), '받은 원본 바이트 그대로')
    // 저장된 프로젝트 기록에서 두 장 모두 ZIP으로 내보냄
    const marks = await page.waitForFunction(() => {
      const picks = JSON.parse(localStorage.getItem('naip-projects') ?? '{}').state?.projects?.[0]?.picks ?? []
      return picks.length === 2 && picks.every((x) => x.exported?.zip) ? picks.map((x) => x.exported.path).sort() : null
    }, null, { timeout: 10000 })
    assert.deepEqual(await marks.jsonValue(), ['스모크 정리/도윤_화남.png', '스모크 정리/유나_웃음.png'])
    assert.deepEqual(seen.errors, [])
    assert.deepEqual(seen.outside, [])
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
