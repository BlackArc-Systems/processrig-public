import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { parse, stringify } from 'yaml'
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
  const { body: factory } = await request('/factory')
  const starters = [['plumb', 'Plumb'], ['rivet', 'Rivet'], ['folio', 'Folio']]
  assert.deepEqual(factory.workers.map(({ id, name }) => [id, name]).sort(), [...starters].sort())
  assert.deepEqual(factory.blueprints.filter(({ conversational }) => conversational).map(({ id, name }) => [id, name]), starters)
  const started = await request('/threads', { title: 'Add a report', prompt: 'Specify the report output' })
  assert.equal(started.status, 201)
  const path = '/threads/' + started.body.id
  const waiting = await waitFor('waiting', request, path)
  assert.deepEqual(waiting.outputs.map((output) => output.worker), ['plumb'])
  const spec = await request(path + '/spec')
  assert.equal(spec.status, 200)
  assert.deepEqual(spec.body.documents.map(({ path }) => path.split('/').slice(3).join('/')),
    ['proposal.md', 'design.md', 'tasks.md', 'specs/request/spec.md'])
  assert.equal((await request(path + '/messages', { message: 'Skip review' })).status, 409)
  await request(path + '/gate', { gateId: waiting.gate.id, decision: 'approve', note: 'Ready' })
  const done = await waitFor('completed', request, path)
  assert.deepEqual(done.outputs.map((output) => output.worker), ['plumb', 'rivet', 'folio'])
  assert.equal(done.outputs[0].decisions[0].response, 'Ready')
})

test('a standalone worker can continue a completed thread', async (t) => {
  const request = await fixture(t)
  const { body } = await request('/threads', { title: 'Write an intro', prompt: 'Draft it', blueprintId: 'folio' })
  const path = '/threads/' + body.id
  const initial = await waitFor('completed', request, path)
  assert.equal(initial.outputs.length, 1)
  assert.equal((await request(path + '/messages', { message: 'Make it shorter' })).status, 200)
  const done = await waitFor('completed', request, path)
  assert.equal(done.outputs.length, 2)
  assert.equal(done.messages[0].text, 'Make it shorter')
})

test('planning can precede specification approval and a rejected delivery can return for rework', async (t) => {
  const request = await fixture(t)
  const { body: source } = await request('/factories/default/source')
  const manifest = parse(source.files['factory.yaml'])
  const stages = manifest.blueprint.stages
  manifest['x-blackarc'].specStage = 'research'
  manifest.blueprint.start.to = 'brainstorm'
  stages.brainstorm = { worker: 'plumb', prompt: 'Describe the intended outcome.', to: 'research' }
  stages.document.gates = { delivery: { prompt: 'Accept the result?', outputs: 'Acceptance or changes' } }
  stages.document['x-blackarc'] = { rejectTo: 'implement' }
  const files = { ...source.files, 'factory.yaml': stringify(manifest) }
  assert.equal((await request('/factories', { id: 'gated', files })).status, 201)
  const { body: started } = await request('/threads?factory=gated', { title: 'Test gate order', prompt: 'Follow the handoff.' })
  const path = '/threads/' + started.id
  const plan = await waitFor('waiting', request, path)
  assert.deepEqual(plan.outputs.map(({ stageId }) => stageId), ['brainstorm', 'research'])
  assert.ok(plan.hasSpec)
  await request(path + '/gate', { gateId: plan.gate.id, decision: 'approve' })
  const firstReview = await waitFor('waiting', request, path)
  assert.equal(firstReview.gate.id, 'delivery')
  assert.equal((await request(path + '/gate', { gateId: 'delivery', decision: 'reject' })).status, 400)
  assert.equal((await request(path + '/gate', { gateId: 'delivery', decision: 'reject', note: 'Add verification evidence' })).status, 200)
  const secondReview = await waitFor('waiting', request, path)
  assert.equal(secondReview.outputs.filter(({ stageId }) => stageId === 'research').length, 1)
  assert.equal(secondReview.outputs.filter(({ stageId }) => stageId === 'implement').length, 2)
  assert.equal((await request(path + '/gate', { gateId: 'delivery', decision: 'approve' })).status, 200)
  await waitFor('completed', request, path)

  stages.brainstorm.to = 'implement'
  files['factory.yaml'] = stringify(manifest)
  const bypass = await request('/factories', { id: 'bypass', files })
  assert.equal(bypass.status, 422)
  assert.match(bypass.body.error, /bypasses the specification stage/)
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
    'x-blackarc:', '  enabled: true', '  blueprintId: folio', '---', 'Write a quote summary.',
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

test('OpenSpec gate keeps revisions and requires approval of the latest draft', async (t) => {
  const request = await fixture(t)
  const created = await request('/threads', { title: 'Review an artifact', prompt: 'Add a CSV export.' })
  const path = '/threads/' + created.body.id
  const waiting = await waitFor('waiting', request, path)
  const { body: first } = await request(path + '/review')
  assert.equal(first.revision, 1)
  assert.ok(first.canEdit)
  const design = first.files.find(({ path }) => path.endsWith('/design.md'))
  const edited = await request(path + '/review', {
    id: first.id, revision: 1, ...design, text: design.text + '\n\nUse UTC dates.',
  }, 'PUT')
  assert.equal(edited.body.revision, 2)
  assert.equal((await request(path + '/gate', {
    gateId: waiting.gate.id, instance: waiting.gate.instance, decision: 'approve',
  })).status, 409)
  assert.equal((await request(path + '/review', { id: first.id, revision: 1, ...design }, 'PUT')).status, 409)

  const requested = await request(path + '/review', { id: first.id, revision: 2, note: 'Include empty-state behavior.' })
  assert.equal(requested.status, 202)
  const revised = await waitFor('waiting', request, path)
  assert.equal(revised.review.revision, 3)
  const { body: final } = await request(path + '/review')
  const revisedDesign = final.files.find(({ path }) => path === design.path)
  assert.match(revisedDesign.text, /Use UTC dates/)
  assert.match(revisedDesign.text, /Include empty-state behavior/)
  assert.equal((await request(path + '/review?revision=1')).body.files.find(({ path }) => path === design.path).text, design.text)
  assert.equal((await request(path + '/gate', { gateId: revised.gate.id, decision: 'approve' })).status, 409)
  assert.equal((await request(path + '/gate', {
    gateId: revised.gate.id, instance: revised.gate.instance, decision: 'approve',
  })).status, 200)
  const completed = await waitFor('completed', request, path)
  assert.ok(completed.events.some(({ type, data }) => type === 'gate.approved' && data.revision === 3))
  assert.equal((await request(path + '/review')).body.canEdit, false)
})
