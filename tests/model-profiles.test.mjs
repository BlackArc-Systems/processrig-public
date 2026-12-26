import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { startServer } from '../apps/server/src/index.mjs'
import { readConfig } from '../apps/server/src/config.mjs'
import { readModels, resolveModel, pinModel } from '../packages/model-providers/src/config.mjs'
import { responses } from '../packages/model-providers/src/openai.mjs'

test('profile APIs discover safe catalog entries and assign a native provider to an editable worker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bsf-model-profiles-'))
  const observed = []
  const key = 'fixture-anthropic-credential'
  const provider = createServer(async (request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.url === '/chat/v1/models') {
      response.end(JSON.stringify({ data: [{ id: 'qwen2.5:7b' }] }))
      return
    }
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const payload = JSON.parse(Buffer.concat(chunks))
    observed.push({ url: request.url, key: request.headers['x-api-key'], model: payload.model })
    response.end(JSON.stringify(request.url === '/native/v1/messages'
      ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Native output' }], usage: { input_tokens: 12, output_tokens: 4 } }
      : { choices: [{ message: { content: 'Local output' } }] }))
  })
  let app
  t.after(async () => {
    await app?.close()
    await new Promise((done) => provider.close(done))
    await rm(dir, { recursive: true, force: true })
  })
  await new Promise((done) => provider.listen(0, '127.0.0.1', done))
  const base = 'http://127.0.0.1:' + provider.address().port
  app = await startServer(readConfig({
    BSF_DATA_DIR: dir, BSF_PORT: '0',
    BSF_PROVIDERS: JSON.stringify({
      local: { type: 'openai', baseUrl: base + '/chat/v1', defaultModel: 'qwen2.5:7b' },
      native: { type: 'anthropic', baseUrl: base + '/native/v1', apiKeyEnv: 'KEY', models: ['claude-fixture'] },
    }),
    KEY: key,
  }))
  const api = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const call = async (path, payload, method = payload ? 'POST' : 'GET') => {
    const response = await fetch(api + path, {
      method,
      headers: payload ? { 'Content-Type': 'application/json' } : {},
      body: payload && JSON.stringify(payload),
    })
    return { status: response.status, body: await response.json() }
  }
  const directory = await call('/providers')
  assert.equal(directory.body.defaultProvider, 'local')
  assert.ok(!JSON.stringify(directory.body).includes(key))
  assert.ok(!JSON.stringify(directory.body).includes(base))
  assert.deepEqual((await call('/providers/local/discover', {})).body.models, ['qwen2.5:7b'])
  assert.equal(observed.length, 0)

  assert.equal((await call('/factories', { id: 'mixed', name: 'Mixed profiles', template: 'general' })).status, 201)
  const { body: before } = await call('/factory?factory=mixed')
  const assignment = { revision: before.revision, workerId: 'folio', providerId: 'native', model: 'claude-fixture' }
  assert.equal((await call('/factories/mixed/models', assignment, 'PUT')).status, 200)
  assert.equal((await call('/factories/mixed/models', assignment, 'PUT')).status, 409)
  const { body: after } = await call('/factory?factory=mixed')
  assert.equal(after.workers.find(({ id }) => id === 'folio').provider, 'native')

  const queue = (blueprintId) => call('/threads?factory=mixed', { title: 'Profile run', prompt: 'Return a summary', blueprintId })
  const runs = await Promise.all([queue('folio'), queue('rivet')])
  for (const { status, body } of runs) {
    assert.equal(status, 201)
    let thread
    for (let i = 0; i < 50; i += 1) {
      thread = (await call('/threads/' + body.id)).body
      if (thread.status === 'failed') assert.fail(thread.events.at(-1).message)
      if (thread.status === 'completed') break
      await delay(25)
    }
    assert.equal(thread.status, 'completed')
    assert.ok(thread.events.some((event) => event.type === 'model.finished' && event.data.provider === thread.models[body.blueprintId].provider))
    assert.ok(!JSON.stringify(thread).includes(key))
  }
  assert.deepEqual(observed.sort((a, b) => a.url.localeCompare(b.url)), [
    { url: '/chat/v1/chat/completions', key: undefined, model: 'qwen2.5:7b' },
    { url: '/native/v1/messages', key, model: 'claude-fixture' },
  ])
})

test('model bindings preserve local colon tags and reject changes to a pinned endpoint', () => {
  const build = (port, overrides = {}) => readModels({
    BSF_PROVIDERS: JSON.stringify({ local: { type: 'openai', baseUrl: 'http://localhost:' + port } }),
    BSF_MODEL_RIVET: 'local:qwen2.5:7b',
    ...overrides,
  })
  const worker = { id: 'rivet', name: 'Rivet', model: 'auto' }
  const pin = pinModel(resolveModel(build(11434), worker))
  assert.equal(pin.model, 'qwen2.5:7b')
  assert.throws(() => resolveModel(build(11435), worker, pin), /pinned model endpoint changed/)
  const legacy = { BSF_PROVIDER_SOL: 'local', BSF_MODEL_SOL: 'qwen3:8b' }
  assert.equal(resolveModel(build(11434, legacy), worker).model, pin.model)
  assert.equal(resolveModel(build(11434, { ...legacy, BSF_MODEL_RIVET: undefined }), worker).model, 'qwen3:8b')
})

test('Responses uses stateless tool continuation and keeps provider metadata out of serialized traces', async () => {
  const received = []
  const profile = { id: 'responses', baseUrl: 'http://localhost/v1', maxOutputTokens: 1000 }
  const usage = { input_tokens: 9, output_tokens: 5 }
  const input = [{ role: 'system', content: 'system' }, { role: 'user', content: 'task' }]
  async function send(request) {
    received.push(request)
    return received.length === 1
      ? { status: 'completed', output: [
        { type: 'reasoning', id: 'reasoning', encrypted_content: 'opaque-fixture' },
        { type: 'function_call', call_id: 'call-one', name: 'list_files', arguments: '{}' },
      ], usage }
      : { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Finished' }] }], usage }
  }
  const signal = new AbortController().signal
  const tools = [{ function: { name: 'list_files', parameters: { type: 'object' } } }]
  const first = await responses({ profile, model: 'fixture', messages: input, tools, signal, send })
  assert.equal(first.message.tool_calls[0].id, 'call-one')
  assert.ok(!JSON.stringify(first).includes('opaque-fixture'))
  const second = await responses({ profile, model: 'fixture', messages: [
    ...input, { role: 'assistant', ...first.message }, { role: 'tool', tool_call_id: 'call-one', content: 'example.txt' },
  ], tools, signal, send })
  assert.equal(second.message.content, 'Finished')
  assert.deepEqual(second.usage, { prompt_tokens: 9, completion_tokens: 5 })
  assert.equal(received[1].body.store, false)
  assert.equal(received[1].body.input[1].encrypted_content, 'opaque-fixture')
  assert.deepEqual(received[1].body.input.at(-1), { type: 'function_call_output', call_id: 'call-one', output: 'example.txt' })
})
