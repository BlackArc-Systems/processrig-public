import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { useWorkspaceTool } from '../../../../packages/sandbox/src/index.mjs'

const execute = promisify(execFile)
const specPath = /^openspec\/changes\/[^/]+\/(?:proposal\.md|design\.md|tasks\.md|specs\/[^/]+\/spec\.md)$/
const maxFileBytes = 128 * 1024
const maxDeliverableBytes = 384 * 1024
const maxRevisionBytes = 2 * 1024 * 1024
const maxReviewBytes = 8 * 1024 * 1024
const maxFiles = 40
const maxVersions = 20
const maxOutput = 24_000

export class ArtifactReviewError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function failure(status, message) {
  return new ArtifactReviewError(status, message)
}

function reviewPath(path) {
  return typeof path === 'string' && path.length > 0 && path.length <= 512 &&
    !/[\\\x00-\x1f\x7f]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && !/^\.git$/i.test(part)) &&
    (path.startsWith('deliverables/') || specPath.test(path))
}

function reviewText(text) {
  return typeof text === 'string' && text.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) &&
    Buffer.byteLength(text) <= maxFileBytes
}

function assertSpecContent(path, text) {
  if (!specPath.test(path)) return
  if (!text.trim() || text.length > 24_000) throw failure(422, `${path} must contain 1 to 24,000 characters`)
  if (path.endsWith('/tasks.md') && !/^\s*- \[[ xX]\]/m.test(text)) {
    throw failure(422, 'tasks.md needs a task checklist')
  }
  if (path.endsWith('/spec.md') && !/^## (ADDED|MODIFIED|REMOVED|RENAMED) Requirements\s*$/m.test(text)) {
    throw failure(422, `${path} needs an OpenSpec requirement delta`)
  }
}

function assertFiles(files) {
  if (!Array.isArray(files) || files.length > maxFiles) throw failure(422, `Expected up to ${maxFiles} review files`)
  const paths = new Set()
  let bytes = 0
  return files.map((file) => {
    const { path, text } = file ?? {}
    if (!reviewPath(path) || paths.has(path)) throw failure(422, 'Invalid or duplicate review file path')
    if (!reviewText(text)) throw failure(422, 'Expected plain UTF-8 review content up to 128 KiB per file')
    assertSpecContent(path, text)
    paths.add(path)
    bytes += Buffer.byteLength(text)
    if (bytes > maxRevisionBytes) throw failure(413, 'Review files exceed the revision size limit')
    return { path, text }
  })
}

async function gitPaths(repo, args, signal) {
  const { stdout } = await execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo, signal, timeout: 10_000, maxBuffer: 2 * 1024 * 1024, encoding: 'buffer',
    env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_LFS_SKIP_SMUDGE: '1',
      GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    },
  })
  return stdout.toString('utf8').split('\0').filter((path) => path && !path.includes('\uFFFD'))
}

export async function collectReviewFiles({ repo, specDocuments = [], signal } = {}) {
  const files = assertFiles(specDocuments)
  if (!repo) return files
  const paths = await Promise.all([
    gitPaths(repo, ['diff', '--name-only', '--diff-filter=AMT', '--no-renames', '--no-ext-diff',
      '--no-textconv', '-z', 'HEAD', '--', 'deliverables/'], signal),
    gitPaths(repo, ['ls-files', '--others', '--exclude-standard', '-z', '--', 'deliverables/'], signal),
  ])
  const seen = new Set(files.map(({ path }) => path))
  let bytes = 0
  for (const path of [...new Set(paths.flat())].sort().slice(0, 150)) {
    signal?.throwIfAborted()
    if (files.length >= maxFiles || bytes >= maxDeliverableBytes) break
    if (!reviewPath(path) || seen.has(path)) continue
    let text
    try { text = await useWorkspaceTool(repo, 'read_file', { path }, false) }
    catch { continue }
    if (!reviewText(text)) continue
    const size = Buffer.byteLength(text)
    if (size + bytes > maxDeliverableBytes) continue
    files.push({ path, text })
    bytes += size
  }
  return assertFiles(files)
}

function buildRevision(revision, { source, note = '', files, output }) {
  if (!['worker', 'operator'].includes(source)) throw failure(422, 'Invalid review revision source')
  if (typeof note !== 'string' || !note.isWellFormed() || note.length > 4_000) {
    throw failure(422, 'Review note must contain at most 4,000 characters')
  }
  return {
    revision, source, note: note.trim(), time: new Date().toISOString(), files: assertFiles(files),
    ...(typeof output === 'string' && { output: output.slice(0, maxOutput).toWellFormed() }),
  }
}

export function createArtifactReview({ id = 'review_' + randomUUID(), gateId, stageId, gateIndex, files = [], output }) {
  return { id, gateId, stageId, gateIndex, versions: [buildRevision(1, { source: 'worker', files, output })] }
}

export function appendArtifactRevision(review, { source, note, files, revision, output } = {}) {
  const latest = review.versions.at(-1)
  if ((source === 'operator' || revision !== undefined) && revision !== latest.revision) {
    throw failure(409, 'The review has changed. Reload its latest revision and try again.')
  }
  if (review.versions.length >= maxVersions) throw failure(409, 'This review has reached its revision limit')
  if (source === 'operator') {
    const edits = assertFiles(files)
    if (!edits.length) throw failure(422, 'Select at least one review file to save')
    const byPath = new Map(latest.files.map(({ path, text }) => [path, text]))
    for (const { path, text } of edits) {
      if (!byPath.has(path)) throw failure(422, 'Only existing review files can be edited')
      byPath.set(path, text)
    }
    files = [...byPath].map(([path, text]) => ({ path, text }))
    output = latest.output
  }
  const version = buildRevision(latest.revision + 1, { source, note, files, output })
  const versions = [...review.versions, version]
  let bytes = 0
  for (const item of versions) {
    bytes += Buffer.byteLength(item.output ?? '') + Buffer.byteLength(item.note)
    for (const { path, text } of item.files) bytes += Buffer.byteLength(path) + Buffer.byteLength(text)
  }
  if (bytes > maxReviewBytes) throw failure(413, 'This review has reached its total size limit')
  return { ...review, versions }
}

export function summarizeArtifactReview(review, { canEdit = false, canRequestChanges = false } = {}) {
  const latest = review.versions.at(-1)
  return {
    id: review.id, gateId: review.gateId, stageId: review.stageId, gateIndex: review.gateIndex,
    revision: latest.revision, latestRevision: latest.revision, fileCount: latest.files.length,
    versions: review.versions.map(({ revision, source, note, time }) => ({ revision, source, note, time })),
    canEdit: Boolean(canEdit && latest.files.length && review.versions.length < maxVersions),
    canRequestChanges: Boolean(canRequestChanges && review.versions.length < maxVersions),
  }
}

export function readArtifactReview(review, { revision, canEdit = false, canRequestChanges = false } = {}) {
  const summary = summarizeArtifactReview(review, { canEdit, canRequestChanges })
  const selected = revision === undefined ? review.versions.at(-1) : review.versions.find((item) => item.revision === revision)
  if (!selected) throw failure(404, 'Review revision not found')
  return {
    ...summary, revision: selected.revision, files: selected.files.map(({ path, text }) => ({ path, text })),
    output: selected.output,
  }
}
