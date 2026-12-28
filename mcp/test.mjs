import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHmac, randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import WebSocket from 'ws'
import { app, port, tools } from './tools.mjs'

test('stdio client → pairing → app → reply and disconnect', { timeout: 15000 }, async (t) => {
  const client = new Client({ name: 'test', version: '1' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [import.meta.dirname + '/server.mjs']
  })
  await client.connect(transport)
  t.after(() => client.close())
  const call = (key, args = {}) => client.callTool({ name: app + '_' + key, arguments: args })
  const read = Object.keys(tools)[0]
  assert.equal((await client.listTools()).tools.length, Object.keys(tools).length + 3)
  assert.equal((await call(read)).isError, true)
  assert.equal(JSON.parse((await call('check_approval')).content[0].text).decision, 'unavailable')
  const { code } = JSON.parse((await call('connect')).content[0].text)
  assert.match(code, /^[0-9a-f]{24}$/)
  const socket = (origin = 'http://127.0.0.1:8000') =>
    new WebSocket('ws://127.0.0.1:' + port + '/' + app, { origin })
  const recv = async (ws) => JSON.parse((await once(ws, 'message'))[0])
  const denied = socket('https://example.org')
  assert.match((await once(denied, 'error'))[0].message, /403|401/)
  const bad = socket()
  await recv(bad)
  bad.send(JSON.stringify({ nonce: code, proof: '0'.repeat(64) }))
  await once(bad, 'close')
  const ws = socket()
  t.after(() => ws.terminate())
  const { challenge } = await recv(ws)
  const nonce = randomBytes(12).toString('hex')
  const sign = (role) => createHmac('sha256', code).update([role, app, challenge, nonce].join(':')).digest('hex')
  ws.send(JSON.stringify({ nonce, proof: sign('app') }))
  assert.equal((await recv(ws)).proof, sign('server'))
  assert.deepEqual(JSON.parse((await call('connect')).content[0].text), {
    connected: true,
    approvalSupported: false
  })
  const reply = call(read)
  const job = await recv(ws)
  assert.equal(job.key, read)
  assert.equal((await call(read)).isError, true)
  ws.send(JSON.stringify({ id: job.id, data: { ok: true } }))
  assert.deepEqual(JSON.parse((await reply).content[0].text), { ok: true })
  assert.equal((await call(app === 'pote' ? 'camera' : 'generate', { count: -1 })).isError, true)
  const interrupted = call(read)
  await recv(ws)
  await call('disconnect')
  assert.equal((await interrupted).isError, true)
  assert.equal((await call(read)).isError, true)
  const next = JSON.parse((await call('connect')).content[0].text)
  assert.match(next.code, /^[0-9a-f]{24}$/)
  assert.notEqual(next.code, code)
})

import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { requestApproval } from './approval.mjs'

for (const elicitation of [{ form: {} }, {}])
  test('stdio approval dialog ' + JSON.stringify(elicitation), async (t) => {
    const client = new Client({ name: 'forms', version: '1' }, { capabilities: { elicitation } })
    let answer
    client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
      assert.match(params.message, /테스트/)
      const field = params.requestedSchema.properties.decision
      assert.deepEqual(field.enum, ['거절', '테스트 승인'])
      assert.equal(field.default, undefined)
      return answer
    })
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [import.meta.dirname + '/server.mjs'] })
    )
    t.after(() => client.close())
    for (const [response, expected] of [
      [{ action: 'accept', content: {} }, 'unavailable'],
      [{ action: 'accept', content: { decision: true } }, 'unavailable'],
      [{ action: 'decline' }, 'denied'],
      [{ action: 'cancel' }, 'cancelled'],
      [{ action: 'accept', content: { decision: '테스트 승인' } }, 'approved']
    ]) {
      answer = response
      const res = await client.callTool({ name: 'naip_check_approval', arguments: {} })
      assert.deepEqual(JSON.parse(res.content[0].text), {
        approvalSupported: true,
        testOnly: true,
        decision: expected
      })
    }
  })

test('approval is scoped to price, batch, deadline and parent call', async () => {
  const ctrl = new AbortController()
  const quote = {
    batch: 'abc12345',
    count: 2,
    cost: 40,
    width: 1024,
    height: 1024,
    steps: 28,
    model: 'nai-diffusion-5-full'
  }
  let response
  const server = {
    getClientCapabilities: () => ({ elicitation: { form: {} } }),
    request: async (req, _, opts) => {
      assert.equal(opts.relatedRequestId, 73)
      return { action: 'accept', content: { decision: response } }
    }
  }
  const ask = (time = Date.now() + 1000) => requestApproval(server, 73, ctrl.signal, time, quote)
  response = '승인 · 40 Anlas · abc12345'
  assert.equal(await ask(), 'approved')
  quote.cost = 41
  assert.equal(await ask(), 'unavailable')
  quote.cost = 40
  quote.batch = 'abc12346'
  assert.equal(await ask(), 'unavailable')
  assert.equal(await ask(Date.now() - 1), 'expired')
  ctrl.abort()
  assert.equal(await ask(), 'cancelled')
})
