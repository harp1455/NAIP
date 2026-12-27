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
  assert.equal((await client.listTools()).tools.length, Object.keys(tools).length + 2)
  assert.equal((await call(read)).isError, true)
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
  assert.deepEqual(JSON.parse((await call('connect')).content[0].text), { connected: true })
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
