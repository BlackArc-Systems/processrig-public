import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const apiBase = 'https://api.github.com/'
const commitId = /^[a-f0-9]{40}$/
const transientStatuses = new Set([408, 429, 500, 502, 503, 504])
const defaultRemote = (repo) => 'https://github.com/' + repo + '.git'

class GitHubError extends Error {
  constructor(message, status, retryable = false) {
    super(message)
    this.status = status
    this.retryable = retryable
  }
}

function safeBranch(branch) {
  if (typeof branch !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9._/-]{0,127}$/.test(branch) ||
      branch.endsWith('.') || branch.includes('..') || branch === 'HEAD' || branch.startsWith('refs/')) return false
  return branch.split('/').every((part) => part && !part.startsWith('.') && !part.endsWith('.lock'))
}

export const validGitHubToken = (token) => typeof token === 'string' && /^[a-zA-Z0-9_]{8,1024}$/.test(token)

export function normalizeGitHubDestinations(source, projects) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new Error('BSF_GITHUB must be a JSON object of project mappings')
  }
  const destinations = new Map()
  for (const [id, mapping] of Object.entries(source)) {
    if (!Object.hasOwn(projects, id)) throw new Error('BSF_GITHUB can only map projects registered in BSF_PROJECTS')
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
        Object.keys(mapping).some((key) => key !== 'repo' && key !== 'base')) {
      throw new Error('Each BSF_GITHUB project requires a repo and can specify a base branch')
    }
    const { repo, base = 'main' } = mapping
    if (typeof repo !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(repo) ||
        repo.endsWith('/.') || repo.endsWith('/..') || repo.toLowerCase().endsWith('.git') || !safeBranch(base)) {
      throw new Error('BSF_GITHUB destinations require a GitHub owner/repository and a valid base branch')
    }
    destinations.set(id, { repo, base })
  }
  return destinations
}

export function readGitHubConfig(env, projects, { allowIncomplete = false } = {}) {
  let source
  try {
    source = JSON.parse(env.BSF_GITHUB || '{}')
  } catch {
    throw new Error('BSF_GITHUB must be a JSON object of project mappings')
  }
  const destinations = normalizeGitHubDestinations(source, projects)
  const token = env.BSF_GITHUB_TOKEN || null
  if (!destinations.size && !allowIncomplete) return null
  if ((token || !allowIncomplete) && !validGitHubToken(token)) {
    throw new Error('Set BSF_GITHUB_TOKEN to a valid GitHub token')
  }
  return { token, destinations }
}

async function git(repo, args, signal, extraEnv = {}) {
  const { stdout } = await exec('git', [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'credential.helper=',
    '-c', 'http.followRedirects=false',
    '-c', 'commit.gpgSign=false',
    '-c', 'protocol.ext.allow=never',
    ...args,
  ], {
    cwd: repo, signal, timeout: 30_000, maxBuffer: 256 * 1024,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_TERMINAL_PROMPT: '0',
      GIT_LFS_SKIP_SMUDGE: '1',
      ...extraEnv,
    },
  })
  return stdout.trim()
}

async function prepareCommit(repo, patchPath, threadId, signal) {
  const directory = await mkdtemp(join(tmpdir(), 'bsf-delivery-'))
  const index = { GIT_INDEX_FILE: join(directory, 'index') }
  try {
    const parent = await git(repo, ['rev-parse', 'HEAD^{commit}'], signal)
    if (!commitId.test(parent)) throw new Error('Unsupported commit ID')
    const date = await git(repo, ['show', '-s', '--format=%cI', parent], signal)
    await git(repo, ['read-tree', parent], signal, index)
    await git(repo, ['apply', '--cached', '--binary', '--', patchPath], signal, index)
    const tree = await git(repo, ['write-tree'], signal, index)
    const commit = await git(repo, ['commit-tree', tree, '-p', parent, '-m', 'BlackArc thread ' + threadId], signal, {
      ...index,
      GIT_AUTHOR_NAME: 'BlackArc Factory',
      GIT_AUTHOR_EMAIL: 'factory@localhost',
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: 'BlackArc Factory',
      GIT_COMMITTER_EMAIL: 'factory@localhost',
      GIT_COMMITTER_DATE: date,
    })
    if (!commitId.test(commit)) throw new Error('Could not create a delivery commit')
    return { parent, commit }
  } catch {
    signal.throwIfAborted()
    throw new Error('Could not prepare the exported patch for GitHub delivery')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function authentication(token) {
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraHeader',
    GIT_CONFIG_VALUE_0: 'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
  }
}

async function publishBranch({ repo, remote, branch, commit, token, signal }) {
  const ref = 'refs/heads/' + branch
  const credentials = authentication(token)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let existing
    try {
      const listed = await git(repo, ['ls-remote', '--refs', '--', remote, ref], signal, credentials)
      existing = listed.split('\t')[0]
    } catch {
      signal.throwIfAborted()
      if (attempt === 2) throw new Error('Could not read the GitHub delivery branch. Check repository access and connectivity.')
      await delay(300 * (attempt + 1), undefined, { signal })
      continue
    }
    if (existing === commit) return
    if (existing) throw new Error('The GitHub delivery branch already exists at a different commit')
    try {
      // The empty lease requires an absent remote branch, including when another writer races this push.
      await git(repo, ['push', '--no-verify', '--recurse-submodules=no', '--no-follow-tags',
        '--force-with-lease=' + ref + ':', '--', remote, commit + ':' + ref], signal, credentials)
      return
    } catch {
      signal.throwIfAborted()
      if (attempt === 2) throw new Error('Could not push the GitHub delivery branch. Check token permissions and branch rules.')
      await delay(300 * (attempt + 1), undefined, { signal })
    }
  }
}

