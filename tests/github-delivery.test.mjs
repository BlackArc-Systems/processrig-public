import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createGitHubDelivery, readGitHubConfig } from '../packages/github-delivery/src/index.mjs'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

test('delivery publishes only the saved patch and recovers a created draft PR after an ambiguous response', async () => {
  const home = await mkdtemp(join(tmpdir(), 'bsf-github-test-'))
  try {
    const work = join(home, 'work')
    const remote = join(home, 'remote.git')
    const patchPath = join(home, 'changes.patch')
    await mkdir(work)
    git(home, 'init', '--bare', remote)
    git(work, 'init', '-b', 'main')
    await writeFile(join(work, 'draft.txt'), 'before\n')
    git(work, 'add', 'draft.txt')
    git(work, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Base')
    git(work, 'push', remote, 'main')
    const base = git(work, 'rev-parse', 'HEAD')
    await writeFile(join(work, 'draft.txt'), 'approved\n')
    await writeFile(patchPath, git(work, 'diff', '--binary') + '\n')
    await writeFile(join(work, 'draft.txt'), 'later unapproved change\n')

    const env = { BSF_GITHUB: '{"sample":{"repo":"org/project"}}', BSF_GITHUB_TOKEN: 'testGitHubToken' }
    const config = readGitHubConfig(env, { sample: work })
    assert.throws(() => readGitHubConfig(env, {}), /only map projects/)
    assert.throws(() => readGitHubConfig({ ...env, BSF_GITHUB_TOKEN: '' }, { sample: work }), /BSF_GITHUB_TOKEN/)
    const threadId = 'thr_12345678-1234-1234-1234-123456789abc'
    const branch = 'blackarc/' + threadId
    const repo = { full_name: 'org/project' }
    let created
    let posts = 0
    const deliver = createGitHubDelivery({
      remoteFor: () => remote,
      async fetchImpl(url, options) {
        assert.equal(url.origin, 'https://api.github.com')
        assert.equal(options.headers.Authorization, 'Bearer testGitHubToken')
        if (url.pathname.includes('/compare/')) {
          assert.equal(url.pathname, '/repos/org/project/compare/' + base + '...main')
          return Response.json({ status: 'identical', merge_base_commit: { sha: base } })
        }
        if (options.method === 'GET') {
          assert.equal(url.searchParams.get('head'), 'org:' + branch)
          return Response.json(created ? [created] : [])
        }
        const body = JSON.parse(options.body)
        posts += 1
        assert.equal(body.draft, true)
        assert.equal(body.head, branch)
        assert.equal(body.base, 'main')
        created = {
          draft: true,
          number: 9,
          head: { repo, ref: branch, sha: git(remote, 'rev-parse', 'refs/heads/' + branch) },
          base: { repo, ref: 'main' },
        }
        return new Response(null, { status: 502 })
      },
    })
    const input = { config, projectId: 'sample', threadId, title: 'Save draft', repo: work, patchPath }
    assert.equal(await deliver({ ...input, projectId: 'unmapped' }), null)
    const first = await deliver(input)
    assert.equal(first.url, 'https://github.com/org/project/pull/9')
    assert.equal(first.draft, true)
    assert.equal(git(remote, 'show', 'refs/heads/' + branch + ':draft.txt'), 'approved')
    assert.equal(git(work, 'rev-parse', 'HEAD'), base)
    assert.equal(git(remote, 'rev-parse', 'refs/heads/main'), base)
    assert.deepEqual(await deliver(input), first)
    assert.equal(posts, 1)

    const blockedThread = 'thr_fedcba98-1234-1234-1234-123456789abc'
    const blockedBranch = 'refs/heads/blackarc/' + blockedThread
    git(remote, 'update-ref', blockedBranch, base)
    const collision = createGitHubDelivery({
      remoteFor: () => remote,
      async fetchImpl(url) {
        return Response.json(url.pathname.includes('/compare/')
          ? { status: 'identical', merge_base_commit: { sha: base } }
          : [])
      },
    })
    await assert.rejects(collision({ ...input, threadId: blockedThread }), /already exists at a different commit/)
    assert.equal(git(remote, 'rev-parse', blockedBranch), base)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
