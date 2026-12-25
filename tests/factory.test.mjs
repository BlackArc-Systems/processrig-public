import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

async function waitFor(status, request, path) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { body } = await request(path)
    if (body.status === status) return body
    if (body.status === 'failed') assert.fail(body.events.at(-1).message)
    await delay(30)
  }
  assert.fail('Timed out waiting for ' + status)
}

async function fixture(t, settings = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'bsf-test-'))
  let app
  t.after(async () => {
    await app?.close()
    await rm(dataDir, { force: true, recursive: true })
  })
  const config = readConfig({
    BSF_DATA_DIR: dataDir,
    BSF_FACTORY_DIR: resolve('factories/minimal'),
    BSF_PORT: '0',
    ...settings,
  })
  app = await startServer(config)
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  return async (path, payload, method = payload ? 'POST' : 'GET') => {
    const headers = {}
    if (config.token) headers.Authorization = 'Bearer ' + config.token
    if (payload) headers['Content-Type'] = 'application/json'
    const response = await fetch(origin + path, {
      method, headers, body: payload && JSON.stringify(payload),
    })
    return { status: response.status, body: await response.json() }
  }
}

test('imports validated factory files into an editable registry entry', async (t) => {
  const request = await fixture(t)
  const { body: original } = await request('/factories/default/source')
  const { body: definition } = await request('/factory')
  const files = Object.fromEntries(Object.entries(original.files).map(([path, text]) => [
    path, path.startsWith('workers/') ? text + '\n' + 'Check the evidence.\n'.repeat(1200) : text,
  ]))
  assert.ok(Buffer.byteLength(JSON.stringify(files)) > 64 * 1024)

  const created = await request('/factories', { id: 'imported-factory', files })
  assert.equal(created.status, 201)
  assert.deepEqual(created.body, { id: 'imported-factory', name: definition.name })
  const source = await request('/factories/imported-factory/source')
  assert.equal(source.body.editable, true)
  assert.deepEqual(source.body.files, files)

  const incomplete = await request('/factories', { id: 'incomplete', files: { 'factory.yaml': files['factory.yaml'] } })
  assert.equal(incomplete.status, 422)
  assert.equal((await request('/factories/incomplete/source')).status, 404)
  const invalidPath = await request('/factories', { id: 'bad-path', files: { ...files, '../worker.md': 'invalid' } })
  assert.equal(invalidPath.status, 400)
})

test('the coding workflow exposes its OpenSpec package and waits for approval', async (t) => {
  const request = await fixture(t)
  const started = await request('/threads', { title: 'Add a report', prompt: 'Specify the report output' })
  assert.equal(started.status, 201)
  const path = '/threads/' + started.body.id
  const waiting = await waitFor('waiting', request, path)
  assert.deepEqual(waiting.outputs.map((output) => output.worker), ['astra'])
  const spec = await request(path + '/spec')
  assert.equal(spec.status, 200)
  assert.deepEqual(spec.body.documents.map(({ path }) => path.split('/').slice(3).join('/')),
    ['proposal.md', 'design.md', 'tasks.md', 'specs/request/spec.md'])
  assert.equal((await request(path + '/messages', { message: 'Skip review' })).status, 409)
  await request(path + '/gate', { gateId: waiting.gate.id, decision: 'approve', note: 'Ready' })
  const done = await waitFor('completed', request, path)
  assert.deepEqual(done.outputs.map((output) => output.worker), ['astra', 'sol', 'luna'])
  assert.equal(done.outputs[0].decisions[0].response, 'Ready')
})

test('a standalone worker can continue a completed thread', async (t) => {
  const request = await fixture(t)
  const { body } = await request('/threads', { title: 'Write an intro', prompt: 'Draft it', blueprintId: 'luna' })
  const path = '/threads/' + body.id
  const initial = await waitFor('completed', request, path)
  assert.equal(initial.outputs.length, 1)
  assert.equal((await request(path + '/messages', { message: 'Make it shorter' })).status, 200)
  const done = await waitFor('completed', request, path)
  assert.equal(done.outputs.length, 2)
  assert.equal(done.messages[0].text, 'Make it shorter')
})

test('factory revisions, automation dispatch, and thread lists stay factory-scoped', async (t) => {
  const request = await fixture(t, { BSF_TOKEN: 'test-operator-token-123456789' })
  for (const id of ['engineering', 'quoting']) {
    assert.equal((await request('/factories', { id, name: id, template: id })).status, 201)
  }
  const path = '/factories/quoting/source'
  const { body: source } = await request(path)
  const files = { ...source.files, 'automations/intake/automation.md': [
    '---', 'displayName: Quote intake', 'triggers:', '  - provider: webhook', '    event: received',
    'x-blackarc:', '  enabled: true', '  blueprintId: luna', '---', 'Write a quote summary.',
  ].join('\n') }
  const saved = await request(path, { files, revision: source.revision }, 'PUT')
  assert.equal(saved.status, 200)
  assert.equal((await request(path, { files, revision: source.revision }, 'PUT')).status, 409)
  const trigger = '/factories/quoting/automations/intake/trigger'
  const first = await request(trigger, { context: 'Customer brief', eventId: 'quote-123' })
  assert.equal(first.status, 201)
  assert.equal((await request(trigger, { eventId: 'quote-123' })).body.id, first.body.id)
  assert.equal((await request('/threads?factory=engineering')).body.threads.length, 0)
  assert.equal((await request('/threads?factory=quoting')).body.threads.length, 1)
  const blueprint = (await request('/factory?factory=engineering')).body.blueprints[0]
  assert.equal(blueprint.stages.find(({ id }) => id === 'assess').parentId, 'implement')
  assert.equal(blueprint.stages.find(({ id }) => id === 'assess').to.length, 2)
  const run = await request('/threads?factory=engineering', { title: 'Review a design', prompt: 'Check a design' })
  assert.equal(run.status, 201)
  const runPath = '/threads/' + run.body.id
  const waiting = await waitFor('waiting', request, runPath)
  await request(runPath + '/gate', { gateId: waiting.gate.id, decision: 'approve', note: '' })
  const done = await waitFor('completed', request, runPath)
  assert.deepEqual(done.outputs.map(({ stageId }) => stageId), ['research', 'develop', 'assess', 'implement', 'document'])
  assert.ok(done.events.some(({ type }) => type === 'routing.finished'))
})
