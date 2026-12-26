import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { readConfig } from '../apps/server/src/config.mjs'
import { startServer } from '../apps/server/src/index.mjs'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'

async function source(root, path, contents) {
  await mkdir(join(root, path, '..'), { recursive: true })
  await writeFile(join(root, path), contents)
}

const baseFactory = (target) => cp('factories/minimal', target, {
  recursive: true, filter: (path) => !['scorers', 'benchmarks'].includes(basename(path)),
})

const verificationScorer = `---
name: Verification evidence
workers: [rivet]
labels:
  - value: verified
    score: 1
  - value: no-evidence
    score: 0
passingScore: 0.75
x-blackarc:
  method: verification
---
Require a recorded successful verification command.
`

function git(project, ...args) {
  return execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

test('OFS evaluation validation rejects duplicate labels and unlisted benchmark tasks', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bsf-bad-eval-'))
  try {
    await baseFactory(directory)
    const scorer = 'scorers/verify/scorer.md'
    await source(directory, scorer, verificationScorer.replace('value: no-evidence', 'value: verified'))
    await assert.rejects(loadFactory(directory), /scorer labels must be unique/)
    await source(directory, scorer, verificationScorer)
    await source(directory, 'benchmarks/sample/suite.yaml', 'name: Sample\nworker: rivet\n')
    await source(directory, 'benchmarks/sample/tasks/stray.yaml', '{}')
    await assert.rejects(loadFactory(directory), /task files and listed task IDs must match/)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('scorers persist classifications and benchmark variants run from the same pinned local commit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bsf-eval-'))
  const factory = join(directory, 'factory')
  const project = join(directory, 'project')
  const context = join(directory, 'context')
  const data = join(directory, 'data')
  await baseFactory(factory)
  await mkdir(project)
  git(project, 'init')
  await writeFile(join(project, 'version.txt'), 'pinned version\n')
  git(project, 'add', 'version.txt')
  git(project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Initial')
  const commit = git(project, 'rev-parse', 'HEAD')
  await writeFile(join(project, 'version.txt'), 'later version\n')
  git(project, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-am', 'Later')
  await mkdir(context)
  git(context, 'init')
  await writeFile(join(context, 'policy.txt'), 'pinned policy\n')
  git(context, 'add', 'policy.txt')
  git(context, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Pinned policy')
  const contextCommit = git(context, 'rev-parse', 'HEAD')
  await writeFile(join(context, 'policy.txt'), 'later policy\n')
  git(context, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-am', 'Later policy')
  const manifest = join(factory, 'factory.yaml')
  await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('repositories: []',
    'repositories:\n  - { owner: fixture, name: project }\n  - { owner: fixture, name: context, deferred: true }'))

  await source(factory, 'scorers/verify/scorer.md', verificationScorer)
  await source(factory, 'scorers/review/scorer.md', `---
name: Release review
scopeMode: task
labels:
  - value: approved
    score: 1
  - value: blocked
    score: 0
passingScore: 0.75
samplingRate: 0
model: fixture-judge
---
Check that the release note names the version it inspected.
`)
  await source(factory, 'benchmarks/comparison/suite.yaml', `name: Release comparison
worker: rivet
correctnessScorer:
  model: fixture-judge
configurations:
  - name: baseline
  - name: variant
    workers:
      - worker: rivet
        model: fixture-variant
tasks: [report-version]
`)
  await source(factory, 'benchmarks/comparison/tasks/report-version.yaml', `title: Report version
prompt: Read version.txt and report its contents.
successCriteria: Report the version from the task's pinned commit.
startingRepoRefs:
  - "github.com:fixture/project@${commit}"
  - "github.com:fixture/context@${contextCommit}"
x-blackarc:
  projectId: local
`)
  const requests = []
  const model = createServer(async (request, response) => {
    let incoming = ''
    for await (const chunk of request) incoming += chunk
    const body = JSON.parse(incoming)
    const tools = body.tools ?? []
    const toolResults = body.messages.filter(({ role }) => role === 'tool')
    let message
    if (body.model === 'fixture-judge') {
      const official = body.messages[0].content.includes('"approved"')
      requests.push({ model: body.model, tools })
      message = { content: JSON.stringify({ label: official ? 'approved' : 'pass', rationale: 'The version is shown in the evidence.' }) }
    } else if (toolResults.length) {
      const output = toolResults.map(({ content }) => content).join(' ')
      requests.push({ model: body.model, output })
      message = { content: 'Version: ' + output }
    } else {
      message = { tool_calls: [{ id: 'read_version', type: 'function', function: {
        name: 'read_file', arguments: '{"path":"version.txt"}',
      } }] }
      if (tools.some(({ function: tool }) => tool.name === 'read_file' && tool.parameters.properties.repository)) {
        message.tool_calls.push({ id: 'read_policy', type: 'function', function: {
          name: 'read_file', arguments: '{"path":"policy.txt","repository":"context"}',
        } })
      }
    }
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ choices: [{ message }], usage: { prompt_tokens: 12, completion_tokens: 4 } }))
  })
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve))

  let app
  let api
  const env = {
    BSF_DATA_DIR: data, BSF_FACTORY_DIR: factory, BSF_PORT: '0', BSF_PROJECTS: JSON.stringify({ local: project, context }),
    BSF_OFS_REPOSITORIES: JSON.stringify({ 'github.com:fixture/project': 'local', 'github.com:fixture/context': 'context' }),
    BSF_PROVIDERS: JSON.stringify({ fixture: { type: 'openai', defaultModel: 'fixture-worker',
      baseUrl: 'http://127.0.0.1:' + model.address().port + '/v1' } }),
  }
  async function start() {
    app = await startServer(readConfig(env))
    api = 'http://127.0.0.1:' + app.server.address().port + '/api/v1'
  }
  const get = (path) => fetch(api + path).then((response) => response.json())
  const create = (path, body) => fetch(api + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  async function wait(read, matches) {
    for (let i = 0; i < 100; i += 1) {
      const value = await read()
      if (matches(value)) return value
      await delay(35)
    }
    assert.fail('Evaluation did not reach its expected status')
  }
  try {
    await start()
    const initial = await get('/evaluations')
    assert.equal(initial.scorers.length, 2)
    assert.equal(initial.suites[0].tasks[0].id, 'report-version')
    const thread = await (await create('/threads', {
      title: 'Current version', prompt: 'Read the version', blueprintId: 'rivet', projectId: 'local',
    })).json()
    const automated = await wait(() => get('/evaluations'), ({ results }) => results.some((item) => item.status === 'completed'))
    assert.deepEqual(automated.results.map(({ scorerId, label }) => [scorerId, label]), [['verify', 'no-evidence']])
    const requestScore = await create('/evaluations/scores', { threadId: thread.id, scorerId: 'review' })
    assert.equal(requestScore.status, 202)
    await wait(() => get('/evaluations'), ({ results }) => results.some((item) => item.label === 'approved'))

    const started = await create('/evaluations/benchmarks', { suiteId: 'comparison' })
    assert.equal(started.status, 202)
    const batch = await started.json()
    const final = await wait(() => get('/evaluations'), ({ runs }) => runs.find(({ id }) => id === batch.id)?.status === 'completed')
    const trials = final.runs.find(({ id }) => id === batch.id).trials
    assert.equal(trials.length, 2)
    assert.ok(trials.every(({ passed, score, threadId, inputTokens }) => passed && score === 1 && threadId && inputTokens > 0))
    assert.deepEqual(requests.filter(({ output }) => output?.includes('pinned version')).map(({ model }) => model).sort(),
      ['fixture-variant', 'fixture-worker'])
    assert.equal(requests.filter(({ output }) => output?.includes('pinned policy')).length, 2)
    assert.ok(requests.filter(({ model }) => model === 'fixture-judge').every(({ tools }) => tools.length === 0))
    for (const trial of trials) {
      const details = await get('/threads/' + trial.threadId)
      assert.equal(details.benchmark.commit, commit)
      assert.equal(details.artifact.delivery, undefined)
    }
    assert.equal(await readFile(join(project, 'version.txt'), 'utf8'), 'later version\n')

    await app.close()
    app = undefined
    await start()
    const restored = await get('/evaluations')
    assert.equal(restored.runs[0].trials.length, 2)
    assert.equal(restored.results.length, 2)
  } finally {
    await app?.close()
    await new Promise((resolve) => model.close(resolve))
    await rm(directory, { recursive: true, force: true })
  }
})
