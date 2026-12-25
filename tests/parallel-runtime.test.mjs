import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runParallel } from '../apps/server/src/services/parallel.mjs'
import { prepareWorkspace, useWorkspaceTool } from '../packages/sandbox/src/index.mjs'

test('parallel branches are isolated, join in order, and reject conflicting paths', async (t) => {
  const data = await mkdtemp(join(tmpdir(), 'processrig-parallel-'))
  t.after(() => rm(data, { recursive: true, force: true }))
  const signal = new AbortController().signal
  const repo = await prepareWorkspace(data, 'test', null, signal)
  const directory = join(data, 'branches')
  await mkdir(directory)
  const branches = [
    { id: 'first', worker: 'writer', needs: [] },
    { id: 'second', worker: 'writer', needs: [] },
    { id: 'join', worker: 'writer', needs: ['first', 'second'] },
  ]
  const call = (path, name, args) => useWorkspaceTool(path, name, args, true)
  const result = await runParallel({
    branches, repo, directory, signal, limit: 2,
    async work(stage, copy, previous) {
      if (stage.id === 'join') {
        assert.equal(previous.length, 2)
        assert.equal(await call(copy, 'read_file', { path: 'first.txt' }), 'first')
        assert.equal(await call(copy, 'read_file', { path: 'second.txt' }), 'second')
      } else {
        const sibling = stage.id === 'first' ? 'second.txt' : 'first.txt'
        await assert.rejects(call(copy, 'read_file', { path: sibling }), { code: 'ENOENT' })
      }
      await call(copy, 'write_file', { path: stage.id + '.txt', content: stage.id })
      return stage.id
    },
  })
  assert.deepEqual(result.map(({ stageId }) => stageId), ['first', 'second', 'join'])
  assert.equal(await readFile(join(repo, 'join.txt'), 'utf8'), 'join')
  await assert.rejects(runParallel({
    branches, repo, directory, signal, limit: 2,
    async work(stage, copy) {
      assert.notEqual(stage.id, 'join')
      await call(copy, 'write_file', { path: 'conflict.txt', content: stage.id })
      return stage.id
    },
  }), /conflict on conflict.txt/)
  await assert.rejects(readFile(join(repo, 'conflict.txt')), { code: 'ENOENT' })
})
