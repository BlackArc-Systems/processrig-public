import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { parse, stringify } from 'yaml'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('the quoting template imports labeled Gmail messages through an approved Composio binding once', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'processrig-email-intake-'))
  const config = readConfig({ BSF_DATA_DIR: dir, BSF_PORT: '0', BSF_COMPOSIO_API_KEY: 'fixture-only' })
  const slug = 'GMAIL_FETCH_EMAILS'
  config.composio.fetchImpl = async (url, options) => {
    if (url.pathname.endsWith('/connected_accounts/ca_fixture')) {
      return Response.json({ id: 'ca_fixture', status: 'ACTIVE', toolkit: { slug: 'gmail' } })
    }
    if (url.pathname.endsWith('/tools/' + slug)) {
      return Response.json({ slug, version: 'fixture', toolkit: { slug: 'gmail' }, description: 'Search mail',
        input_parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } })
    }
    assert.ok(url.pathname.endsWith('/tools/execute/' + slug))
    assert.equal(JSON.parse(options.body).arguments.query, 'label:rfq')
    return Response.json({ successful: true, data: { messages: [
      { messageId: 'quote-123', subject: 'Request for quote', snippet: 'Quote two items from the attached list.' },
    ] } })
  }
  const app = await startServer(config)
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }) })
  const origin = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  async function request(path, body, method = body ? 'POST' : 'GET') {
    const response = await fetch(origin + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    })
    const result = await response.json()
    assert.ok(response.ok, JSON.stringify(result))
    return result
  }
  await request('/factories', { id: 'quotes', name: 'Quotes', template: 'quoting' })
  const source = await request('/factories/quotes/source')
  const manifest = parse(source.files['factory.yaml'])
  manifest['x-blackarc'].composio = [{ slug, connectedAccountId: 'ca_fixture' }]
  const saved = await request('/factories/quotes/source', {
    revision: source.revision, files: { ...source.files, 'factory.yaml': stringify(manifest) },
  }, 'PUT')
  await request('/factories/quotes/automations/mail', {
    revision: saved.revision, name: 'Email intake', cron: '0 0 29 2 *', timezone: 'UTC', enabled: true,
    blueprintId: 'coding-workflow', prompt: 'Prepare a quote from the email.',
    poll: { kind: 'composio', tool: slug, arguments: { query: 'label:rfq' },
      itemsPath: 'messages', idPath: 'messageId', titlePath: 'subject', promptPath: 'snippet' },
  }, 'PUT')
  const result = await request('/factories/quotes/automations/mail/run', {})
  assert.equal(result.matched, 1)
  assert.equal(result.created, 1)
  assert.equal(result.threads[0].title, 'Request for quote')
  const again = await request('/factories/quotes/automations/mail/run', {})
  assert.equal(again.matched, 1)
  assert.equal(again.created, 0)
})
