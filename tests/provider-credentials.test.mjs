import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { openProviderCredentials } from '../apps/server/src/services/provider-credentials.mjs'
import { readModels, resolveModel } from '../packages/model-providers/src/config.mjs'

function modelConfig(baseUrl = 'https://models.example/v1') {
  return readModels({ BSF_PROVIDERS: JSON.stringify({
    external: { type: 'openai-responses', baseUrl, label: 'External provider', defaultModel: 'fixture-model' },
    plaintext: { type: 'openai', baseUrl: 'http://private.example/v1' },
  }) })
}

test('managed provider credentials are pinned to allowed templates and persisted privately', async () => {
  const data = await mkdtemp(join(tmpdir(), 'bsf-provider-vault-'))
  try {
    const config = modelConfig()
    const vault = await openProviderCredentials(data, config)
    assert.deepEqual(vault.list().templates.map(({ id }) => id), ['builtin-openai', 'builtin-anthropic', 'builtin-gemini', 'external'])
    await assert.rejects(vault.put({ id: 'external', template: 'external', apiKey: 'test-secret-1' }), { status: 409 })
    await assert.rejects(vault.put({ id: 'denied', template: 'plaintext', apiKey: 'test-secret-1' }), { status: 400 })
    await assert.rejects(vault.put({ id: 'denied', template: 'external', baseUrl: 'https://unexpected.example', apiKey: 'test-secret-1' }), { status: 400 })

    const result = await vault.put({ id: 'work', label: 'Work key', template: 'external', apiKey: 'test-secret-1' })
    assert.deepEqual(result, { id: 'work', template: 'external', label: 'Work key', type: 'openai-responses', configured: true })
    const selection = resolveModel(config, { id: 'rivet', name: 'Rivet', model: 'auto', provider: 'work' })
    assert.equal(selection.profile.apiKey, 'test-secret-1')
    assert.equal(selection.profile.baseUrl, 'https://models.example/v1')
    assert.equal(selection.model, 'fixture-model')

    await Promise.all([
      vault.put({ id: 'work', apiKey: 'test-secret-2' }),
      vault.put({ id: 'team', template: 'external', apiKey: 'test-secret-team' }),
    ])
    const storePath = join(data, 'provider-credentials.json')
    assert.doesNotMatch(await readFile(storePath, 'utf8'), /test-secret|Work key/)
    for (const name of ['provider-master.key', 'provider-credentials.json']) {
      assert.equal((await stat(join(data, name))).mode & 0o777, 0o600)
    }

    const reopened = modelConfig()
    const restored = await openProviderCredentials(data, reopened)
    assert.equal(reopened.profiles.get('work').apiKey, 'test-secret-2')
    assert.equal(reopened.profiles.get('team').apiKey, 'test-secret-team')
    assert.doesNotMatch(JSON.stringify(restored.list()), /test-secret/)
    await restored.remove('team')
    assert.equal(reopened.profiles.has('team'), false)

    const moved = modelConfig('https://changed.example/v1')
    const disabled = await openProviderCredentials(data, moved)
    assert.equal(disabled.list().connections[0].configured, false)
    assert.equal(moved.profiles.has('work'), false)
    await disabled.put({ id: 'work', apiKey: 'test-secret-new-endpoint' })
    assert.equal(moved.profiles.get('work').baseUrl, 'https://changed.example/v1')
    assert.equal(moved.profiles.get('work').apiKey, 'test-secret-new-endpoint')

    const envelope = JSON.parse(await readFile(storePath, 'utf8'))
    envelope.ciphertext = (envelope.ciphertext[0] === 'A' ? 'B' : 'A') + envelope.ciphertext.slice(1)
    await writeFile(storePath, JSON.stringify(envelope))
    await assert.rejects(openProviderCredentials(data, modelConfig()), /decrypt/)
  } finally {
    await rm(data, { recursive: true, force: true })
  }
})

test('built-in credential setup enables new model runs without changing existing demo threads', async () => {
  const data = await mkdtemp(join(tmpdir(), 'bsf-provider-first-run-'))
  const config = readConfig({ BSF_DATA_DIR: data, BSF_PORT: '0' })
  const transport = globalThis.fetch
  let modelRequests = 0
  globalThis.fetch = async (url, options) => {
    if (new URL(url).hostname !== 'api.openai.com') return transport(url, options)
    modelRequests += 1
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(options.headers.Authorization, 'Bearer fixture-first-run-key')
    assert.equal(JSON.parse(options.body).model, 'fixture-default')
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Fixture result.' }] }] })
  }

  let app
  try {
    app = await startServer(config)
    const api = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
    const read = (path) => transport(api + path).then((response) => response.json())
    const write = (path, data, method = 'POST') => transport(api + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
    })
    async function complete(id, check = () => true) {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const thread = await read('/threads/' + id)
        if (thread.status === 'completed' && check(thread)) return thread
        if (thread.status === 'failed') assert.fail(JSON.stringify(thread.events?.at(-1)))
        await delay(30)
      }
      assert.fail('Thread did not finish')
    }
    assert.equal((await read('/factory')).mode, 'demo')
    assert.equal((await read('/provider-credentials')).templates.length, 3)
    const demo = await (await write('/threads', { title: 'Example', prompt: 'Demo request', blueprintId: 'rivet' })).json()
    await complete(demo.id)

    const created = await write('/provider-credentials', {
      id: 'first-provider', template: 'builtin-openai', apiKey: 'fixture-first-run-key', defaultModel: 'fixture-default',
    })
    assert.equal(created.status, 201)
    assert.equal((await read('/factory')).mode, 'model')
    assert.equal((await read('/providers')).defaultProvider, 'first-provider')
    assert.equal((await write('/threads/' + demo.id + '/messages', { message: 'Demo follow-up' })).status, 200)
    await complete(demo.id, (thread) => thread.outputs.length >= 2)
    assert.equal(modelRequests, 0)

    const live = await (await write('/threads', { title: 'Real mode', prompt: 'Model-backed request', blueprintId: 'rivet' })).json()
    assert.equal(live.mode, 'model')
    assert.equal((await complete(live.id)).outputs[0].text, 'Fixture result.')
    assert.equal(modelRequests, 1)
    assert.equal((await write('/provider-credentials/first-provider', null, 'DELETE')).status, 200)
    assert.equal((await read('/factory')).mode, 'demo')
  } finally {
    globalThis.fetch = transport
    await app?.close()
    await rm(data, { recursive: true, force: true })
  }
})
