import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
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
    BSF_MODEL_SOL: 'local-test',
  }))
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const attachments = [{ name: 'sales.csv', text: 'sales\n8\n13\n' }]
  const response = await fetch(origin + '/threads', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Totals', prompt: 'Total the sales', blueprintId: 'sol', attachments }),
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
