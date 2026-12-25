import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { loadFactory } from '../packages/ofs-loader/src/index.mjs'
import { readSharedRegistrations } from '../packages/ofs-loader/src/shared.mjs'
import { renderSharedPrompt } from '../packages/ofs-loader/src/shared-prompts.mjs'

async function file(root, name, content) {
  const target = join(root, name)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content)
}

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}
function commit(root) {
  git(root, 'add', '-A')
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Shared fixture')
  return git(root, 'rev-parse', 'HEAD')
}

test('shared settings, prompt parameters, staffing, gate overrides, and canonical runners resolve from pinned Git', async () => {
  const root = await mkdtemp(join(tmpdir(), 'processrig-shared-'))
  try {
    const factory = join(root, 'consumer')
    const repository = join(root, 'components')
    await mkdir(repository)
    git(repository, 'init', '-b', 'main')
    await file(repository, 'catalog/warp-factory-component-exports.yaml', `schemaVersion: '0.2.0'
bundles:
  review:
    blueprints: [standard]
    settings: [org]
    workers: [Foreman, Code Reviewer, experimental]
    runners: [linux]
    skills: [release-guide]
`)
    await file(repository, 'catalog/settings/base.yaml', 'workerDefaults: { model: auto }\ndescription: Base\n')
    await file(repository, 'catalog/settings/org.yaml', 'extends: base\ndescription: Shared review settings\n')
    await file(repository, 'catalog/workers/Foreman/worker.md', '---\nworkerRole: foreman\n---\nGuide the review.\n')
    await file(repository, 'catalog/workers/Code Reviewer/worker.md', `---
workerRole: review
model: auto
runner: linux
---
Review changed behavior.
<slot name="additional_instructions"/>
`)
    await file(repository, 'catalog/workers/experimental/worker.md', '---\n{}\n---\nExperiment.\n')
    await file(repository, 'catalog/workers/Code Reviewer/skills/extra/SKILL.md',
      '---\nname: review-notes\n---\nVerify the release notes match the work.\n')
    await file(repository, 'catalog/runners/linux.yaml', `platform:
  linux:
    dockerImage: node:22-bookworm-slim
instanceShape:
  vcpus: 2
  memoryGb: 1
`)
    await file(repository, 'catalog/skills/global/SKILL.md', '---\nname: release-guide\n---\nWrite one line per change.\n')
    await file(repository, 'catalog/blueprints/standard/blueprint.yaml', `worker: Foreman
start: { to: review }
stages:
  review:
    worker: Code Reviewer
    prompt: { file: stages/review.md }
    gates:
      review:
        prompt: Review the change?
        outputs: approve or reject
    to: end
`)
    await file(repository, 'catalog/blueprints/standard/stages/review.md', `Assess the patch.
<choice name="depth" default="light">
  <when value="light">Run a quick review.</when>
  <when value="deep">Run a detailed review.</when>
</choice>
`)
    const first = commit(repository)
    git(repository, 'tag', 'main')
    await file(repository, 'catalog/workers/experimental/worker.md', '---\n{}\n---\nDo not select this.\n')
    const second = commit(repository)
    await file(repository, 'catalog/workers/Code Reviewer/worker.md', 'uncommitted changes must not be read')

    await file(factory, 'factory.yaml', `schemaVersion: '0.2.0'
name: Shared test
repositories: []
extends: platform/org
blueprint:
  extends: platform/standard
  staffing:
    foreman: coordinator
  workers:
    platform/Code Reviewer: reviewer
  params:
    review:
      depth: deep
  gateOverrides:
    review:
      review:
        prompt: Confirm review evidence
`)
    await file(factory, 'imports/platform.yml', `source: github.com:fixture/components@main
path: catalog
bundles: [review]
workers:
  include: [Code Reviewer]
  exclude: [exper*]
`)
    await file(factory, 'workers/coordinator/worker.md', '---\nextends: platform/Foreman\n---\n')
    await file(factory, 'workers/reviewer/worker.md', `---
extends: platform/Code Reviewer
params:
  additional_instructions: Verify unit coverage.
---
Read the release checklist.
`)
    await file(factory, 'runners/@platform/linux.yaml', 'description: Local review runner\n')
    const sharedSources = readSharedRegistrations({ BSF_OFS_SHARED_SOURCES: JSON.stringify({ 'github.com:fixture/components': repository }) })
    const applied = await loadFactory(factory, { sharedSources })
    assert.equal(applied.description, undefined)
    assert.equal(applied.blueprints[0].description, 'Shared review settings')
    assert.equal(applied.blueprints[0].worker, 'coordinator')
    assert.match(applied.blueprints[0].stages[0].prompt, /detailed review/)
    assert.equal(applied.blueprints[0].stages[0].gates[0].prompt, 'Confirm review evidence')
    assert.deepEqual(applied.workers.map(({ id }) => id).sort(), ['coordinator', 'reviewer'])
    const reviewer = applied.workers.find(({ id }) => id === 'reviewer')
    assert.match(reviewer.prompt, /Read the release checklist/)
    assert.doesNotMatch(reviewer.prompt, /Verify unit coverage|uncommitted changes/)
    assert.equal(reviewer.runner, '@platform/linux')
    assert.ok(reviewer.skills.some(({ name }) => name === 'review-notes'))
    assert.ok(applied.skills.some(({ name }) => name === 'release-guide'))
    assert.equal(applied.runners[0].description, 'Local review runner')
    assert.equal(applied.imports[0].commit, second)
    assert.equal(applied.imports[0].components.find(({ kind }) => kind === 'runners').status, 'overridden')
    assert.equal(applied.imports[0].components.some(({ name }) => name === 'experimental'), false)
    const older = await loadFactory(factory, { sharedSources, pins: { platform: first } })
    assert.equal(older.imports[0].commit, first)
    assert.equal(older.imports[0].ref, 'main')
    assert.notEqual(older.digest, applied.digest)
    await assert.rejects(loadFactory(factory), /not registered/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('shared repository settings cycles, traversal paths, and missing components fail closed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'processrig-shared-errors-'))
  try {
    const factory = join(root, 'consumer')
    const repository = join(root, 'components')
    await mkdir(repository)
    git(repository, 'init', '-b', 'main')
    await file(repository, 'settings/one.yaml', 'extends: two\n')
    await file(repository, 'settings/two.yaml', 'extends: one\n')
    commit(repository)
    await file(factory, 'factory.yaml', `schemaVersion: '0.2.0'
name: Cycle test
repositories: []
extends: example/one
`)
    await file(factory, 'workers/foreman/worker.md', '---\nworkerRole: foreman\n---\nReview work.\n')
    const sharedSources = readSharedRegistrations({ BSF_OFS_SHARED_SOURCES: JSON.stringify({ 'fixture/components': repository }) })
    const prefix = 'source: fixture/components\nsettings:\n  include: [one]\n'
    await file(factory, 'imports/example.yaml', prefix)
    await assert.rejects(loadFactory(factory, { sharedSources }), /inheritance cycle/)
    await file(factory, 'imports/example.yaml', prefix + 'path: ../etc\n')
    await assert.rejects(loadFactory(factory, { sharedSources }), /path/)
    await file(factory, 'imports/example.yaml', prefix.replace('[one]', '[missing]'))
    await assert.rejects(loadFactory(factory, { sharedSources }), /matched no component/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('structured prompts preserve literal fenced markup and allow clearing slots', () => {
  const source = [
    '<slot name="user_instruction"><default>Default</default></slot>',
    '```markdown',
    '<slot name="literal"/>',
    '```',
  ].join('\n')
  const output = renderSharedPrompt(source, { user_instruction: { text: '' } })
  assert.match(output, /<slot name="literal"\/>/)
  assert.doesNotMatch(output, /Default/)
  assert.throws(() => renderSharedPrompt(source, { unknown: 'test' }), /Unknown prompt parameter/)
})

test('cross-source worker parents use registered Git and get independent commit pins', async () => {
  const root = await mkdtemp(join(tmpdir(), 'processrig-shared-cross-source-'))
  try {
    const factory = join(root, 'factory')
    const platform = join(root, 'platform')
    const base = join(root, 'base')
    for (const repository of [platform, base]) {
      await mkdir(repository)
      git(repository, 'init', '-b', 'main')
    }
    await file(base, 'catalog/workers/reviewer/worker.md', '---\nworkerRole: review\n---\nCheck release metadata.\n')
    const baseCommit = commit(base)
    await file(platform, 'workers/release/worker.md', `---
extends:
  source: github.com:fixture/base@main
  path: catalog
  name: reviewer
---
`)
    commit(platform)
    await file(factory, 'factory.yaml', `schemaVersion: '0.2.0'
name: Shared cross source
repositories: []
workerDefaults: { model: auto }
blueprint:
  worker: foreman
  start: { to: review }
  stages:
    review:
      worker: platform/release
      prompt: Assess the release.
      to: end
`)
    await file(factory, 'workers/foreman/worker.md', '---\nworkerRole: foreman\n---\nRun the release check.\n')
    await file(factory, 'imports/platform.yaml', 'source: github.com:fixture/platform\nworkers: { include: [release] }\n')
    const sharedSources = new Map([['github.com:fixture/platform', platform]])
    await assert.rejects(loadFactory(factory, { sharedSources }), /not registered/)
    sharedSources.set('github.com:fixture/base', base)
    const selected = await loadFactory(factory, { sharedSources })
    const source = selected.imports.find((row) => !row.declared)
    assert.equal(source.commit, baseCommit)
    assert.equal(selected.blueprints[0].stages[0].worker, '@platform/release')
    assert.match(selected.workers.find(({ id }) => id === '@platform/release').prompt, /Check release metadata/)
    await file(base, 'catalog/workers/reviewer/worker.md', '---\nworkerRole: review\n---\nCheck dependency versions.\n')
    commit(base)
    const pinned = await loadFactory(factory, { sharedSources, pins: { [source.alias]: baseCommit } })
    assert.equal(pinned.digest, selected.digest)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
