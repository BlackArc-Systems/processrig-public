import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'

test('operator integration settings persist managed credentials without returning secrets', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bsf-integrations-test-'))
  const environment = {
    BSF_DATA_DIR: directory,
    BSF_PORT: '0',
    BSF_TOKEN: 'operator_fixture_credential',
    BSF_PROJECTS: JSON.stringify({ local: join(directory, 'checkout') }),
    BSF_COMPOSIO_API_KEY: 'env_composio_credential',
    BSF_GITHUB_TOKEN: 'env_github_credential',
    BSF_GITHUB: JSON.stringify({ local: { repo: 'acme/default-repo' } }),
  }
  let config
  let app
  let base
  async function start() {
    config = readConfig(environment)
    app = await startServer(config)
    base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  }
  const call = (path, method = 'GET', body) => fetch(base + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + environment.BSF_TOKEN,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body && JSON.stringify(body),
  })
  const path = '/integration-settings'
  try {
    await start()
    assert.equal((await fetch(base + path)).status, 401)
    const initial = await (await call(path)).json()
    assert.equal(initial.composio.credential, 'environment')
    assert.equal(initial.github.credential, 'environment')
    assert.equal(initial.github.destinations[0].repo, 'acme/default-repo')

    const composio = await call(path + '/composio', 'PUT', { apiKey: 'managed_composio_credential' })
    assert.equal(composio.status, 200)
    assert.doesNotMatch(await composio.text(), /composio_credential/)
    assert.equal(config.composio.apiKey, 'managed_composio_credential')
    const connections = await (await call('/factories/default/connections')).json()
    assert.equal(connections.configured, true)

    const invalid = await call(path + '/github', 'PUT', { destinations: { missing: { repo: 'acme/no' } } })
    assert.equal(invalid.status, 400)
    assert.equal(config.github.destinations.get('local').repo, 'acme/default-repo')
    const github = await call(path + '/github', 'PUT', {
      token: 'managed_github_credential',
      destinations: { local: { repo: 'acme/work', base: 'development' } },
    })
    assert.equal(github.status, 200)
    assert.doesNotMatch(await github.text(), /github_credential/)
    assert.equal(config.github.token, 'managed_github_credential')
    assert.deepEqual(config.github.destinations.get('local'), { repo: 'acme/work', base: 'development' })
    const vault = join(directory, 'integration-credentials.json')
    assert.equal((await stat(vault)).mode & 0o777, 0o600)
    assert.doesNotMatch(await readFile(vault, 'utf8'), /managed_|acme\/work|development/)

    await app.close()
    app = undefined
    await start()
    assert.equal(config.composio.apiKey, 'managed_composio_credential')
    assert.equal(config.github.token, 'managed_github_credential')
    assert.equal((await call(path + '/github', 'PUT', { token: null })).status, 200)
    assert.equal(config.github.token, 'env_github_credential')
    assert.equal(config.github.destinations.get('local').repo, 'acme/work')
    assert.equal((await call(path + '/github', 'PUT', { destinations: null })).status, 200)
    assert.equal(config.github.destinations.get('local').repo, 'acme/default-repo')
    assert.equal((await call(path + '/composio', 'DELETE')).status, 200)
    assert.equal(config.composio.apiKey, 'env_composio_credential')
  } finally {
    await app?.close()
    await rm(directory, { recursive: true, force: true })
  }
})
