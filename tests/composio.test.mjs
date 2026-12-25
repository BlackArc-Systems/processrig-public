import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createComposioAuthLink, listComposioAccounts, loadComposioTools, normalizeComposioBindings,
} from '../packages/composio/src/index.mjs'

const githubTool = 'GITHUB_GET_A_REPOSITORY'
const binding = { slug: githubTool, connectedAccountId: 'ca_test', userId: 'ops' }
const apiKey = 'test-secret-key'

function fixture({ status = 'ACTIVE', toolkit = 'github' } = {}) {
  const requests = []
  const account = {
    id: binding.connectedAccountId,
    status,
    user_id: binding.userId,
    alias: 'Scoped GitHub',
    toolkit: { slug: toolkit },
    auth_config: { is_disabled: false },
    state: { access_token: 'account-secret' },
  }
  return {
    requests,
    apiKey,
    async fetchImpl(url, input) {
      assert.equal(url.origin, 'https://backend.composio.dev')
      assert.equal(input.headers['x-api-key'], apiKey)
      assert.equal(input.redirect, 'error')
      requests.push(url.pathname)
      switch (url.pathname.split('/').slice(3).join('/')) {
        case 'connected_accounts/ca_test':
          return Response.json(account)
        case 'connected_accounts/link':
          assert.deepEqual(JSON.parse(input.body), { auth_config_id: 'ac_test', user_id: 'ops' })
          return Response.json({ redirect_url: 'https://connect.composio.dev/link/example',
            expires_at: '2027-01-01T00:00:00.000Z', connected_account_id: 'ca_test', link_token: 'auth-secret' })
        case 'tools/' + githubTool:
          assert.equal(url.searchParams.get('version'), 'latest')
          return Response.json({
            slug: githubTool,
            toolkit: { slug: 'github' },
            version: '20260101_00',
            description: 'Read a repository',
            input_parameters: { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'],
              additionalProperties: false },
          })
        case 'tools/execute/' + githubTool:
          assert.deepEqual(JSON.parse(input.body), { arguments: { repo: 'factory' }, connected_account_id: 'ca_test',
            user_id: 'ops', version: '20260101_00' })
          return Response.json({ successful: true,
            data: { name: 'factory', note: apiKey, nested: { access_token: 'oauth-secret' } } })
        default:
          throw new Error('Unexpected Composio request')
      }
    },
  }
}

test('only approved read tools execute with pinned connection and schema, and return redacted output', async () => {
  const config = fixture()
  assert.throws(() => normalizeComposioBindings([{ ...binding, slug: 'GMAIL_SEND_EMAIL' }]), /read-only/)
  assert.throws(() => normalizeComposioBindings([binding, binding]), /bound once/)
  const [tool] = await loadComposioTools(config, [binding])
  assert.equal(tool.definition.function.name, githubTool)
  await assert.rejects(tool.execute({ repo: 'factory', connected_account_id: 'ca_someone_else' }), /tool schema/)
  assert.deepEqual(JSON.parse(await tool.execute({ repo: 'factory' })), {
    name: 'factory', note: '[redacted]', nested: { access_token: '[redacted]' },
  })
  assert.equal(config.requests.filter((path) => path.includes('/execute/')).length, 1)
})

test('inactive and mismatched Composio accounts fail closed, summaries omit credentials', async () => {
  await assert.rejects(loadComposioTools(fixture({ status: 'EXPIRED' }), [binding]), /active/)
  await assert.rejects(loadComposioTools(fixture({ toolkit: 'slack' }), [binding]), /match/)
  const config = fixture()
  const accounts = await listComposioAccounts(config, ['ca_test', 'ca_test'])
  assert.deepEqual(accounts, [{ id: 'ca_test', toolkit: 'github', status: 'ACTIVE', alias: 'Scoped GitHub' }])
  const link = await createComposioAuthLink(config, { authConfigId: 'ac_test', userId: 'ops' })
  assert.deepEqual(link, { connectedAccountId: 'ca_test', expiresAt: '2027-01-01T00:00:00.000Z',
    url: 'https://connect.composio.dev/link/example' })
})
