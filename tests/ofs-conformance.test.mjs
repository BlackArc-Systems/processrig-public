import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { checkHookPolicies, loadHookPolicies } from '../packages/factory-policy/src/hooks.mjs'

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'processrig-conformance-'))
  const file = async (path, data) => {
    const target = join(directory, path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, data)
  }
  return { directory, file, cleanup: () => rm(directory, { force: true, recursive: true }) }
}

const manifest = 'schemaVersion: "0.2.0"\nname: Compliance fixture\nrepositories: []\nworkerDefaults: { model: auto }\n'
const definition = (role, prompt, extra = '') => '---\nworkerRole: ' + role + '\n' + extra + '---\n' + prompt + '\n'

test('OFS checks repository references and containment while allowing disconnected graph components', async (t) => {
  const { directory, file, cleanup } = await fixture()
  t.after(cleanup)
  await file('workers/lead/worker.md', definition('foreman', 'Coordinate.'))
  await file('workers/reviewer/worker.md', definition('custom', 'Review.'))
  await file('factory.yaml', manifest.replace('repositories: []',
    'codeForges: [github, gitlab]\nrepositories: [{ owner: org, name: repo }]'))
  await assert.rejects(loadFactory(directory), /codeForge is required/)
  await file('factory.yaml', manifest)
  await file('workers/reviewer/worker.md', definition('custom', 'Review.', 'requiredRepos: [{ owner: org, name: absent }]\n'))
  await assert.rejects(loadFactory(directory), /repository reference is missing or ambiguous/)
  await file('workers/reviewer/worker.md', definition('custom', 'Review.'))
  const graph = 'blueprint:\n  worker: lead\n  start: { to: first }\n  stages:\n    first: { worker: lead, prompt: One, to: end }\n'
  await file('factory.yaml', manifest + graph + '    separate: { worker: reviewer, prompt: Two, to: separate }\n')
  assert.equal((await loadFactory(directory)).blueprints[0].stages.length, 2)
  await file('factory.yaml', manifest + graph + [
    '    nested:',
    '      worker: reviewer',
    '      start: { to: nested-leaf }',
    '      to: end',
    '      stages:',
    '        nested-leaf: { worker: lead, prompt: Three, to: end }',
  ].join('\n'))
  await assert.rejects(loadFactory(directory), /root foreman cannot staff nested scopes/)
})

test('blueprint-less workers respect spawnableBy and enforce factory hooks inside delegated work', async (t) => {
  const { directory, file, cleanup } = await fixture()
  const hookDirectory = join(directory, 'hook')
  await file('hook/policy.json', JSON.stringify({ version: 1, preToolUse: [{ tool: 'write_file', effect: 'deny' }] }))
  await file('factory.yaml', manifest + 'hooks:\n  - format: processrig\n    strict: true\n    path: ' + hookDirectory + '\n')
  await file('workers/lead/worker.md', definition('foreman', 'Dispatch this task.'))
  await file('workers/reviewer/worker.md', definition('custom', 'Review this task.'))
  await file('workers/other/worker.md', definition('custom', 'Other work.', 'spawnableBy: []\n'))
  const seen = []
  const llm = createServer(async (request, response) => {
    let raw = ''
    for await (const chunk of request) raw += chunk
    const body = JSON.parse(raw)
    const tools = body.tools.map(({ function: item }) => item)
    const reviewer = body.messages[0].content.includes('Review this task.')
    const result = body.messages.find(({ role }) => role === 'tool')
    let message
    if (result) {
      seen.push(result.content)
      message = { content: reviewer ? 'Reviewed under policy' : 'Delegation completed' }
    } else {
      const name = reviewer ? 'write_file' : 'delegate_worker'
      seen.push(tools.find((tool) => tool.name === name)?.parameters.properties.worker?.enum)
      const args = reviewer ? { path: 'output.txt', content: 'No write permitted' } : { worker: 'reviewer', request: 'Review.' }
      message = { tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message }] }))
  })
  await new Promise((done) => llm.listen(0, '127.0.0.1', done))
  let app
  t.after(async () => { await app?.close(); await new Promise((done) => llm.close(done)); await cleanup() })
  app = await startServer(readConfig({
    BSF_DATA_DIR: join(directory, 'data'), BSF_FACTORY_DIR: directory, BSF_PORT: '0',
    BSF_OFS_HOOK_DIRS: JSON.stringify([hookDirectory]),
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', baseUrl: 'http://127.0.0.1:' + llm.address().port, defaultModel: 'fixture' } }),
  }))
  const api = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  const response = await fetch(api + '/threads', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ blueprintId: 'lead', title: 'Conformance', prompt: 'Have a sibling review.' }),
  })
  assert.equal(response.status, 201)
  const created = await response.json()
  for (let attempt = 0; attempt < 100; attempt++) {
    const detail = await fetch(api + '/threads/' + created.id).then((result) => result.json())
    if (detail.status === 'completed') {
      assert.deepEqual(seen[0], ['reviewer'])
      assert.ok(seen.includes('A ProcessRig hook denied this tool call'))
      assert.ok(detail.events.some(({ type }) => type === 'child.completed'))
      assert.ok(detail.events.some(({ data }) => data?.issue === 'hook.denied'))
      assert.equal(detail.artifact.changed, false)
      return
    }
    if (detail.status === 'failed') assert.fail(detail.events.at(-1).message)
    await wait(25)
  }
  assert.fail('The delegated workflow did not complete')
})

