import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const maxFile = 128 * 1024
const maxPatch = 8 * 1024 * 1024

async function git(args, cwd, signal, indexFile) {
  return execute('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd, signal, maxBuffer: maxPatch, timeout: 45_000, encoding: 'buffer',
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ATTR_NOSYSTEM: '1',
      GIT_LFS_SKIP_SMUDGE: '1',
      ...(indexFile && { GIT_INDEX_FILE: indexFile }),
    },
  })
}

export async function prepareWorkspace(dataDir, id, project, signal, commit) {
  if (commit && (!project || !/^[a-fA-F0-9]{40}$/.test(commit))) throw new Error('Expected an exact repository commit')
  const directory = join(dataDir, 'workspaces', id)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const repo = join(directory, 'repo')
  if (project) {
    await git(['clone', '--no-local', '--no-recurse-submodules', '--no-tags', ...(commit ? ['--no-checkout'] : []), '--', project, repo], directory, signal)
    if (commit) await git(['checkout', '--detach', commit], repo, signal)
  } else {
    await mkdir(repo, { mode: 0o755 })
    await git(['init', '--template='], repo, signal)
    await git(['-c', 'user.name=BlackArc', '-c', 'user.email=factory@localhost', 'commit', '--allow-empty', '-m', 'Initialize factory workspace'], repo, signal)
  }
  return repo
}

export async function prepareAttachedWorkspace(dataDir, id, projectId, source, signal, commit) {
  const repo = attachmentPath(dataDir, id, projectId)
  await mkdir(join(dataDir, 'workspaces', id, 'attached'), { recursive: true, mode: 0o700 })
  await git(['clone', '--no-local', '--no-recurse-submodules', '--no-tags', ...(commit ? ['--no-checkout'] : []), '--', source, repo],
    join(dataDir, 'workspaces', id), signal)
  if (commit) await git(['checkout', '--detach', commit], repo, signal)
  return repo
}

export function attachmentPath(dataDir, id, projectId) {
  return join(dataDir, 'workspaces', id, 'attached', projectId)
}

export async function readTrackedFile(repo, path, signal) {
  const { stdout } = await git(['show', 'HEAD:' + path], repo, signal)
  if (stdout.length > 64 * 1024) throw new Error('Repository hook configuration exceeds 64 KiB')
  return new TextDecoder('utf-8', { fatal: true }).decode(stdout)
}

export function workspacePath(dataDir, id) {
  return join(dataDir, 'workspaces', id, 'repo')
}

export async function exportPatch(repo, signal, indexFile) {
  await git(['add', '-A', '--', '.'], repo, signal, indexFile)
  const { stdout } = await git(['diff', '--cached', '--no-ext-diff', '--no-textconv', '--binary', '--full-index', 'HEAD', '--'], repo, signal, indexFile)
  return stdout
}

export async function inspectWorkspacePatch(repo, signal) {
  const scratch = await mkdtemp(join(tmpdir(), 'processrig-patch-'))
  const index = join(scratch, 'index')
  try {
    await git(['read-tree', 'HEAD'], repo, signal, index)
    return await exportPatch(repo, signal, index)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export async function applyWorkspacePatch(repo, patch, path, signal) {
  if (!patch.length) return
  await writeFile(path, patch, { mode: 0o600 })
  try { await git(['apply', '--index', '--binary', '--', path], repo, signal) }
  finally { await unlink(path).catch(() => {}) }
}

export async function parallelBaseline(repo, original, pending, path, signal) {
  await git(['clone', '--no-local', '--no-recurse-submodules', '--no-tags', '--', original, repo], original, signal)
  await applyWorkspacePatch(repo, pending, path, signal)
  await git(['-c', 'user.name=BlackArc', '-c', 'user.email=factory@localhost',
    'commit', '--allow-empty', '-m', 'Parallel workspace baseline'], repo, signal)
}

export async function changedPaths(repo, signal) {
  const { stdout } = await git(['diff', '--cached', '--name-only', '--no-renames', '-z', 'HEAD', '--'], repo, signal)
  return stdout.toString('utf8').split('\0').filter(Boolean)
}

export async function listDeliverables(repo, signal) {
  const { stdout } = await git(['diff', '--cached', '--name-only', '-z', '--diff-filter=AMR',
    '--no-ext-diff', 'HEAD', '--', 'deliverables/'], repo, signal)
  const paths = []
  for (const path of stdout.toString('utf8').split('\0').filter(Boolean).slice(0, 80)) {
    try {
      const inspected = await inspectPath(repo, pathParts(path))
      const stat = await lstat(inspected)
      if (stat.isFile() && stat.size <= maxFile) paths.push({ path, size: stat.size })
    } catch {
      // Non-regular files and files without portable paths remain in the patch.
    }
  }
  return paths
}

function pathParts(input, allowRoot = false) {
  if (allowRoot && (input === '.' || input === undefined)) return []
  if (typeof input !== 'string' || !input || input.length > 512 || isAbsolute(input) || /[\\\x00-\x1f]/.test(input)) {
    throw new Error('Use a relative repository path')
  }
  const parts = input.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || /^\.git$/i.test(part))) {
    throw new Error('Path contains a protected segment')
  }
  return parts
}

async function inspectPath(repo, parts, createParents = false) {
  let path = repo
  for (const [index, part] of parts.entries()) {
    path = resolve(path, part)
    if (!path.startsWith(repo + sep)) throw new Error('Path escapes the workspace')
    let info = await lstat(path).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    const isLast = index === parts.length - 1
    if (!info && !isLast && createParents) {
      await mkdir(path)
      info = await lstat(path)
    }
    if (info && (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile()))) {
      throw new Error('Special files and symbolic links cannot be accessed')
    }
    if (!isLast && !info?.isDirectory()) throw new Error('Parent directory is unavailable')
  }
  return path
}

export async function useWorkspaceTool(repo, name, args, canWrite) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected tool arguments')
  if (name === 'list_files') {
    const path = await inspectPath(repo, pathParts(args.path, true))
    const entries = await readdir(path, { withFileTypes: true })
    return JSON.stringify(entries
      .filter((entry) => !/^\.git$/i.test(entry.name) && (entry.isDirectory() || entry.isFile()))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 300)
      .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'directory' : 'file' })))
  }
  const parts = pathParts(args.path)
  if (name === 'read_file') {
    const path = await inspectPath(repo, parts)
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size > maxFile) throw new Error('Expected a file up to 128 KiB')
      const buffer = await handle.readFile()
      return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    } finally {
      await handle.close()
    }
  }
  if (!canWrite) throw new Error('This worker has read-only workspace access')
  if (name === 'write_file') {
    if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > maxFile) {
      throw new Error('Expected UTF-8 content up to 128 KiB')
    }
    const path = await inspectPath(repo, parts, true)
    const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o644)
    try {
      await handle.writeFile(args.content)
    } finally {
      await handle.close()
    }
    return 'File written'
  }
  if (name === 'delete_file') {
    const path = await inspectPath(repo, parts)
    await unlink(path)
    return 'File deleted'
  }
  throw new Error('Unknown tool')
}
