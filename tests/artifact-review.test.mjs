import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  appendArtifactRevision, collectReviewFiles, createArtifactReview, readArtifactReview, summarizeArtifactReview,
} from '../apps/server/src/services/artifact-review.mjs'

test('review capture reads spec documents and changed text deliverables without staging work', async (t) => {
  const repo = await mkdtemp(join(tmpdir(), 'artifact-review-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const file = (path, content) => writeFile(join(repo, path), content)
  git('init', '--template=')
  await mkdir(join(repo, 'deliverables'))
  await file('.gitignore', 'deliverables/ignore.txt\n')
  await file('deliverables/tracked.md', 'Initial\n')
  await file('deliverables/deleted.md', 'Will disappear\n')
  git('add', '.')
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'Initialize fixture')
  await file('deliverables/tracked.md', 'Staged\n')
  git('add', 'deliverables/tracked.md')
  await file('deliverables/tracked.md', 'Working copy\n')
  await rm(join(repo, 'deliverables/deleted.md'))
  await file('deliverables/new.csv', 'word,count\na,4\n')
  await file('deliverables/ignore.txt', 'Ignored\n')
  await file('deliverables/binary', Buffer.from([3, 0, 1]))
  await file('deliverables/not-utf8', Buffer.from([0xff]))
  await symlink('../.gitignore', join(repo, 'deliverables/link.txt'))
  await file('internal.md', 'Keep this outside the review\n')

  const specDocuments = [{ path: 'openspec/changes/change-review/proposal.md', text: '# Proposed change\n' }]
  assert.deepEqual(await collectReviewFiles({ repo, specDocuments }), [...specDocuments,
    { path: 'deliverables/new.csv', text: 'word,count\na,4\n' },
    { path: 'deliverables/tracked.md', text: 'Working copy\n' },
  ])
  assert.equal(git('show', ':deliverables/tracked.md'), 'Staged\n')
  assert.equal(git('diff', '--cached', '--name-only'), 'deliverables/tracked.md\n')
})

test('operator reviews store immutable versions, validate OpenSpec edits, and reject stale saves', () => {
  const spec = 'openspec/changes/change-review/tasks.md'
  const first = createArtifactReview({ gateId: 'final-review', stageId: 'deliver', gateIndex: 0, output: 'Draft delivered', files: [
    { path: 'deliverables/report.md', text: 'Initial report' }, { path: spec, text: '- [ ] Confirm report' },
  ] })
  const second = appendArtifactRevision(first, { source: 'operator', revision: 1, note: 'Correct totals', files: [
    { path: 'deliverables/report.md', text: 'Corrected report' },
  ] })
  assert.equal(first.versions.length, 1)
  assert.equal(readArtifactReview(second, { revision: 1 }).files[0].text, 'Initial report')
  assert.equal(readArtifactReview(second).files[0].text, 'Corrected report')
  assert.equal(readArtifactReview(second).files[1].text, '- [ ] Confirm report')
  assert.equal(readArtifactReview(second).output, 'Draft delivered')
  assert.deepEqual(summarizeArtifactReview(second).versions.map(({ note, source }) => [note, source]), [
    ['', 'worker'], ['Correct totals', 'operator'],
  ])
  assert.equal(summarizeArtifactReview(second).versions[0].files, undefined)
  assert.throws(() => appendArtifactRevision(second, { source: 'operator', revision: 1, files: [] }), { status: 409 })
  for (const entry of [null, { path: '../escape', text: 'x' }, { path: 'deliverables/extra.md', text: 'x' }, { path: spec, text: 'x' }]) {
    assert.throws(() => appendArtifactRevision(second, { source: 'operator', revision: 2, files: [entry] }), { status: 422 })
  }
  assert.throws(() => readArtifactReview(second, { revision: 3 }), { status: 404 })
})

test('an output-only review allows worker feedback and can later acquire a reviewable file', () => {
  const first = createArtifactReview({ gateId: 'check', stageId: 'step', gateIndex: 0, output: 'Initial output' })
  const summary = readArtifactReview(first, { canEdit: true, canRequestChanges: true })
  assert.equal(summary.canEdit, false)
  assert.equal(summary.canRequestChanges, true)
  assert.deepEqual(summary.files, [])
  const second = appendArtifactRevision(first, { source: 'worker', note: 'Generate report', output: 'Generated report', files: [
    { path: 'deliverables/report.md', text: 'Report with findings' },
  ] })
  assert.equal(readArtifactReview(second, { canEdit: true }).canEdit, true)
  assert.equal(readArtifactReview(second).output, 'Generated report')
})