test('hook decisions compose without letting a later allow override a denial', async () => {
  const fixtures = [
    { onAsk: 'fail_run', repositoryKey: 'first', path: 'policies' },
    { repositoryKey: 'second', path: 'policies' },
  ]
  const rules = await loadHookPolicies(fixtures, (key) => JSON.stringify({
    version: 1, preToolUse: [{ tool: 'write_file', pathPrefix: 'policy', effect: key === 'first' ? 'ask' : 'allow' }],
  }), assert.fail)
  assert.doesNotThrow(() => checkHookPolicies(rules, 'write_file', 'policy-note.md'))
  assert.throws(() => checkHookPolicies(rules, 'write_file', 'policy/check.yaml'), (error) => error.stop === true)
})

test('an activated Studio import keeps its resolved Git commit across restart until saved again', async (t) => {
  const { directory, file, cleanup } = await fixture()
  const catalog = join(directory, 'catalog')
  const catalogWorker = 'catalog/workers/reviewer/worker.md'
  await file(catalogWorker, definition('review', 'Initial shared instructions.'))
  const git = (...args) => execFileSync('git', args, { cwd: catalog, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim()
  const commit = () => {
    git('add', '-A')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Test catalog revision')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-b', 'main')
  const first = commit()
  const config = readConfig({
    BSF_DATA_DIR: join(directory, 'data'), BSF_PORT: '0',
    BSF_OFS_SHARED_SOURCES: JSON.stringify({ 'github.com:fixture/catalog': catalog }),
  })
  let app
  let base
  t.after(async () => { await app?.close(); await cleanup() })
  async function start() {
    app = await startServer(config)
    base = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  }
  const call = async (path, body, method = 'GET') => {
    const response = await fetch(base + path, {
      method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body),
    })
    return { status: response.status, data: await response.json() }
  }
  const files = {
    'factory.yaml': manifest,
    'workers/lead/worker.md': definition('foreman', 'Coordinate.'),
    'imports/catalog.yaml': 'source: fixture/catalog@main\nworkers: { include: [reviewer] }\n',
  }
  await start()
  const created = await call('/factories', { id: 'consumer', files }, 'POST')
  assert.equal(created.status, 201, created.data.error)
  const before = (await call('/factory?factory=consumer')).data
  assert.equal(before.imports[0].commit, first)
  await app.close()
  app = undefined
  await file(catalogWorker, definition('review', 'Updated shared instructions.'))
  const second = commit()
  await start()
  const after = (await call('/factory?factory=consumer')).data
  assert.equal(after.imports[0].commit, first)
  assert.equal(after.digest, before.digest)
  const saved = await call('/factories/consumer/source', { files, revision: before.revision }, 'PUT')
  assert.equal(saved.status, 200, saved.data.error)
  const updated = (await call('/factory?factory=consumer')).data
  assert.equal(updated.imports[0].commit, second)
  assert.notEqual(updated.revision, before.revision)
})
