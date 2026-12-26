import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { nextSchedule, normalizeSchedules, scheduleSlot } from '../packages/automation/src/index.mjs'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('calendar triggers honor the configured timezone and match only the due minute', () => {
  const [schedule] = normalizeSchedules([{ provider: 'schedule', schedule: { cron: '0 9 * * MON-FRI' } }], {
    timezone: 'America/Chicago',
  })
  assert.equal(scheduleSlot(schedule, Date.parse('2026-12-25T15:00:32Z')), '2026-12-25T15:00:00.000Z')
  assert.equal(scheduleSlot(schedule, Date.parse('2026-12-25T15:01:00Z')), null)
  assert.equal(nextSchedule(schedule, Date.parse('2026-12-25T16:00:00Z')).toISOString(), '2026-12-28T15:00:00.000Z')
})

test('tool schedules create one thread per event across repeated polls and process restarts', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'processrig-schedule-'))
  let sourceRequests = 0
  const source = createServer((_request, response) => {
    sourceRequests += 1
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ issues: [{ key: 'LAB-7', title: 'Attachment intake', notes: 'Fixture evidence' }] }))
  })
  let runtime
  t.after(async () => {
    await runtime?.close()
    await new Promise((resolve) => source.close(resolve))
    await rm(folder, { recursive: true, force: true })
  })
  await new Promise((resolve) => source.listen(0, '127.0.0.1', resolve))
  const config = readConfig({
    BSF_DATA_DIR: folder, BSF_PORT: '0',
    BSF_HTTP_TOOLS: JSON.stringify({
      tickets: {
        url: 'http://127.0.0.1:' + source.address().port + '/tickets',
        description: 'List matching tickets', parameters: { type: 'object', properties: {} }, automationSafe: true,
      },
    }),
  })
  async function call(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch('http://127.0.0.1:' + runtime.server.address().port + '/api/v1' + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    })
    return { status: response.status, payload: await response.json() }
  }
  runtime = await startServer(config)
  assert.equal((await call('/factories', { id: 'scheduled', name: 'Scheduled work', template: 'aldc' })).status, 201)
  const manifest = '/factories/scheduled/source'
  const { payload: initial } = await call(manifest)
  initial.files['factory.yaml'] += '\n'
  initial.files['factory.yaml'] = initial.files['factory.yaml'].replace('x-blackarc:\n', 'x-blackarc:\n  customTools: [tickets]\n')
  const { payload: { revision } } = await call(manifest, initial, 'PUT')
  assert.ok(revision)
  const path = '/factories/scheduled/automations/jira-fixture'
  assert.equal((await call(path, {
    revision, name: 'Ticket checks', prompt: 'Summarize the matched issue alongside the task policy.',
    cron: '* * * * *', timezone: 'UTC', enabled: true, blueprintId: 'folio',
    poll: { kind: 'http', tool: 'tickets', itemsPath: 'issues', idPath: 'key' },
  }, 'PUT')).status, 200)
  const first = (await call(path + '/run', {})).payload
  const list = (await call('/threads?factory=scheduled')).payload.threads
  assert.equal(first.matched, 1)
  assert.equal(list.length, 1)
  assert.equal(list[0].title, 'Attachment intake')
  assert.ok(!JSON.stringify(list[0]).includes('Fixture evidence'))
  await runtime.close()
  runtime = await startServer(config)
  const second = (await call(path + '/run', {})).payload
  assert.equal(second.created, 0)
  assert.equal((await call('/threads?factory=scheduled')).payload.threads.length, 1)
  assert.ok(sourceRequests >= 2)
})
