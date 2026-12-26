import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

const tool = (name, args) => ({ tool_calls: [{ id: name, function: { name, arguments: JSON.stringify(args) } }] })

test('a worker pauses durably, accepts input, and retries a failed stage from its approved workspace', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-stage-recovery-'))
  const factory = join(dir, 'factory')
  await mkdir(join(factory, 'workers', 'worker'), { recursive: true })
  await writeFile(join(factory, 'workers', 'worker', 'worker.md'), '---\nworkerRole: foreman\n---\nFollow the stage instructions.\n')
  await writeFile(join(factory, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Stage recovery
repositories: []
workerDefaults: { model: auto }
x-blackarc: { standaloneWorkers: [worker] }
blueprint:
  worker: worker
  start: { to: draft }
  stages:
    draft:
      worker: worker
      prompt: Draft the approved file.
      gates:
        approve: { prompt: Approve the draft?, outputs: Approval }
      to: implement
    implement:
      worker: worker
      prompt: Implement using the approved file.
      to: end
`)

  let draftStarts = 0
  let implementationStarts = 0
  let resumedInputs
  let resumedTools
  let resumedPartial
  const model = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages, tools } = JSON.parse(Buffer.concat(chunks))
    const context = JSON.parse(messages[1].content)
    const last = messages.at(-1)
    let message
    if (context.title === 'Independent thread') {
      message = { content: 'The worker slot is available.' }
    } else if (messages[0].content.includes('Draft the approved file.')) {
      if (last.role === 'user') draftStarts += 1
      message = last.role === 'user' ? tool('write_file', { path: 'approved.txt', content: 'approved baseline\n' })
        : { content: 'Draft ready.' }
    } else if (!context.operatorInputs?.length) {
      message = last.role === 'user' ? tool('write_file', { path: 'partial.txt', content: 'unfinished work\n' })
        : tool('request_input', { question: 'What tax rate applies?', reason: 'The source is missing the tax rate.' })
    } else {
      resumedInputs = context.operatorInputs
      resumedTools = tools.map(({ function: entry }) => entry.name)
      if (last.role === 'user') implementationStarts += 1
      if (implementationStarts === 1) {
        if (last.role === 'tool') resumedPartial = last.content
        message = last.role === 'user' ? tool('read_file', { path: 'partial.txt' })
          : { content: '' }
      } else if (last.role === 'user') {
        message = tool('list_files', {})
      } else if (last.tool_call_id === 'list_files') {
        message = last.content.includes('approved.txt') && !last.content.includes('partial.txt')
          ? tool('write_file', { path: 'deliverables/final.txt', content: 'verified implementation\n' })
          : { content: '' }
      } else {
        message = { content: 'Implementation complete.' }
      }
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message }] }))
  }).listen(0, '127.0.0.1')
  await once(model, 'listening')
  let app
  t.after(async () => {
    await app?.close()
    await new Promise((done) => model.close(done))
    await rm(dir, { recursive: true, force: true })
  })
  const config = readConfig({
    BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0',
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }),
  })
  config.concurrency = 1
  app = await startServer(config)
  const request = async (path, body) => fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  async function waitFor(path, status) {
    let current
    for (let attempt = 0; attempt < 120; attempt++) {
      current = await (await request(path)).json()
      if (current.status === status) return current
      if (current.status === 'failed') assert.fail(current.events.at(-1).message)
      await delay(25)
    }
    assert.fail('Expected ' + status + ', got ' + current.status)
  }

  const started = await (await request('/threads', { title: 'Recovery test', prompt: 'Implement the request.' })).json()
  const path = '/threads/' + started.id
  const waiting = await waitFor(path, 'waiting')
  assert.equal((await request(path + '/gate', { gateId: waiting.gate.id, decision: 'approve' })).status, 200)
  const paused = await waitFor(path, 'needs-input')
  assert.equal(paused.inputRequest.question, 'What tax rate applies?')
  assert.equal(paused.outputs.length, 1)
  const other = await (await request('/threads', { title: 'Independent thread', prompt: 'Run independently', blueprintId: 'worker' })).json()
  await waitFor('/threads/' + other.id, 'completed')
  await app.close()
  app = await startServer(config)
  assert.equal((await waitFor(path, 'needs-input')).inputRequest.id, paused.inputRequest.id)
  assert.equal((await request(path + '/input', { id: paused.inputRequest.id })).status, 400)

  const reply = {
    id: paused.inputRequest.id, response: 'Use 6%.', attachments: [{ name: 'rates.csv', text: 'rate\n6\n' }],
  }
  assert.equal((await request(path + '/input', reply)).status, 202)
  assert.equal((await request(path + '/input', reply)).status, 409)
  const failed = await waitFor(path, 'failed')
  assert.equal(failed.outputs.length, 1)
  assert.deepEqual(resumedInputs[0].attachments, reply.attachments)
  assert.equal(resumedInputs[0].response, reply.response)
  assert.ok(resumedTools.includes('request_input'))
  assert.match(resumedPartial, /unfinished work/)
  const failedPatch = path + '/failed-patch?attempt=' + failed.retryStageId
  assert.match(await (await request(failedPatch)).text(), /unfinished work/)
  await app.close()
  app = await startServer(config)

  assert.equal((await request(path + '/retry-stage', { attemptId: 'stale' })).status, 409)
  assert.equal((await request(path + '/retry-stage', { attemptId: failed.retryStageId })).status, 202)
  assert.equal((await request(path + '/retry-stage', { attemptId: failed.retryStageId })).status, 409)
  const finished = await waitFor(path, 'completed')
  assert.equal(draftStarts, 1)
  assert.equal(finished.outputs[0].decisions[0].approved, true)
  assert.ok(finished.events.some(({ type }) => type === 'stage.failed'))
  assert.equal(finished.failedAttempts.length, 1)
  assert.match(await (await request(failedPatch)).text(), /unfinished work/)
  const patch = await (await request(path + '/patch')).text()
  assert.match(patch, /approved baseline/)
  assert.match(patch, /verified implementation/)
  assert.doesNotMatch(patch, /partial\.txt/)
})

test('parallel recovery preserves branch patches and routes the answer to the requesting branch', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-parallel-recovery-'))
  const factory = join(dir, 'factory')
  await mkdir(join(factory, 'workers', 'worker'), { recursive: true })
  await writeFile(join(factory, 'workers', 'worker', 'worker.md'), '---\nworkerRole: foreman\n---\nFollow the stage instructions.\n')
  await mkdir(join(factory, 'workers', 'specialist'))
  await writeFile(join(factory, 'workers', 'specialist', 'worker.md'), '---\nworkerRole: custom\n---\nHandle parallel work.\n')
  await writeFile(join(factory, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Parallel recovery
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: worker
  start: { to: scope }
  stages:
    scope:
      worker: specialist
      x-blackarc: { parallel: true }
      start: { to: left }
      stages:
        left:
          worker: specialist
          prompt: Run the left branch.
          to: end
        right:
          worker: specialist
          prompt: Run the right branch.
          to: end
      to: end
`)
  let leftAttempts = 0
  let rightInputs
  const model = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { messages } = JSON.parse(Buffer.concat(chunks))
    const { operatorInputs } = JSON.parse(messages[1].content)
    const initial = messages.at(-1).role === 'user'
    let message
    if (messages[0].content.includes('Run the left branch.')) {
      if (initial) leftAttempts++
      if (!operatorInputs?.length && leftAttempts === 1) {
        message = initial ? tool('write_file', { path: 'discarded.txt', content: 'uncommitted branch edits\n' }) : { content: '' }
      } else if (!operatorInputs?.length) {
        message = tool('request_input', { question: 'Which output is required?', reason: 'The output name is ambiguous.' })
      } else {
        message = initial ? tool('write_file', { path: 'left.txt', content: operatorInputs[0].response + '\n' }) : { content: 'Left completed.' }
      }
    } else {
      rightInputs = operatorInputs
      message = initial ? tool('write_file', { path: 'right.txt', content: 'right result\n' }) : { content: 'Right completed.' }
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message }] }))
  }).listen(0, '127.0.0.1')
  await once(model, 'listening')
  let app
  t.after(async () => {
    await app?.close()
    await new Promise((done) => model.close(done))
    await rm(dir, { recursive: true, force: true })
  })
  app = await startServer(readConfig({
    BSF_DATA_DIR: join(dir, 'data'), BSF_FACTORY_DIR: factory, BSF_PORT: '0',
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }),
  }))
  const request = (path, body) => fetch('http://127.0.0.1:' + app.server.address().port + '/api/v1' + path, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  async function waitFor(path, status) {
    let current
    for (let attempt = 0; attempt < 120; attempt++) {
      current = await (await request(path)).json()
      if (current.status === status) return current
      if (current.status === 'failed') assert.fail(current.events.at(-1).message)
      await delay(25)
    }
    assert.fail('Expected ' + status + ', got ' + current.status)
  }
  const started = await (await request('/threads', { title: 'Parallel recovery test', prompt: 'Complete both parts.' })).json()
  const path = '/threads/' + started.id
  const failed = await waitFor(path, 'failed')
  const attempt = failed.failedAttempts[0]
  const branch = attempt.branches.find(({ stageId }) => stageId.endsWith('left'))
  assert.ok(branch)
  const failedPatch = path + '/failed-patch?attempt=' + attempt.id + '&branch=' + encodeURIComponent(branch.stageId)
  assert.match(await (await request(failedPatch)).text(), /uncommitted branch edits/)
  assert.equal((await request(path + '/retry-stage', { attemptId: attempt.id })).status, 202)
  const paused = await waitFor(path, 'needs-input')
  assert.equal(paused.inputRequest.stageId, branch.stageId)
  assert.equal((await request(path + '/input', { id: paused.inputRequest.id, response: 'Approved left output' })).status, 202)
  await waitFor(path, 'completed')
  assert.deepEqual(rightInputs, [])
  assert.match(await (await request(failedPatch)).text(), /uncommitted branch edits/)
  const patch = await (await request(path + '/patch')).text()
  assert.match(patch, /Approved left output/)
  assert.match(patch, /right result/)
  assert.doesNotMatch(patch, /discarded\.txt/)
})
