import { readMcpConfig } from '../../../packages/mcp-tools/src/index.mjs'
import { readEventSourceConfig } from '../../../packages/event-sources/src/index.mjs'
import { readModels } from '../../../packages/model-providers/src/config.mjs'
import { readHttpTools } from '../../../packages/http-tools/src/index.mjs'
import { remoteRunnerConfig } from '../../../packages/sandbox/src/remote-runner.mjs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readGitHubConfig } from '../../../packages/github-delivery/src/index.mjs'
import { readHookDirectories } from '../../../packages/factory-policy/src/hooks.mjs'
import { readSharedRegistrations } from '../../../packages/ofs-loader/src/shared-git.mjs'
import { readRepositoryBindings } from '../../../packages/factory-policy/src/repositories.mjs'
import { readWebhookSecrets, readRunnerImages } from '../../../packages/factory-policy/src/index.mjs'

export const root = fileURLToPath(new URL('../../../', import.meta.url))

export function readConfig(env = process.env) {
  const host = env.BSF_HOST || '127.0.0.1'
  const port = Number(env.BSF_PORT || 7310)
  const token = env.BSF_TOKEN || ''
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid BSF_PORT')
  if (!['127.0.0.1', '::1', 'localhost'].includes(host) && token.length < 24) {
    throw new Error('Set BSF_TOKEN to at least 24 characters for a non-loopback listener')
  }
  if (token && token.length < 24) throw new Error('BSF_TOKEN must contain at least 24 characters')

  const projects = JSON.parse(env.BSF_PROJECTS || '{}')
  if (!projects || typeof projects !== 'object' || Array.isArray(projects)) {
    throw new Error('BSF_PROJECTS must be a JSON map of project IDs to local repository paths')
  }
  for (const [id, path] of Object.entries(projects)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(id) || typeof path !== 'string' || !path) {
      throw new Error('Invalid project ID or path in BSF_PROJECTS')
    }
    projects[id] = resolve(path)
  }

  const concurrency = Number(env.BSF_CONCURRENCY || 2)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
    throw new Error('BSF_CONCURRENCY must be an integer from 1 to 16')
  }
  const parallelism = Number(env.BSF_PARALLELISM || 3)
  if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 8) {
    throw new Error('BSF_PARALLELISM must be an integer from 1 to 8')
  }
  const runnerImage = env.BSF_RUNNER_IMAGE || ''
  if (runnerImage && !/^[a-zA-Z0-9][a-zA-Z0-9/_.:@-]{0,254}$/.test(runnerImage)) {
    throw new Error('Invalid BSF_RUNNER_IMAGE')
  }
  const githubDefaults = readGitHubConfig(env, projects, { allowIncomplete: true })
  return {
    runnerImage, runnerImages: readRunnerImages(env), remoteRunner: remoteRunnerConfig(env),
    webhookSecrets: readWebhookSecrets(env), hookDirectories: readHookDirectories(env), repositoryBindings: readRepositoryBindings(env, projects),
    sharedSources: readSharedRegistrations(env),
    parallelism, mcp: readMcpConfig(env),
    eventSources: readEventSourceConfig(env),
    httpTools: readHttpTools(env),
    composio: env.BSF_COMPOSIO_API_KEY ? { apiKey: env.BSF_COMPOSIO_API_KEY } : null,
    githubDefaults,
    github: githubDefaults.token && githubDefaults.destinations.size ? githubDefaults : null,
    host, port, token, projects, concurrency,
    secureCookie: env.BSF_SECURE_COOKIE === 'true',
    dataDir: resolve(env.BSF_DATA_DIR || '.blackarc'),
    factoryDir: resolve(env.BSF_FACTORY_DIR || resolve(root, 'factories/minimal')),
    codingTemplateDir: env.BSF_CODING_TEMPLATE_DIR ? resolve(env.BSF_CODING_TEMPLATE_DIR) : null,
    webDir: resolve(root, 'apps/web/dist'),
    model: readModels(env),
  }
}
