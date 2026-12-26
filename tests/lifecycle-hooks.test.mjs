import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('required lifecycle hooks cross factories, release the worker slot and resume once after restart', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'processrig-hooks-'))
  const config = readConfig({ BSF_DATA_DIR: folder, BSF_PORT: '0', BSF_CONCURRENCY: '1' })
  let runtime = await startServer(config)
  t.after(async () => {
    await runtime.close()
    await rm(folder, { recursive: true, force: true })
  })
  async function call(path, body, method = body ? 'POST' : 'GET', status = 200) {
    const response = await fetch('http://127.0.0.1:' + runtime.server.address().port + '/api/v1' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  async function eventually(id, predicate) {
    for (let hit = 0; hit < 100; hit++) {
      const run = await call('/threads/' + id)
      if (predicate(run)) return run
      await delay(20)
    }
    assert.fail(JSON.stringify(await call('/threads/' + id)))
  }
  const source = '/factories/intake'
  const path = source + '/automations/quality'
  await call('/factories', { id: 'intake', name: 'Intake', template: 'aldc' }, 'POST', 201)
  const targets = await call(source + '/automation-options')
  assert.ok(targets.targets.some(({ id }) => id === 'default'))
  const { revision } = await call(source + '/source')
  const rule = {
    revision, name: 'Quality review', prompt: 'Review the intake.', blueprintId: 'coding-workflow', enabled: true,
    hook: { event: 'stage.completed', filter: { blueprint: 'folio', stage: 'work' }, targetFactory: 'default',
      waitForCompletion: true, includeOutput: true },
  }
  await call(path, { ...rule, hook: { ...rule.hook, event: 'model.started' } }, 'PUT', 422)
  const created = await call(path, rule, 'PUT')
  await call(path, { ...rule, revision: created.revision }, 'PUT', 409)
  await call(path, { ...rule, revision: created.revision, replace: true }, 'PUT')
  await call(path + '/run', {}, 'POST', 400)
  const other = await call('/threads?factory=intake', { title: 'Unmatched', prompt: 'Write this draft', blueprintId: 'rivet' }, 'POST', 201)
  const unmatched = await eventually(other.id, ({ status }) => status === 'completed')
  assert.equal(unmatched.events.some(({ type }) => type.startsWith('hook.')), false)

  const start = () => call('/threads?factory=intake', { title: 'Intake', prompt: 'Write this draft', blueprintId: 'folio' }, 'POST', 201)
  const { id } = await start()
  const parked = await eventually(id, (run) => run.status === 'hook-wait' && run.hookWait.children.length === 1)
  const child = await eventually(parked.hookWait.children[0].id, ({ status }) => status === 'waiting')
  assert.equal(child.factoryId, 'default')
  assert.equal(child.hookParent.id, id)
  assert.equal(parked.events.some(({ type }) => type === 'thread.completed'), false)

  await runtime.close()
  runtime = await startServer(config)
  assert.equal((await call('/threads/' + id)).status, 'hook-wait')
  assert.equal((await call('/threads?factory=default')).threads.length, 1)
  await call('/threads/' + child.id + '/gate', { decision: 'approve', gateId: child.gate.id, instance: child.gate.instance })
  const finished = await eventually(id, ({ status }) => status === 'completed')
  assert.equal(finished.events.filter(({ type }) => type === 'hook.dispatched').length, 1)
  assert.equal(finished.events.filter(({ type }) => type === 'hook.resumed').length, 1)

  const base = await start()
  const waiting = await eventually(base.id, (run) => run.hookWait?.children.length === 1)
  const declined = await eventually(waiting.hookWait.children[0].id, ({ status }) => status === 'waiting')
  await call('/threads/' + declined.id + '/gate', { decision: 'reject', gateId: declined.gate.id, instance: declined.gate.instance })
  await eventually(base.id, ({ status }) => status === 'failed')

  const canceling = await start()
  const blocked = await eventually(canceling.id, (run) => run.hookWait?.children.length === 1)
  const unfinished = await eventually(blocked.hookWait.children[0].id, ({ status }) => status === 'waiting')
  await call('/threads/' + canceling.id + '/cancel', {})
  assert.equal((await call('/threads/' + unfinished.id)).status, 'canceled')

  const current = await call(source + '/source')
  await call(source + '/automations/background', {
    revision: current.revision, name: 'Background note', prompt: 'Write a note', blueprintId: 'folio', enabled: true,
    hook: { event: 'thread.created', filter: { blueprint: 'folio' } },
  }, 'PUT')
  await call(path, { revision: (await call(source + '/source')).revision, enabled: false }, 'PATCH')
  const background = await start()
  const done = await eventually(background.id, ({ status }) => status === 'completed')
  const dispatched = done.events.filter(({ type }) => type === 'hook.dispatched')
  assert.equal(dispatched.length, 1)
  const bgChild = await eventually(dispatched[0].data.childId, ({ status }) => status === 'completed')
  assert.equal(bgChild.events.some(({ type }) => type === 'hook.dispatched'), false)
})

test('tool events filter by exact name and carry metadata without tool arguments', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'processrig-tool-hooks-'))
  let app
  let childInput
  const fake = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks))
    const input = JSON.parse(messages[1].content)
    let message = { content: 'Done.' }
    if (input.request === 'Record lifecycle evidence') childInput = input
    else if (!messages.some(({ role }) => role === 'tool')) {
      message = { tool_calls: [{ id: 'read', function: {
        name: 'read_file', arguments: '{"path":"private-fixture.md"}',
      } }] }
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message }] }))
  })
  t.after(async () => {
    await app?.close()
    await new Promise((resolve) => fake.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve))
  app = await startServer(readConfig({
    BSF_DATA_DIR: folder, BSF_PORT: '0', BSF_MODEL_BASE_URL: 'http://127.0.0.1:' + fake.address().port,
    BSF_MODEL_RIVET: 'local-test', BSF_MODEL_FOLIO: 'local-test',
  }))
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  async function call(path, body, method = body ? 'POST' : 'GET', status = 200) {
    const response = await fetch(origin + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body) })
    const result = await response.json()
    assert.equal(response.status, status, JSON.stringify(result))
    return result
  }
  await call('/factories', { id: 'model-hooks', name: 'Model hooks', template: 'aldc' }, 'POST', 201)
  const { revision } = await call('/factories/model-hooks/source')
  await call('/factories/model-hooks/automations/record', {
    revision, name: 'Tool diagnostic', prompt: 'Record lifecycle evidence', blueprintId: 'folio', enabled: true,
    hook: { event: 'tool.finished', filter: { blueprint: 'rivet', tool: 'read_file', ok: false } },
  }, 'PUT')
  const run = await call('/threads?factory=model-hooks', { title: 'Tool check', prompt: 'Check a file', blueprintId: 'rivet' }, 'POST', 201)
  for (let i = 0; i < 100 && !childInput; i++) await delay(20)
  const evidence = childInput?.externalEventEvidence.context
  assert.equal(evidence?.runId, run.id)
  assert.equal(evidence.event, 'tool.finished')
  assert.equal(evidence.tool, 'read_file')
  assert.equal(evidence.ok, false)
  assert.equal(JSON.stringify(evidence).includes('private-fixture.md'), false)
})
