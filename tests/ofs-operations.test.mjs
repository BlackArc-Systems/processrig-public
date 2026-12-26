import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { networkAllows, normalizeNetwork } from '../packages/factory-policy/src/index.mjs'

test('OFS factory applies scoped skills, runner admission, approval governance, and signed webhook targets', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'processrig-ofs-'))
  const operator = 'test-operator-ofs-example-only'
  const secret = 'test-webhook-ofs-example-only'
  const config = readConfig({
    BSF_DATA_DIR: dataDir, BSF_PORT: '0', BSF_TOKEN: operator,
    BSF_WEBHOOK_SECRETS: '{"INTAKE":"INTAKE_TEST"}', INTAKE_TEST: secret,
  })
  const app = await startServer(config)
  t.after(async () => {
    await app.close()
    await rm(dataDir, { force: true, recursive: true })
  })
  const base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const api = async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + path, {
      method, headers: { Authorization: 'Bearer ' + operator, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    return { status: response.status, data: await response.json() }
  }

  assert.equal((await api('/factories', { id: 'quality', name: 'Quality', template: 'software' })).status, 201)
  const target = '/factories/quality/source'
  const { data: source } = await api(target)
  const files = { ...source.files }
  files['skills/shared/SKILL.md'] = '---\nname: handoff\n---\nShared instructions.'
  files['workers/folio/tools/read_file.md'] = 'Read the evidence files before proposing a conclusion.'
  files['webhooks/fixture.yaml'] = [
    'authMode: signature', 'signatureScheme: github', 'secretName: INTAKE', 'x-blackarc:', '  contextPath: issue.title',
  ].join('\n')
  files['automations/fixture/automation.md'] = [
    '---', 'worker: folio', 'triggers:', '  - provider: webhook', '    event: received', '    filter:',
    '      source: fixture', '      action: opened', '---', 'Summarize the approved intake.',
  ].join('\n')
  let saved = await api(target, { files, revision: source.revision }, 'PUT')
  assert.equal(saved.status, 200, saved.data.error)
  const { data: summary } = await api('/factory?factory=quality')
  const folio = summary.workers.find(({ id }) => id === 'folio')
  assert.deepEqual(folio.skills.map(({ path }) => path), ['workers/folio/skills/handoff/SKILL.md'])
  assert.deepEqual(folio.tools, ['read_file'])
  assert.equal(summary.runners.find(({ id }) => id === 'node-linux').available, false)
  assert.ok(summary.blueprints[0].stages.some(({ promptFile }) => promptFile === 'stages/research.md'))
  assert.equal(summary.webhooks.find(({ id }) => id === 'fixture').configured, true)
  assert.ok(!JSON.stringify(summary).includes(secret))
  assert.equal((await api('/threads?factory=quality', {
    blueprintId: 'automation-fixture', title: 'Wrong entry point', prompt: 'Test.',
  })).status, 400)

  async function delivery(action, id, sign = true) {
    const body = JSON.stringify({ action, issue: { title: 'Quality intake' } })
    const signature = createHmac('sha256', secret).update(body).digest('hex')
    const response = await fetch(base + '/webhooks/quality/fixture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-GitHub-Delivery': id, 'X-Hub-Signature-256': 'sha256=' + (sign ? signature : '0'.repeat(64)) },
      body,
    })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await delivery('opened', 'original', false)).status, 401)
  assert.equal((await delivery('closed', 'unmatched')).data.matched, 0)
  const first = await delivery('opened', 'original')
  assert.equal(first.status, 202)
  assert.equal(first.data.created.length, 1)
  assert.deepEqual((await delivery('opened', 'modified-header')).data.created, [])
  const audit = await api('/factory-audit?factory=quality')
  assert.deepEqual(audit.data.events.map(({ type }) => type), ['webhook.dispatched', 'factory.source.saved', 'factory.created'])

  files['factory.yaml'] = files['factory.yaml'].replace('  specDriven: true', '  specDriven: true\n  governance:\n    requireSpecApproval: true')
  saved = await api(target, { files, revision: saved.data.revision }, 'PUT')
  assert.equal(saved.status, 200, saved.data.error)
  const blocked = await api('/threads?factory=quality', { blueprintId: 'folio', title: 'Standalone', prompt: 'Test.' })
  assert.equal(blocked.status, 422)
  assert.match(blocked.data.error, /OpenSpec approval/)

  files['workers/rivet/worker.md'] = files['workers/rivet/worker.md'].replace(/^---\n/, '---\nrunner: node-linux\n')
  saved = await api(target, { files, revision: saved.data.revision }, 'PUT')
  assert.equal(saved.status, 200, saved.data.error)
  const noRunner = await api('/threads?factory=quality', { title: 'Runner approval', prompt: 'Test.' })
  assert.equal(noRunner.status, 422)
  assert.match(noRunner.data.error, /approve its image/)
})

test('network controls intersect factory and worker hosts and apply explicit denies', () => {
  const factory = normalizeNetwork({ allowedHosts: ['jira.example', 'git.example'] })
  const worker = normalizeNetwork({ deniedHosts: ['git.example'] })
  assert.equal(networkAllows([factory, worker], 'https://jira.example/path'), true)
  assert.equal(networkAllows([factory, worker], 'https://git.example/path'), false)
  assert.equal(networkAllows([factory, worker], 'https://other.example/path'), false)
  assert.equal(networkAllows([normalizeNetwork({})], 'https://jira.example/path'), false)
})
