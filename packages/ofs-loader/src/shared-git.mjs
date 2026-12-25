import { execFile } from 'node:child_process'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const fullSha = /^[a-f0-9]{40}$/
const forgeAliases = new Map([
  ['github', 'github.com'], ['gitlab', 'gitlab.com'],
  ['azure-devops', 'dev.azure.com'], ['azure_devops', 'dev.azure.com'], ['bitbucket', 'bitbucket.org'],
])

export function relativeSharedPath(value) {
  if (value === undefined || value === '') return ''
  if (typeof value !== 'string' || value.length > 360 || /[\\:\x00-\x1f\x7f]/.test(value) ||
    value.split('/').some((part) => !part || part === '..' || part === '.' || /^\.git$/i.test(part))) {
    throw new Error('Shared source paths must be canonical repository-relative paths')
  }
  return value
}

export function sourceIdentity(input, codeForges = []) {
  let forge, owner, repo, ref
  if (typeof input === 'string') {
    let reference = input.trim()
    const version = reference.lastIndexOf('@')
    if (version >= 0) {
      ref = reference.slice(version + 1).trim()
      reference = reference.slice(0, version).trim()
    }
    const colon = reference.indexOf(':')
    if (colon >= 0) {
      forge = reference.slice(0, colon).trim()
      reference = reference.slice(colon + 1).trim()
    }
    const slash = reference.lastIndexOf('/')
    owner = reference.slice(0, slash)
    repo = reference.slice(slash + 1)
    if (slash < 1) throw new Error('Shared sources must name an owner and repository')
  } else {
    ({ codeForge: forge, owner, repo, ref } = input ?? {})
    ref = typeof ref === 'string' ? ref.trim() : ref
  }
  if (!forge && codeForges.length > 1) throw new Error('Specify the code forge for this shared source')
  forge = String(forge ?? codeForges[0] ?? 'github.com').toLowerCase()
  if (forgeAliases.has(forge)) forge = forgeAliases.get(forge)
  if (!/^[a-z0-9][a-z0-9.-]{0,127}$/.test(forge) ||
      typeof owner !== 'string' || typeof repo !== 'string' ||
      !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(owner) ||
      !/^[a-zA-Z0-9_.-]+$/.test(repo) || [repo, ...owner.split('/')].some((part) => part === '.' || part === '..')) {
    throw new Error('Invalid shared source repository identity')
  }
  if (ref != null && (typeof ref !== 'string' || !ref || ref.length > 200 ||
      !/^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(ref) ||
      ref.startsWith('-') || ref.includes('..') || /^[a-fA-F0-9]{64}$/.test(ref))) {
    throw new Error('Invalid shared source Git ref')
  }
  return { source: forge + ':' + owner.toLowerCase() + '/' + repo.toLowerCase(), ref: ref ?? null }
}

export function readSharedRegistrations(env = process.env) {
  let data
  try { data = JSON.parse(env.BSF_OFS_SHARED_SOURCES || '{}') }
  catch { throw new Error('BSF_OFS_SHARED_SOURCES must map repository identities to local Git paths') }
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length > 48) {
    throw new Error('BSF_OFS_SHARED_SOURCES must map up to 48 repository identities to local Git paths')
  }
  const registered = new Map()
  for (const [entry, location] of Object.entries(data)) {
    const { source, ref } = sourceIdentity(entry)
    if (ref || registered.has(source) || typeof location !== 'string' || !location.trim() || location.includes('\0')) {
      throw new Error('Invalid or duplicate BSF_OFS_SHARED_SOURCES registration')
    }
    registered.set(source, resolve(location))
  }
  return registered
}

async function git(directory, args, maxBuffer = 2 * 1024 * 1024) {
  const { stdout } = await exec('git', args, {
    cwd: directory, timeout: 8_000, maxBuffer, encoding: 'buffer',
    env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
      GIT_ALLOW_PROTOCOL: '', GIT_PROTOCOL_FROM_USER: '0',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0',
    },
  })
  return stdout
}

async function registeredRoot(location) {
  const path = await realpath(location)
  const bare = (await git(path, ['rev-parse', '--is-bare-repository'])).toString().trim() === 'true'
  const detected = (await git(path, ['rev-parse', bare ? '--absolute-git-dir' : '--show-toplevel'])).toString().trim()
  if (await realpath(detected) !== path) throw new Error('Registration must point to a Git repository root')
  return path
}

async function pin(directory, ref) {
  const short = ref?.replace(/^refs\//, '')
  const candidates = !short ? ['refs/remotes/origin/HEAD', 'HEAD'] : fullSha.test(short) ? [short]
    : /^(heads|tags)\//.test(short) ? ['refs/' + short] : ['refs/heads/' + short, 'refs/tags/' + short]
  for (const candidate of candidates) {
    const commit = await git(directory, ['rev-parse', '--verify', '--end-of-options', candidate + '^{commit}'])
      .then((result) => result.toString().trim(), () => '')
    if (fullSha.test(commit)) return commit
  }
  throw new Error('Shared source ref did not resolve to a Git commit')
}

export async function openSharedTree(registrations, source, ref, prefix) {
  const location = registrations.get(source)
  if (!location) throw new Error('Shared source is not registered: ' + source)
  let directory, commit, index
  try {
    directory = await registeredRoot(location)
    commit = await pin(directory, ref)
    index = await git(directory, ['ls-tree', '--full-tree', '-r', '-l', '-z', commit, '--', ...(prefix ? [prefix + '/'] : [])])
  } catch {
    throw new Error('Unable to read registered shared source and ref: ' + source + (ref ? '@' + ref : ''))
  }
  const prefixLength = prefix ? prefix.length + 1 : 0
  const files = new Map()
  const rows = index.toString('utf8').split('\0').filter(Boolean)
  if (rows.length > 4_000 || (prefix && !rows.length)) throw new Error('Shared source path is missing or exceeds its file limit')
  for (const row of rows) {
    const tab = row.indexOf('\t')
    const [mode, type, sha, size] = row.slice(0, tab).trim().split(/\s+/)
    const path = row.slice(tab + 1 + prefixLength)
    if (type === 'blob' && /^100(?:644|755)$/.test(mode) && fullSha.test(sha)) {
      try { files.set(relativeSharedPath(path), { sha, size: Number(size) }) } catch { /* unrelated nonportable filename */ }
    }
  }
  const contents = new Map()
  async function read(path) {
    relativeSharedPath(path)
    const item = files.get(path)
    if (!item || item.size > 256 * 1024) throw new Error('Missing or unsupported shared source file: ' + path)
    if (contents.has(path)) return contents.get(path)
    let value
    try {
      const bytes = await git(directory, ['cat-file', 'blob', item.sha], 256 * 1024)
      value = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/\r\n?/g, '\n')
    }
    catch { throw new Error('Could not read shared source file: ' + path) }
    contents.set(path, value)
    return value
  }
  return { source, ref, path: prefix, commit, files, read }
}
