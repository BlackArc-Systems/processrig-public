import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('attached input reaches the worker and a model-written deliverable can be downloaded', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'bsf-deliverables-'))
  let app
  let received
  let calls = 0
  const fake = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    received = JSON.parse(body.messages[1].content)
    const message = calls++ === 0 ? { tool_calls: [{ id: 'write', function: {
      name: 'write_file', arguments: JSON.stringify({ path: 'deliverables/report.csv', content: 'total\n21\n' }),
    } }] } : { content: 'Report generated.' }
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
    BSF_DATA_DIR: folder,
    BSF_PORT: '0',
    BSF_MODEL_BASE_URL: 'http://127.0.0.1:' + fake.address().port,
    BSF_MODEL_RIVET: 'local-test',
  }))
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const attachments = [{ name: 'sales.csv', text: 'sales\n8\n13\n' }]
  const response = await fetch(origin + '/threads', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Totals', prompt: 'Total the sales', blueprintId: 'rivet', attachments }),
  })
  assert.equal(response.status, 201)
  const start = await response.json()
  assert.deepEqual(start.attachments, [{ name: 'sales.csv', size: 11 }])
  const path = origin + '/threads/' + start.id
  for (let i = 0; i < 100; i += 1) {
    const detail = await (await fetch(path)).json()
    if (detail.status === 'failed') assert.fail(detail.events.at(-1).message)
    if (detail.status === 'completed') {
      assert.deepEqual(received.attachments, attachments)
      assert.deepEqual(detail.artifact.files, [{ path: 'deliverables/report.csv', size: 9 }])
      const file = await fetch(path + '/file?path=deliverables%2Freport.csv')
      assert.equal(file.status, 200)
      assert.equal(await file.text(), 'total\n21\n')
      assert.equal((await fetch(path + '/file?path=sales.csv')).status, 404)
      return
    }
    await delay(30)
  }
  assert.fail('Deliverable generation timed out')
})

test('operator and worker artifact revisions stay isolated until approval', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'processrig-gate-deliverable-'))
  const factory = join(folder, 'factory')
  const dataDir = join(folder, 'data')
  await mkdir(join(factory, 'workers', 'reviewer'), { recursive: true })
  await writeFile(join(factory, 'factory.yaml'), `schemaVersion: '0.2.0'
name: Deliverable approval
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: reviewer
  start: { to: draft }
  stages:
    draft:
      worker: reviewer
      prompt: Produce a CSV deliverable.
      gates:
        check: { prompt: Approve the CSV?, outputs: Approval }
      to: end
`)
  await writeFile(join(factory, 'workers', 'reviewer', 'worker.md'), '---\nworkerRole: foreman\n---\nReview the deliverable.')
  const calls = []
  const model = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const input = JSON.parse(Buffer.concat(chunks))
    const context = JSON.parse(input.messages[1].content)
    const toolResult = input.messages.find(({ role }) => role === 'tool')
    let message
    if (toolResult) {
      calls.push(toolResult.content)
      message = { content: 'Report ready to review.' }
    } else {
      if (context.reviewFeedback) calls.push(context.reviewFeedback)
      message = { tool_calls: [{ id: 'write', function: { name: 'write_file', arguments: JSON.stringify({
        path: 'deliverables/report.csv', content: context.reviewFeedback ? 'total\n23\n' : 'total\n21\n',
      }) } }] }
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message }] }))
  })
  let app
  t.after(async () => { await app?.close(); await new Promise(resolve => model.close(resolve)); await rm(folder, { recursive: true, force: true }) })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  app = await startServer(readConfig({
    BSF_FACTORY_DIR: factory, BSF_DATA_DIR: dataDir, BSF_PORT: '0',
    BSF_PROVIDERS: JSON.stringify({ local: { type: 'openai', baseUrl: 'http://127.0.0.1:' + model.address().port, defaultModel: 'fixture' } }),
    BSF_DEFAULT_PROVIDER: 'local',
  }))
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const request = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    })
    return { status: response.status, body: await response.json() }
  }
  const { body: start } = await request('/threads', { title: 'CSV review', prompt: 'Check the total.' })
  const path = '/threads/' + start.id
  const report = join(dataDir, 'workspaces', start.id, 'repo', 'deliverables', 'report.csv')
  async function waitFor(status) {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { body } = await request(path)
      if (body.status === status) return body
      if (body.status === 'failed') assert.fail(body.events.at(-1).message)
      await delay(25)
    }
    assert.fail('Timed out waiting for ' + status)
  }
  await waitFor('waiting')
  const { body: review } = await request(path + '/review')
  assert.deepEqual(review.files, [{ path: 'deliverables/report.csv', text: 'total\n21\n' }])
  const edit = await request(path + '/review', {
    id: review.id, revision: 1, path: 'deliverables/report.csv', text: 'total\n22\n',
  }, 'PUT')
  assert.equal(edit.status, 200)
  assert.equal(await readFile(report, 'utf8'), 'total\n21\n')
  assert.equal((await request(path + '/review', { id: review.id, revision: 2, note: 'Use the verified total of 23.' })).status, 202)
  const updated = await waitFor('waiting')
  assert.equal(updated.review.revision, 3, JSON.stringify(updated.events.at(-1)))
  assert.ok(calls.includes('Use the verified total of 23.'))
  assert.equal(await readFile(report, 'utf8'), 'total\n21\n')
  assert.equal((await request(path + '/review?revision=2')).body.files[0].text, 'total\n22\n')
  await request(path + '/gate', { gateId: updated.gate.id, instance: updated.gate.instance, decision: 'approve' })
  await waitFor('completed')
  const downloaded = await fetch(base + path + '/file?path=deliverables%2Freport.csv')
  assert.equal(await downloaded.text(), 'total\n23\n')
})
