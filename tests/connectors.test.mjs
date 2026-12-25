import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadMcpTools, readMcpConfig } from '../packages/mcp-tools/src/index.mjs'
import { mapEvents, pollEventSource, readEventSourceConfig } from '../packages/event-sources/src/index.mjs'

const schema = {
  type: 'object',
  properties: { id: { type: 'integer' } },
  required: ['id'],
  additionalProperties: false,
}
const endpoint = 'http://127.0.0.1:9123/mcp'
const token = 'test-mcp-credential'

function mcpFixture(tools) {
  const calls = []
  const send = async (request, options) => {
    assert.equal(request.url, endpoint)
    assert.equal(request.headers.get('authorization'), 'Bearer ' + token)
    assert.equal(options.redirect, 'error')
    if (request.method === 'GET') return new Response(null, { status: 405 })
    if (request.method === 'DELETE') {
      assert.equal(request.headers.get('mcp-session-id'), 'fixture-session')
      calls.push('terminate')
      return new Response(null, { status: 204 })
    }
    const { method, id, params } = await request.json()
    calls.push(method)
    const result = (value, headers) => Response.json({ jsonrpc: '2.0', id, result: value }, { headers })
    switch (method) {
      case 'server/discover': return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } })
      case 'initialize':
        return result({ protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } },
          { 'mcp-session-id': 'fixture-session' })
      case 'notifications/initialized': return new Response(null, { status: 202 })
      case 'tools/list':
        assert.equal(request.headers.get('mcp-session-id'), 'fixture-session')
        return result({ tools })
      case 'tools/call':
        assert.deepEqual(params.arguments, { id: 7 })
        assert.equal(params.name, 'issue.get')
        return result({ content: [{ type: 'text', text: 'Issue' }], structuredContent: { title: 'Request', info: token, api_key: 'secret' } })
      default: throw new Error('Unexpected fixture operation')
    }
  }
  return { calls, send }
}

test('MCP negotiates Streamable HTTP, enforces exact host allowance and redacts tool output', async () => {
  const config = readMcpConfig({
    BSF_MCP_SERVERS: JSON.stringify({ jira: { url: endpoint, tokenEnv: 'MCP_TOKEN', tools: ['issue.get', 'issue.write'] } }),
    MCP_TOKEN: token,
  })
  const fixture = mcpFixture([
    { name: 'issue.get', description: 'Read an issue', inputSchema: schema, annotations: { readOnlyHint: true } },
    { name: 'issue.write', inputSchema: schema, annotations: { readOnlyHint: false } },
  ])
  await assert.rejects(loadMcpTools(config, { jira: ['unknown'] }, undefined, fixture.send), /explicitly allowed/)
  assert.deepEqual(fixture.calls, [])
  await assert.rejects(loadMcpTools(config, { jira: ['issue.write'] }, undefined, fixture.send), /read-only/)
  const session = await loadMcpTools(config, { jira: ['issue.get'] }, undefined, fixture.send)
  try {
    const [tool] = session.tools
    assert.equal(tool.provider, 'jira')
    assert.equal(tool.toolName, 'issue.get')
    assert.equal(tool.readOnly, true)
    assert.match(tool.definition.function.name, /^mcp_jira_issue_get_[a-f0-9]{16}$/)
    await assert.rejects(tool.execute({ id: '7' }), /schema/)
    assert.deepEqual(JSON.parse(await tool.execute({ id: 7 })), { title: 'Request', info: '[redacted]', api_key: '[redacted]' })
    assert.equal(fixture.calls.filter((method) => method === 'tools/call').length, 1)
  } finally {
    await session.close()
  }
  assert.ok(fixture.calls.includes('terminate'))
})

test('event mappings normalize configured paths without copying credential fields', () => {
  const mapped = mapEvents(JSON.stringify({
    tasks: [
      { key: 7, name: 'Fix display', note: 'Show prices as decimals.', credential: 'secret', updated: '1' },
      { key: 7, name: 'duplicate', updated: '1' },
      { key: 7, name: 'Changed', updated: '2' },
      { name: 'missing ID', updated: '2' },
    ],
  }), { itemsPath: 'tasks', idPath: 'key', titlePath: 'name', promptPath: 'note', revisionPath: 'updated' })
  assert.deepEqual(mapped.map(({ title }) => title), ['Fix display', 'Changed'])
  assert.notEqual(mapped[0].id, mapped[1].id)
  assert.equal(mapped[0].prompt, 'Show prices as decimals.')
  assert.equal(JSON.parse(mapped[0].context).credential, '[redacted]')
  assert.throws(() => mapEvents('{}', { itemsPath: '__proto__' }), /own-property/)
})

test('Jira enhanced search pages with configured credentials and preserves event scope', async () => {
  const config = readEventSourceConfig({
    BSF_EVENT_SOURCES: JSON.stringify({ jira: {
      type: 'jira', url: 'https://example.atlassian.net', jql: 'project = TEST',
      tokenEnv: 'JIRA_TOKEN', emailEnv: 'JIRA_EMAIL', revisionPath: 'fields.updated',
    } }),
    JIRA_TOKEN: 'fixture-jira-token', JIRA_EMAIL: 'ops@example.test',
  })
  const requests = []
  const events = await pollEventSource(config, 'jira', undefined, async (url, options) => {
    assert.equal(url, 'https://example.atlassian.net/rest/api/3/search/jql')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('ops@example.test:fixture-jira-token').toString('base64'))
    const body = JSON.parse(options.body)
    requests.push(body)
    return Response.json({
      issues: [{ id: '1', key: 'TEST-1', fields: {
        summary: 'Add report', updated: '2026-12-01',
        description: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Please add a report.' }] }] },
        access_token: 'fixture-jira-token',
      } }],
      ...(!body.nextPageToken ? { nextPageToken: 'page-2' } : { isLast: true }),
    })
  })
  assert.equal(requests[0].jql, 'project = TEST')
  assert.equal(requests[1].nextPageToken, 'page-2')
  assert.equal(events.length, 1)
  assert.equal(events[0].prompt, 'Please add a report.')
  assert.doesNotMatch(events[0].context, /fixture-jira-token/)
})