async function retryRequest(operation, signal) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    signal.throwIfAborted()
    try {
      return await operation(attempt)
    } catch (error) {
      if (attempt === 2 || !error.retryable) throw error
      await delay(400 * (attempt + 1), undefined, { signal })
    }
  }
}

async function requestGitHub(fetchImpl, token, path, signal, body) {
  let response
  try {
    response = await fetchImpl(new URL(path, apiBase), {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'User-Agent': 'ProcessRig',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal,
    })
  } catch {
    signal.throwIfAborted()
    throw new GitHubError('Could not connect to the GitHub API', undefined, true)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new GitHubError('GitHub API returned HTTP ' + response.status, response.status, transientStatuses.has(response.status))
  }
  try {
    return await response.json()
  } catch {
    signal.throwIfAborted()
    throw new GitHubError('GitHub returned an unreadable response', response.status, true)
  }
}

function pullResult(pull, destination, branch, commit) {
  if (!Number.isSafeInteger(pull?.number) || pull.number < 1 || pull.head?.ref !== branch ||
      pull.head?.sha !== commit || pull.base?.ref !== destination.base ||
      pull.head?.repo?.full_name?.toLowerCase() !== destination.repo.toLowerCase() ||
      pull.base?.repo?.full_name?.toLowerCase() !== destination.repo.toLowerCase()) {
    throw new Error('GitHub returned a pull request with an unexpected branch or commit')
  }
  return {
    url: 'https://github.com/' + destination.repo + '/pull/' + pull.number,
    number: pull.number,
    branch,
    commit,
    repo: destination.repo,
    draft: pull.draft === true,
  }
}

export function createGitHubDelivery({ fetchImpl = fetch, remoteFor = defaultRemote } = {}) {
  return async function deliverPullRequest({ config, projectId, threadId, title, repo, patchPath, signal }) {
    const destination = config?.destinations.get(projectId)
    if (!destination) return null
    if (!/^thr_[a-f0-9-]{36}$/.test(threadId)) throw new Error('Invalid GitHub delivery thread ID')

    const deadline = AbortSignal.any([signal ?? new AbortController().signal, AbortSignal.timeout(90_000)])
    const { parent, commit } = await prepareCommit(repo, patchPath, threadId, deadline)
    const branch = 'blackarc/' + threadId
    const endpoint = 'repos/' + destination.repo
    const [owner] = destination.repo.split('/')
    const filters = new URLSearchParams({ state: 'all', head: owner + ':' + branch, base: destination.base })
    const api = (path, body) => requestGitHub(fetchImpl, config.token, endpoint + path, deadline, body)
    const existingPull = async () => {
      const pulls = await api('/pulls?' + filters)
      if (!Array.isArray(pulls)) throw new Error('GitHub returned an invalid pull request list')
      return pulls[0]
    }
    const existing = await retryRequest(existingPull, deadline)
    if (existing) return pullResult(existing, destination, branch, commit)

    let comparison
    try {
      comparison = await retryRequest(() => api('/compare/' + parent + '...' + encodeURIComponent(destination.base) + '?per_page=1'), deadline)
    } catch (error) {
      if (error.status === 404) throw new Error('Workspace base commit or target branch was not found in the mapped GitHub repository')
      throw error
    }
    if (comparison?.merge_base_commit?.sha !== parent || !['identical', 'ahead'].includes(comparison?.status)) {
      throw new Error('The workspace base commit is not in the target GitHub branch history')
    }
    await publishBranch({ repo, remote: remoteFor(destination.repo), branch, commit, token: config.token, signal: deadline })

    const pull = await retryRequest(async (attempt) => {
      if (attempt > 0) {
        const prior = await existingPull()
        if (prior) return prior
      }
      try {
        return await api('/pulls', {
          title: title.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 180) || 'BlackArc change',
          head: branch,
          base: destination.base,
          draft: true,
          body: 'Generated from BlackArc Software Factory thread `' + threadId + '`. Review the changes and verification evidence before merging.',
        })
      } catch (error) {
        if (error.status === 422) {
          const concurrent = await existingPull()
          if (concurrent) return concurrent
        }
        throw error
      }
    }, deadline)
    return pullResult(pull, destination, branch, commit)
  }
}

export const deliverPullRequest = createGitHubDelivery()
