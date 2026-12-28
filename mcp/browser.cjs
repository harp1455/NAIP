// Run only against the local build. External HTTP calls are intercepted.
const { chromium } = require('playwright')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
const { encode } = require('@msgpack/msgpack')
const { ElicitRequestSchema } = require('@modelcontextprotocol/sdk/types.js')
const zlib = require('node:zlib')
const assert = require('node:assert/strict')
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
async function run(app, url) {
  const client = new Client({ name: 'e2e', version: '1' }, { capabilities: { elicitation: { form: {} } } })
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM })
  const page = await browser.newPage({
    viewport: app === 'pote' ? { width: 1440, height: 900 } : { width: 420, height: 850 }
  })
  const errors = []
  let generations = 0,
    tier = 3,
    offline = false,
    switchAfter = Infinity
  const prompts = []
  let reply = 'decline'
  client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    prompts.push({ text: params.message, before: generations })
    if (reply === 'accept')
      return { action: 'accept', content: { decision: params.requestedSchema.properties.decision.enum[1] } }
    return { action: reply }
  })
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error('error', e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('browser', m.text().slice(0, 120))
  })
  page.setDefaultTimeout(6500)
  await page.route(/^https?:\/\/(?!127\.0\.0\.1:)/, (route) => {
    const url = new URL(route.request().url()),
      headers = { 'access-control-allow-origin': '*' }
    if (url.pathname === '/user/subscription' && offline) return route.abort()
    if (url.pathname === '/user/subscription')
      return route.fulfill({
        headers,
        json: { tier, trainingStepsLeft: { fixedTrainingStepsLeft: 5000, purchasedTrainingSteps: 0 } }
      })
    if (url.pathname === '/ai/generate-image-stream') {
      generations++
      if (generations === switchAfter) tier = 1
      return route.fulfill({
        headers: { ...headers, 'content-type': 'application/x-msgpack' },
        body: frame({ event_type: 'final', image: IMAGE })
      })
    }
    return route.fulfill({ headers, status: 404, json: {} })
  })
  const btn = (name) => page.getByRole('button', { name, exact: true }).last()
  async function call(key, args = {}, action, fail = false) {
    const task = client.callTool({ name: app + '_' + key, arguments: args })
    if (action) await page.locator('dialog[open]').getByRole('button', { name: action, exact: true }).click()
    const r = await task
    if (!!r.isError !== fail) throw Error(key + ' ' + JSON.stringify(r).slice(0, 500))
    if (r.content[0].type === 'image') {
      assert(r.content[0].data.startsWith('/9j/'))
      console.log(key, 'image', r.content[0].data.length)
      return
    }
    if (r.isError && fail) return
    const data = JSON.parse(r.content[0].text)
    if (JSON.stringify(data).includes('pst-mock')) throw Error('secret leaked')
    console.log(app, key, key === 'connect' ? 'ok' : JSON.stringify(data).slice(0, 170))
    return data
  }
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [process.env.NAIP_MCP_SCRIPT || __dirname + '/server.mjs']
      })
    )
    const { code } = await call('connect')
    await page.goto(url)
    await btn('설정').click()
    await page.getByLabel('MCP 일회용 코드').fill(code)
    await btn('MCP 연결').click()
    await page.getByText('연결됨 · ' + app.toUpperCase()).waitFor()
    assert((await call('connect')).connected)
    async function waitUntil(fn) {
      for (let i = 0; i < 100; i++) {
        if (await fn()) return
        await page.waitForTimeout(125)
      }
      throw Error('time out')
    }
    async function done(billing, expected) {
      await waitUntil(async () => {
        const r = await call('status')
        return !r.running && !r.preparing && r.mcp?.billing === billing
      })
      assert.equal(generations, expected)
      assert.equal(await page.locator('dialog[open]').count(), 0)
    }
    {
      await call('status')
      const tags = await call('search_tags', { query: 'blue sky' })
      assert(tags.length > 0)
      await call('set_prompt', { additional: 'wrong' }, '거절', true)
      assert.equal((await call('get_prompt')).additional, '')
      await call('set_prompt', { base: 'blue sky', detail: 'cloud', count: 1, width: 1024, height: 1024 }, '적용')
      assert.equal((await call('get_prompt')).base, 'blue sky')
      await call('add_scene', { name: 'test', prompt: 'sky' }, '만들기')
      assert.equal((await call('list_scenes')).total, 1)
      const estimate = await call('estimate')
      assert(estimate.firstSample.positive > 0)
      const gen = { count: 1, maxEstimatedAnlas: 100 }
      await call('generate', gen, null, true)
      await page.getByPlaceholder('pst-...').fill('pst-mock')
      await btn('확인').click()
      await page
        .getByText(/Anlas 5,000/)
        .first()
        .waitFor()
      await call('generate', { ...gen, count: 21 }, null, true)
      await call('generate', { count: 1, maxEstimatedAnlas: 0, additional: 'secret sky' })
      await done('free', 1)
      assert.equal((await call('get_prompt')).additional, '')
      await call('preview', {}, '이미지 전송')
      offline = true
      await call('generate', gen)
      await done('unknown', 1)
      offline = false
      tier = 1
      await call('generate', { count: 1, maxEstimatedAnlas: 0 })
      await done('limit', 1)
      assert.equal(prompts.length, 0)
      for (const n of [1, 2]) {
        reply = n === 1 ? 'decline' : 'accept'
        const job = await call('generate', { count: n, additional: 'secret sky' })
        assert.equal(prompts.length, n)
        const { text, before } = prompts[n - 1]
        assert.equal(before, 1)
        assert(
          text.includes(job.id) && text.includes('Anlas') && !text.includes('secret') && !text.includes('pst-')
        )
        assert.equal(job.completed, n === 2)
        await done(n === 1 ? 'denied' : 'approved', n === 1 ? 1 : 3)
      }
      tier = 3
      switchAfter = 4
      reply = 'decline'
      await call('generate', { count: 2 })
      assert.equal(prompts[2].before, 4)
      assert(prompts[2].text.includes('남은 1장 예상 20 Anlas'))
      await done('denied', 4)
      reply = 'cancel'
      await call('generate', gen)
      assert.equal(prompts.length, 4)
      await done('cancelled', 4)
      assert.equal(await page.evaluate(() => localStorage.getItem('naip-dev-secret:naiToken')), null)
    }
    {
      // 1.3: 생성 설정 전부·출연 슬롯·씬 예약 생성·다시 생성·설정 적용
      tier = 3
      reply = 'decline'
      const account = await call('get_account', { refresh: true })
      assert.equal(account.tier, 'opus')
      const options = await call('get_options')
      assert(options.models.some((m) => m.value === 'nai-diffusion-5-full'))
      await call('set_prompt', { model: 'nai-diffusion-5-full' }, '적용')
      let p = await call('get_prompt')
      assert.equal(p.model, 'nai-diffusion-5-full')
      assert.deepEqual([p.steps, p.cfgScale, p.sampler], [23, 7, 'k_euler_ancestral'])
      await call('set_prompt', { steps: 28, cfgScale: 6.5, sampler: 'k_euler', ucPreset: 'light', seed: 1234 }, '적용')
      p = await call('get_prompt')
      assert.deepEqual([p.steps, p.cfgScale, p.sampler, p.ucPreset, p.seed], [28, 6.5, 'k_euler', 'light', 1234])
      await call('set_prompt', { model: 'nai-diffusion-5-full', variety: true }, null, true)
      await call(
        'set_cast',
        {
          slots: [
            { character: 'Taro', base: '1boy, taro, muscular', additional: 'source#hug', center: { x: 0.3, y: 0.5 } },
            { character: 'Jiro', base: '1boy, jiro, beard', additional: 'target#hug', center: { x: 0.7, y: 0.5 } }
          ]
        },
        '적용'
      )
      const cast = await call('get_cast')
      assert.equal(cast.slots.length, 2)
      assert.deepEqual(cast.notes, [])
      assert.equal((await call('list_characters')).total, 2)
      const send = await call('preview_send')
      assert.equal(send.characters.length, 2)
      assert(send.characters[0].prompt.includes('source#hug'))
      // 씬 예약 생성 — V4.5로 돌려 Opus 무료로 (V5는 게이지 정보가 없으면 무료로 치지 않는다)
      await call('set_prompt', { model: 'nai-diffusion-4-5-full', seed: null }, '적용')
      p = await call('get_prompt')
      assert.deepEqual([p.steps, p.cfgScale], [28, 5])
      const sid = (await call('list_scenes')).items[0].id
      await call('generate', { sceneIds: [sid], maxEstimatedAnlas: 0 }, null, true)
      await call('set_scene_reserves', { set: [{ id: sid, reserve: 2 }] }, '적용')
      const est = await call('estimate', { sceneIds: [sid] })
      assert.equal(est.count, 2)
      const before = generations
      const scenes = await call('generate', { sceneIds: [sid], maxEstimatedAnlas: 0 })
      await done('free', before + 2)
      assert.equal(scenes.imageIds.length, 2)
      assert(scenes.completed)
      assert.equal((await call('list_scenes')).items[0].reserve, 0)
      const listed = await call('list_results', { limit: 5 })
      assert(listed.items.some((x) => x.id === scenes.imageIds[0] && x.sceneName === 'test'))
      const one = await call('get_result', { id: scenes.imageIds[0] })
      assert(one.final.prompt.includes('sky'))
      const again = await call('generate', { regenerateId: scenes.imageIds[0], maxEstimatedAnlas: 0 })
      await done('free', before + 3)
      assert.equal(again.imageIds.length, 1)
      await call('set_prompt', { base: 'changed' }, '적용')
      await call('apply_result', { id: scenes.imageIds[0], parts: ['prompt'] }, '적용')
      assert.equal((await call('get_prompt')).base, 'blue sky')
      await call('set_favorite', { ids: [scenes.imageIds[0]], on: true }, '즐겨찾기에 넣기')
      assert((await call('get_result', { id: scenes.imageIds[0] })).fav)
      assert.equal(prompts.length, 4)
    }
    await call('disconnect')
    assert.deepEqual(errors, [])
    console.log(app, 'PASS')
  } catch (e) {
    console.error(e)
    console.error((await page.locator('body').innerText()).slice(-950))
    process.exitCode = 1
  } finally {
    await client.close()
    await browser.close()
  }
}
async function main() {
  const { preview } = await import('vite')
  const root = require('node:path').resolve(__dirname, '..')
  const server = await preview({ root, preview: { host: '127.0.0.1', port: 47842, strictPort: true } })
  try {
    await run('naip', 'http://127.0.0.1:47842/')
  } finally {
    await server.close()
  }
}
main()
